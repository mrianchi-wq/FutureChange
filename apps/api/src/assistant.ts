import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";
import { rankVacancies, type JobMatchScope, type VacancyCandidate } from "./job-matching.js";
import { normalizeResume } from "./resume.js";
import { createApplicantNotification } from "./notification-service.js";

type ChatMessage = { role: "system" | "user" | "assistant" | "tool"; content: string; tool_call_id?: string; name?: string; tool_calls?: unknown[] };
type ProviderToolCall = { id: string; function: { name: string; arguments: string } };
type ProviderResponse = { choices?: Array<{ message?: { content?: string | null; tool_calls?: ProviderToolCall[] } }> };
const tools = [
  {type:"function",function:{name:"get_resume_profile",description:"Read the signed-in user's own saved CV/resume.",parameters:{type:"object",properties:{},additionalProperties:false}}},
  {type:"function",function:{name:"get_portfolio",description:"Read the signed-in user's own portfolio, including private entries.",parameters:{type:"object",properties:{},additionalProperties:false}}},
  {type:"function",function:{name:"list_applications",description:"Read the signed-in user's recent job application history and current statuses.",parameters:{type:"object",properties:{},additionalProperties:false}}},
  {type:"function",function:{name:"search_matching_jobs",description:"Search approved job feeds using the signed-in user's saved job preferences.",parameters:{type:"object",properties:{},additionalProperties:false}}},
  {type:"function",function:{name:"save_resume_draft",description:"Only when the user explicitly asks you to create, edit, improve or save their CV/resume, save a truthful draft to their private CV profile. Never invent work history, qualifications or skills.",parameters:{type:"object",additionalProperties:false,properties:{fullName:{type:"string"},email:{type:"string"},phone:{type:"string"},location:{type:"string"},headline:{type:"string"},summary:{type:"string"},skills:{type:"array",items:{type:"string"}},experience:{type:"array",items:{type:"object",properties:{role:{type:"string"},employer:{type:"string"},location:{type:"string"},startDate:{type:"string"},endDate:{type:"string"},details:{type:"string"}},additionalProperties:false}},education:{type:"array",items:{type:"object",properties:{qualification:{type:"string"},institution:{type:"string"},year:{type:"string"},details:{type:"string"}},additionalProperties:false}},certifications:{type:"array",items:{type:"object",properties:{name:{type:"string"},issuer:{type:"string"},year:{type:"string"}},additionalProperties:false}}}}},
  {type:"function",function:{name:"add_portfolio_entry",description:"Only when the user explicitly asks you to add or save an item in their portfolio, add it as a private portfolio entry. Do not publish the portfolio.",parameters:{type:"object",required:["title","itemType"],additionalProperties:false,properties:{title:{type:"string"},itemType:{type:"string",enum:["project","experience","certificate","education","link","achievement"]},description:{type:"string"},externalUrl:{type:"string"}}}}},
  {type:"function",function:{name:"save_job_preferences",description:"Only when the user explicitly asks you to save or change their job search preferences, save their requested filters. This does not authorize job applications.",parameters:{type:"object",required:["jobTitles","locations"],additionalProperties:false,properties:{jobTitles:{type:"array",items:{type:"string"}},keywords:{type:"array",items:{type:"string"}},locations:{type:"array",items:{type:"string"}},workModes:{type:"array",items:{type:"string",enum:["remote","hybrid","on_site"]}},employmentTypes:{type:"array",items:{type:"string"}},excludedEmployers:{type:"array",items:{type:"string"}},approvedSources:{type:"array",items:{type:"string"}},approvedProfileVersion:{type:"string"},minimumSalary:{type:"number"},salaryCurrency:{type:"string"}}}}},
  {type:"function",function:{name:"record_manual_application",description:"Only when the user explicitly says they have already applied and asks you to record or track it, create a manual application record. This does not submit an application.",parameters:{type:"object",required:["jobTitle"],additionalProperties:false,properties:{jobTitle:{type:"string"},employerName:{type:"string"},jobLocation:{type:"string"},jobUrl:{type:"string"}}}}}
];

async function runTool(pool:Pool,userId:string,name:string):Promise<unknown>{
  return withUserTransaction(pool,userId,async client=>{
    if(name==="get_resume_profile"){
      const r=await client.query("SELECT profile_name,profile_data,version,updated_at FROM applicant_resume_profiles WHERE applicant_user_id=$1",[userId]);
      return r.rows[0]??{message:"No saved CV yet. Ask the user to create one in the CV & Resume Builder."};
    }
    if(name==="get_portfolio"){
      const p=await client.query("SELECT id,title,slug,introduction,visibility,status FROM applicant_portfolios WHERE applicant_user_id=$1",[userId]);
      if(!p.rowCount)return {message:"No portfolio has been created yet."};
      const items=await client.query("SELECT title,item_type,description,external_url,display_order FROM applicant_portfolio_items WHERE portfolio_id=$1 AND applicant_user_id=$2 ORDER BY display_order,created_at",[p.rows[0].id,userId]);
      return {...p.rows[0],items:items.rows};
    }
    if(name==="list_applications"){
      const r=await client.query("SELECT job_title,employer_name,job_location,job_url,status,submission_mode,submitted_at,created_at,updated_at FROM job_application_records WHERE applicant_user_id=$1 ORDER BY updated_at DESC LIMIT 30",[userId]);
      return {applications:r.rows};
    }
    if(name==="search_matching_jobs"){
      const p=await client.query("SELECT scope FROM applicant_job_preferences WHERE applicant_user_id=$1",[userId]);
      if(!p.rowCount)return {message:"No job search preferences are saved yet. Ask the user to set job preferences in the Jobs & Applications workspace."};
      const scope=p.rows[0].scope as JobMatchScope;
      const r=await client.query("SELECT v.id,v.source_key,v.title,v.employer_name,v.location,v.work_mode,v.employment_type,v.description,v.keywords,v.salary_min,v.salary_currency,v.job_url,v.source_verified_at FROM job_vacancies v JOIN job_source_registry s ON s.source_key=v.source_key WHERE v.status='open' AND s.status='approved' AND s.terms_reviewed_at IS NOT NULL AND v.source_verified_at>=now()-interval '30 days' AND (v.expires_at IS NULL OR v.expires_at>now()) AND v.source_key=ANY($1::text[]) ORDER BY v.updated_at DESC LIMIT 200",[scope.approvedSources]);
      return {matches:rankVacancies(scope,r.rows as VacancyCandidate[]).slice(0,15).map(m=>({title:m.vacancy.title,employer:m.vacancy.employer_name,location:m.vacancy.location,workMode:m.vacancy.work_mode,employmentType:m.vacancy.employment_type,matchScore:m.score,reasons:m.reasons,url:m.vacancy.job_url}))};
    }
    return {error:"Tool is not available."};
  });
}

export async function registerAssistantRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
  app.get("/assistant/conversations",async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const conversations=await withUserTransaction(pool,user.id,async client=>{
      const r=await client.query("SELECT id,title,created_at,updated_at FROM assistant_conversations WHERE applicant_user_id=$1 ORDER BY updated_at DESC LIMIT 30",[user.id]);return r.rows;
    });
    return reply.send({conversations});
  });

  app.post<{Body:{message:string;conversationId?:string}}>("/assistant/chat",{
    config:{rateLimit:{max:15,timeWindow:"1 minute"}},
    schema:{body:{type:"object",additionalProperties:false,required:["message"],properties:{message:{type:"string",minLength:1,maxLength:6000},conversationId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const base=(process.env.AI_API_BASE_URL??"").replace(/\/+$/,"");
    const key=process.env.AI_API_KEY;
    const model=process.env.AI_MODEL;
    if(!base||!key||!model)return reply.code(503).send({error:"Smart AI provider is not configured yet. Set AI_API_BASE_URL, AI_API_KEY and AI_MODEL in the server environment."});
    let parsedBase:URL;
    try{parsedBase=new URL(base);}catch{return reply.code(503).send({error:"Smart AI provider URL is invalid."});}
    if(parsedBase.protocol!=="https:" && !(process.env.NODE_ENV!=="production" && ["localhost","127.0.0.1"].includes(parsedBase.hostname)))return reply.code(503).send({error:"Smart AI provider must use HTTPS."});

    let conversationId=request.body.conversationId;
    try{
      conversationId=await withUserTransaction(pool,user.id,async client=>{
        if(conversationId){
          const existing=await client.query("SELECT id FROM assistant_conversations WHERE id=$1 AND applicant_user_id=$2",[conversationId,user.id]);
          if(!existing.rowCount)throw new Error("Conversation not found for this account.");
        }else{
          const title=request.body.message.trim().replace(/\s+/g," ").slice(0,80)||"New conversation";
          const created=await client.query("INSERT INTO assistant_conversations(applicant_user_id,title) VALUES($1,$2) RETURNING id",[user.id,title]);
          conversationId=created.rows[0].id;
        }
        await client.query("INSERT INTO assistant_messages(conversation_id,applicant_user_id,role,content) VALUES($1,$2,'user',$3)",[conversationId,user.id,request.body.message.trim()]);
        await client.query("UPDATE assistant_conversations SET updated_at=now() WHERE id=$1 AND applicant_user_id=$2",[conversationId,user.id]);
        return conversationId!;
      });
    }catch(error){return reply.code(404).send({error:error instanceof Error?error.message:"Conversation could not be opened."});}

    const history=await withUserTransaction(pool,user.id,async client=>{
      const r=await client.query("SELECT role,content,tool_name,tool_call_id,tool_calls FROM assistant_messages WHERE conversation_id=$1 AND applicant_user_id=$2 ORDER BY created_at DESC LIMIT 24",[conversationId,user.id]);
      return r.rows.reverse() as Array<{role:"user"|"assistant"|"tool";content:string;tool_name:string|null;tool_call_id:string|null;tool_calls:unknown[]|null}>;
    });
    const messages:ChatMessage[]=[
      {role:"system",content:"You are FutureChange Smart AI, the career workspace coordinator. Help users create and improve CVs, understand job matches, manage portfolios and review application history. Use the available read-only tools when relevant; never invent user data or job listings. Do not claim that a job has been applied to unless the application record confirms submission. The application submission worker is not yet enabled; do not claim you can submit jobs. Do not request passwords, security PINs, OTPs or recovery codes. Do not invent ATS scores or hiring guarantees. Give truthful, practical career guidance."},
      ...history.map(m=>({role:m.role,content:m.content,tool_call_id:m.tool_call_id??undefined,name:m.tool_name??undefined,tool_calls:m.tool_calls??undefined}))
    ];
    let finalText="";
    try{
      for(let round=0;round<4;round++){
        const response=await fetch(base+"/chat/completions",{method:"POST",headers:{"authorization":"Bearer "+key,"content-type":"application/json"},body:JSON.stringify({model,messages,tools,tool_choice:"auto",temperature:0.3}),signal:AbortSignal.timeout(45000)});
        if(!response.ok)throw new Error("AI provider returned HTTP "+response.status);
        const data=await response.json() as ProviderResponse;
        const message=data.choices?.[0]?.message;if(!message)throw new Error("AI provider returned an empty response.");
        if(message.tool_calls?.length){
          messages.push({role:"assistant",content:message.content??"",tool_calls:message.tool_calls});
          await withUserTransaction(pool,user.id,async client=>client.query("INSERT INTO assistant_messages(conversation_id,applicant_user_id,role,content,tool_calls) VALUES($1,$2,'assistant',$3,$4::jsonb)",[conversationId,user.id,message.content??"",JSON.stringify(message.tool_calls)]));
          for(const call of message.tool_calls){
            let result:unknown;
            try{JSON.parse(call.function.arguments||"{}");result=await runTool(pool,user.id,call.function.name);}
            catch(error){result={error:error instanceof Error?error.message:"Tool execution failed."};}
            const toolMessage=JSON.stringify(result);
            messages.push({role:"tool",tool_call_id:call.id,content:toolMessage});
            await withUserTransaction(pool,user.id,async client=>client.query("INSERT INTO assistant_messages(conversation_id,applicant_user_id,role,content,tool_name,tool_call_id) VALUES($1,$2,'tool',$3,$4,$5)",[conversationId,user.id,toolMessage,call.function.name,call.id]));
          }
          continue;
        }
        finalText=(message.content??"").slice(0,12000);
        break;
      }
      if(!finalText)finalText="I gathered the available workspace information. Please ask me to summarize a specific result.";
      await withUserTransaction(pool,user.id,async client=>{
        await client.query("INSERT INTO assistant_messages(conversation_id,applicant_user_id,role,content) VALUES($1,$2,'assistant',$3)",[conversationId,user.id,finalText]);
        await client.query("UPDATE assistant_conversations SET updated_at=now() WHERE id=$1 AND applicant_user_id=$2",[conversationId,user.id]);
      });
      return reply.send({conversationId,reply:finalText});
    }catch(error){
      const message=error instanceof Error?error.message:"Smart AI request failed.";
      return reply.code(502).send({error:"Smart AI could not complete the request.",detail:message.slice(0,200)});
    }
  });

  app.get<{Params:{conversationId:string}}>("/assistant/conversations/:conversationId/messages",{
    schema:{params:{type:"object",required:["conversationId"],properties:{conversationId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const messages=await withUserTransaction(pool,user.id,async client=>{
      const r=await client.query("SELECT id,role,content,created_at FROM assistant_messages WHERE conversation_id=$1 AND applicant_user_id=$2 AND role IN ('user','assistant') ORDER BY created_at ASC LIMIT 100",[request.params.conversationId,user.id]);return r.rows;
    });
    return reply.send({messages});
  });
}

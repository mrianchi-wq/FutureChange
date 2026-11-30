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
  { type: "function", function: { name: "get_resume_profile", description: "Read the signed-in user's own saved CV/resume.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "get_portfolio", description: "Read the signed-in user's own portfolio, including private entries.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "list_applications", description: "Read the signed-in user's recent job application history and current statuses.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "search_matching_jobs", description: "Search approved job feeds using the signed-in user's saved job preferences.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  {
    type: "function",
    function: {
      name: "save_resume_draft",
      description: "Only when the user explicitly asks you to create, edit, improve or save their CV/resume, save a truthful draft to their private CV profile. Never invent work history, qualifications or skills.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          fullName: { type: "string" }, email: { type: "string" }, phone: { type: "string" },
          location: { type: "string" }, headline: { type: "string" }, summary: { type: "string" },
          skills: { type: "array", items: { type: "string" } },
          experience: { type: "array", items: { type: "object", additionalProperties: false, properties: {
            role: { type: "string" }, employer: { type: "string" }, location: { type: "string" },
            startDate: { type: "string" }, endDate: { type: "string" }, details: { type: "string" }
          } } },
          education: { type: "array", items: { type: "object", additionalProperties: false, properties: {
            qualification: { type: "string" }, institution: { type: "string" }, year: { type: "string" }, details: { type: "string" }
          } } },
          certifications: { type: "array", items: { type: "object", additionalProperties: false, properties: {
            name: { type: "string" }, issuer: { type: "string" }, year: { type: "string" }
          } } }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "add_portfolio_entry",
      description: "Only when the user explicitly asks you to add or save an item in their portfolio, add it as a private portfolio entry. Do not publish the portfolio.",
      parameters: {
        type: "object", required: ["title", "itemType"], additionalProperties: false,
        properties: {
          title: { type: "string" },
          itemType: { type: "string", enum: ["project", "experience", "certificate", "education", "link", "achievement"] },
          description: { type: "string" }, externalUrl: { type: "string" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "save_job_preferences",
      description: "Only when the user explicitly asks you to save or change their job search preferences, save their requested filters. This does not authorize job applications.",
      parameters: {
        type: "object", required: ["jobTitles", "locations"], additionalProperties: false,
        properties: {
          jobTitles: { type: "array", items: { type: "string" } },
          keywords: { type: "array", items: { type: "string" } },
          locations: { type: "array", items: { type: "string" } },
          workModes: { type: "array", items: { type: "string", enum: ["remote", "hybrid", "on_site"] } },
          employmentTypes: { type: "array", items: { type: "string" } },
          excludedEmployers: { type: "array", items: { type: "string" } },
          approvedSources: { type: "array", items: { type: "string" } },
          approvedProfileVersion: { type: "string" }, minimumSalary: { type: "number" }, salaryCurrency: { type: "string" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "record_manual_application",
      description: "Only when the user explicitly says they have already applied and asks you to record or track it, create a manual application record. This does not submit an application.",
      parameters: {
        type: "object", required: ["jobTitle"], additionalProperties: false,
        properties: { jobTitle: { type: "string" }, employerName: { type: "string" }, jobLocation: { type: "string" }, jobUrl: { type: "string" } }
      }
    }
  }
];

export function explicitlyRequestedWriteTool(name:string,message:string):boolean {
  const text=message.toLocaleLowerCase();
  if(name==="save_resume_draft") return /\b(save|create|draft|rewrite|edit|update|improve)\b/.test(text) && /\b(cv|resume)\b/.test(text);
  if(name==="add_portfolio_entry") return /\b(add|create|save|include)\b/.test(text) && /\bportfolio\b/.test(text);
  if(name==="save_job_preferences") return /\b(save|set|update|change)\b/.test(text) && /\b(job preferences|job search|job filters)\b/.test(text);
  if(name==="record_manual_application") return /\b(record|log|track|add)\b/.test(text) && /\b(applied|application)\b/.test(text);
  return false;
}

async function runTool(pool:Pool,userId:string,name:string,args:Record<string,unknown>={},allowWrite=false):Promise<unknown>{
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
    if(["save_resume_draft","add_portfolio_entry","save_job_preferences","record_manual_application"].includes(name) && !allowWrite){
      return {error:"I can only make that change when you explicitly ask me to save or record it. Nothing was changed."};
    }
    if(name==="save_resume_draft"){
      const current=await client.query("SELECT profile_data FROM applicant_resume_profiles WHERE applicant_user_id=$1",[userId]);
      const merged={...(current.rows[0]?.profile_data??{}),...args};
      const profileData=normalizeResume(merged);
      if(!profileData.fullName)return {error:"I need your full name before I can save a CV draft. I will not invent personal details."};
      const result=await client.query(
        "INSERT INTO applicant_resume_profiles(applicant_user_id,profile_name,profile_data) VALUES($1,'My Resume',$2::jsonb) ON CONFLICT(applicant_user_id) DO UPDATE SET profile_data=EXCLUDED.profile_data,version=applicant_resume_profiles.version+1,updated_at=now() RETURNING id,profile_name,profile_data,version,updated_at",
        [userId,JSON.stringify(profileData)]
      );
      const saved=result.rows[0];
      await client.query("INSERT INTO applicant_resume_profile_versions(profile_id,applicant_user_id,version,profile_name,profile_data) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(profile_id,version) DO NOTHING",[saved.id,userId,saved.version,saved.profile_name,JSON.stringify(saved.profile_data)]);
      return {saved:true,version:saved.version,profile:saved.profile_data,message:"Saved a private CV draft. Review it in the CV & Resume Builder before exporting or sharing."};
    }
    if(name==="add_portfolio_entry"){
      const title=typeof args.title==="string"?args.title.trim().slice(0,180):"";
      const itemType=typeof args.itemType==="string"?args.itemType:"";
      const allowed=["project","experience","certificate","education","link","achievement"];
      const description=typeof args.description==="string"?args.description.trim().slice(0,4000):"";
      const externalUrl=typeof args.externalUrl==="string"?args.externalUrl.trim():"";
      if(!title||!allowed.includes(itemType))return {error:"A valid portfolio title and entry type are required."};
      if(externalUrl&&!/^https?:\/\/[^\s]+$/i.test(externalUrl))return {error:"Portfolio links must use HTTP or HTTPS."};
      const privateSlug="private-"+userId.replace(/-/g,"");
      let p=await client.query("SELECT id,visibility,status FROM applicant_portfolios WHERE applicant_user_id=$1",[userId]);
      if(p.rowCount&&p.rows[0].visibility==="public"&&p.rows[0].status==="published")return {error:"Your portfolio is currently public. I will not add a new item to a public page without an explicit change to its visibility. Switch it to private first, then ask me to add the entry."};
      if(!p.rowCount){
        await client.query("INSERT INTO applicant_portfolios(applicant_user_id,title,slug,visibility,status) VALUES($1,'My Portfolio',$2,'private','draft') ON CONFLICT(applicant_user_id) DO NOTHING",[userId,privateSlug]);
        p=await client.query("SELECT id,visibility,status FROM applicant_portfolios WHERE applicant_user_id=$1",[userId]);
      }
      const item=await client.query("INSERT INTO applicant_portfolio_items(portfolio_id,applicant_user_id,title,item_type,description,external_url,display_order) VALUES($1,$2,$3,$4,$5,$6,COALESCE((SELECT max(display_order)+1 FROM applicant_portfolio_items WHERE portfolio_id=$1),0)) RETURNING id,title,item_type,description,external_url",[p.rows[0].id,userId,title,itemType,description,externalUrl||null]);
      return {saved:true,item:item.rows[0],visibility:"private",message:"Added this entry to your private portfolio. It has not been published."};
    }
    if(name==="save_job_preferences"){
      const list=(value:unknown)=>Array.isArray(value)?value.filter((item):item is string=>typeof item==="string").map(item=>item.trim()).filter(Boolean).slice(0,50):[];
      const jobTitles=list(args.jobTitles),locations=list(args.locations);
      const workModes=list(args.workModes).filter(mode=>["remote","hybrid","on_site"].includes(mode));
      if(!jobTitles.length||!locations.length||!workModes.length)return {error:"At least one job title, location and work mode are required."};
      const approvedSources=list(args.approvedSources);
      if(approvedSources.length){
        const approved=await client.query("SELECT source_key FROM job_source_registry WHERE status='approved' AND terms_reviewed_at IS NOT NULL AND source_key=ANY($1::text[])",[approvedSources]);
        const keys=new Set(approved.rows.map(row=>row.source_key));
        if(approvedSources.some(key=>!keys.has(key)))return {error:"One or more selected job sources are not approved."};
      }
      const resume=await client.query("SELECT version FROM applicant_resume_profiles WHERE applicant_user_id=$1",[userId]);
      const scope={
        jobTitles,keywords:list(args.keywords),locations,workModes,
        employmentTypes:list(args.employmentTypes),excludedEmployers:list(args.excludedEmployers),
        approvedSources,approvedProfileVersion:typeof args.approvedProfileVersion==="string"?args.approvedProfileVersion.slice(0,80):"profile-v"+(resume.rows[0]?.version??1),
        ...(typeof args.minimumSalary==="number"&&args.minimumSalary>=0?{minimumSalary:args.minimumSalary}:{}),
        ...(typeof args.salaryCurrency==="string"&&/^[A-Z]{3}$/.test(args.salaryCurrency)?{salaryCurrency:args.salaryCurrency}:{})
      };
      if(scope.minimumSalary!==undefined&&!scope.salaryCurrency)return {error:"A three-letter salary currency is required when a minimum salary is set."};
      await client.query("INSERT INTO applicant_job_preferences(applicant_user_id,scope) VALUES($1,$2::jsonb) ON CONFLICT(applicant_user_id) DO UPDATE SET scope=EXCLUDED.scope,updated_at=now()",[userId,JSON.stringify(scope)]);
      return {saved:true,preferences:scope,message:"Saved your job search preferences. This does not authorize or submit job applications."};
    }
    if(name==="record_manual_application"){
      const jobTitle=typeof args.jobTitle==="string"?args.jobTitle.trim().slice(0,240):"";
      const employer=typeof args.employerName==="string"?args.employerName.trim().slice(0,200):"";
      const location=typeof args.jobLocation==="string"?args.jobLocation.trim().slice(0,240):"";
      const url=typeof args.jobUrl==="string"?args.jobUrl.trim():"";
      if(!jobTitle)return {error:"A job title is required to record an application."};
      if(url&&!/^https?:\/\/[^\s]+$/i.test(url))return {error:"The job URL must use HTTP or HTTPS."};
      const inserted=await client.query("INSERT INTO job_application_records(applicant_user_id,source_key,job_title,employer_name,job_location,job_url,status,submission_mode,idempotency_key,submitted_at,status_source) VALUES($1,'manual',$2,$3,$4,$5,'submitted','manual',$6,now(),'applicant_reported') RETURNING id,job_title,employer_name,status,submitted_at",[userId,jobTitle,employer||null,location||null,url||null,"manual:"+randomUUID()]);
      const row=inserted.rows[0];
      await client.query("INSERT INTO job_application_events(application_id,applicant_user_id,event_type,to_status,source_key,details) VALUES($1,$2,'manual_application_recorded','submitted','manual',$3::jsonb)",[row.id,userId,JSON.stringify({reportedBy:"applicant"})]);
      await createApplicantNotification(client,userId,"application","Application added to your tracker",jobTitle+" was recorded as submitted based on your report.",{applicationId:row.id,status:"submitted"});
      return {recorded:true,application:row,submissionMode:"manual",message:"Recorded your report only. FutureChange did not submit the application."};
    }
    return {error:"Tool is not available."};
  });
}

export function resolveAssistantProviderConfig(env:NodeJS.ProcessEnv=process.env){
  const geminiKey=(env.GEMINI_API_KEY??"").trim();
  const configuredBase=(env.AI_API_BASE_URL??"").trim();
  return {
    base:(configuredBase||(geminiKey?"https://generativelanguage.googleapis.com/v1beta/openai":"")).replace(/\/+$/,""),
    key:(env.AI_API_KEY??"").trim()||geminiKey,
    model:(env.AI_MODEL??"").trim()||(env.GEMINI_MODEL??"").trim()
  };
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
    const {base,key,model}=resolveAssistantProviderConfig();
    if(!base||!key||!model)return reply.code(503).send({error:"Smart AI provider is not configured yet. Set AI_API_BASE_URL (or use GEMINI_API_KEY), AI_API_KEY/GEMINI_API_KEY and AI_MODEL/GEMINI_MODEL in the server environment."});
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
      {role:"system",content:"You are FutureChange Smart AI, the career workspace coordinator. Help users create and improve CVs, understand job matches, manage portfolios and review application history. Use read tools when relevant. Use write tools only when the current user message explicitly asks you to save, add, update or record that specific item. Resume drafts stay private; portfolio entries stay private and are never published by a tool; job preferences never grant application permission; manual application records may only be created when the user says they have already applied and asks you to record it. Never invent user data or job listings. Do not claim that a job has been submitted unless a submission record confirms it. The automatic submission worker is not enabled; do not claim you can submit jobs. Do not request passwords, security PINs, OTPs or recovery codes. Do not invent ATS scores or hiring guarantees. Give truthful, practical career guidance."},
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
            try{
              const parsed=JSON.parse(call.function.arguments||"{}");
              if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("Tool arguments must be an object.");
              result=await runTool(pool,user.id,call.function.name,parsed as Record<string,unknown>,explicitlyRequestedWriteTool(call.function.name,request.body.message));
            }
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

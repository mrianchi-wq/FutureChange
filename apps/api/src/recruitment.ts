import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

type WorkspaceAccess={id:string;organization_id:string;role:"owner"|"admin"|"member"|"viewer"};
async function access(client:any,workspaceId:string,userId:string):Promise<WorkspaceAccess|null>{
  const result=await client.query(
    "SELECT w.id,w.organization_id,m.role FROM workspaces w JOIN workspace_memberships m ON m.workspace_id=w.id WHERE w.id=$1 AND m.user_id=$2 AND m.status='active' AND w.workspace_type IN ('agency','business','enterprise') LIMIT 1",
    [workspaceId,userId]
  );
  return result.rows[0]??null;
}
function clean(value:unknown,max:number){return typeof value==="string"?value.trim().slice(0,max):"";}

export async function registerRecruitmentRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
  app.get<{Params:{workspaceId:string}}>("/recruitment/workspaces/:workspaceId/jobs",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const jobs=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member)return null;
      const result=await client.query("SELECT id,title,department,location,work_mode,employment_type,description,salary_min,salary_max,salary_currency,status,created_at,updated_at FROM organization_job_requisitions WHERE workspace_id=$1 ORDER BY updated_at DESC",[member.id]);
      return result.rows;
    });
    if(!jobs)return reply.code(404).send({error:"Recruitment workspace not found."});
    return reply.send({jobs});
  });

  app.post<{Params:{workspaceId:string};Body:{title:string;department?:string;location?:string;workMode:"remote"|"hybrid"|"on_site";employmentType:string;description:string;salaryMin?:number;salaryMax?:number;salaryCurrency?:string}}>("/recruitment/workspaces/:workspaceId/jobs",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["title","workMode","employmentType","description"],properties:{title:{type:"string",minLength:2,maxLength:240},department:{type:"string",maxLength:120},location:{type:"string",maxLength:240},workMode:{type:"string",enum:["remote","hybrid","on_site"]},employmentType:{type:"string",minLength:1,maxLength:80},description:{type:"string",minLength:20,maxLength:12000},salaryMin:{type:"number",minimum:0},salaryMax:{type:"number",minimum:0},salaryCurrency:{type:"string",pattern:"^[A-Z]{3}$"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const job=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin"].includes(member.role))return null;
      const result=await client.query("INSERT INTO organization_job_requisitions(workspace_id,organization_id,created_by_user_id,title,department,location,work_mode,employment_type,description,salary_min,salary_max,salary_currency,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'draft') RETURNING id,title,status,created_at",[member.id,member.organization_id,user.id,clean(request.body.title,240),clean(request.body.department,120)||null,clean(request.body.location,240)||null,request.body.workMode,clean(request.body.employmentType,80),clean(request.body.description,12000),request.body.salaryMin??null,request.body.salaryMax??null,request.body.salaryCurrency??null]);
      return result.rows[0];
    });
    if(!job)return reply.code(403).send({error:"Only workspace owners and admins can create job requisitions."});
    return reply.code(201).send({job});
  });

  app.patch<{Params:{workspaceId:string;jobId:string};Body:{status:"draft"|"open"|"paused"|"closed"}}>("/recruitment/workspaces/:workspaceId/jobs/:jobId",{
    schema:{params:{type:"object",required:["workspaceId","jobId"],properties:{workspaceId:{type:"string",format:"uuid"},jobId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["status"],properties:{status:{type:"string",enum:["draft","open","paused","closed"]}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const updated=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin"].includes(member.role))return null;
      const result=await client.query("UPDATE organization_job_requisitions SET status=$3,updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING id,status,updated_at",[request.params.jobId,member.id,request.body.status]);return result.rows[0]??null;
    });
    if(!updated)return reply.code(404).send({error:"Job requisition not found or insufficient permission."});
    return reply.send({job:updated});
  });

  app.get<{Params:{workspaceId:string}}>("/recruitment/workspaces/:workspaceId/candidates",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const candidates=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member)return null;
      const result=await client.query("SELECT id,full_name,email,phone,location,source,created_at,updated_at FROM agency_candidates WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 500",[member.id]);return result.rows;
    });
    if(!candidates)return reply.code(404).send({error:"Recruitment workspace not found."});
    return reply.send({candidates});
  });

  app.post<{Params:{workspaceId:string};Body:{fullName:string;email?:string;phone?:string;location?:string;source?:string}}>("/recruitment/workspaces/:workspaceId/candidates",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["fullName"],properties:{fullName:{type:"string",minLength:1,maxLength:160},email:{type:"string",maxLength:254},phone:{type:"string",maxLength:40},location:{type:"string",maxLength:240},source:{type:"string",maxLength:80}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    if(request.body.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.body.email))return reply.code(400).send({error:"Enter a valid candidate email address."});
    const candidate=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin","member"].includes(member.role))return null;
      const result=await client.query("INSERT INTO agency_candidates(workspace_id,organization_id,created_by_user_id,full_name,email,phone,location,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,full_name,email,phone,location,source,created_at",[member.id,member.organization_id,user.id,clean(request.body.fullName,160),clean(request.body.email,254).toLowerCase()||null,clean(request.body.phone,40)||null,clean(request.body.location,240)||null,clean(request.body.source??"agency_added",80)]);
      return result.rows[0];
    });
    if(!candidate)return reply.code(403).send({error:"You do not have permission to add candidates to this workspace."});
    return reply.code(201).send({candidate});
  });

  app.get<{Params:{workspaceId:string}}>("/recruitment/workspaces/:workspaceId/applications",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const applications=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member)return null;
      const result=await client.query("SELECT a.id,a.status,a.assigned_to_user_id,a.created_at,a.updated_at,c.id AS candidate_id,c.full_name AS candidate_name,c.email AS candidate_email,j.id AS requisition_id,j.title AS job_title FROM agency_candidate_applications a JOIN agency_candidates c ON c.id=a.candidate_id AND c.workspace_id=a.workspace_id JOIN organization_job_requisitions j ON j.id=a.requisition_id AND j.workspace_id=a.workspace_id WHERE a.workspace_id=$1 ORDER BY a.updated_at DESC LIMIT 500",[member.id]);
      return result.rows;
    });
    if(!applications)return reply.code(404).send({error:"Recruitment workspace not found."});
    return reply.send({applications});
  });

  app.post<{Params:{workspaceId:string};Body:{requisitionId:string;candidateId:string;assignedToUserId?:string}}>("/recruitment/workspaces/:workspaceId/applications",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["requisitionId","candidateId"],properties:{requisitionId:{type:"string",format:"uuid"},candidateId:{type:"string",format:"uuid"},assignedToUserId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    try{
      const application=await withUserTransaction(pool,user.id,async client=>{
        const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin","member"].includes(member.role))return null;
        const result=await client.query("INSERT INTO agency_candidate_applications(workspace_id,requisition_id,candidate_id,assigned_to_user_id,created_by_user_id) VALUES($1,$2,$3,$4,$5) RETURNING id,requisition_id,candidate_id,status,assigned_to_user_id,created_at",[member.id,request.body.requisitionId,request.body.candidateId,request.body.assignedToUserId??null,user.id]);
        return result.rows[0];
      });
      if(!application)return reply.code(403).send({error:"You do not have permission to manage this recruitment workspace."});
      return reply.code(201).send({application});
    }catch(error){if((error as {code?:string}).code==="23503")return reply.code(404).send({error:"Job requisition or candidate was not found in this workspace."});if((error as {code?:string}).code==="23505")return reply.code(409).send({error:"This candidate is already in the pipeline for this job."});throw error;}
  });

  app.patch<{Params:{workspaceId:string;applicationId:string};Body:{status:"new"|"screening"|"shortlisted"|"interview"|"offer"|"hired"|"rejected"|"withdrawn"}}>("/recruitment/workspaces/:workspaceId/applications/:applicationId",{
    schema:{params:{type:"object",required:["workspaceId","applicationId"],properties:{workspaceId:{type:"string",format:"uuid"},applicationId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["status"],properties:{status:{type:"string",enum:["new","screening","shortlisted","interview","offer","hired","rejected","withdrawn"]}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const result=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin","member"].includes(member.role))return null;
      const updated=await client.query("UPDATE agency_candidate_applications SET status=$3,updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING id,status,updated_at",[request.params.applicationId,member.id,request.body.status]);return updated.rows[0]??null;
    });
    if(!result)return reply.code(404).send({error:"Application not found or insufficient workspace permission."});
    return reply.send({application:result});
  });

  app.get<{Params:{workspaceId:string;applicationId:string}}>("/recruitment/workspaces/:workspaceId/applications/:applicationId/notes",{
    schema:{params:{type:"object",required:["workspaceId","applicationId"],properties:{workspaceId:{type:"string",format:"uuid"},applicationId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const notes=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member)return null;
      const result=await client.query("SELECT n.id,n.note,n.created_at,u.display_name AS author_name FROM agency_application_notes n JOIN agency_candidate_applications a ON a.id=n.application_id AND a.workspace_id=n.workspace_id JOIN app_users u ON u.id=n.author_user_id WHERE n.workspace_id=$1 AND n.application_id=$2 ORDER BY n.created_at DESC",[member.id,request.params.applicationId]);
      return result.rows;
    });
    if(!notes)return reply.code(404).send({error:"Workspace not found or access denied."});
    return reply.send({notes});
  });

  app.post<{Params:{workspaceId:string;applicationId:string};Body:{note:string}}>("/recruitment/workspaces/:workspaceId/applications/:applicationId/notes",{
    schema:{params:{type:"object",required:["workspaceId","applicationId"],properties:{workspaceId:{type:"string",format:"uuid"},applicationId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["note"],properties:{note:{type:"string",minLength:1,maxLength:4000}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const note=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin","member"].includes(member.role))return null;
      const result=await client.query("INSERT INTO agency_application_notes(workspace_id,application_id,author_user_id,note) SELECT $1,$2,$3,$4 WHERE EXISTS(SELECT 1 FROM agency_candidate_applications WHERE id=$2 AND workspace_id=$1) RETURNING id,note,created_at",[member.id,request.params.applicationId,user.id,clean(request.body.note,4000)]);
      return result.rows[0]??null;
    });
    if(!note)return reply.code(404).send({error:"Application not found or insufficient workspace permission."});
    return reply.code(201).send({note});
  });


  app.post<{Params:{workspaceId:string;candidateId:string};Body:{applicantUserId:string}}>("/recruitment/workspaces/:workspaceId/candidates/:candidateId/link-applicant",{
    schema:{params:{type:"object",required:["workspaceId","candidateId"],properties:{workspaceId:{type:"string",format:"uuid"},candidateId:{type:"string",format:"uuid"}}},body:{type:"object",additionalProperties:false,required:["applicantUserId"],properties:{applicantUserId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const link=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member||!["owner","admin","member"].includes(member.role))return {error:"permission"};
      const grant=await client.query(
        "SELECT g.id FROM data_access_grants g JOIN applicant_resume_profiles p ON p.id=g.resource_id AND p.applicant_user_id=g.individual_user_id WHERE g.individual_user_id=$1 AND g.organization_id=$2 AND g.resource_type='resume_profile' AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at>now())",
        [request.body.applicantUserId,member.organization_id]
      );
      if(!grant.rowCount)return {error:"consent"};
      const candidate=await client.query("SELECT id FROM agency_candidates WHERE id=$1 AND workspace_id=$2",[request.params.candidateId,member.id]);
      if(!candidate.rowCount)return {error:"candidate"};
      const result=await client.query("INSERT INTO agency_candidate_applicant_links(workspace_id,candidate_id,applicant_user_id,data_access_grant_id,linked_by_user_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(candidate_id,applicant_user_id) DO UPDATE SET data_access_grant_id=EXCLUDED.data_access_grant_id,linked_by_user_id=EXCLUDED.linked_by_user_id RETURNING id,created_at",[member.id,request.params.candidateId,request.body.applicantUserId,grant.rows[0].id,user.id]);
      return {link:result.rows[0]};
    });
    if("error" in link)return reply.code(link.error==="permission"?403:404).send({error:link.error==="consent"?"No active resume-sharing consent exists for this organization.":link.error==="candidate"?"Candidate not found in this workspace.":"Workspace permission denied."});
    return reply.send(link);
  });

  app.get<{Params:{workspaceId:string;candidateId:string}}>("/recruitment/workspaces/:workspaceId/candidates/:candidateId/shared-resume",{
    schema:{params:{type:"object",required:["workspaceId","candidateId"],properties:{workspaceId:{type:"string",format:"uuid"},candidateId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const resume=await withUserTransaction(pool,user.id,async client=>{
      const member=await access(client,request.params.workspaceId,user.id);if(!member)return null;
      const result=await client.query(
        "SELECT p.profile_data,p.version,p.updated_at FROM agency_candidate_applicant_links l JOIN agency_candidates c ON c.id=l.candidate_id AND c.workspace_id=l.workspace_id JOIN applicant_resume_profiles p ON p.applicant_user_id=l.applicant_user_id JOIN data_access_grants g ON g.id=l.data_access_grant_id AND g.individual_user_id=p.applicant_user_id AND g.organization_id=$1 AND g.resource_type='resume_profile' AND g.resource_id=p.id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at>now()) WHERE l.workspace_id=$2 AND l.candidate_id=$3",
        [member.organization_id,member.id,request.params.candidateId]
      );
      return result.rows[0]??null;
    });
    if(!resume)return reply.code(404).send({error:"No active applicant consent grant permits access to this resume."});
    return reply.send({resume});
  });
}

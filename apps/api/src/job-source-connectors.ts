import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession, consumeOwnerActionGrant } from "./auth.js";

type Provider = "greenhouse" | "lever";
type FeedJob = { id?: string | number; title?: string; text?: string; location?: { name?: string } | string; categories?: { location?: string; commitment?: string; workplaceType?: string }; absolute_url?: string; hostedUrl?: string; content?: string; descriptionPlain?: string; updated_at?: string; createdAt?: number };

function plain(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&").replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/\s+/g," ").trim().slice(0,max) : "";
}
function mode(job: FeedJob): "remote" | "hybrid" | "on_site" {
  const hint = [job.categories?.workplaceType, job.categories?.location, typeof job.location === "string" ? job.location : job.location?.name, job.title].join(" ").toLowerCase();
  if (hint.includes("remote")) return "remote";
  if (hint.includes("hybrid")) return "hybrid";
  return "on_site";
}
function mapJob(job: FeedJob, provider: Provider, employer: string) {
  const title = plain(job.title ?? job.text, 240);
  const externalId = String(job.id ?? "").slice(0,160);
  const url = plain(job.absolute_url ?? job.hostedUrl, 2048);
  if (!title || !externalId || !/^https?:\/\//i.test(url)) return null;
  const loc = typeof job.location === "string" ? job.location : job.location?.name ?? job.categories?.location ?? null;
  const description = plain(job.content ?? job.descriptionPlain, 12000);
  const commitment = plain(job.categories?.commitment,80) || "unspecified";
  return { externalId, title, employer, location: plain(loc,240) || null, workMode: mode(job), employmentType: commitment, description, url, publishedAt: job.updated_at ? new Date(job.updated_at) : job.createdAt ? new Date(job.createdAt) : null };
}

export async function registerJobSourceRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  async function owner(request: any, reply: any, requireGrant = false) {
    const user = await loadSession(pool, request);
    if (!user || user.role !== "master_owner") { reply.code(403).send({error:"Master Owner access required."}); return null; }
    if (requireGrant && !(await consumeOwnerActionGrant(pool, request, reply, "monitoring.manage"))) {
      reply.code(403).send({error:"Verify the Master Owner Security PIN for job-source administration."}); return null;
    }
    return user;
  }

  app.get("/admin/job-sources", async (request, reply) => {
    if (!await owner(request,reply)) return;
    const result = await pool.query("SELECT s.source_key,s.display_name,s.source_type,s.status,s.terms_reviewed_at,s.approved_at,c.provider,c.board_identifier,c.terms_url,c.last_ingested_at,c.last_error FROM job_source_registry s JOIN job_source_connectors c USING(source_key) ORDER BY s.created_at DESC");
    return reply.send({sources:result.rows});
  });

  app.post<{Body:{sourceKey:string;displayName:string;provider:Provider;boardIdentifier:string;termsUrl:string}}>("/admin/job-sources", {
    schema:{body:{type:"object",additionalProperties:false,required:["sourceKey","displayName","provider","boardIdentifier","termsUrl"],properties:{sourceKey:{type:"string",pattern:"^[a-z0-9][a-z0-9._-]{1,79}$"},displayName:{type:"string",minLength:1,maxLength:160},provider:{type:"string",enum:["greenhouse","lever"]},boardIdentifier:{type:"string",pattern:"^[A-Za-z0-9_-]{2,100}$"},termsUrl:{type:"string",pattern:"^https://",maxLength:2048}}}}
  }, async (request,reply) => {
    const user=await owner(request,reply,true); if(!user)return;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO job_source_registry(source_key,display_name,source_type,status) VALUES($1,$2,'employer_feed','pending')",[request.body.sourceKey,plain(request.body.displayName,160)]);
      await client.query("INSERT INTO job_source_connectors(source_key,provider,board_identifier,terms_url) VALUES($1,$2,$3,$4)",[request.body.sourceKey,request.body.provider,request.body.boardIdentifier,request.body.termsUrl]);
      await client.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome) VALUES($1,'job_source.created','job_source',$2,'success')",[user.id,request.body.sourceKey]);
      await client.query("COMMIT");
      return reply.code(201).send({created:true,sourceKey:request.body.sourceKey,status:"pending"});
    } catch(error) {
      try{await client.query("ROLLBACK");}catch{}
      if((error as {code?:string}).code==="23505")return reply.code(409).send({error:"That source key already exists."});
      throw error;
    } finally { client.release(); }
  });

  app.post<{Params:{sourceKey:string};Body:{confirmTermsReviewed:boolean}}>("/admin/job-sources/:sourceKey/approve", {
    schema:{params:{type:"object",required:["sourceKey"],properties:{sourceKey:{type:"string",maxLength:80}}},body:{type:"object",additionalProperties:false,required:["confirmTermsReviewed"],properties:{confirmTermsReviewed:{type:"boolean",const:true}}}}
  }, async (request,reply) => {
    const user=await owner(request,reply,true);if(!user)return;
    const result=await pool.query("UPDATE job_source_registry SET status='approved',terms_reviewed_at=now(),approved_at=now(),updated_at=now() WHERE source_key=$1 AND status IN ('pending','paused') RETURNING source_key",[request.params.sourceKey]);
    if(!result.rowCount)return reply.code(404).send({error:"Pending or paused job source not found."});
    await pool.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome) VALUES($1,'job_source.approved','job_source',$2,'success')",[user.id,request.params.sourceKey]);
    return reply.send({approved:true,sourceKey:request.params.sourceKey});
  });

  app.post<{Params:{sourceKey:string}}>("/admin/job-sources/:sourceKey/ingest", {
    schema:{params:{type:"object",required:["sourceKey"],properties:{sourceKey:{type:"string",maxLength:80}}}},
    config:{rateLimit:{max:5,timeWindow:"1 hour"}}
  }, async (request,reply) => {
    const user=await owner(request,reply,true);if(!user)return;
    const source=await pool.query("SELECT s.source_key,s.display_name,s.status,c.provider,c.board_identifier FROM job_source_registry s JOIN job_source_connectors c USING(source_key) WHERE s.source_key=$1",[request.params.sourceKey]);
    if(!source.rowCount || source.rows[0].status!=="approved")return reply.code(409).send({error:"Only approved sources with reviewed terms can be ingested."});
    const config=source.rows[0] as {source_key:string;display_name:string;status:string;provider:Provider;board_identifier:string};
    const endpoint=config.provider==="greenhouse"
      ? "https://boards-api.greenhouse.io/v1/boards/"+encodeURIComponent(config.board_identifier)+"/jobs?content=true"
      : "https://api.lever.co/v0/postings/"+encodeURIComponent(config.board_identifier)+"?mode=json";
    try {
      const response=await fetch(endpoint,{headers:{"accept":"application/json","user-agent":"FutureChange-JobSourceBot/1.0"},signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw new Error("Provider returned HTTP "+response.status);
      const payload=await response.json() as {jobs?:FeedJob[]}|FeedJob[];
      const jobs=Array.isArray(payload)?payload:(payload.jobs??[]);
      const client=await pool.connect();
      let imported=0;
      try {
        await client.query("BEGIN");
        for(const raw of jobs.slice(0,250)) {
          const job=mapJob(raw,config.provider,config.display_name); if(!job)continue;
          await client.query(
            "INSERT INTO job_vacancies(source_key,external_job_id,title,employer_name,location,work_mode,employment_type,description,keywords,job_url,status,source_verified_at,published_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'{}',$9,'open',now(),$10) ON CONFLICT(source_key,external_job_id) DO UPDATE SET title=EXCLUDED.title,employer_name=EXCLUDED.employer_name,location=EXCLUDED.location,work_mode=EXCLUDED.work_mode,employment_type=EXCLUDED.employment_type,description=EXCLUDED.description,job_url=EXCLUDED.job_url,status='open',source_verified_at=now(),published_at=COALESCE(EXCLUDED.published_at,job_vacancies.published_at),updated_at=now()",
            [config.source_key,job.externalId,job.title,job.employer,job.location,job.workMode,job.employmentType,job.description,job.url,job.publishedAt]
          );
          imported++;
        }
        await client.query("UPDATE job_source_connectors SET last_ingested_at=now(),last_error=NULL,updated_at=now() WHERE source_key=$1",[config.source_key]);
        await client.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome) VALUES($1,'job_source.ingested','job_source',$2,'success')",[user.id,config.source_key]);
        await client.query("COMMIT");
      } catch(error) { try{await client.query("ROLLBACK");}catch{} throw error; }
      finally { client.release(); }
      return reply.send({sourceKey:config.source_key,provider:config.provider,received:jobs.length,imported,ingestedAt:new Date().toISOString()});
    } catch(error) {
      const message=error instanceof Error?error.message:"Feed ingestion failed.";
      await pool.query("UPDATE job_source_connectors SET last_error=$2,updated_at=now() WHERE source_key=$1",[config.source_key,message.slice(0,240)]);
      return reply.code(502).send({error:"Job source ingestion failed.",detail:message.slice(0,240)});
    }
  });
}

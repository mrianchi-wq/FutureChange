import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { Pool } from "pg";
import { registerPortfolioRoutes } from "../src/portfolio.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
function fixture(authenticated = true) {
  const statements: Array<{sql:string;params?:unknown[]}> = [];
  const pool = {
    query: async (sql:string, params?:unknown[]) => {
      statements.push({sql,params});
      if (sql.includes("FROM auth_sessions s")) return authenticated ? {rows:[{id:USER_ID,email:"applicant@example.com",display_name:"Applicant",role:null}],rowCount:1} : {rows:[],rowCount:0};
      if (sql.includes("FROM applicant_portfolios p")) return {rows:[{title:"Public Work",slug:"public-work",introduction:"Hello",published_at:new Date(),item_title:"Project",item_type:"project",description:"Demo",external_url:null,display_order:0}],rowCount:1};
      return {rows:[],rowCount:1};
    },
    connect: async () => ({
      query: async (sql:string,params?:unknown[]) => {
        statements.push({sql,params});
        if (sql.includes("INSERT INTO applicant_portfolios")) return {rows:[{id:"20000000-0000-4000-8000-000000000001",title:params?.[1],slug:params?.[2],visibility:params?.[4],status:params?.[5]}],rowCount:1};
        return {rows:[],rowCount:1};
      },
      release:()=>undefined
    })
  } as unknown as Pool;
  return {pool,statements};
}
async function createApp(pool:Pool){const app=Fastify({logger:false});await registerPortfolioRoutes(app,pool);return app;}

test("portfolio editing requires an authenticated applicant",async()=>{
  const f=fixture(false);const app=await createApp(f.pool);
  try{const r=await app.inject({method:"GET",url:"/portfolio/profile"});assert.equal(r.statusCode,401);}
  finally{await app.close();}
});

test("portfolio is private by default and save binds ownership to session",async()=>{
  const f=fixture();const app=await createApp(f.pool);
  try{
    const r=await app.inject({method:"PUT",url:"/portfolio/profile",headers:{cookie:"fc_session=valid-session"},payload:{title:"My Work Portfolio",slug:"My Work Portfolio"}});
    assert.equal(r.statusCode,200);
    const insert=f.statements.find(x=>x.sql.includes("INSERT INTO applicant_portfolios"));
    assert.equal(insert?.params?.[0],USER_ID);
    assert.equal(insert?.params?.[2],"my-work-portfolio");
    assert.equal(insert?.params?.[4],"private");
    assert.equal(insert?.params?.[5],"draft");
  }finally{await app.close();}
});

test("public portfolio route exposes only published public portfolio records",async()=>{
  const f=fixture();const app=await createApp(f.pool);
  try{
    const r=await app.inject({method:"GET",url:"/portfolio/public/public-work"});
    assert.equal(r.statusCode,200);
    assert.equal(r.json().portfolio.title,"Public Work");
    const query=f.statements.find(x=>x.sql.includes("FROM applicant_portfolios p"));
    assert.match(query!.sql,/p\.visibility='public'/);
    assert.match(query!.sql,/p\.status='published'/);
  }finally{await app.close();}
});

test("portfolio cannot be published while private",async()=>{
  const f=fixture();const app=await createApp(f.pool);
  try{
    const r=await app.inject({method:"PUT",url:"/portfolio/profile",headers:{cookie:"fc_session=valid-session"},payload:{title:"My Work",visibility:"private",status:"published"}});
    assert.equal(r.statusCode,400);
    assert.equal(f.statements.some(x=>x.sql.includes("INSERT INTO applicant_portfolios")),false);
  }finally{await app.close();}
});

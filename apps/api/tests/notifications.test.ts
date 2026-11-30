import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { Pool } from "pg";
import { registerNotificationRoutes } from "../src/notifications.js";

const USER_ID="00000000-0000-4000-8000-000000000001";
function fixture(authenticated=true){
 const statements:Array<{sql:string;params?:unknown[]}>=[];
 const pool={query:async(sql:string,params?:unknown[])=>{statements.push({sql,params});if(sql.includes("FROM auth_sessions s"))return authenticated?{rows:[{id:USER_ID,email:"applicant@example.com",display_name:"Applicant",role:null}],rowCount:1}:{rows:[],rowCount:0};return{rows:[],rowCount:1};},
 connect:async()=>({query:async(sql:string,params?:unknown[])=>{statements.push({sql,params});if(sql.includes("FROM applicant_notifications")&&sql.includes("count(*)"))return{rows:[{unread_count:2}],rowCount:1};if(sql.includes("UPDATE applicant_notifications"))return{rows:[],rowCount:0};return{rows:[],rowCount:1};},release:()=>undefined})} as unknown as Pool;
 return{pool,statements};
}
async function createApp(pool:Pool){const app=Fastify({logger:false});await registerNotificationRoutes(app,pool);return app;}

test("notification inbox requires an authenticated account",async()=>{
 const f=fixture(false);const app=await createApp(f.pool);
 try{const r=await app.inject({method:"GET",url:"/notifications"});assert.equal(r.statusCode,401);}
 finally{await app.close();}
});
test("notification list is scoped to the signed-in applicant",async()=>{
 const f=fixture();const app=await createApp(f.pool);
 try{const r=await app.inject({method:"GET",url:"/notifications?unreadOnly=true",headers:{cookie:"fc_session=valid-session"}});assert.equal(r.statusCode,200);assert.equal(r.json().unreadCount,2);const q=f.statements.find(x=>x.sql.includes("FROM applicant_notifications WHERE applicant_user_id"));assert.deepEqual(q?.params,[USER_ID,true]);}
 finally{await app.close();}
});
test("mark notification read is restricted to its owner",async()=>{
 const f=fixture();const app=await createApp(f.pool);
 try{const r=await app.inject({method:"POST",url:"/notifications/20000000-0000-4000-8000-000000000001/read",headers:{cookie:"fc_session=valid-session"}});assert.equal(r.statusCode,404);const q=f.statements.find(x=>x.sql.includes("UPDATE applicant_notifications"));assert.deepEqual(q?.params,["20000000-0000-4000-8000-000000000001",USER_ID]);}
 finally{await app.close();}
});

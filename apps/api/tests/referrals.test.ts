import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { Pool, PoolClient } from "pg";
import { recordVerifiedSubscriptionPurchase, registerReferralRoutes } from "../src/referrals.js";

const USER_ID="00000000-0000-4000-8000-000000000001";
function fixture(authenticated=true){
 const statements:Array<{sql:string;params?:unknown[]}>=[];
 const pool={query:async(sql:string,params?:unknown[])=>{statements.push({sql,params});if(sql.includes("FROM auth_sessions s"))return authenticated?{rows:[{id:USER_ID,email:"person@example.com",display_name:"Person",role:null}],rowCount:1}:{rows:[],rowCount:0};return{rows:[],rowCount:1};},
 connect:async()=>({query:async(sql:string,params?:unknown[])=>{statements.push({sql,params});if(sql.includes("SELECT EXISTS"))return{rows:[{active_subscriber:false}],rowCount:1};if(sql.includes("SELECT c.applicant_user_id"))return{rows:[],rowCount:0};if(sql.includes("SELECT id FROM verified_subscription_purchases"))return{rows:[],rowCount:0};if(sql.includes("SELECT referrer_user_id FROM referral_attributions"))return{rows:[],rowCount:0};return{rows:[],rowCount:1};},release:()=>undefined})} as unknown as Pool;
 return{pool,statements};
}
async function createApp(pool:Pool){const app=Fastify({logger:false});await registerReferralRoutes(app,pool);return app;}

test("referral workspace requires authentication",async()=>{
 const f=fixture(false);const app=await createApp(f.pool);
 try{const r=await app.inject({method:"GET",url:"/referrals/me"});assert.equal(r.statusCode,401);}
 finally{await app.close();}
});
test("referral code is not issued to a non-subscriber",async()=>{
 const f=fixture();const app=await createApp(f.pool);
 try{const r=await app.inject({method:"GET",url:"/referrals/me",headers:{cookie:"fc_session=valid-session"}});assert.equal(r.statusCode,200);assert.equal(r.json().referralCode,null);assert.equal(r.json().activeSubscriber,false);assert.equal(f.statements.some(x=>x.sql.includes("INSERT INTO referral_codes")),false);}
 finally{await app.close();}
});
test("unknown referral code cannot be attributed",async()=>{
 const f=fixture();const app=await createApp(f.pool);
 try{const r=await app.inject({method:"POST",url:"/referrals/attribute",headers:{cookie:"fc_session=valid-session"},payload:{referralCode:"NOTREAL1"}});assert.equal(r.statusCode,409,JSON.stringify(r.json()));assert.match(r.json().error,/not found/);}
 finally{await app.close();}
});
test("verified purchase reward is idempotent and uses approved direct-referral tier",async()=>{
 const statements:Array<{sql:string;params?:unknown[]}>=[];
 const client={
  query:async(sql:string,params?:unknown[])=>{
   statements.push({sql,params});
   if(sql.includes("INSERT INTO verified_subscription_purchases"))return{rows:[{id:"30000000-0000-4000-8000-000000000001"}],rowCount:1};
   if(sql.includes("SELECT referrer_user_id"))return{rows:[{referrer_user_id:"40000000-0000-4000-8000-000000000001"}],rowCount:1};
   if(sql.includes("SELECT id FROM verified_subscription_accounts"))return{rows:[{id:"sub-1"}],rowCount:1};
   if(sql.includes("INSERT INTO referral_reward_ledger"))return{rows:[{id:"reward-1",reward_amount_paise:10000,status:"pending"}],rowCount:1};
   return{rows:[],rowCount:1};
  }
 } as unknown as PoolClient;
 const result=await recordVerifiedSubscriptionPurchase(client,{provider:"test",providerEventId:"evt-1",applicantUserId:USER_ID,providerSubscriptionId:"sub-1",planCode:"1_month",amountMinor:10000,currency:"INR",paidAt:new Date("2026-11-30T00:00:00Z"),periodStart:new Date("2026-11-30T00:00:00Z"),periodEnd:new Date("2026-12-30T00:00:00Z")});
 assert.equal(result.rewardCreated,true);
 const reward=statements.find(x=>x.sql.includes("INSERT INTO referral_reward_ledger"));
 assert.equal(reward?.params?.[4],10000);
 assert.ok(statements.some(x=>x.sql.includes("current_period_start<=$2")));
});

test("referral ledger audit is restricted to the Master Owner",async()=>{
 const f=fixture();const app=await createApp(f.pool);
 try{
  const r=await app.inject({method:"GET",url:"/owner/referrals/ledger",headers:{cookie:"fc_session=valid-session"}});
  assert.equal(r.statusCode,403);
  assert.equal(f.statements.some(x=>x.sql.includes("FROM referral_reward_ledger")),false);
 }finally{await app.close();}
});

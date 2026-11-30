import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { FastifyInstance } from "fastify";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";
import { createApplicantNotification } from "./notification-service.js";
import { requireOwner } from "./owner-identity.js";

const REWARD_PAISE:Record<string,number>={"1_month":10000,"3_months":20000,"6_months":30000,"12_months":50000};

export type VerifiedPurchaseEvent={
  provider:string;providerEventId:string;applicantUserId:string;providerSubscriptionId:string;
  planCode:"1_month"|"3_months"|"6_months"|"12_months";amountMinor:number;currency:string;
  paidAt:Date;periodStart:Date;periodEnd:Date;
};

/** Call only after the configured payment provider's signature and payment status have been verified. */
export async function recordVerifiedSubscriptionPurchase(client:PoolClient,event:VerifiedPurchaseEvent){
  const inserted=await client.query(
    "INSERT INTO verified_subscription_purchases(provider,provider_event_id,applicant_user_id,provider_subscription_id,plan_code,amount_minor,currency,paid_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(provider,provider_event_id) DO NOTHING RETURNING id",
    [event.provider,event.providerEventId,event.applicantUserId,event.providerSubscriptionId,event.planCode,event.amountMinor,event.currency.toUpperCase(),event.paidAt]
  );
  if(!inserted.rowCount)return {duplicate:true,rewardCreated:false};
  await client.query(
    "INSERT INTO verified_subscription_accounts(applicant_user_id,provider,provider_subscription_id,plan_code,status,current_period_start,current_period_end) VALUES($1,$2,$3,$4,'active',$5,$6) ON CONFLICT(provider,provider_subscription_id) DO UPDATE SET plan_code=EXCLUDED.plan_code,status='active',current_period_start=EXCLUDED.current_period_start,current_period_end=EXCLUDED.current_period_end,updated_at=now()",
    [event.applicantUserId,event.provider,event.providerSubscriptionId,event.planCode,event.periodStart,event.periodEnd]
  );
  const attribution=await client.query("SELECT referrer_user_id FROM referral_attributions WHERE referred_user_id=$1",[event.applicantUserId]);
  if(!attribution.rowCount)return {duplicate:false,rewardCreated:false,reason:"no_referral"};
  const referrerId=attribution.rows[0].referrer_user_id as string;
  const active=await client.query(
    "SELECT id FROM verified_subscription_accounts WHERE applicant_user_id=$1 AND status='active' AND current_period_start<=$2 AND current_period_end>$2 LIMIT 1",
    [referrerId,event.paidAt]
  );
  if(!active.rowCount)return {duplicate:false,rewardCreated:false,reason:"referrer_not_active_subscriber"};
  const amount=REWARD_PAISE[event.planCode];
  const reward=await client.query(
    "INSERT INTO referral_reward_ledger(referrer_user_id,referred_user_id,purchase_id,plan_code,reward_amount_paise) VALUES($1,$2,$3,$4,$5) ON CONFLICT(purchase_id) DO NOTHING RETURNING id,reward_amount_paise,status",
    [referrerId,event.applicantUserId,inserted.rows[0].id,event.planCode,amount]
  );
  if(reward.rowCount)await createApplicantNotification(client,referrerId,"referral","You earned a referral reward","A directly referred customer completed a verified subscription purchase. Your reward is recorded in the referral ledger and awaits the configured payout process.",{rewardId:reward.rows[0].id,amountPaise:amount});
  return {duplicate:false,rewardCreated:Boolean(reward.rowCount),reward:reward.rows[0]??null};
}

async function ensureCode(pool:Pool,userId:string){
  return withUserTransaction(pool,userId,async client=>{
    const existing=await client.query("SELECT referral_code FROM referral_codes WHERE applicant_user_id=$1",[userId]);
    if(existing.rowCount)return existing.rows[0].referral_code as string;
    for(let attempt=0;attempt<5;attempt++){
      const code=randomBytes(6).toString("hex").toUpperCase();
      const inserted=await client.query("INSERT INTO referral_codes(applicant_user_id,referral_code) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING referral_code",[userId,code]);
      if(inserted.rowCount)return inserted.rows[0].referral_code as string;
      const retry=await client.query("SELECT referral_code FROM referral_codes WHERE applicant_user_id=$1",[userId]);
      if(retry.rowCount)return retry.rows[0].referral_code as string;
    }
    throw new Error("Could not create a unique referral code.");
  });
}

export async function registerReferralRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
  app.get("/owner/referrals/ledger",async(request,reply)=>{
    const owner=await requireOwner(pool,request,reply);if(!owner)return;
    const data=await withUserTransaction(pool,owner.id,async client=>{
      await client.query("INSERT INTO audit_events(actor_user_id,action,target_type,outcome) VALUES($1,'owner.referral_ledger.viewed','referral_reward_ledger','success')",[owner.id]);
      const totals=await client.query("SELECT status,count(*)::int AS reward_count,COALESCE(sum(reward_amount_paise),0)::bigint AS amount_paise FROM referral_reward_ledger GROUP BY status ORDER BY status");
      const rewards=await client.query(
        "SELECT r.id,r.plan_code,r.reward_amount_paise,r.status,r.created_at,r.paid_at,ref.email AS referrer_email,ref.display_name AS referrer_name,customer.email AS referred_email,customer.display_name AS referred_name,p.provider,p.provider_event_id,p.paid_at AS purchase_paid_at FROM referral_reward_ledger r JOIN app_users ref ON ref.id=r.referrer_user_id JOIN app_users customer ON customer.id=r.referred_user_id JOIN verified_subscription_purchases p ON p.id=r.purchase_id ORDER BY r.created_at DESC LIMIT 500"
      );
      return {totals:totals.rows,rewards:rewards.rows};
    }, {isMasterOwner:true});
    return reply.send({ledger:data,readOnly:true,payoutsEnabled:false});
  });


  app.get("/referrals/me",async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    try{
      const active=await withUserTransaction(pool,user.id,async client=>{
        const r=await client.query("SELECT EXISTS(SELECT 1 FROM verified_subscription_accounts WHERE applicant_user_id=$1 AND status='active' AND current_period_end>now()) AS active_subscriber",[user.id]);
        return Boolean(r.rows[0]?.active_subscriber);
      });
      const referralCode=active?await ensureCode(pool,user.id):null;
      const data=await withUserTransaction(pool,user.id,async client=>{
        const referrals=await client.query("SELECT a.referred_user_id,a.attributed_at,COALESCE(r.status,'awaiting_purchase') AS reward_status,r.reward_amount_paise,r.plan_code FROM referral_attributions a LEFT JOIN referral_reward_ledger r ON r.referred_user_id=a.referred_user_id WHERE a.referrer_user_id=$1 ORDER BY a.attributed_at DESC LIMIT 100",[user.id]);
        const rewards=await client.query("SELECT id,plan_code,reward_amount_paise,status,created_at,paid_at FROM referral_reward_ledger WHERE referrer_user_id=$1 ORDER BY created_at DESC LIMIT 100",[user.id]);
        return {referrals:referrals.rows,rewards:rewards.rows,activeSubscriber:active};
      });
      return reply.send({referralCode,...data,rewardTiers:{"1_month":10000,"3_months":20000,"6_months":30000,"12_months":50000},currency:"INR",rule:"Only active paying subscribers can refer. Rewards are direct-only and created after a verified purchase if the referrer is still active at purchase time."});
    }catch(error){return reply.code(500).send({error:error instanceof Error?error.message:"Referral details unavailable."});}
  });

  app.post<{Body:{referralCode:string}}>("/referrals/attribute",{
    config:{rateLimit:{max:5,timeWindow:"1 hour"}},
    schema:{body:{type:"object",additionalProperties:false,required:["referralCode"],properties:{referralCode:{type:"string",minLength:8,maxLength:16,pattern:"^[A-Za-z0-9]+$"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const code=request.body.referralCode.trim().toUpperCase();
    const result=await withUserTransaction(pool,user.id,async client=>{
      const referrer=await client.query("SELECT c.applicant_user_id FROM referral_codes c WHERE c.referral_code=$1 AND c.status='active' AND EXISTS(SELECT 1 FROM verified_subscription_accounts s WHERE s.applicant_user_id=c.applicant_user_id AND s.status='active' AND s.current_period_end>now())",[code]);
      if(!referrer.rowCount)return {error:"Referral code not found or the referrer is not an active subscriber."};
      const referrerId=referrer.rows[0].applicant_user_id as string;
      if(referrerId===user.id)return {error:"You cannot use your own referral code."};
      const purchase=await client.query("SELECT id FROM verified_subscription_purchases WHERE applicant_user_id=$1 LIMIT 1",[user.id]);
      if(purchase.rowCount)return {error:"Referral codes must be applied before the first verified subscription purchase."};
      const existing=await client.query("SELECT referrer_user_id FROM referral_attributions WHERE referred_user_id=$1",[user.id]);
      if(existing.rowCount)return {error:"A referral code has already been applied to this account."};
      await client.query("INSERT INTO referral_attributions(referred_user_id,referrer_user_id,referral_code) VALUES($1,$2,$3)",[user.id,referrerId,code]);
      await createApplicantNotification(client,referrerId,"referral","A new customer used your referral code","A new account has been attributed to your direct referral. A reward is created only after a qualifying verified purchase and active-subscriber check.",{});
      return {attributed:true};
    });
    if("error" in result)return reply.code(409).send({error:result.error});
    return reply.code(201).send(result);
  });
}

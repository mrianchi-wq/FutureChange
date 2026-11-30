import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

export async function registerNotificationRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{Querystring:{unreadOnly?:string}}>("/notifications", {
    schema:{querystring:{type:"object",additionalProperties:false,properties:{unreadOnly:{type:"string",enum:["true","false"]}}}}
  }, async (request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const result=await withUserTransaction(pool,user.id,async client=>{
      const items=await client.query(
        "SELECT id,category,title,message,payload,created_at,read_at FROM applicant_notifications WHERE applicant_user_id=$1 AND ($2::boolean=false OR read_at IS NULL) ORDER BY created_at DESC LIMIT 100",
        [user.id,request.query.unreadOnly==="true"]
      );
      const count=await client.query("SELECT count(*)::integer AS unread_count FROM applicant_notifications WHERE applicant_user_id=$1 AND read_at IS NULL",[user.id]);
      return {items:items.rows,unreadCount:count.rows[0]?.unread_count??0};
    });
    return reply.send(result);
  });

  app.post<{Params:{notificationId:string}}>("/notifications/:notificationId/read",{
    schema:{params:{type:"object",required:["notificationId"],properties:{notificationId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const result=await withUserTransaction(pool,user.id,async client=>client.query("UPDATE applicant_notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND applicant_user_id=$2 RETURNING id,read_at",[request.params.notificationId,user.id]));
    if(!result.rowCount)return reply.code(404).send({error:"Notification not found."});
    return reply.send({notification:result.rows[0]});
  });

  app.post("/notifications/read-all",async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const result=await withUserTransaction(pool,user.id,async client=>client.query("UPDATE applicant_notifications SET read_at=now() WHERE applicant_user_id=$1 AND read_at IS NULL RETURNING id",[user.id]));
    return reply.send({markedRead:result.rowCount??0});
  });

  app.get("/notifications/preferences",async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const preferences=await withUserTransaction(pool,user.id,async client=>{
      const result=await client.query("SELECT in_app_enabled,application_updates,automation_updates,account_updates,referral_updates,updated_at FROM applicant_notification_preferences WHERE applicant_user_id=$1",[user.id]);
      return result.rows[0]??{in_app_enabled:true,application_updates:true,automation_updates:true,account_updates:true,referral_updates:true};
    });
    return reply.send({preferences});
  });

  app.put<{Body:{inAppEnabled:boolean;applicationUpdates:boolean;automationUpdates:boolean;accountUpdates:boolean;referralUpdates:boolean}}>("/notifications/preferences",{
    schema:{body:{type:"object",additionalProperties:false,required:["inAppEnabled","applicationUpdates","automationUpdates","accountUpdates","referralUpdates"],properties:{inAppEnabled:{type:"boolean"},applicationUpdates:{type:"boolean"},automationUpdates:{type:"boolean"},accountUpdates:{type:"boolean"},referralUpdates:{type:"boolean"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const preferences=await withUserTransaction(pool,user.id,async client=>{
      const result=await client.query(
        "INSERT INTO applicant_notification_preferences(applicant_user_id,in_app_enabled,application_updates,automation_updates,account_updates,referral_updates) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(applicant_user_id) DO UPDATE SET in_app_enabled=EXCLUDED.in_app_enabled,application_updates=EXCLUDED.application_updates,automation_updates=EXCLUDED.automation_updates,account_updates=EXCLUDED.account_updates,referral_updates=EXCLUDED.referral_updates,updated_at=now() RETURNING in_app_enabled,application_updates,automation_updates,account_updates,referral_updates,updated_at",
        [user.id,request.body.inAppEnabled,request.body.applicationUpdates,request.body.automationUpdates,request.body.accountUpdates,request.body.referralUpdates]
      );
      return result.rows[0];
    });
    return reply.send({preferences});
  });
}

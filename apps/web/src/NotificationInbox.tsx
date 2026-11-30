import { useEffect, useState } from "react";
const API_BASE=import.meta.env.VITE_API_BASE_URL??"";
type Notice={id:string;category:string;title:string;message:string;created_at:string;read_at:string|null};
type Preferences={in_app_enabled:boolean;application_updates:boolean;automation_updates:boolean;account_updates:boolean;referral_updates:boolean};
let csrf:string|null=null;
async function token():Promise<string>{if(csrf)return csrf;const r=await fetch(API_BASE+"/auth/csrf",{credentials:"include"});const d=await r.json().catch(()=>null);if(!r.ok||typeof d?.token!=="string")throw new Error("Secure request setup failed.");csrf=d.token;return d.token as string;}
async function call(path:string,method="GET",payload?:unknown){const headers:Record<string,string>={};let body:string|undefined;if(payload!==undefined){headers["Content-Type"]="application/json";headers["x-csrf-token"]=await token();body=JSON.stringify(payload);}const r=await fetch(API_BASE+path,{method,credentials:"include",headers,body});if(r.status===403&&payload!==undefined)csrf=null;return{response:r,data:await r.json().catch(()=>null)};}
export default function NotificationInbox(){
 const [items,setItems]=useState<Notice[]>([]);const [unread,setUnread]=useState(0);const [message,setMessage]=useState("");
 const [preferences,setPreferences]=useState<Preferences>({in_app_enabled:true,application_updates:true,automation_updates:true,account_updates:true,referral_updates:true});
 const [savingPreferences,setSavingPreferences]=useState(false);
 async function loadPreferences(){const r=await call("/notifications/preferences");if(!r.response.ok)throw new Error(r.data?.error??"Could not load notification preferences.");setPreferences(r.data.preferences);}
 async function savePreferences(){setSavingPreferences(true);try{const r=await call("/notifications/preferences","PUT",{inAppEnabled:preferences.in_app_enabled,applicationUpdates:preferences.application_updates,automationUpdates:preferences.automation_updates,accountUpdates:preferences.account_updates,referralUpdates:preferences.referral_updates});if(!r.response.ok)throw new Error(r.data?.error??"Could not save preferences.");setMessage("Notification preferences saved.");}catch(e){setMessage(e instanceof Error?e.message:"Could not save preferences.");}finally{setSavingPreferences(false);}}
 async function load(){const r=await call("/notifications");if(!r.response.ok)throw new Error(r.data?.error??"Could not load notifications.");setItems(r.data.items??[]);setUnread(r.data.unreadCount??0);}
 useEffect(()=>{load().catch(e=>setMessage(e instanceof Error?e.message:"Could not load notifications."));loadPreferences().catch(e=>setMessage(e instanceof Error?e.message:"Could not load notification preferences."));},[]);
 async function markRead(id:string){const r=await call("/notifications/"+id+"/read","POST",{});if(!r.response.ok){setMessage(r.data?.error??"Could not mark as read.");return;}await load();}
 async function markAll(){const r=await call("/notifications/read-all","POST",{});if(!r.response.ok){setMessage(r.data?.error??"Could not mark all as read.");return;}await load();}
 return <section className="security-tools notification-inbox"><h2>Notifications {unread>0&&<span className="notification-count">{unread}</span>}</h2><div className="resume-actions"><button type="button" className="secondary" onClick={()=>load().catch(e=>setMessage(e.message))}>Refresh</button><button type="button" className="secondary" onClick={markAll} disabled={unread===0}>Mark all read</button></div>
 {items.length===0?<p className="session-note">You're all caught up. New application and account updates will appear here.</p>:items.map(item=><article className="session-item" key={item.id}><small>{item.category} · {new Date(item.created_at).toLocaleString()}</small><p><strong>{item.title}</strong></p><p>{item.message}</p>{!item.read_at&&<button type="button" className="secondary" onClick={()=>markRead(item.id)}>Mark read</button>}</article>)}
 <section className="session-item notification-preferences"><h3>Notification preferences</h3>
  {([["in_app_enabled","All in-app notifications"],["application_updates","Application status updates"],["automation_updates","Automation permission updates"],["account_updates","Account and security updates"],["referral_updates","Referral and reward updates"]] as const).map(([key,label])=><label className="check-choice" key={key}><input type="checkbox" checked={preferences[key]} onChange={e=>setPreferences(current=>({...current,[key]:e.target.checked}))}/>{label}</label>)}
  <button type="button" className="secondary" onClick={savePreferences} disabled={savingPreferences}>{savingPreferences?"Saving…":"Save notification preferences"}</button>
 </section>
 <p className="status-note" role="status">{message}</p></section>;
}

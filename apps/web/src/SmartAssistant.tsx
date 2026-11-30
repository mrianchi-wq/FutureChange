import { useEffect, useState } from "react";
const API_BASE=import.meta.env.VITE_API_BASE_URL??"";
type Message={role:"user"|"assistant";content:string};
type Conversation={id:string;title:string;updated_at:string};
let csrf:string|null=null;
async function token():Promise<string>{if(csrf)return csrf;const r=await fetch(API_BASE+"/auth/csrf",{credentials:"include"});const d=await r.json().catch(()=>null);if(!r.ok||typeof d?.token!=="string")throw new Error("Secure request setup failed.");csrf=d.token;return d.token as string;}
export default function SmartAssistant(){
 const [messages,setMessages]=useState<Message[]>([]);
 const [conversations,setConversations]=useState<Conversation[]>([]);
 const [text,setText]=useState("");
 const [conversationId,setConversationId]=useState<string|null>(null);
 const [busy,setBusy]=useState(false);
 const [status,setStatus]=useState("Smart AI uses your own saved career workspace information.");
 async function loadConversations(selectLatest=false) {
  const r=await fetch(API_BASE+"/assistant/conversations",{credentials:"include"});
  const d=await r.json().catch(()=>null);
  if(!r.ok)throw new Error(d?.error??"Could not load conversations.");
  const list=(d.conversations??[]) as Conversation[];
  setConversations(list);
  if(selectLatest&&list.length){await selectConversation(list[0].id);}
 }
 async function selectConversation(id:string) {
  const r=await fetch(API_BASE+"/assistant/conversations/"+id+"/messages",{credentials:"include"});
  const d=await r.json().catch(()=>null);
  if(!r.ok)throw new Error(d?.error??"Could not load this conversation.");
  setConversationId(id);setMessages((d.messages??[]).map((x:Message)=>({role:x.role,content:x.content})));
 }
 function newConversation(){setConversationId(null);setMessages([]);setStatus("New private conversation. Ask me to work on your career workspace.");}
 useEffect(()=>{loadConversations(true).catch(e=>setStatus(e instanceof Error?e.message:"Conversation history unavailable."));},[]);
 async function send(){
  const value=text.trim();if(!value||busy)return;
  setText("");setMessages(current=>[...current,{role:"user",content:value}]);setBusy(true);setStatus("");
  try{
   const headers:Record<string,string>={"Content-Type":"application/json","x-csrf-token":await token()};
   const response=await fetch(API_BASE+"/assistant/chat",{method:"POST",credentials:"include",headers,body:JSON.stringify({message:value,conversationId:conversationId??undefined})});
   if(response.status===403)csrf=null;
   const data=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(data?.error??"Smart AI could not respond.");
   setConversationId(data.conversationId);setMessages(current=>[...current,{role:"assistant",content:data.reply}]);
   loadConversations(false).catch(()=>undefined);
  }catch(e){setMessages(current=>[...current,{role:"assistant",content:e instanceof Error?e.message:"Smart AI could not respond."}]);}
  finally{setBusy(false);}
 }
 return <aside className="assistant-dock" aria-label="FutureChange Smart AI">
  <div className="assistant-dock-copy"><strong>FutureChange Smart AI</strong><span>Career workspace coordinator</span></div>
  <div className="assistant-conversation-tools"><select aria-label="Conversation history" value={conversationId??""} onChange={e=>{if(e.target.value)selectConversation(e.target.value).catch(error=>setStatus(error.message));}}><option value="">New conversation</option>{conversations.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select><button type="button" className="secondary" onClick={newConversation}>New chat</button></div>
  <div className="assistant-messages" aria-live="polite">{messages.length===0?<p className="session-note">Ask me to review your CV, explain job matches, check your portfolio or summarize application history.</p>:messages.slice(-12).map((m,i)=><article className={"assistant-message "+m.role} key={i}><small>{m.role==="user"?"You":"Smart AI"}</small><p>{m.content}</p></article>)}</div>
  <div className="assistant-composer"><textarea rows={2} value={text} onChange={e=>setText(e.target.value)} placeholder="Ask FutureChange Smart AI…" aria-label="Message FutureChange Smart AI" /><button type="button" onClick={send} disabled={busy||!text.trim()}>{busy?"…":"Send"}</button></div>
  <small>{status||"Your chat history is private to your account. AI provider configuration is required for replies."}</small>
 </aside>;
}

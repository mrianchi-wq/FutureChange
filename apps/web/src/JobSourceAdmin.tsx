import { useEffect, useState } from "react";
const API_BASE=import.meta.env.VITE_API_BASE_URL??"";
type Source={source_key:string;display_name:string;status:string;provider:string;board_identifier:string;terms_url:string;last_ingested_at:string|null;last_error:string|null};
let csrf:string|null=null;
async function token():Promise<string>{if(csrf)return csrf;const r=await fetch(API_BASE+"/auth/csrf",{credentials:"include"});const d=await r.json().catch(()=>null);if(!r.ok||typeof d?.token!=="string")throw new Error("Secure request setup failed.");csrf=d.token;return d.token as string;}
async function api(path:string,body?:unknown){const headers:Record<string,string>={};if(body!==undefined){headers["Content-Type"]="application/json";headers["x-csrf-token"]=await token();}const r=await fetch(API_BASE+path,{method:body===undefined?"GET":"POST",credentials:"include",headers,body:body===undefined?undefined:JSON.stringify(body)});if(r.status===403&&body!==undefined)csrf=null;return{response:r,data:await r.json().catch(()=>null)};}
export default function JobSourceAdmin(){
 const [sources,setSources]=useState<Source[]>([]);const [sourceKey,setSourceKey]=useState("");const [displayName,setDisplayName]=useState("");const [provider,setProvider]=useState("greenhouse");const [boardIdentifier,setBoardIdentifier]=useState("");const [termsUrl,setTermsUrl]=useState("");const [busy,setBusy]=useState(false);const [message,setMessage]=useState("Owner-controlled job sources. Review each provider's terms before approval.");
 async function load(){const r=await api("/admin/job-sources");if(!r.response.ok)throw new Error(r.data?.error??"Could not load job sources.");setSources(r.data.sources??[]);}
 useEffect(()=>{load().catch(e=>setMessage(e instanceof Error?e.message:"Could not load sources."));},[]);
 async function create(){setBusy(true);try{const r=await api("/admin/job-sources",{sourceKey,displayName,provider,boardIdentifier,termsUrl});if(!r.response.ok)throw new Error(r.data?.error??"Could not create source.");setSourceKey("");setDisplayName("");setBoardIdentifier("");setTermsUrl("");await load();setMessage("Source added as pending. Review its terms, then approve it.");}catch(e){setMessage(e instanceof Error?e.message:"Could not create source.");}finally{setBusy(false);}}
 async function action(path:string,body?:unknown){setBusy(true);try{const r=await api(path,body??{});if(!r.response.ok)throw new Error(r.data?.error??"Source action failed.");await load();setMessage(r.data?.imported!==undefined?"Imported "+r.data.imported+" jobs from "+r.data.provider+".":"Job source updated.");}catch(e){setMessage(e instanceof Error?e.message:"Source action failed.");}finally{setBusy(false);}}
 return <section className="security-tools"><h2>Approved Job Sources</h2><p className="session-note">Greenhouse and Lever public job boards. Adding, approving and importing sources require a fresh Master Owner Security PIN authorization.</p>
 <h3>Add source</h3>
 <label className="resume-field">Source key<input value={sourceKey} onChange={e=>setSourceKey(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g,"-"))} placeholder="company-careers"/></label>
 <label className="resume-field">Company name<input value={displayName} onChange={e=>setDisplayName(e.target.value)}/></label>
 <label className="resume-field">Provider<select value={provider} onChange={e=>setProvider(e.target.value)}><option value="greenhouse">Greenhouse</option><option value="lever">Lever</option></select></label>
 <label className="resume-field">Board identifier<input value={boardIdentifier} onChange={e=>setBoardIdentifier(e.target.value)} placeholder="Company board token"/></label>
 <label className="resume-field">Provider terms URL<input type="url" value={termsUrl} onChange={e=>setTermsUrl(e.target.value)} placeholder="https://…"/></label>
 <button type="button" disabled={busy||!sourceKey||!displayName||!boardIdentifier||!termsUrl.startsWith("https://")} onClick={create}>Add pending source</button>
 <h3>Configured sources</h3>{sources.map(source=><article className="session-item" key={source.source_key}><strong>{source.display_name}</strong><p>{source.provider} · {source.board_identifier} · {source.status}</p><p>Terms: <a href={source.terms_url} target="_blank" rel="noreferrer">Review provider terms</a></p>{source.last_ingested_at&&<small>Last import: {new Date(source.last_ingested_at).toLocaleString()}</small>}{source.last_error&&<p>{source.last_error}</p>}
 {source.status!=="approved"&&<button type="button" className="secondary" disabled={busy} onClick={()=>action("/admin/job-sources/"+source.source_key+"/approve",{confirmTermsReviewed:true})}>Confirm terms reviewed &amp; approve</button>}
 {source.status==="approved"&&<button type="button" className="secondary" disabled={busy} onClick={()=>action("/admin/job-sources/"+source.source_key+"/ingest")}>Import latest jobs</button>}</article>)}
 <p className="status-note" role="status">{message}</p></section>;
}

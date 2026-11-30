import { useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";
type Item = { id: string; title: string; item_type: string; description: string; external_url: string | null; display_order: number };
type Portfolio = { id: string; title: string; slug: string; introduction: string; visibility: "private" | "public"; status: "draft" | "published"; items: Item[] };
let csrf: string | null = null;
async function token(): Promise<string> {
  if (csrf) return csrf;
  const r = await fetch(API_BASE + "/auth/csrf", {credentials:"include"});
  const d = await r.json().catch(()=>null);
  if (!r.ok || typeof d?.token !== "string") throw new Error("Secure request setup failed.");
  csrf = d.token; return d.token as string;
}
async function api(path:string, method="GET", body?:unknown) {
  const headers:Record<string,string> = {};
  if (body !== undefined) { headers["Content-Type"]="application/json"; headers["x-csrf-token"]=await token(); }
  const r=await fetch(API_BASE+path,{method,credentials:"include",headers,body:body===undefined?undefined:JSON.stringify(body)});
  if(r.status===403 && body!==undefined) csrf=null;
  return {response:r,data:await r.json().catch(()=>null)};
}
export default function PortfolioBuilder() {
  const [portfolio,setPortfolio]=useState<Portfolio|null>(null);
  const [title,setTitle]=useState("My Portfolio");
  const [slug,setSlug]=useState("");
  const [introduction,setIntroduction]=useState("");
  const [visibility,setVisibility]=useState<"private"|"public">("private");
  const [status,setStatus]=useState<"draft"|"published">("draft");
  const [itemTitle,setItemTitle]=useState("");
  const [itemType,setItemType]=useState("project");
  const [itemDescription,setItemDescription]=useState("");
  const [itemUrl,setItemUrl]=useState("");
  const [editingItemId,setEditingItemId]=useState<string|null>(null);
  const [editDraft,setEditDraft]=useState<{title:string;itemType:string;description:string;externalUrl:string}>({title:"",itemType:"project",description:"",externalUrl:""});
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("Your portfolio starts private. Publishing is your choice.");
  async function load() {
    const result=await api("/portfolio/profile");
    if(!result.response.ok) throw new Error(result.data?.error??"Could not load portfolio.");
    const p=result.data?.portfolio as Portfolio|null;
    setPortfolio(p);
    if(p){setTitle(p.title);setSlug(p.slug);setIntroduction(p.introduction);setVisibility(p.visibility);setStatus(p.status);}
  }
  useEffect(()=>{load().catch(e=>setMessage(e instanceof Error?e.message:"Could not load portfolio."));},[]);
  async function save() {
    setBusy(true);
    try {
      const result=await api("/portfolio/profile","PUT",{title,slug,introduction,visibility,status});
      if(!result.response.ok) throw new Error(result.data?.error??"Portfolio could not be saved.");
      await load(); setMessage(status==="published"?"Your portfolio is published.":"Portfolio saved as a private draft.");
    } catch(e){setMessage(e instanceof Error?e.message:"Portfolio could not be saved.");}
    finally{setBusy(false);}
  }
  async function addItem() {
    setBusy(true);
    try {
      const result=await api("/portfolio/items","POST",{title:itemTitle,itemType,description:itemDescription,externalUrl:itemUrl||undefined,displayOrder:portfolio?.items.length??0});
      if(!result.response.ok) throw new Error(result.data?.error??"Could not add portfolio item.");
      setItemTitle("");setItemDescription("");setItemUrl("");await load();setMessage("Portfolio item added.");
    } catch(e){setMessage(e instanceof Error?e.message:"Could not add item.");}
    finally{setBusy(false);}
  }
  function startEdit(item:Item) { setEditingItemId(item.id);setEditDraft({title:item.title,itemType:item.item_type,description:item.description,externalUrl:item.external_url??""}); }
  async function saveItemEdit(id:string) {
    setBusy(true);
    try {
      const {response,data}=await api(`/portfolio/items/${id}`,"PATCH",{title:editDraft.title,itemType:editDraft.itemType,description:editDraft.description,externalUrl:editDraft.externalUrl||undefined,clearExternalUrl:!editDraft.externalUrl});
      if(!response.ok)throw new Error(data?.error??"Could not update portfolio entry.");
      setEditingItemId(null);await load();setMessage("Portfolio entry updated.");
    }catch(e){setMessage(e instanceof Error?e.message:"Could not update entry.");}
    finally{setBusy(false);}
  }
  async function removeItem(id:string) {
    setBusy(true);
    try {const result=await api("/portfolio/items/"+id,"DELETE");if(!result.response.ok)throw new Error(result.data?.error??"Could not remove item.");await load();}
    catch(e){setMessage(e instanceof Error?e.message:"Could not remove item.");}
    finally{setBusy(false);}
  }
  const shareUrl=slug?window.location.origin+"/p/"+slug:"";
  return <section className="security-tools portfolio-builder">
    <h2>Portfolio Builder</h2>
    <p className="session-note">Create a professional portfolio from your projects, work experience, certificates and achievements. It stays private until you choose to publish it.</p>
    <label className="resume-field">Portfolio title<input value={title} onChange={e=>setTitle(e.target.value)} maxLength={160}/></label>
    <label className="resume-field">Share name<input value={slug} onChange={e=>setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,"-"))} placeholder="your-name" maxLength={80}/></label>
    <label className="resume-field">Introduction<textarea rows={4} value={introduction} onChange={e=>setIntroduction(e.target.value)} maxLength={3000}/></label>
    <div className="resume-grid">
      <label className="resume-field">Visibility<select value={visibility} onChange={e=>{const value=e.target.value as "private"|"public";setVisibility(value);if(value==="private")setStatus("draft");}}><option value="private">Private</option><option value="public">Public</option></select></label>
      <label className="resume-field">Status<select value={status} onChange={e=>setStatus(e.target.value as "draft"|"published")}><option value="draft">Draft</option><option value="published" disabled={visibility!=="public"}>Published</option></select></label>
    </div>
    <button type="button" onClick={save} disabled={busy}>{busy?"Saving…":status==="published"?"Save & Publish":"Save Portfolio"}</button>
    {portfolio?.status==="published" && portfolio.visibility==="public" && <p>Public portfolio: <a href={shareUrl} target="_blank" rel="noreferrer">{shareUrl}</a></p>}
    <h3>Portfolio entries</h3>
    {portfolio?.items.map(item=><article className="session-item" key={item.id}>
      {editingItemId===item.id ? <>
        <label className="resume-field">Title<input value={editDraft.title} onChange={e=>setEditDraft(d=>({...d,title:e.target.value}))}/></label>
        <label className="resume-field">Type<select value={editDraft.itemType} onChange={e=>setEditDraft(d=>({...d,itemType:e.target.value}))}><option value="project">Project</option><option value="experience">Experience</option><option value="certificate">Certificate</option><option value="education">Education</option><option value="achievement">Achievement</option><option value="link">Link</option></select></label>
        <label className="resume-field">Description<textarea rows={3} value={editDraft.description} onChange={e=>setEditDraft(d=>({...d,description:e.target.value}))}/></label>
        <label className="resume-field">Related URL<input type="url" value={editDraft.externalUrl} onChange={e=>setEditDraft(d=>({...d,externalUrl:e.target.value}))}/></label>
        <button type="button" disabled={busy||!editDraft.title.trim()} onClick={()=>saveItemEdit(item.id)}>Save changes</button>
        <button type="button" className="secondary" onClick={()=>setEditingItemId(null)}>Cancel</button>
      </> : <>
        <strong>{item.title}</strong><p>{item.item_type}</p><p>{item.description}</p>{item.external_url&&<a href={item.external_url} target="_blank" rel="noreferrer">Open related link</a>}
        <div className="resume-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>startEdit(item)}>Edit</button><button type="button" className="secondary" disabled={busy} onClick={()=>removeItem(item.id)}>Remove</button></div>
      </>}
    </article>)}
    <h3>Add an entry</h3>
    <label className="resume-field">Title<input value={itemTitle} onChange={e=>setItemTitle(e.target.value)} maxLength={180}/></label>
    <label className="resume-field">Type<select value={itemType} onChange={e=>setItemType(e.target.value)}><option value="project">Project</option><option value="experience">Experience</option><option value="certificate">Certificate</option><option value="education">Education</option><option value="achievement">Achievement</option><option value="link">Link</option></select></label>
    <label className="resume-field">Description<textarea rows={3} value={itemDescription} onChange={e=>setItemDescription(e.target.value)} maxLength={4000}/></label>
    <label className="resume-field">Related URL (optional)<input type="url" value={itemUrl} onChange={e=>setItemUrl(e.target.value)} placeholder="https://…"/></label>
    <button type="button" className="secondary" onClick={addItem} disabled={busy||!itemTitle.trim()}>Add portfolio entry</button>
    <p className="status-note" role="status">{message}</p>
  </section>;
}
export function PublicPortfolioPage({slug}:{slug:string}) {
  const [portfolio,setPortfolio]=useState<any>(null);
  const [error,setError]=useState("");
  useEffect(()=>{fetch(API_BASE+"/portfolio/public/"+encodeURIComponent(slug)).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d?.error??"Portfolio not found.");setPortfolio(d.portfolio);}).catch(e=>setError(e instanceof Error?e.message:"Portfolio not found."));},[slug]);
  if(error)return <main className="public-portfolio"><h1>Portfolio unavailable</h1><p>{error}</p></main>;
  if(!portfolio)return <main className="public-portfolio"><p>Loading portfolio…</p></main>;
  return <main className="public-portfolio"><header><p>FUTURECHANGE PORTFOLIO</p><h1>{portfolio.title}</h1><p>{portfolio.introduction}</p></header><section>{portfolio.items.map((item:any,index:number)=><article key={String(item.title)+index}><small>{item.type}</small><h2>{item.title}</h2><p>{item.description}</p>{item.externalUrl&&<a href={item.externalUrl} target="_blank" rel="noreferrer">View work</a>}</article>)}</section><footer>Built with FutureChange</footer></main>;
}

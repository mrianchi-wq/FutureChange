import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { jsPDF } from "jspdf";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";
type Experience = { role: string; employer: string; location: string; startDate: string; endDate: string; details: string };
type Education = { qualification: string; institution: string; year: string; details: string };
type Certification = { name: string; issuer: string; year: string };
type Resume = { fullName: string; email: string; phone: string; location: string; headline: string; summary: string; skills: string[]; experience: Experience[]; education: Education[]; certifications: Certification[] };
const empty: Resume = { fullName: "", email: "", phone: "", location: "", headline: "", summary: "", skills: [], experience: [], education: [], certifications: [] };
let csrf: string | null = null;
async function csrfToken() {
  if (csrf) return csrf;
  const r = await fetch(`${API_BASE}/auth/csrf`, { credentials: "include" });
  const d = await r.json().catch(() => null);
  if (!r.ok || typeof d?.token !== "string") throw new Error("Secure request setup failed.");
  csrf = d.token; return d.token as string;
}
async function request(path: string, method = "GET", body?: unknown) {
  const headers: Record<string,string> = {};
  if (body !== undefined) { headers["Content-Type"] = "application/json"; headers["x-csrf-token"] = await csrfToken(); }
  const response = await fetch(`${API_BASE}${path}`, { method, credentials: "include", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (response.status === 403 && body !== undefined) csrf = null;
  const data = await response.json().catch(() => null);
  return { response, data };
}
export default function ResumeBuilder() {
  const [resume, setResume] = useState<Resume>(empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Your CV is private to your account.");
  const [versions, setVersions] = useState<Array<{id:string;version:number;profile_name:string;created_at:string}>>([]);
  const [jobDescription, setJobDescription] = useState("");
  const [analysis, setAnalysis] = useState<{readinessScore:number;matchScore:number;matchedKeywords:string[];missingKeywords:string[];suggestions:string[];disclaimer:string} | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [template, setTemplate] = useState<"modern"|"classic">("modern");
  useEffect(() => {
    request("/resume/profile").then(({response,data}) => {
      if (!response.ok) throw new Error(data?.error ?? "Could not load your resume.");
      setResume({ ...empty, ...(data?.profile?.profile_data ?? {}) });
    }).catch(error => setMessage(error instanceof Error ? error.message : "Could not load resume."));
    request("/resume/versions").then(({response,data}) => { if (response.ok) setVersions(data?.versions ?? []); }).catch(() => undefined);
  }, []);
  function update<K extends keyof Resume>(key: K, value: Resume[K]) { setResume(current => ({ ...current, [key]: value })); }
  async function restoreVersion(version:number) {
    setBusy(true);
    try {
      const {response,data}=await request(`/resume/versions/${version}/restore`,"POST",{});
      if(!response.ok) throw new Error(data?.error??"Could not restore this version.");
      setResume({...empty,...(data.profile.profile_data??{})});
      const history=await request("/resume/versions");
      if(history.response.ok) setVersions(history.data?.versions??[]);
      setMessage(`Restored saved version ${version} as a new version ${data.profile.version}.`);
    } catch(error) { setMessage(error instanceof Error?error.message:"Could not restore this version."); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setMessage("");
    try {
      const {response,data} = await request("/resume/profile", "PUT", { profileName: "My Resume", profileData: resume });
      if (!response.ok) throw new Error(data?.error ?? "Resume could not be saved.");
      setMessage(`Resume saved · version ${data.profile.version}`);
      const history = await request("/resume/versions");
      if (history.response.ok) setVersions(history.data?.versions ?? []);
    } catch(error) { setMessage(error instanceof Error ? error.message : "Resume could not be saved."); }
    finally { setBusy(false); }
  }
  async function downloadPdf() {
    setExporting(true);
    try {
      const doc = new jsPDF({orientation:"portrait",unit:"mm",format:"a4"});
      const left=18, right=192, width=right-left;
      let y=20;
      const pageSpace=(needed:number)=>{if(y+needed>280){doc.addPage();y=20;}};
      const paragraph=(value:string,size=10,bold=false)=>{
        if(!value.trim())return;
        doc.setFont("helvetica",bold?"bold":"normal");doc.setFontSize(size);
        const lines=doc.splitTextToSize(value,width);
        pageSpace(lines.length*5+2);doc.text(lines,left,y);y+=lines.length*5+2;
      };
      const section=(heading:string)=>{
        pageSpace(12);y+=3;doc.setFont("helvetica","bold");doc.setFontSize(10);doc.setTextColor(35,65,105);
        doc.text(heading.toUpperCase(),left,y);y+=2;doc.setDrawColor(190,200,215);doc.line(left,y,right,y);y+=6;doc.setTextColor(28,38,55);
      };
      doc.setTextColor(22,36,60);doc.setFont("helvetica","bold");doc.setFontSize(23);
      doc.text(resume.fullName||"Your Name",left,y);y+=9;
      if(resume.headline){doc.setFont("helvetica","normal");doc.setFontSize(12);doc.setTextColor(50,82,125);doc.text(doc.splitTextToSize(resume.headline,width),left,y);y+=7;}
      doc.setTextColor(70,80,95);paragraph([resume.email,resume.phone,resume.location].filter(Boolean).join("  |  "),9);
      if(resume.summary){section("Professional Summary");paragraph(resume.summary);}
      if(resume.skills.length){section("Core Skills");paragraph(resume.skills.join("  ·  "));}
      if(resume.experience.length){section("Work Experience");for(const item of resume.experience){pageSpace(18);paragraph(item.role,11,true);paragraph([item.employer,item.location,[item.startDate,item.endDate].filter(Boolean).join(" – ")].filter(Boolean).join("  |  "),9,true);paragraph(item.details);}}
      if(resume.education.length){section("Education");for(const item of resume.education){pageSpace(15);paragraph(item.qualification,10,true);paragraph([item.institution,item.year].filter(Boolean).join("  |  "),9);if(item.details)paragraph(item.details);}}
      if(resume.certifications.length){section("Certifications");for(const item of resume.certifications)paragraph([item.name,item.issuer,item.year].filter(Boolean).join("  |  "));}
      const fileName=(resume.fullName||"FutureChange").toLocaleLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||"futurechange";
      const filename=fileName+"-cv.pdf";
      if(Capacitor.isNativePlatform()){
        const data=doc.output("datauristring").split(",")[1];
        const saved=await Filesystem.writeFile({path:filename,data,directory:Directory.Cache,recursive:true});
        await Share.share({title:"Your FutureChange CV",url:saved.uri,dialogTitle:"Save or share your CV"});
      }else{doc.save(filename);}
      setMessage("Your CV PDF is ready.");
    }catch(error){setMessage(error instanceof Error?error.message:"Could not export your CV as PDF.");}
    finally{setExporting(false);}
  }

  async function analyze() {
    setAnalyzing(true); setAnalysis(null);
    try {
      const {response,data} = await request("/resume/analyze", "POST", {jobDescription});
      if (!response.ok) throw new Error(data?.error ?? "CV analysis failed.");
      setAnalysis(data);
    } catch(error) { setMessage(error instanceof Error ? error.message : "CV analysis failed."); }
    finally { setAnalyzing(false); }
  }
  function addExperience() { update("experience", [...resume.experience, {role:"",employer:"",location:"",startDate:"",endDate:"",details:""}]); }
  function addEducation() { update("education", [...resume.education, {qualification:"",institution:"",year:"",details:""}]); }
  function addCertification() { update("certifications", [...resume.certifications, {name:"",issuer:"",year:""}]); }
  const field = (label: string, key: keyof Resume, placeholder = "", multiline = false) => <label className="resume-field">{label}{multiline ? <textarea rows={4} value={String(resume[key])} placeholder={placeholder} onChange={e => update(key, e.target.value as never)} /> : <input value={String(resume[key])} placeholder={placeholder} onChange={e => update(key, e.target.value as never)} />}</label>;
  return <section className="security-tools resume-builder">
    <h2>CV &amp; Resume Builder</h2>
    <p className="session-note">Create and save your structured career profile. Your information stays private to your account.</p>
    <div className="resume-grid">
      {field("Full name *","fullName","Your full name")}
      {field("Professional headline","headline","e.g. Customer Service Assistant")}
      {field("Email","email","you@example.com")}
      {field("Phone","phone","+91…")}
      {field("Location","location","City, State, Country")}
    </div>
    {field("Professional summary","summary","Write a short, truthful summary of your experience and strengths.",true)}
    <label className="resume-field">Skills (comma separated)<input value={resume.skills.join(", ")} placeholder="MS Excel, Customer Service, Communication" onChange={e => update("skills", e.target.value.split(",").map(x => x.trim()).filter(Boolean))} /></label>
    <h3>Work experience</h3>
    {resume.experience.map((item,index) => <article className="session-item" key={index}>
      {(["role","employer","location","startDate","endDate","details"] as const).map(key => <label className="resume-field" key={key}>{({role:"Job title",employer:"Employer",location:"Location",startDate:"Start date",endDate:"End date",details:"Responsibilities and achievements"} as Record<string,string>)[key]}{key === "details" ? <textarea rows={3} value={item[key]} onChange={e => update("experience",resume.experience.map((v,i)=>i===index?{...v,[key]:e.target.value}:v))}/> : <input value={item[key]} onChange={e => update("experience",resume.experience.map((v,i)=>i===index?{...v,[key]:e.target.value}:v))}/>}</label>)}
      <button type="button" className="secondary" onClick={()=>update("experience",resume.experience.filter((_,i)=>i!==index))}>Remove experience</button>
    </article>)}
    <button type="button" className="secondary" onClick={addExperience}>+ Add experience</button>
    <h3>Education</h3>
    {resume.education.map((item,index)=><article className="session-item" key={index}>
      {(["qualification","institution","year","details"] as const).map(key=><label className="resume-field" key={key}>{({qualification:"Qualification",institution:"Institution",year:"Year",details:"Details"} as Record<string,string>)[key]}{key==="details"?<textarea rows={2} value={item[key]} onChange={e=>update("education",resume.education.map((v,i)=>i===index?{...v,[key]:e.target.value}:v))}/>:<input value={item[key]} onChange={e=>update("education",resume.education.map((v,i)=>i===index?{...v,[key]:e.target.value}:v))}/>}</label>)}
      <button type="button" className="secondary" onClick={()=>update("education",resume.education.filter((_,i)=>i!==index))}>Remove education</button>
    </article>)}
    <button type="button" className="secondary" onClick={addEducation}>+ Add education</button>
    <h3>Certifications</h3>
    {resume.certifications.map((item,index)=><article className="session-item" key={index}>
      {(["name","issuer","year"] as const).map(key=><label className="resume-field" key={key}>{({name:"Certificate",issuer:"Issuing organization",year:"Year"} as Record<string,string>)[key]}<input value={item[key]} onChange={e=>update("certifications",resume.certifications.map((v,i)=>i===index?{...v,[key]:e.target.value}:v))}/></label>)}
      <button type="button" className="secondary" onClick={()=>update("certifications",resume.certifications.filter((_,i)=>i!==index))}>Remove certification</button>
    </article>)}
    <button type="button" className="secondary" onClick={addCertification}>+ Add certification</button>
    <div className="resume-actions"><label className="resume-field">CV layout<select value={template} onChange={e=>setTemplate(e.target.value as "modern"|"classic")}><option value="modern">Modern professional</option><option value="classic">Classic formal</option></select></label><button type="button" onClick={save} disabled={busy || !resume.fullName.trim()}>{busy ? "Saving…" : "Save CV / Resume"}</button><button type="button" className="secondary" onClick={downloadPdf} disabled={exporting}>{exporting?"Preparing PDF…":"Download PDF"}</button><button type="button" className="secondary" onClick={()=>window.print()}>Print preview</button></div>
    <article className={`resume-print resume-print-${template}`}>
      <header><h1>{resume.fullName || "Your Name"}</h1>{resume.headline && <h2>{resume.headline}</h2>}<p>{[resume.email,resume.phone,resume.location].filter(Boolean).join("  ·  ")}</p></header>
      {resume.summary && <section><h3>Professional Summary</h3><p>{resume.summary}</p></section>}
      {resume.skills.length>0 && <section><h3>Core Skills</h3><p>{resume.skills.join("  ·  ")}</p></section>}
      {resume.experience.length>0 && <section><h3>Work Experience</h3>{resume.experience.map((item,index)=><div className="resume-print-entry" key={index}><h4>{item.role}</h4><p><strong>{item.employer}</strong>{item.location? ` · ${item.location}`:""}{item.startDate||item.endDate? ` · ${item.startDate} – ${item.endDate}`:""}</p><p>{item.details}</p></div>)}</section>}
      {resume.education.length>0 && <section><h3>Education</h3>{resume.education.map((item,index)=><div className="resume-print-entry" key={index}><h4>{item.qualification}</h4><p><strong>{item.institution}</strong>{item.year? ` · ${item.year}`:""}</p>{item.details&&<p>{item.details}</p>}</div>)}</section>}
      {resume.certifications.length>0 && <section><h3>Certifications</h3>{resume.certifications.map((item,index)=><p key={index}><strong>{item.name}</strong>{item.issuer? ` · ${item.issuer}`:""}{item.year? ` · ${item.year}`:""}</p>)}</section>}
      <footer>Prepared with FutureChange · Please verify all details before sharing</footer>
    </article>
    {versions.length > 0 && <section><h3>Saved versions</h3><ul>{versions.map(item => <li key={item.id}>Version {item.version} · {new Date(item.created_at).toLocaleString()} <button type="button" className="secondary" disabled={busy} onClick={()=>restoreVersion(item.version)}>Restore</button></li>)}</ul></section>}
    <section className="resume-analysis">
      <h3>CV Readiness &amp; Job Match Check</h3>
      <p className="session-note">Paste a job description to compare it with your saved CV. This is a transparent keyword and completeness check, not a hiring prediction.</p>
      <label className="resume-field">Target job description<textarea rows={6} value={jobDescription} onChange={e=>setJobDescription(e.target.value)} placeholder="Paste the job description here (at least 40 characters)" /></label>
      <button type="button" className="secondary" disabled={analyzing || jobDescription.trim().length < 40} onClick={analyze}>{analyzing ? "Analyzing…" : "Analyze my CV"}</button>
      {analysis && <article className="session-item">
        <p><strong>CV completeness:</strong> {analysis.readinessScore}%</p>
        <p><strong>Keyword overlap:</strong> {analysis.matchScore}%</p>
        <p><strong>Matched terms:</strong> {analysis.matchedKeywords.join(", ") || "None detected"}</p>
        <p><strong>Terms not found:</strong> {analysis.missingKeywords.join(", ") || "No missing terms detected"}</p>
        {analysis.suggestions.map(item=><p key={item}>{item}</p>)}
        <small>{analysis.disclaimer}</small>
      </article>}
    </section>
    <p className="status-note" role="status">{message}</p>
  </section>;
}

import { FormEvent, useCallback, useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";
const CONSENT_VERSION = "advance-application-v1";

type JobMatch = {
  vacancy: {
    id: string;
    title: string;
    employer_name: string;
    location?: string | null;
    work_mode: string;
    employment_type: string;
    salary_min?: string | number | null;
    salary_currency?: string | null;
    job_url: string;
    source_key: string;
  };
  matchScore: number;
  matchReasons: string[];
};

type JobSource = { source_key: string; display_name: string; source_type: string };

type Application = {
  id: string;
  job_title: string;
  employer_name?: string | null;
  job_location?: string | null;
  job_url?: string | null;
  status: string;
  submission_mode: string;
  submitted_at?: string | null;
  updated_at: string;
};

type Permission = {
  id: string;
  consent_version: string;
  scope: {
    jobTitles?: string[];
    keywords?: string[];
    locations?: string[];
    workModes?: string[];
    employmentTypes?: string[];
    excludedEmployers?: string[];
    approvedSources?: string[];
    approvedProfileVersion?: string;
    minimumSalary?: number;
    salaryCurrency?: string;
  };
  max_applications_per_day: number;
  max_applications_per_week: number;
  status: "active" | "paused" | "revoked" | "expired";
  granted_at: string;
  expires_at?: string | null;
  paused_at?: string | null;
  revoked_at?: string | null;
};

let csrfToken: string | null = null;
async function request(path: string, method = "GET", body?: unknown) {
  const headers: Record<string,string> = {};
  if (body !== undefined) {
    if (!csrfToken) {
      const tokenResponse = await fetch(`${API_BASE}/auth/csrf`, { credentials: "include" });
      const tokenData = await tokenResponse.json().catch(() => null);
      if (!tokenResponse.ok || typeof tokenData?.token !== "string") throw new Error("Secure request setup failed.");
      csrfToken = tokenData.token;
    }
    headers["Content-Type"] = "application/json";
    headers["x-csrf-token"] = csrfToken as string;
  }
  const response = await fetch(`${API_BASE}${path}`, { method, credentials: "include", headers: body === undefined ? undefined : headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (response.status === 403 && body !== undefined) csrfToken = null;
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  return { response, data };
}
function splitList(value: string) {
  return value.split(",").map(item => item.trim()).filter(Boolean);
}

export default function ApplicantAutomation() {
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [matches, setMatches] = useState<JobMatch[]>([]);
  const [availableSources, setAvailableSources] = useState<JobSource[]>([]);
  const [jobTitles, setJobTitles] = useState("");
  const [keywords, setKeywords] = useState("");
  const [locations, setLocations] = useState("");
  const [sources, setSources] = useState("");
  const [workModes, setWorkModes] = useState<string[]>(["remote", "hybrid", "on_site"]);
  const [employmentTypes, setEmploymentTypes] = useState("full-time");
  const [excludedEmployers, setExcludedEmployers] = useState("");
  const [profileVersion, setProfileVersion] = useState("profile-v1");
  const [minimumSalary, setMinimumSalary] = useState("");
  const [salaryCurrency, setSalaryCurrency] = useState("INR");
  const [dailyLimit, setDailyLimit] = useState(3);
  const [weeklyLimit, setWeeklyLimit] = useState(10);
  const [expiresAt, setExpiresAt] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Configure your job preferences before enabling automatic applications.");
  const [manualJobTitle,setManualJobTitle]=useState("");
  const [manualEmployer,setManualEmployer]=useState("");
  const [manualLocation,setManualLocation]=useState("");
  const [manualUrl,setManualUrl]=useState("");
  const [manualStatuses,setManualStatuses]=useState<Record<string,string>>({});
  const [preferencesSaved,setPreferencesSaved]=useState(false);
  const [eventsByApplication,setEventsByApplication]=useState<Record<string,Array<{id:string;event_type:string;from_status:string|null;to_status:string|null;details:Record<string,unknown>;occurred_at:string}>>>({});

  const refresh = useCallback(async () => {
    const [permissionResult, applicationResult, sourcesResult, preferenceResult] = await Promise.all([
      request("/job-applications/automation-permissions"),
      request("/job-applications"),
      request("/job-applications/sources"),
      request("/job-preferences")
    ]);
    if (!permissionResult.response.ok) throw new Error(permissionResult.data?.error ?? "Could not load automation permissions.");
    if (!applicationResult.response.ok) throw new Error(applicationResult.data?.error ?? "Could not load application history.");
    const nextPermissions = (permissionResult.data?.permissions ?? []) as Permission[];
    setPermissions(nextPermissions);
    const nextSources = (sourcesResult.data?.sources ?? []) as JobSource[];
    setAvailableSources(nextSources);
    setApplications((applicationResult.data?.applications ?? []) as Application[]);
    const savedScope = preferenceResult.data?.preferences?.scope as Permission["scope"] | undefined;
    setPreferencesSaved(Boolean(savedScope));
    if (savedScope) {
      setJobTitles(savedScope.jobTitles?.join(", ") ?? "");
      setKeywords(savedScope.keywords?.join(", ") ?? "");
      setLocations(savedScope.locations?.join(", ") ?? "");
      setSources(savedScope.approvedSources?.join(", ") ?? "");
      setWorkModes(savedScope.workModes ?? ["remote","hybrid","on_site"]);
      setEmploymentTypes(savedScope.employmentTypes?.join(", ") ?? "full-time");
      setExcludedEmployers(savedScope.excludedEmployers?.join(", ") ?? "");
      setProfileVersion(savedScope.approvedProfileVersion ?? "profile-v1");
      setMinimumSalary(savedScope.minimumSalary?.toString() ?? "");
      setSalaryCurrency(savedScope.salaryCurrency ?? "INR");
      const matchResult = await request("/job-applications/matches");
      if (matchResult.response.ok) setMatches((matchResult.data?.matches ?? []) as JobMatch[]);
      else setMatches([]);
    } else {
      setMatches([]);
    }
  }, []);

  useEffect(() => {
    refresh().catch(error => setMessage(error instanceof Error ? error.message : "Could not load permissions."));
  }, [refresh]);

  async function recordManualApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      const {response,data}=await request("/job-applications/manual","POST",{jobTitle:manualJobTitle,employerName:manualEmployer,jobLocation:manualLocation,jobUrl:manualUrl||undefined});
      if(!response.ok) throw new Error(data?.error??"Could not record this application.");
      setManualJobTitle("");setManualEmployer("");setManualLocation("");setManualUrl("");
      await refresh();setMessage("Application recorded as manually submitted. This does not mean FutureChange submitted it.");
    } catch(error) {setMessage(error instanceof Error?error.message:"Could not record application.");}
    finally {setBusy(false);}
  }

  async function loadApplicationEvents(applicationId:string) {
    try {
      const {response,data}=await request("/job-applications/"+applicationId+"/events");
      if(!response.ok) throw new Error(data?.error??"Could not load application activity.");
      setEventsByApplication(current=>({...current,[applicationId]:data.events??[]}));
    } catch(error) {setMessage(error instanceof Error?error.message:"Could not load application activity.");}
  }

  async function updateManualStatus(applicationId:string) {
    const status=manualStatuses[applicationId];if(!status)return;
    setBusy(true);
    try {
      const {response,data}=await request("/job-applications/"+applicationId+"/status","POST",{status});
      if(!response.ok) throw new Error(data?.error??"Could not update application status.");
      await refresh();setMessage("Your reported application status was saved and an in-app notification was created.");
    } catch(error) {setMessage(error instanceof Error?error.message:"Could not update status.");}
    finally {setBusy(false);}
  }

  async function saveJobPreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const titles=splitList(jobTitles), places=splitList(locations);
    if(!titles.length||!places.length||!profileVersion.trim()){setMessage("Add at least one job title, preferred location and CV profile version.");return;}
    if(!workModes.length){setMessage("Select at least one work mode.");return;}
    setBusy(true);
    try {
      const scope:Permission["scope"]={jobTitles:titles,keywords:splitList(keywords),locations:places,workModes,employmentTypes:splitList(employmentTypes),excludedEmployers:splitList(excludedEmployers),approvedSources:splitList(sources),approvedProfileVersion:profileVersion.trim()};
      if(minimumSalary.trim()){const salary=Number(minimumSalary);if(!Number.isFinite(salary)||salary<0)throw new Error("Enter a valid minimum salary.");scope.minimumSalary=salary;scope.salaryCurrency=salaryCurrency;}
      const {response,data}=await request("/job-preferences","PUT",{scope});
      if(!response.ok)throw new Error(data?.error??"Could not save job preferences.");
      await refresh();setMessage("Job search preferences saved. Matching is available; no applications have been submitted.");
    }catch(error){setMessage(error instanceof Error?error.message:"Could not save job preferences.");}
    finally{setBusy(false);}
  }

  async function grantPermission(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!consent) {
      setMessage("Please read and confirm the advance-permission statement before continuing.");
      return;
    }
    const titles = splitList(jobTitles);
    const places = splitList(locations);
    const sourceList = splitList(sources);
    if (!titles.length || !places.length || !sourceList.length || !profileVersion.trim()) {
      setMessage("Add at least one job title, location, approved source and profile version.");
      return;
    }
    if (workModes.length === 0) {
      setMessage("Select at least one work mode: remote, hybrid or on-site.");
      return;
    }
    if (dailyLimit > weeklyLimit) {
      setMessage("Your daily application limit cannot exceed your weekly limit.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const scope: Permission["scope"] = {
        jobTitles: titles,
        keywords: splitList(keywords),
        locations: places,
        workModes: workModes as Array<"remote" | "hybrid" | "on_site">,
        employmentTypes: splitList(employmentTypes),
        excludedEmployers: splitList(excludedEmployers),
        approvedSources: sourceList,
        approvedProfileVersion: profileVersion.trim()
      };
      if (minimumSalary.trim()) {
        const salary = Number(minimumSalary);
        if (!Number.isFinite(salary) || salary < 0) throw new Error("Enter a valid minimum salary.");
        scope.minimumSalary = salary;
        scope.salaryCurrency = salaryCurrency;
      }
      const payload = {
        consentVersion: CONSENT_VERSION,
        consentConfirmed: true,
        scope,
        maxApplicationsPerDay: dailyLimit,
        maxApplicationsPerWeek: weeklyLimit,
        ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {})
      };
      const { response, data } = await request("/job-applications/automation-permissions", "POST", payload);
      if (!response.ok) throw new Error(data?.error ?? "Could not enable automation.");
      setConsent(false);
      await refresh();
      setMessage("Your authorization is saved. Approved-source job matching is available; automatic submissions remain disabled until the submission worker is connected.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save permission.");
    } finally {
      setBusy(false);
    }
  }

  async function changePermission(id: string, action: "pause" | "revoke") {
    setBusy(true);
    setMessage("");
    try {
      const { response, data } = await request(`/job-applications/automation-permissions/${id}/${action}`, "POST", {});
      if (!response.ok) throw new Error(data?.error ?? `Could not ${action} permission.`);
      await refresh();
      setMessage(action === "pause" ? "Permission paused. Future automation must not proceed under this permission." : "Permission revoked. Future automation must stop under this permission.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Permission update failed.");
    } finally {
      setBusy(false);
    }
  }

  function toggleMode(mode: string) {
    setWorkModes(current => current.includes(mode) ? current.filter(item => item !== mode) : [...current, mode]);
  }

  return (
    <section className="automation-panel">
      <div className="automation-heading">
        <p className="eyebrow">AI CAREER ASSISTANT</p>
        <h2>Job Search &amp; Application Tracker</h2>
        <p className="intro">Set your job preferences, discover relevant vacancies and keep your application history organized. Automatic employer submissions are not active yet.</p>
      </div>

      <div className="automation-notice">
        <strong>Current capability:</strong> Job matching, manual application tracking and in-app notifications are available. Saving job preferences does not authorize applications. Automatic employer submissions and employer-response ingestion are not active.
      </div>

      <div className="job-match-results">
        <div className="history-heading">
          <h3>Recommended job matches</h3>
          <span>{matches.length} matches</span>
        </div>
        {matches.length === 0 ? <p className="muted">No matching vacancies are currently available from your approved, verified sources. New matches will appear when supported sources provide eligible openings.</p> : matches.map(match => (
          <article className="application-card match-card" key={match.vacancy.id}>
            <div className="permission-card-top">
              <strong>{match.vacancy.title}</strong>
              <span className="match-score">{match.matchScore}% match</span>
            </div>
            <p>{match.vacancy.employer_name} · {match.vacancy.location || match.vacancy.work_mode.replace("_", " ")} · {match.vacancy.employment_type}</p>
            {match.vacancy.salary_min != null && <small>{match.vacancy.salary_min} {match.vacancy.salary_currency || ""}</small>}
            <ul>{match.matchReasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
            <a href={match.vacancy.job_url} target="_blank" rel="noreferrer">Review vacancy</a>
            <small>Source: {match.vacancy.source_key}. Matching is a recommendation only; no application has been submitted.</small>
          </article>
        ))}
      </div>

      <div className="application-history">
        <div className="history-heading">
          <h3>Your job applications</h3>
          <span>{applications.length} recent</span>
        </div>
        {applications.length === 0 ? <p className="muted">No applications have been recorded yet. Applications will appear here when the supported submission workflow is built.</p> : applications.map(application => (
          <article className="application-card" key={application.id}>
            <div className="permission-card-top">
              <strong>{application.job_title}</strong>
              <span className={`permission-status status-${application.status}`}>{application.status.replace(/_/g, " ")}</span>
            </div>
            <p>{application.employer_name || "Employer not listed"} · {application.job_location || "Location not listed"}</p>
            <small>Updated {new Date(application.updated_at).toLocaleString()} · {application.submission_mode === "advance_permission" ? "AI advance permission" : "Manual"}</small>
            {application.job_url && <a href={application.job_url} target="_blank" rel="noreferrer">View job posting</a>}
            <button type="button" className="secondary" onClick={()=>loadApplicationEvents(application.id)}>View activity history</button>
            {eventsByApplication[application.id] && <div className="application-events">{eventsByApplication[application.id].map(event=><p key={event.id}><strong>{event.event_type.replace(/_/g," ")}</strong>{event.to_status && " · "+event.to_status.replace(/_/g," ")}<small>{new Date(event.occurred_at).toLocaleString()}</small></p>)}</div>}
            {application.submission_mode === "manual" && <div className="resume-actions"><select aria-label={"Update status for "+application.job_title} value={manualStatuses[application.id]??""} onChange={e=>setManualStatuses(current=>({...current,[application.id]:e.target.value}))}><option value="">Update your reported status…</option><option value="received">Application received</option><option value="under_review">Under review</option><option value="interview_requested">Interview requested</option><option value="assessment_requested">Assessment requested</option><option value="selected">Selected</option><option value="rejected">Rejected</option><option value="withdrawn">Withdrawn</option></select><button type="button" className="secondary" disabled={busy||!manualStatuses[application.id]} onClick={()=>updateManualStatus(application.id)}>Save status</button></div>}
          </article>
        ))}
        <form className="automation-form" onSubmit={recordManualApplication}>
          <h4>Track an application you submitted yourself</h4>
          <p className="muted">Record an application after you submit it on the employer's website. This tracker does not submit applications for you.</p>
          <label>Job title</label><input value={manualJobTitle} onChange={e=>setManualJobTitle(e.target.value)} maxLength={240} required />
          <label>Employer</label><input value={manualEmployer} onChange={e=>setManualEmployer(e.target.value)} maxLength={200} />
          <label>Location</label><input value={manualLocation} onChange={e=>setManualLocation(e.target.value)} maxLength={240} />
          <label>Job posting URL (optional)</label><input type="url" value={manualUrl} onChange={e=>setManualUrl(e.target.value)} placeholder="https://…" />
          <button type="submit" disabled={busy||manualJobTitle.trim().length<2}>Record submitted application</button>
        </form>
      </div>

      <div className="permission-history">
        <h3>Your automation permissions</h3>
        {permissions.length === 0 ? <p className="muted">No automation permission has been created.</p> : permissions.map(permission => (
          <article className="permission-card" key={permission.id}>
            <div className="permission-card-top">
              <strong>{permission.scope.jobTitles?.join(", ") || "Job preferences"}</strong>
              <span className={`permission-status status-${permission.status}`}>{permission.status.replace("_", " ")}</span>
            </div>
            <p>{permission.scope.locations?.join(", ") || "No location"} · {permission.max_applications_per_day}/day · {permission.max_applications_per_week}/week</p>
            <small>Granted {new Date(permission.granted_at).toLocaleString()}</small>
            {permission.status === "active" && (
              <div className="permission-actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => changePermission(permission.id, "pause")}>Pause</button>
                <button type="button" className="danger" disabled={busy} onClick={() => changePermission(permission.id, "revoke")}>Revoke</button>
              </div>
            )}
          </article>
        ))}
      </div>

      <form className="automation-form" onSubmit={saveJobPreferences}>
        <h3>Save your job search preferences</h3>
        <label>Job titles (comma-separated)</label>
        <input value={jobTitles} onChange={event => setJobTitles(event.target.value)} placeholder="HR Assistant, Recruitment Coordinator" required />
        <label>Skills and keywords</label>
        <input value={keywords} onChange={event => setKeywords(event.target.value)} placeholder="recruitment, customer service, administration" />
        <label>Preferred locations (comma-separated)</label>
        <input value={locations} onChange={event => setLocations(event.target.value)} placeholder="Remote, Guwahati, Shillong" required />
        <label>Work mode</label>
        <div className="choice-row">
          {(["remote", "hybrid", "on_site"] as const).map(mode => (
            <label className="check-choice" key={mode}><input type="checkbox" checked={workModes.includes(mode)} onChange={() => toggleMode(mode)} /> {mode.replace("_", " ")}</label>
          ))}
        </div>
        <label>Employment types</label>
        <input value={employmentTypes} onChange={event => setEmploymentTypes(event.target.value)} placeholder="full-time, contract" />
        <label>Employers to exclude (comma-separated)</label>
        <input value={excludedEmployers} onChange={event => setExcludedEmployers(event.target.value)} placeholder="Optional" />
        <label>Approved job sources (optional)</label>
        {availableSources.length ? <div className="choice-row">{availableSources.map(source => <label className="check-choice" key={source.source_key}><input type="checkbox" checked={splitList(sources).includes(source.source_key)} onChange={event => setSources(current => event.target.checked ? [...splitList(current), source.source_key].join(", ") : splitList(current).filter(key => key !== source.source_key).join(", "))} /> {source.display_name}</label>)}</div> : <p className="muted">No approved sources are available yet. You can save your preferences now; matches will appear after a source is approved and jobs are imported.</p>}
        <label>CV / career profile version</label>
        <input value={profileVersion} onChange={event => setProfileVersion(event.target.value)} placeholder="profile-v1" required />
        <div className="form-grid">
          <div><label>Minimum salary (optional)</label><input type="number" min="0" value={minimumSalary} onChange={event => setMinimumSalary(event.target.value)} placeholder="No minimum" /></div>
          <div><label>Currency</label><select value={salaryCurrency} onChange={event => setSalaryCurrency(event.target.value)}><option value="INR">INR</option><option value="USD">USD</option><option value="GBP">GBP</option><option value="CAD">CAD</option><option value="AUD">AUD</option></select></div>
        </div>
        <button type="submit" disabled={busy}>{busy ? "Saving preferences…" : preferencesSaved ? "Update job preferences" : "Save job preferences"}</button>
      </form>
      <p className="session-note">Advance-application permission will be offered when supported employer submission integrations and their safety controls are ready. Any future permission remains limited to your approved filters and revocable at any time.</p>
      <p className="status-note" role="status">{message}</p>
    </section>
  );
}

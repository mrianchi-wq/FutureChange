import { FormEvent, useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";
type ProfileData = {
  headline: string;
  summary: string;
  location: string;
  desiredJobTitles: string[];
  preferredLocations: string[];
  workModes: string[];
  employmentTypes: string[];
  skills: string[];
  experience: Array<Record<string, unknown>>;
  education: Array<Record<string, unknown>>;
  certifications: Array<Record<string, unknown>>;
  languages: Array<Record<string, unknown>>;
  links: Array<Record<string, unknown>>;
};

const emptyProfile: ProfileData = {
  headline: "", summary: "", location: "",
  desiredJobTitles: [], preferredLocations: [], workModes: [],
  employmentTypes: [], skills: [], experience: [], education: [],
  certifications: [], languages: [], links: []
};

async function request(method: "GET" | "PUT", body?: unknown) {
  const response = await fetch(`${API_BASE}/career-profile`, {
    method, credentials: "include",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}
const split = (value: string) => value.split(",").map(item => item.trim()).filter(Boolean);

export default function CareerProfile() {
  const [profile, setProfile] = useState<ProfileData>(emptyProfile);
  const [version, setVersion] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Your career information is private and belongs to your account.");

  useEffect(() => {
    let active = true;
    request("GET").then(({ response, data }) => {
      if (!active) return;
      if (!response.ok) throw new Error(data?.error ?? "Could not load your career profile.");
      if (data?.profile) {
        setProfile({ ...emptyProfile, ...data.profile.profile_data });
        setVersion(data.profile.profile_version);
        setMessage("Your saved career profile is ready to edit.");
      }
    }).catch(error => {
      if (active) setMessage(error instanceof Error ? error.message : "Could not load your career profile.");
    });
    return () => { active = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const { response, data } = await request("PUT", { profile });
      if (!response.ok) throw new Error(data?.error ?? "Could not save your career profile.");
      setVersion(data.profile.profile_version);
      setMessage("Career profile saved securely. Your information remains under your account ownership.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save your career profile.");
    } finally { setBusy(false); }
  }

  return (
    <section className="automation-panel">
      <div className="automation-heading">
        <p className="eyebrow">YOUR PRIVATE CAREER DATA</p>
        <h2>Career Profile</h2>
        <p className="intro">Build the verified information FutureChange can use for career recommendations, CV preparation and job matching. Never add qualifications or experience you do not actually have.</p>
      </div>
      <form className="automation-form" onSubmit={save}>
        <label htmlFor="career-headline">Professional headline</label>
        <input id="career-headline" maxLength={160} value={profile.headline} onChange={e => setProfile(p => ({ ...p, headline: e.target.value }))} placeholder="e.g. Customer Support Associate" />
        <label htmlFor="career-summary">Professional summary</label>
        <textarea id="career-summary" rows={4} maxLength={3000} value={profile.summary} onChange={e => setProfile(p => ({ ...p, summary: e.target.value }))} placeholder="Summarize your real skills, experience and career goals." />
        <label htmlFor="career-location">Current location</label>
        <input id="career-location" maxLength={160} value={profile.location} onChange={e => setProfile(p => ({ ...p, location: e.target.value }))} placeholder="City, region, country" />
        <label htmlFor="career-titles">Desired job titles (comma separated)</label>
        <input id="career-titles" value={profile.desiredJobTitles.join(", ")} onChange={e => setProfile(p => ({ ...p, desiredJobTitles: split(e.target.value) }))} placeholder="Customer Support, Office Assistant" />
        <label htmlFor="career-places">Preferred locations (comma separated)</label>
        <input id="career-places" value={profile.preferredLocations.join(", ")} onChange={e => setProfile(p => ({ ...p, preferredLocations: split(e.target.value) }))} placeholder="Remote, Shillong, Guwahati" />
        <label htmlFor="career-skills">Skills (comma separated)</label>
        <input id="career-skills" value={profile.skills.join(", ")} onChange={e => setProfile(p => ({ ...p, skills: split(e.target.value) }))} placeholder="Communication, Excel, Customer service" />
        <label htmlFor="career-work-modes">Work modes</label>
        <div className="choice-row">
          {["remote", "hybrid", "on_site"].map(mode => (
            <label className="check-choice" key={mode}>
              <input type="checkbox" checked={profile.workModes.includes(mode)} onChange={e => setProfile(p => ({ ...p, workModes: e.target.checked ? [...p.workModes, mode] : p.workModes.filter(item => item !== mode) }))} />
              {mode.replace("_", " ")}
            </label>
          ))}
        </div>
        <label htmlFor="career-employment">Employment types (comma separated)</label>
        <input id="career-employment" value={profile.employmentTypes.join(", ")} onChange={e => setProfile(p => ({ ...p, employmentTypes: split(e.target.value) }))} placeholder="Full-time, part-time, contract" />
        <p className="muted">Profile version: {version ?? "Not saved yet"}. Experience, education, certifications and languages are preserved in your profile data and will receive dedicated editors in the next profile stage.</p>
        <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save Career Profile"}</button>
      </form>
      <p className="status-note" role="status">{message}</p>
    </section>
  );
}

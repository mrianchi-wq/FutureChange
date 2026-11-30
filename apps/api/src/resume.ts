import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

type ResumeData = {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  headline: string;
  summary: string;
  skills: string[];
  experience: Array<{ role: string; employer: string; location: string; startDate: string; endDate: string; details: string }>;
  education: Array<{ qualification: string; institution: string; year: string; details: string }>;
  certifications: Array<{ name: string; issuer: string; year: string }>;
};

const emptyResume: ResumeData = {
  fullName: "", email: "", phone: "", location: "", headline: "", summary: "",
  skills: [], experience: [], education: [], certifications: []
};

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
export function normalizeResume(value: unknown): ResumeData {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const list = <T extends Record<string, unknown>>(key: string, fields: string[], limits: number[]): T[] => {
    const input = Array.isArray(raw[key]) ? raw[key] as unknown[] : [];
    return input.slice(0, 30).map(item => {
      const source = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const result: Record<string, string> = {};
      fields.forEach((field, index) => { result[field] = cleanText(source[field], limits[index]); });
      return result as T;
    });
  };
  return {
    fullName: cleanText(raw.fullName, 160), email: cleanText(raw.email, 254),
    phone: cleanText(raw.phone, 40), location: cleanText(raw.location, 160),
    headline: cleanText(raw.headline, 180), summary: cleanText(raw.summary, 3000),
    skills: (Array.isArray(raw.skills) ? raw.skills : []).slice(0, 60).map(item => cleanText(item, 80)).filter(Boolean),
    experience: list("experience", ["role","employer","location","startDate","endDate","details"], [160,160,160,40,40,2000]),
    education: list("education", ["qualification","institution","year","details"], [180,180,40,1000]),
    certifications: list("certifications", ["name","issuer","year"], [180,180,40])
  };
}

export async function registerResumeRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get("/resume/profile", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const profile = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query(
        "SELECT id, profile_name, profile_data, version, created_at, updated_at FROM applicant_resume_profiles WHERE applicant_user_id = $1",
        [user.id]
      );
      return result.rows[0] ?? null;
    });
    return reply.send({ profile: profile ?? { profile_name: "My Resume", profile_data: emptyResume, version: 0 } });
  });

  app.post<{ Body: { jobDescription: string } }>("/resume/analyze", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: { body: { type: "object", additionalProperties: false, required: ["jobDescription"], properties: { jobDescription: { type: "string", minLength: 40, maxLength: 12000 } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const profile = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query("SELECT profile_data FROM applicant_resume_profiles WHERE applicant_user_id = $1", [user.id]);
      return result.rows[0]?.profile_data as ResumeData | undefined;
    });
    if (!profile) return reply.code(409).send({ error: "Save your CV before analyzing it." });
    const checks = [
      { label: "Contact details", weight: 15, ok: Boolean(profile.fullName && (profile.email || profile.phone)) },
      { label: "Professional headline", weight: 10, ok: Boolean(profile.headline) },
      { label: "Professional summary", weight: 15, ok: profile.summary.length >= 80 },
      { label: "Relevant skills", weight: 20, ok: profile.skills.length >= 3 },
      { label: "Work experience", weight: 20, ok: profile.experience.length > 0 },
      { label: "Education", weight: 10, ok: profile.education.length > 0 },
      { label: "Detailed achievements", weight: 10, ok: profile.experience.some(item => item.details.length >= 80) }
    ];
    const readinessScore = checks.reduce((score, item) => score + (item.ok ? item.weight : 0), 0);
    const words = request.body.jobDescription.toLocaleLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? [];
    const stop = new Set(["the","and","for","with","you","our","are","will","this","that","from","your","have","has","who","all","job","role","work","team","about","must","can","not","but","into","their","they","our","its","per"]);
    const keywords = [...new Set(words.filter(word => !stop.has(word)))].slice(0, 80);
    const resumeText = [profile.headline, profile.summary, ...profile.skills, ...profile.experience.flatMap(item => [item.role,item.employer,item.details]), ...profile.education.map(item => item.qualification + " " + item.details)].join(" ").toLocaleLowerCase();
    const matchedKeywords = keywords.filter(word => resumeText.includes(word));
    const matchScore = keywords.length ? Math.round(matchedKeywords.length / keywords.length * 100) : 0;
    const suggestions = checks.filter(item => !item.ok).map(item => "Add or improve: " + item.label + ".");
    const missingKeywords = keywords.filter(word => !resumeText.includes(word)).slice(0, 20);
    return reply.send({ readinessScore, matchScore, matchedKeywords, missingKeywords, checks, suggestions, disclaimer: "This is a transparent keyword and completeness check, not a guaranteed ATS score or hiring prediction. Only add skills and experience that are truthful." });
  });
  app.get("/resume/versions", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const versions = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query("SELECT id, version, profile_name, created_at FROM applicant_resume_profile_versions WHERE applicant_user_id = $1 ORDER BY version DESC LIMIT 50", [user.id]);
      return result.rows;
    });
    return reply.send({ versions });
  });
  app.post<{ Params: { version: string } }>("/resume/versions/:version/restore", {
    schema: { params: { type: "object", required: ["version"], properties: { version: { type: "string", pattern: "^[1-9][0-9]{0,8}$" } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const restored = await withUserTransaction(pool, user.id, async client => {
      const snapshot = await client.query("SELECT profile_id, profile_name, profile_data FROM applicant_resume_profile_versions WHERE applicant_user_id=$1 AND version=$2", [user.id, Number(request.params.version)]);
      if (!snapshot.rowCount) return null;
      const result = await client.query("UPDATE applicant_resume_profiles SET profile_name=$3, profile_data=$4::jsonb, version=version+1, updated_at=now() WHERE id=$1 AND applicant_user_id=$2 RETURNING id,profile_name,profile_data,version,created_at,updated_at", [snapshot.rows[0].profile_id,user.id,snapshot.rows[0].profile_name,JSON.stringify(snapshot.rows[0].profile_data)]);
      if (!result.rowCount) return null;
      const saved = result.rows[0];
      await client.query("INSERT INTO applicant_resume_profile_versions(profile_id,applicant_user_id,version,profile_name,profile_data) VALUES($1,$2,$3,$4,$5::jsonb)", [saved.id,user.id,saved.version,saved.profile_name,JSON.stringify(saved.profile_data)]);
      return saved;
    });
    if (!restored) return reply.code(404).send({ error: "That saved resume version was not found." });
    return reply.send({ profile: restored, restored: true });
  });

  app.put<{ Body: { profileName?: string; profileData?: unknown } }>("/resume/profile", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: {
      body: {
        type: "object", additionalProperties: false, required: ["profileData"],
        properties: {
          profileName: { type: "string", minLength: 1, maxLength: 120 },
          profileData: { type: "object", additionalProperties: true }
        }
      }
    }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const profileData = normalizeResume(request.body.profileData);
    if (!profileData.fullName) return reply.code(400).send({ error: "Your full name is required." });
    if (profileData.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profileData.email)) {
      return reply.code(400).send({ error: "Enter a valid email address." });
    }
    const profile = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query(
        `INSERT INTO applicant_resume_profiles (applicant_user_id, profile_name, profile_data)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (applicant_user_id) DO UPDATE
           SET profile_name = EXCLUDED.profile_name,
               profile_data = EXCLUDED.profile_data,
               version = applicant_resume_profiles.version + 1,
               updated_at = now()
         RETURNING id, profile_name, profile_data, version, created_at, updated_at`,
        [user.id, cleanText(request.body.profileName ?? "My Resume", 120) || "My Resume", JSON.stringify(profileData)]
      );
      const saved = result.rows[0];
      await client.query("INSERT INTO applicant_resume_profile_versions (profile_id, applicant_user_id, version, profile_name, profile_data) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (profile_id, version) DO NOTHING", [saved.id, user.id, saved.version, saved.profile_name, JSON.stringify(saved.profile_data)]);
      return saved;
    });
    return reply.send({ profile, saved: true });
  });
}

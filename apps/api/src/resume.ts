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
function normalizeResume(value: unknown): ResumeData {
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

  app.get("/resume/versions", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const versions = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query("SELECT id, version, profile_name, created_at FROM applicant_resume_profile_versions WHERE applicant_user_id = $1 ORDER BY version DESC LIMIT 50", [user.id]);
      return result.rows;
    });
    return reply.send({ versions });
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

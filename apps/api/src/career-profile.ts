import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

type CareerProfileBody = { profile: Record<string, unknown> };

const textList = (maxItems: number, maxLength: number) => ({
  type: "array",
  maxItems,
  items: { type: "string", minLength: 1, maxLength }
});

const profileSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "headline", "summary", "location", "desiredJobTitles",
    "preferredLocations", "workModes", "employmentTypes", "skills",
    "experience", "education", "certifications", "languages", "links"
  ],
  properties: {
    headline: { type: "string", maxLength: 160 },
    summary: { type: "string", maxLength: 3000 },
    location: { type: "string", maxLength: 160 },
    desiredJobTitles: textList(30, 120),
    preferredLocations: textList(30, 120),
    workModes: { type: "array", maxItems: 3, uniqueItems: true, items: { type: "string", enum: ["remote", "hybrid", "on_site"] } },
    employmentTypes: textList(10, 80),
    skills: textList(100, 80),
    experience: {
      type: "array", maxItems: 30,
      items: {
        type: "object", additionalProperties: false,
        required: ["title", "employer", "startDate", "description"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 160 },
          employer: { type: "string", minLength: 1, maxLength: 160 },
          location: { type: "string", maxLength: 160 },
          startDate: { type: "string", maxLength: 20 },
          endDate: { type: "string", maxLength: 20 },
          current: { type: "boolean" },
          description: { type: "string", maxLength: 3000 }
        }
      }
    },
    education: {
      type: "array", maxItems: 20,
      items: {
        type: "object", additionalProperties: false,
        required: ["institution", "qualification", "startDate"],
        properties: {
          institution: { type: "string", minLength: 1, maxLength: 200 },
          qualification: { type: "string", minLength: 1, maxLength: 160 },
          fieldOfStudy: { type: "string", maxLength: 160 },
          startDate: { type: "string", maxLength: 20 },
          endDate: { type: "string", maxLength: 20 },
          description: { type: "string", maxLength: 2000 }
        }
      }
    },
    certifications: {
      type: "array", maxItems: 30,
      items: {
        type: "object", additionalProperties: false,
        required: ["name", "issuer"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 160 },
          issuer: { type: "string", minLength: 1, maxLength: 160 },
          issueDate: { type: "string", maxLength: 20 },
          expiryDate: { type: "string", maxLength: 20 },
          credentialUrl: { type: "string", maxLength: 500, pattern: "^https://"}
        }
      }
    },
    languages: {
      type: "array", maxItems: 20,
      items: {
        type: "object", additionalProperties: false,
        required: ["name", "proficiency"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 80 },
          proficiency: { type: "string", enum: ["basic", "conversational", "professional", "fluent", "native"] }
        }
      }
    },
    links: {
      type: "array", maxItems: 20,
      items: {
        type: "object", additionalProperties: false,
        required: ["label", "url"],
        properties: {
          label: { type: "string", minLength: 1, maxLength: 80 },
          url: { type: "string", maxLength: 500, pattern: "^https://"}
        }
      }
    }
  }
} as const;

export async function registerCareerProfileRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get("/career-profile", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });

    const profile = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query(
        "SELECT profile_data, profile_version, created_at, updated_at FROM career_profiles WHERE user_id = $1",
        [user.id]
      );
      return result.rows[0] ?? null;
    });
    return reply.send({ profile });
  });

  app.put<{ Body: CareerProfileBody }>(
    "/career-profile",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["profile"],
          properties: { profile: profileSchema }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });

      const saved = await withUserTransaction(pool, user.id, async client => {
        const result = await client.query(
          `INSERT INTO career_profiles (user_id, profile_data)
           VALUES ($1, $2::jsonb)
           ON CONFLICT (user_id) DO UPDATE
             SET profile_data = EXCLUDED.profile_data,
                 profile_version = career_profiles.profile_version + 1,
                 updated_at = now()
           RETURNING profile_data, profile_version, created_at, updated_at`,
          [user.id, JSON.stringify(request.body.profile)]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'career_profile.saved', 'career_profile', $1, 'success')",
          [user.id]
        );
        return result.rows[0];
      });
      return reply.send({ profile: saved });
    }
  );
}

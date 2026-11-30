import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";
import { rankVacancies, type JobMatchScope, type VacancyCandidate } from "./job-matching.js";
import { createApplicantNotification } from "./notification-service.js";

export const JOB_AGENT_CONSENT_VERSION = "advance-application-v1";

type AutomationScope = {
  jobTitles: string[];
  keywords: string[];
  locations: string[];
  workModes: Array<"remote" | "hybrid" | "on_site">;
  employmentTypes: string[];
  excludedEmployers: string[];
  approvedSources: string[];
  approvedProfileVersion: string;
  minimumSalary?: number;
  salaryCurrency?: string;
};

type PermissionBody = {
  consentVersion: string;
  consentConfirmed: boolean;
  scope: AutomationScope;
  maxApplicationsPerDay: number;
  maxApplicationsPerWeek: number;
  expiresAt?: string;
};

const scopeSchema = {
  type: "object",
  additionalProperties: false,
  required: ["jobTitles", "keywords", "locations", "workModes", "employmentTypes", "excludedEmployers", "approvedSources", "approvedProfileVersion"],
  properties: {
    jobTitles: { type: "array", minItems: 1, maxItems: 30, items: { type: "string", minLength: 1, maxLength: 120 } },
    keywords: { type: "array", maxItems: 50, items: { type: "string", minLength: 1, maxLength: 80 } },
    locations: { type: "array", minItems: 1, maxItems: 30, items: { type: "string", minLength: 1, maxLength: 120 } },
    workModes: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: ["remote", "hybrid", "on_site"] } },
    employmentTypes: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1, maxLength: 60 } },
    excludedEmployers: { type: "array", maxItems: 100, items: { type: "string", minLength: 1, maxLength: 160 } },
    approvedSources: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{1,79}$" } },
    approvedProfileVersion: { type: "string", minLength: 1, maxLength: 80 },
    minimumSalary: { type: "number", minimum: 0 },
    salaryCurrency: { type: "string", pattern: "^[A-Z]{3}$" }
  }
} as const;

export async function registerJobApplicationRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get("/job-preferences", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const preferences = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query("SELECT scope,updated_at FROM applicant_job_preferences WHERE applicant_user_id=$1", [user.id]);
      return result.rows[0] ?? null;
    });
    return reply.send({ preferences });
  });

  app.put<{ Body: { scope: AutomationScope } }>("/job-preferences", {
    config: { rateLimit: { max: 20, timeWindow: "1 hour" } },
    schema: { body: { type: "object", additionalProperties: false, required: ["scope"], properties: { scope: { ...scopeSchema, properties: { ...scopeSchema.properties, approvedSources: { type: "array", maxItems: 20, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{1,79}$" } } } } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const scope = request.body.scope;
    if (scope.minimumSalary !== undefined && !scope.salaryCurrency) return reply.code(400).send({ error: "A three-letter currency is required when a minimum salary is set." });
    if (scope.approvedSources.length) {
      const approved = await pool.query("SELECT source_key FROM job_source_registry WHERE status='approved' AND terms_reviewed_at IS NOT NULL AND source_key=ANY($1::text[])", [scope.approvedSources]);
      const approvedKeys = new Set(approved.rows.map(row => row.source_key));
      if (scope.approvedSources.some(key => !approvedKeys.has(key))) return reply.code(400).send({ error: "Select only job sources that have been approved by the Master Owner." });
    }
    const preferences = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query(
        "INSERT INTO applicant_job_preferences(applicant_user_id,scope) VALUES($1,$2::jsonb) ON CONFLICT(applicant_user_id) DO UPDATE SET scope=EXCLUDED.scope,updated_at=now() RETURNING scope,updated_at",
        [user.id, JSON.stringify(scope)]
      );
      return result.rows[0];
    });
    return reply.send({ preferences, saved: true });
  });


  app.get("/job-applications/sources", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const result = await pool.query(
      "SELECT source_key, display_name, source_type FROM job_source_registry WHERE status='approved' AND terms_reviewed_at IS NOT NULL ORDER BY display_name"
    );
    return reply.send({ sources: result.rows });
  });

  app.get(
    "/job-applications/matches",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });

      const result = await withUserTransaction(pool, user.id, async client => {
        const preferenceResult = await client.query(
          "SELECT scope FROM applicant_job_preferences WHERE applicant_user_id=$1",
          [user.id]
        );
        const preference = preferenceResult.rows[0];
        if (!preference) return { preferences: null, matches: [] as unknown[] };

        const scope = preference.scope as JobMatchScope;
        const candidatesResult = await client.query(
          `SELECT v.id, v.source_key, v.title, v.employer_name, v.location,
                  v.work_mode, v.employment_type, v.description, v.keywords,
                  v.salary_min, v.salary_currency, v.job_url, v.source_verified_at
             FROM job_vacancies v
             JOIN job_source_registry s ON s.source_key = v.source_key
            WHERE v.status = 'open'
              AND s.status = 'approved'
              AND s.terms_reviewed_at IS NOT NULL
              AND v.source_verified_at >= now() - interval '30 days'
              AND (v.expires_at IS NULL OR v.expires_at > now())
              AND v.source_key = ANY($1::text[])
            ORDER BY v.updated_at DESC
            LIMIT 200`,
          [scope.approvedSources]
        );
        const matches = rankVacancies(scope, candidatesResult.rows as VacancyCandidate[])
          .slice(0, 50)
          .map(match => ({
            vacancy: match.vacancy,
            matchScore: match.score,
            matchReasons: match.reasons
          }));
        return { preferences: preference, matches };
      });

      if (!result.preferences) {
        return reply.code(409).send({ error: "Save your job search preferences before requesting matches." });
      }
      return reply.send({
        matches: result.matches,
        count: result.matches.length,
        generatedAt: new Date().toISOString(),
        submissionEnabled: false
      });
    }
  );

  app.get<{ Querystring: { status?: string } }>(
    "/job-applications",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["draft","queued","submitted","received","under_review","interview_requested","assessment_requested","selected","rejected","withdrawn","blocked","failed","status_unknown"] }
          }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const applications = await withUserTransaction(pool, user.id, async client => {
        const result = await client.query(
          `SELECT id, source_key, external_job_id, job_title, employer_name,
                  job_location, job_url, status, submission_mode, submitted_at,
                  external_confirmation_ref, status_source, created_at, updated_at
             FROM job_application_records
            WHERE applicant_user_id = $1
              AND ($2::text IS NULL OR status = $2)
            ORDER BY updated_at DESC
            LIMIT 100`,
          [user.id, request.query.status ?? null]
        );
        return result.rows;
      });
      return reply.send({ applications });
    }
  );

  app.get<{ Params: { applicationId: string } }>(
    "/job-applications/:applicationId/events",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["applicationId"],
          properties: { applicationId: { type: "string", format: "uuid" } }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const events = await withUserTransaction(pool, user.id, async client => {
        const owned = await client.query(
          "SELECT id FROM job_application_records WHERE id = $1 AND applicant_user_id = $2",
          [request.params.applicationId, user.id]
        );
        if (!owned.rowCount) return null;
        const result = await client.query(
          `SELECT id, event_type, from_status, to_status, source_key, details, occurred_at
             FROM job_application_events
            WHERE application_id = $1 AND applicant_user_id = $2
            ORDER BY occurred_at DESC
            LIMIT 100`,
          [request.params.applicationId, user.id]
        );
        return result.rows;
      });
      if (!events) return reply.code(404).send({ error: "Application not found for this account." });
      return reply.send({ events });
    }
  );


  app.post<{ Body: { jobTitle: string; employerName?: string; jobLocation?: string; jobUrl?: string } }>("/job-applications/manual", {
    config: { rateLimit: { max: 20, timeWindow: "1 hour" } },
    schema: { body: { type: "object", additionalProperties: false, required: ["jobTitle"], properties: { jobTitle: { type: "string", minLength: 2, maxLength: 240 }, employerName: { type: "string", maxLength: 200 }, jobLocation: { type: "string", maxLength: 240 }, jobUrl: { type: "string", pattern: "^https?://", maxLength: 2048 } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const idempotencyKey = "manual:" + randomUUID();
    const application = await withUserTransaction(pool, user.id, async client => {
      const inserted = await client.query(
        "INSERT INTO job_application_records(applicant_user_id,source_key,job_title,employer_name,job_location,job_url,status,submission_mode,idempotency_key,submitted_at,status_source) VALUES($1,'manual',$2,$3,$4,$5,'submitted','manual',$6,now(),'applicant_reported') RETURNING id,job_title,employer_name,job_location,job_url,status,submission_mode,submitted_at,updated_at",
        [user.id,request.body.jobTitle.trim(),request.body.employerName?.trim()||null,request.body.jobLocation?.trim()||null,request.body.jobUrl||null,idempotencyKey]
      );
      const row = inserted.rows[0];
      await client.query("INSERT INTO job_application_events(application_id,applicant_user_id,event_type,to_status,source_key,details) VALUES($1,$2,'manual_application_recorded','submitted','manual',$3::jsonb)",[row.id,user.id,JSON.stringify({reportedBy:"applicant"})]);
      await createApplicantNotification(client,user.id,"application","Application added to your tracker",row.job_title+" was recorded as submitted based on your report.",{applicationId:row.id,status:"submitted"});
      return row;
    });
    return reply.code(201).send({ application });
  });

  app.post<{ Params: { applicationId: string }; Body: { status: string; note?: string } }>("/job-applications/:applicationId/status", {
    config: { rateLimit: { max: 30, timeWindow: "1 hour" } },
    schema: {
      params: { type: "object", required: ["applicationId"], properties: { applicationId: { type: "string", format: "uuid" } } },
      body: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "string", enum: ["received","under_review","interview_requested","assessment_requested","selected","rejected","withdrawn"] }, note: { type: "string", maxLength: 2000 } } }
    }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const result = await withUserTransaction(pool, user.id, async client => {
      const updated = await client.query(
        "UPDATE job_application_records SET status=$3,status_source='applicant_reported',submitted_at=COALESCE(submitted_at,now()),updated_at=now() WHERE id=$1 AND applicant_user_id=$2 AND submission_mode='manual' RETURNING id,job_title,status,updated_at",
        [request.params.applicationId,user.id,request.body.status]
      );
      if (!updated.rowCount) return null;
      const row = updated.rows[0];
      await client.query("INSERT INTO job_application_events(application_id,applicant_user_id,event_type,to_status,source_key,details) VALUES($1,$2,'applicant_status_update',$3,'manual',$4::jsonb)",[row.id,user.id,request.body.status,JSON.stringify({reportedBy:"applicant",note:(request.body.note??"").trim()})]);
      await createApplicantNotification(client,user.id,"application","Application status updated",row.job_title+" is now marked: "+request.body.status.replace(/_/g," ")+".",{applicationId:row.id,status:request.body.status});
      return row;
    });
    if (!result) return reply.code(404).send({ error: "Manually tracked application not found for this account." });
    return reply.send({ application: result, statusSource: "applicant_reported" });
  });

  app.get("/job-applications/automation-permissions", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });

    const permissions = await withUserTransaction(pool, user.id, async client => {
      const expired = await client.query(
        `UPDATE applicant_automation_permissions
            SET status = 'expired'
          WHERE applicant_user_id = $1 AND status = 'active'
            AND expires_at IS NOT NULL AND expires_at <= now()
          RETURNING id`,
        [user.id]
      );
      for (const row of expired.rows) {
        await client.query(
          `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome)
           VALUES ($1, 'job_agent.permission.expired', 'automation_permission', $2, 'success')`,
          [user.id, row.id]
        );
      }
      const result = await client.query(
        `SELECT id, consent_version, scope, max_applications_per_day,
                max_applications_per_week, status, granted_at, expires_at,
                paused_at, revoked_at
           FROM applicant_automation_permissions
          WHERE applicant_user_id = $1
          ORDER BY granted_at DESC
          LIMIT 20`,
        [user.id]
      );
      return result.rows;
    });
    return reply.send({ permissions });
  });

  app.post<{ Body: PermissionBody }>(
    "/job-applications/automation-permissions",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["consentVersion", "consentConfirmed", "scope", "maxApplicationsPerDay", "maxApplicationsPerWeek"],
          properties: {
            consentVersion: { type: "string", const: JOB_AGENT_CONSENT_VERSION },
            consentConfirmed: { type: "boolean", const: true },
            scope: scopeSchema,
            maxApplicationsPerDay: { type: "integer", minimum: 1, maximum: 100 },
            maxApplicationsPerWeek: { type: "integer", minimum: 1, maximum: 500 },
            expiresAt: { type: "string", format: "date-time" }
          }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      if (request.body.maxApplicationsPerDay > request.body.maxApplicationsPerWeek) {
        return reply.code(400).send({ error: "The daily application limit cannot exceed the weekly limit." });
      }
      if (request.body.scope.minimumSalary !== undefined && !request.body.scope.salaryCurrency) {
        return reply.code(400).send({ error: "A three-letter currency is required when a minimum salary is set." });
      }
      if (request.body.expiresAt && (!Number.isFinite(Date.parse(request.body.expiresAt)) || Date.parse(request.body.expiresAt) <= Date.now())) {
        return reply.code(400).send({ error: "Permission expiry must be a future date and time." });
      }

      try {
        const permission = await withUserTransaction(pool, user.id, async client => {
          const expired = await client.query(
            `UPDATE applicant_automation_permissions
                SET status = 'expired'
              WHERE applicant_user_id = $1 AND status = 'active'
                AND expires_at IS NOT NULL AND expires_at <= now()
              RETURNING id`,
            [user.id]
          );
          for (const row of expired.rows) {
            await client.query(
              `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome)
               VALUES ($1, 'job_agent.permission.expired', 'automation_permission', $2, 'success')`,
              [user.id, row.id]
            );
          }
          const inserted = await client.query(
            `INSERT INTO applicant_automation_permissions
              (applicant_user_id, consent_version, scope, max_applications_per_day,
               max_applications_per_week, expires_at)
             VALUES ($1, $2, $3::jsonb, $4, $5, $6)
             RETURNING id, consent_version, scope, max_applications_per_day,
                       max_applications_per_week, status, granted_at, expires_at`,
            [
              user.id,
              JOB_AGENT_CONSENT_VERSION,
              JSON.stringify(request.body.scope),
              request.body.maxApplicationsPerDay,
              request.body.maxApplicationsPerWeek,
              request.body.expiresAt ?? null
            ]
          );
          const created = inserted.rows[0];
          await client.query(
            `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata)
             VALUES ($1, 'job_agent.permission.granted', 'automation_permission', $2, 'success', $3::jsonb)`,
            [user.id, created.id, JSON.stringify({
              consentVersion: JOB_AGENT_CONSENT_VERSION,
              maxApplicationsPerDay: request.body.maxApplicationsPerDay,
              maxApplicationsPerWeek: request.body.maxApplicationsPerWeek
            })]
          );
          return created;
        });
        return reply.code(201).send({ permission });
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          return reply.code(409).send({ error: "An active automation permission already exists. Pause or revoke it before granting a new one." });
        }
        throw error;
      }
    }
  );

  app.post<{ Params: { permissionId: string } }>(
    "/job-applications/automation-permissions/:permissionId/pause",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: { params: { type: "object", additionalProperties: false, required: ["permissionId"], properties: { permissionId: { type: "string", format: "uuid" } } } }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const permission = await withUserTransaction(pool, user.id, async client => {
        const updated = await client.query(
          `UPDATE applicant_automation_permissions
              SET status = 'paused', paused_at = now()
            WHERE id = $1 AND applicant_user_id = $2 AND status = 'active'
              AND (expires_at IS NULL OR expires_at > now())
            RETURNING id, status, paused_at`,
          [request.params.permissionId, user.id]
        );
        const row = updated.rows[0];
        if (row) await client.query(
          `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome)
           VALUES ($1, 'job_agent.permission.paused', 'automation_permission', $2, 'success')`,
          [user.id, row.id]
        );
        if (row) await createApplicantNotification(client,user.id,"automation","Application automation paused","No further applications can be submitted under this permission until you resume or grant a new permission.",{permissionId:row.id});
        return row;
      });
      if (!permission) return reply.code(404).send({ error: "Active permission not found for this account." });
      return reply.send({ permission });
    }
  );

  app.post<{ Params: { permissionId: string } }>(
    "/job-applications/automation-permissions/:permissionId/revoke",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: { params: { type: "object", additionalProperties: false, required: ["permissionId"], properties: { permissionId: { type: "string", format: "uuid" } } } }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const permission = await withUserTransaction(pool, user.id, async client => {
        const updated = await client.query(
          `UPDATE applicant_automation_permissions
              SET status = 'revoked', revoked_at = now()
            WHERE id = $1 AND applicant_user_id = $2 AND status IN ('active','paused')
            RETURNING id, status, revoked_at`,
          [request.params.permissionId, user.id]
        );
        const row = updated.rows[0];
        if (row) await client.query(
          `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome)
           VALUES ($1, 'job_agent.permission.revoked', 'automation_permission', $2, 'success')`,
          [user.id, row.id]
        );
        if (row) await createApplicantNotification(client,user.id,"automation","Application automation permission revoked","Your advance-application permission has been revoked. Future automated submissions are not authorized.",{permissionId:row.id});
        return row;
      });
      if (!permission) return reply.code(404).send({ error: "Permission not found or already inactive." });
      return reply.send({ permission });
    }
  );
}

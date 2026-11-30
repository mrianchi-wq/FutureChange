import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

type CreateOrganizationBody = {
  name: string;
  organizationType: "agency" | "business" | "enterprise";
};
type InviteBody = { email: string; role: "admin" | "member" | "viewer" };
type AcceptInviteBody = { token: string };

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}
function tokenDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function validEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function requireWorkspaceManager(
  client: PoolClient,
  workspaceId: string,
  userId: string
): Promise<"owner" | "admin" | null> {
  const result = await client.query<{ role: "owner" | "admin" }>(
    `SELECT m.role
       FROM workspace_memberships m
       JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.workspace_id = $1
        AND m.user_id = $2
        AND m.status = 'active'
        AND m.role IN ('owner','admin')
        AND w.workspace_type <> 'personal'
      LIMIT 1`,
    [workspaceId, userId]
  );
  return result.rows[0]?.role ?? null;
}

export async function registerTenantRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get("/workspaces", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });

    const workspaces = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query(
        `SELECT w.id, w.workspace_type, w.name, w.organization_id,
                o.name AS organization_name, m.role AS membership_role
           FROM workspaces w
           LEFT JOIN organizations o ON o.id = w.organization_id
           LEFT JOIN workspace_memberships m
             ON m.workspace_id = w.id
            AND m.user_id = $1
            AND m.status = 'active'
          WHERE (w.workspace_type = 'personal' AND w.owner_user_id = $1)
             OR m.id IS NOT NULL
          ORDER BY w.created_at ASC`,
        [user.id]
      );
      return result.rows;
    });
    return reply.send({ workspaces });
  });

  app.post<{ Body: CreateOrganizationBody }>(
    "/organizations",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "organizationType"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            organizationType: { type: "string", enum: ["agency", "business", "enterprise"] }
          }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const name = request.body.name.trim();
      if (name.length < 2) return reply.code(400).send({ error: "Organization name must contain at least two characters." });

      const organization = await withUserTransaction(pool, user.id, async client => {
        const created = await client.query<{ id: string }>(
          "INSERT INTO organizations (name, organization_type, created_by_user_id) VALUES ($1, $2, $3) RETURNING id",
          [name, request.body.organizationType, user.id]
        );
        const organizationId = created.rows[0].id;
        const workspace = await client.query<{ id: string }>(
          "INSERT INTO workspaces (workspace_type, name, organization_id) VALUES ($1, $2, $3) RETURNING id",
          [request.body.organizationType, name, organizationId]
        );
        await client.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role, status) VALUES ($1, $2, 'owner', 'active')",
          [workspace.rows[0].id, user.id]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'organization.created', 'organization', $2, 'success')",
          [user.id, organizationId]
        );
        return { id: organizationId, workspaceId: workspace.rows[0].id, name, organizationType: request.body.organizationType, membershipRole: "owner" };
      });
      return reply.code(201).send({ organization });
    }
  );

  app.get<{Params:{workspaceId:string}}>("/workspaces/:workspaceId/members",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const members=await withUserTransaction(pool,user.id,async client=>{
      const access=await client.query("SELECT id FROM workspace_memberships WHERE workspace_id=$1 AND user_id=$2 AND status='active'",[request.params.workspaceId,user.id]);
      if(!access.rowCount)return null;
      const result=await client.query("SELECT m.user_id,m.role,m.status,m.joined_at,u.display_name,u.email FROM workspace_memberships m JOIN app_users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,m.joined_at",[request.params.workspaceId]);
      return result.rows;
    });
    if(!members)return reply.code(404).send({error:"Workspace not found or access denied."});
    return reply.send({members});
  });

  app.get<{Params:{workspaceId:string}}>("/workspaces/:workspaceId/invitations",{
    schema:{params:{type:"object",required:["workspaceId"],properties:{workspaceId:{type:"string",format:"uuid"}}}}
  },async(request,reply)=>{
    const user=await loadSession(pool,request);if(!user)return reply.code(401).send({error:"Authentication required."});
    const invitations=await withUserTransaction(pool,user.id,async client=>{
      const authority=await requireWorkspaceManager(client,request.params.workspaceId,user.id);if(!authority)return null;
      const result=await client.query("SELECT id,invited_email,invited_role,expires_at,accepted_at,revoked_at,created_at FROM workspace_invitations WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 50",[request.params.workspaceId]);
      return result.rows;
    });
    if(!invitations)return reply.code(403).send({error:"Workspace owner or admin permission is required."});
    return reply.send({invitations});
  });

  app.post<{ Params: { workspaceId: string }; Body: InviteBody }>(
    "/workspaces/:workspaceId/invitations",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: {
        params: { type: "object", additionalProperties: false, required: ["workspaceId"], properties: { workspaceId: { type: "string", format: "uuid" } } },
        body: {
          type: "object", additionalProperties: false, required: ["email", "role"],
          properties: {
            email: { type: "string", minLength: 3, maxLength: 254 },
            role: { type: "string", enum: ["admin", "member", "viewer"] }
          }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const email = normalizeEmail(request.body.email);
      if (!validEmail(email)) return reply.code(400).send({ error: "A valid invitation email is required." });

      const rawToken = randomBytes(32).toString("hex");
      try {
        const invitation = await withUserTransaction(pool, user.id, async client => {
          const authority = await requireWorkspaceManager(client, request.params.workspaceId, user.id);
          if (!authority || (request.body.role === "admin" && authority !== "owner")) {
            await client.query(
              "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'workspace.invitation.denied', 'workspace', $2, 'denied')",
              [user.id, request.params.workspaceId]
            );
            return null;
          }
          const existingMember = await client.query(
            `SELECT 1 FROM workspace_memberships m
              WHERE m.workspace_id = $1 AND m.status = 'active'
                AND EXISTS (SELECT 1 FROM app_users u WHERE u.id = m.user_id AND lower(u.email) = $2)
              LIMIT 1`,
            [request.params.workspaceId, email]
          );
          if (existingMember.rowCount) return { conflict: true as const };
          const inserted = await client.query<{ id: string; expires_at: string }>(
            `INSERT INTO workspace_invitations
              (workspace_id, invited_email, invited_role, invited_by_user_id, token_hash, expires_at)
             VALUES ($1, $2, $3, $4, $5, now() + interval '7 days')
             RETURNING id, expires_at`,
            [request.params.workspaceId, email, request.body.role, user.id, tokenDigest(rawToken)]
          );
          await client.query(
            "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1, 'workspace.invitation.created', 'workspace_invitation', $2, 'success', $3::jsonb)",
            [user.id, inserted.rows[0].id, JSON.stringify({ role: request.body.role })]
          );
          return { id: inserted.rows[0].id, expiresAt: inserted.rows[0].expires_at };
        });
        if (!invitation) return reply.code(403).send({ error: "You do not have permission to invite members with that role." });
        if ("conflict" in invitation) return reply.code(409).send({ error: "That email already has active workspace membership." });
        return reply.code(201).send({
          invitation: { id: invitation.id, email, role: request.body.role, expiresAt: invitation.expiresAt, token: rawToken },
          delivery: "Share this one-time invitation token securely with the invited person. Email delivery is not configured."
        });
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          return reply.code(409).send({ error: "A pending invitation already exists for that email." });
        }
        throw error;
      }
    }
  );

  app.post<{ Body: AcceptInviteBody }>(
    "/workspace-invitations/accept",
    {
      config: { rateLimit: { max: 8, timeWindow: "15 minutes" } },
      schema: {
        body: {
          type: "object", additionalProperties: false, required: ["token"],
          properties: { token: { type: "string", pattern: "^[a-f0-9]{64}$" } }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const result = await withUserTransaction(pool, user.id, async client => {
        const invitation = await client.query<{
          id: string; workspace_id: string; invited_email: string; invited_role: "admin" | "member" | "viewer";
        }>(
          `SELECT id, workspace_id, invited_email, invited_role
             FROM workspace_invitations
            WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL
              AND expires_at > now()
            FOR UPDATE`,
          [tokenDigest(request.body.token)]
        );
        const row = invitation.rows[0];
        if (!row || normalizeEmail(user.email) !== normalizeEmail(row.invited_email)) return null;

        const existing = await client.query(
          "SELECT status FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE",
          [row.workspace_id, user.id]
        );
        if (existing.rowCount) return { conflict: true as const };

        await client.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role, status) VALUES ($1, $2, $3, 'active')",
          [row.workspace_id, user.id, row.invited_role]
        );
        await client.query("UPDATE workspace_invitations SET accepted_at = now() WHERE id = $1", [row.id]);
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'workspace.invitation.accepted', 'workspace_invitation', $2, 'success')",
          [user.id, row.id]
        );
        return { workspaceId: row.workspace_id, role: row.invited_role };
      });
      if (!result) return reply.code(404).send({ error: "Invitation is invalid, expired, revoked, or not addressed to this account." });
      if ("conflict" in result) return reply.code(409).send({ error: "This account already has a membership record for the workspace." });
      return reply.code(200).send({ membership: result });
    }
  );

  app.delete<{ Params: { workspaceId: string; invitationId: string } }>(
    "/workspaces/:workspaceId/invitations/:invitationId",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: {
        params: {
          type: "object", additionalProperties: false, required: ["workspaceId", "invitationId"],
          properties: { workspaceId: { type: "string", format: "uuid" }, invitationId: { type: "string", format: "uuid" } }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const revoked = await withUserTransaction(pool, user.id, async client => {
        const authority = await requireWorkspaceManager(client, request.params.workspaceId, user.id);
        if (!authority) return false;
        const update = await client.query(
          `UPDATE workspace_invitations SET revoked_at = now()
            WHERE id = $1 AND workspace_id = $2
              AND accepted_at IS NULL AND revoked_at IS NULL
            RETURNING id`,
          [request.params.invitationId, request.params.workspaceId]
        );
        if (update.rowCount) {
          await client.query(
            "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'workspace.invitation.revoked', 'workspace_invitation', $2, 'success')",
            [user.id, request.params.invitationId]
          );
        }
        return Boolean(update.rowCount);
      });
      if (!revoked) return reply.code(404).send({ error: "Invitation not found or you do not have permission to revoke it." });
      return reply.code(200).send({ revoked: true });
    }
  );
  app.post<{
    Body: { organizationId: string; resourceType: string; resourceId: string; purpose: string; expiresAt?: string };
  }>(
    "/data-access-grants",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object", additionalProperties: false,
          required: ["organizationId", "resourceType", "resourceId", "purpose"],
          properties: {
            organizationId: { type: "string", format: "uuid" },
            resourceType: { type: "string", minLength: 1, maxLength: 80 },
            resourceId: { type: "string", format: "uuid" },
            purpose: { type: "string", minLength: 5, maxLength: 500 },
            expiresAt: { type: "string", format: "date-time" }
          }
        }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      if (request.body.expiresAt && Date.parse(request.body.expiresAt) <= Date.now()) {
        return reply.code(400).send({ error: "Grant expiry must be in the future." });
      }
      const grant = await withUserTransaction(pool, user.id, async client => {
        const organization = await client.query(
          "SELECT id FROM organizations WHERE id = $1",
          [request.body.organizationId]
        );
        if (!organization.rowCount) return null;
        const created = await client.query<{ id: string; granted_at: string; expires_at: string | null }>(
          `INSERT INTO data_access_grants
            (individual_user_id, organization_id, resource_type, resource_id, purpose, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, granted_at, expires_at`,
          [user.id, request.body.organizationId, request.body.resourceType.trim(), request.body.resourceId, request.body.purpose.trim(), request.body.expiresAt ?? null]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1, 'data_access.granted', 'data_access_grant', $2, 'success', $3::jsonb)",
          [user.id, created.rows[0].id, JSON.stringify({ organizationId: request.body.organizationId, resourceType: request.body.resourceType.trim(), purpose: request.body.purpose.trim() })]
        );
        return created.rows[0];
      });
      if (!grant) return reply.code(404).send({ error: "Organization not found." });
      return reply.code(201).send({ grant });
    }
  );

  app.get("/data-access-grants", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const grants = await withUserTransaction(pool, user.id, async client => {
      const result = await client.query(
        `SELECT g.id, g.organization_id, o.name AS organization_name,
                g.resource_type, g.resource_id, g.purpose, g.granted_at,
                g.expires_at, g.revoked_at
           FROM data_access_grants g
           JOIN organizations o ON o.id = g.organization_id
          WHERE g.individual_user_id = $1
          ORDER BY g.granted_at DESC`,
        [user.id]
      );
      return result.rows;
    });
    return reply.send({ grants });
  });

  app.delete<{ Params: { grantId: string } }>(
    "/data-access-grants/:grantId",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: {
        params: { type: "object", additionalProperties: false, required: ["grantId"], properties: { grantId: { type: "string", format: "uuid" } } }
      }
    },
    async (request, reply) => {
      const user = await loadSession(pool, request);
      if (!user) return reply.code(401).send({ error: "Authentication required." });
      const revoked = await withUserTransaction(pool, user.id, async client => {
        const update = await client.query<{ id: string; organization_id: string }>(
          `UPDATE data_access_grants SET revoked_at = now()
            WHERE id = $1 AND individual_user_id = $2 AND revoked_at IS NULL
            RETURNING id, organization_id`,
          [request.params.grantId, user.id]
        );
        if (!update.rowCount) return false;
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'data_access.revoked', 'data_access_grant', $2, 'success')",
          [user.id, update.rows[0].id]
        );
        return true;
      });
      if (!revoked) return reply.code(404).send({ error: "Access grant not found." });
      return reply.code(200).send({ revoked: true });
    }
  );

}

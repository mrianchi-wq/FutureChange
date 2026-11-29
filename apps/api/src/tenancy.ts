import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

type CreateOrganizationBody = {
  name: string;
  organizationType: "agency" | "business" | "enterprise";
};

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
      if (name.length < 2) {
        return reply.code(400).send({ error: "Organization name must contain at least two characters." });
      }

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
        return {
          id: organizationId,
          workspaceId: workspace.rows[0].id,
          name,
          organizationType: request.body.organizationType,
          membershipRole: "owner"
        };
      });

      return reply.code(201).send({ organization });
    }
  );
}

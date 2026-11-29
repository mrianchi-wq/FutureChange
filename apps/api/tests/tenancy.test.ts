import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { Pool, PoolClient } from "pg";
import { registerTenantRoutes } from "../src/tenancy.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";

function makePool(authenticated = true) {
  const outside: string[] = [];
  const inside: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      inside.push({ sql, params });
      if (sql.includes("INSERT INTO organizations")) {
        return { rows: [{ id: "10000000-0000-4000-8000-000000000001" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO workspaces")) {
        return { rows: [{ id: "20000000-0000-4000-8000-000000000001" }], rowCount: 1 };
      }
      if (sql.includes("SELECT w.id")) return { rows: [{ id: "workspace-1", workspace_type: "personal" }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined
  } as unknown as PoolClient;
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      outside.push(sql);
      if (sql.includes("FROM auth_sessions s")) {
        return authenticated
          ? { rows: [{ id: USER_ID, email: "member@example.com", display_name: "Member", role: null }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    connect: async () => client
  } as unknown as Pool;
  return { pool, outside, inside };
}

async function appFor(pool: Pool) {
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerTenantRoutes(app, pool);
  return app;
}

test("organization onboarding creates organization, workspace and owner membership atomically", async () => {
  const stub = makePool();
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/organizations",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { name: "Northstar Recruitment", organizationType: "agency" }
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().organization.membershipRole, "owner");
    assert.deepEqual(stub.inside[0].sql, "BEGIN");
    assert.ok(stub.inside.some(x => x.sql.includes("INSERT INTO organizations")));
    assert.ok(stub.inside.some(x => x.sql.includes("INSERT INTO workspaces")));
    const membership = stub.inside.find(x => x.sql.includes("INSERT INTO workspace_memberships"));
    assert.ok(membership);
    assert.equal(membership?.params?.[1], USER_ID);
    assert.match(membership?.sql ?? "", /'owner', 'active'/);
    assert.equal(stub.inside.at(-1)?.sql, "COMMIT");
    assert.equal(stub.outside.some(x => x.includes("INSERT INTO organizations")), false);
  } finally {
    await app.close();
  }
});

test("workspace listing is derived from the verified session, not a supplied user ID", async () => {
  const stub = makePool();
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/workspaces?userId=00000000-0000-4000-8000-000000000099",
      headers: { cookie: "fc_session=valid-session-token" }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().workspaces.length, 1);
    const query = stub.inside.find(x => x.sql.includes("SELECT w.id"));
    assert.ok(query);
    assert.deepEqual(query?.params, [USER_ID]);
  } finally {
    await app.close();
  }
});

test("unauthenticated callers cannot create organizations", async () => {
  const stub = makePool(false);
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/organizations",
      payload: { name: "Untrusted Org", organizationType: "agency" }
    });
    assert.equal(response.statusCode, 401);
    assert.equal(stub.inside.length, 0);
  } finally {
    await app.close();
  }
});

test("organization type and name are validated before writes", async () => {
  const stub = makePool();
  const app = await appFor(stub.pool);
  try {
    const badType = await app.inject({
      method: "POST",
      url: "/organizations",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { name: "Bad Type", organizationType: "personal" }
    });
    const badName = await app.inject({
      method: "POST",
      url: "/organizations",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { name: " ", organizationType: "agency" }
    });
    assert.equal(badType.statusCode, 400);
    assert.equal(badName.statusCode, 400);
    assert.equal(stub.inside.length, 0);
  } finally {
    await app.close();
  }
});


const WORKSPACE_ID = "30000000-0000-4000-8000-000000000001";
function invitationPool(options: { role?: string; invitedEmail?: string; authorized?: boolean } = {}) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const pool = {
    query: async (sql: string) => {
      if (sql.includes("FROM auth_sessions s")) {
        return { rows: [{ id: USER_ID, email: "owner@example.com", display_name: "Owner", role: null }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        if (sql.includes("SELECT m.role")) {
          return options.authorized === false
            ? { rows: [], rowCount: 0 }
            : { rows: [{ role: options.role ?? "owner" }], rowCount: 1 };
        }
        if (sql.includes("SELECT 1 FROM workspace_memberships")) return { rows: [], rowCount: 0 };
        if (sql.includes("INSERT INTO workspace_invitations")) {
          return { rows: [{ id: "40000000-0000-4000-8000-000000000001", expires_at: "2026-12-06T12:00:00.000Z" }], rowCount: 1 };
        }
        if (sql.includes("SELECT id, workspace_id, invited_email")) {
          return options.invitedEmail === "other@example.com"
            ? { rows: [{ id: "40000000-0000-4000-8000-000000000001", workspace_id: WORKSPACE_ID, invited_email: "other@example.com", invited_role: "member" }], rowCount: 1 }
            : { rows: [{ id: "40000000-0000-4000-8000-000000000001", workspace_id: WORKSPACE_ID, invited_email: "owner@example.com", invited_role: "member" }], rowCount: 1 };
        }
        if (sql.includes("SELECT status FROM workspace_memberships")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 1 };
      },
      release: () => undefined
    })
  } as unknown as Pool;
  return { pool, statements };
}

test("workspace owner creates a hashed-token email-bound invitation", async () => {
  const stub = invitationPool();
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: `/workspaces/${WORKSPACE_ID}/invitations`,
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { email: "New.Member@example.com", role: "member" }
    });
    assert.equal(response.statusCode, 201);
    const body = response.json();
    assert.equal(body.invitation.email, "new.member@example.com");
    assert.equal(body.invitation.token.length, 64);
    assert.equal(body.delivery.includes("Email delivery is not configured."), true);
    const insert = stub.statements.find(x => x.sql.includes("INSERT INTO workspace_invitations"));
    assert.ok(insert);
    assert.notEqual(insert?.params?.[4], body.invitation.token);
    assert.equal(insert?.params?.[1], "new.member@example.com");
    assert.equal(insert?.params?.[2], "member");
  } finally {
    await app.close();
  }
});

test("workspace admin cannot invite another admin", async () => {
  const stub = invitationPool({ role: "admin" });
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: `/workspaces/${WORKSPACE_ID}/invitations`,
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { email: "new.admin@example.com", role: "admin" }
    });
    assert.equal(response.statusCode, 403);
    assert.equal(stub.statements.some(x => x.sql.includes("INSERT INTO workspace_invitations")), false);
  } finally {
    await app.close();
  }
});

test("invitation acceptance requires the authenticated account email to match", async () => {
  const stub = invitationPool({ invitedEmail: "other@example.com" });
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/workspace-invitations/accept",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { token: "a".repeat(64) }
    });
    assert.equal(response.statusCode, 404);
    assert.equal(stub.statements.some(x => x.sql.includes("INSERT INTO workspace_memberships")), false);
  } finally {
    await app.close();
  }
});

test("invitation acceptance rejects accounts with an existing membership record", async () => {
  const stub = invitationPool();
  const originalConnect = stub.pool.connect.bind(stub.pool);
  (stub.pool as unknown as { connect: () => Promise<PoolClient> }).connect = async () => {
    const client = await originalConnect();
    const originalQuery = client.query.bind(client);
    (client as unknown as { query: typeof client.query }).query = async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT status FROM workspace_memberships")) return { rows: [{ status: "revoked" }], rowCount: 1 } as never;
      return originalQuery(sql, params);
    };
    return client;
  };
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/workspace-invitations/accept",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: { token: "b".repeat(64) }
    });
    assert.equal(response.statusCode, 409);
    assert.equal(stub.statements.some(x => x.sql.includes("UPDATE workspace_invitations SET accepted_at")), false);
  } finally {
    await app.close();
  }
});


function dataGrantPool() {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const pool = {
    query: async (sql: string) => sql.includes("FROM auth_sessions s")
      ? { rows: [{ id: USER_ID, email: "individual@example.com", display_name: "Individual", role: null }], rowCount: 1 }
      : { rows: [], rowCount: 1 },
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        if (sql.includes("SELECT id FROM organizations")) return { rows: [{ id: "50000000-0000-4000-8000-000000000001" }], rowCount: 1 };
        if (sql.includes("INSERT INTO data_access_grants")) return { rows: [{ id: "60000000-0000-4000-8000-000000000001", granted_at: "2026-11-29T12:00:00Z", expires_at: null }], rowCount: 1 };
        if (sql.includes("UPDATE data_access_grants")) return { rows: [{ id: "60000000-0000-4000-8000-000000000001", organization_id: "50000000-0000-4000-8000-000000000001" }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      },
      release: () => undefined
    })
  } as unknown as Pool;
  return { pool, statements };
}

test("individual explicitly grants an organization access to a named resource and purpose", async () => {
  const stub = dataGrantPool();
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/data-access-grants",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: {
        organizationId: "50000000-0000-4000-8000-000000000001",
        resourceType: "resume",
        resourceId: "70000000-0000-4000-8000-000000000001",
        purpose: "Consider me for the Senior Recruiter vacancy"
      }
    });
    assert.equal(response.statusCode, 201);
    const insert = stub.statements.find(x => x.sql.includes("INSERT INTO data_access_grants"));
    assert.ok(insert);
    assert.equal(insert?.params?.[0], USER_ID);
    assert.equal(insert?.params?.[4], "Consider me for the Senior Recruiter vacancy");
  } finally {
    await app.close();
  }
});

test("individual can revoke only their own data access grant", async () => {
  const stub = dataGrantPool();
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "DELETE",
      url: "/data-access-grants/60000000-0000-4000-8000-000000000001",
      headers: { cookie: "fc_session=valid-session-token" }
    });
    assert.equal(response.statusCode, 200);
    const update = stub.statements.find(x => x.sql.includes("UPDATE data_access_grants"));
    assert.ok(update);
    assert.deepEqual(update?.params, ["60000000-0000-4000-8000-000000000001", USER_ID]);
  } finally {
    await app.close();
  }
});

test("data access grant endpoint rejects caller-supplied ownership fields", async () => {
  const stub = dataGrantPool();
  const app = await appFor(stub.pool);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/data-access-grants",
      headers: { cookie: "fc_session=valid-session-token" },
      payload: {
        organizationId: "50000000-0000-4000-8000-000000000001",
        resourceType: "resume",
        resourceId: "70000000-0000-4000-8000-000000000001",
        purpose: "Recruitment review",
        individualUserId: "00000000-0000-4000-8000-000000000099"
      }
    });
    assert.equal(response.statusCode, 201);
    const insert = stub.statements.find(x => x.sql.includes("INSERT INTO data_access_grants"));
    assert.ok(insert);
    assert.equal(insert?.params?.[0], USER_ID, "ownership must come from the authenticated session");
  } finally {
    await app.close();
  }
});

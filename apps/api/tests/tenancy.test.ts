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

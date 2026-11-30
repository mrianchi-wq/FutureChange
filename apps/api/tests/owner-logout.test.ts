import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "pg";
import { registerAuthRoutes } from "../src/auth.js";

test("Owner logout revokes the active session and clears session and grant cookies", async () => {
  const statements: string[] = [];
  const pool = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM auth_sessions s")) {
        return { rows: [{
          id: "00000000-0000-4000-8000-000000000001",
          email: "owner@example.com",
          display_name: "Owner",
          role: "master_owner"
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, pool);
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/logout",
      headers: { cookie: "fc_session=active-owner-session; fc_owner_action=unused-grant" }
    });
    assert.equal(response.statusCode, 204);
    assert.ok(statements.some(sql => sql.includes("UPDATE auth_sessions SET revoked_at")));
    assert.ok(statements.some(sql => sql.includes("DELETE FROM owner_action_grants")));
    const cookies = String(response.headers["set-cookie"]);
    assert.ok(cookies.includes("fc_session="));
    assert.ok(cookies.includes("fc_owner_action="));
  } finally {
    await app.close();
  }
});

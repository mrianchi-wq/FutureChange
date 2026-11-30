import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { Pool } from "pg";
import { createHmac } from "node:crypto";
import { registerOwnerIdentityRoutes } from "../src/owner-identity.js";

const pepper = "test-only-owner-verification-pepper-32-bytes-minimum";
const owner = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.com", display_name: "Owner", role: "master_owner" };
const otpHash = (code: string) => createHmac("sha256", pepper).update(code, "utf8").digest("hex");

test("Owner phone confirmation verifies replacement and sends old-number notice", async () => {
  const previous = process.env.OWNER_VERIFICATION_PEPPER;
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  const code = "604291";
  let consumed = false;
  let phoneUpdated = false;
  const notices: any[] = [];
  const poolQuery = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    if (sql.includes("FROM owner_identity_challenges")) {
      return consumed ? { rows: [], rowCount: 0 } : {
        rows: [{ id: "phone-challenge", target_value: "+14155550123", code_hash: otpHash(code), failed_attempts: 0 }],
        rowCount: 1
      };
    }
    if (sql.includes("SELECT email,phone_number FROM app_users")) {
      return { rows: [{ email: "owner@example.com", phone_number: "+919876543210" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE app_users SET phone_number=")) phoneUpdated = true;
    if (sql.includes("UPDATE owner_identity_challenges SET consumed_at")) consumed = true;
    return { rows: [], rowCount: 1 };
  };
  const pool = { query: poolQuery, connect: async () => ({ query: clientQuery, release: () => undefined }) } as unknown as Pool;
  const app = Fastify({ logger: false });
  await registerOwnerIdentityRoutes(app, pool, async message => { notices.push(message); });
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/owner/identity/confirm",
      headers: { cookie: "fc_session=owner-session" },
      payload: { code, purpose: "phone_change" }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(phoneUpdated, true);
    assert.ok(notices.some(item => item.channel === "sms" && item.destination === "+919876543210" && item.event === "owner_phone_changed"));
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.OWNER_VERIFICATION_PEPPER; else process.env.OWNER_VERIFICATION_PEPPER = previous;
  }
});

test("ordinary users cannot read the private Owner identity endpoint", async () => {
  const member = { id: "00000000-0000-4000-8000-000000000002", email: "member@example.com", display_name: "Member", role: null };
  const statements: string[] = [];
  const pool = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM auth_sessions s")) return { rows: [member], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await registerOwnerIdentityRoutes(app, pool, async () => undefined);
  try {
    const response = await app.inject({
      method: "GET", url: "/auth/owner/account",
      headers: { cookie: "fc_session=member-session" }
    });
    assert.equal(response.statusCode, 403);
    assert.equal(statements.some(sql => sql.includes("email_verified_at")), false);
  } finally { await app.close(); }
});

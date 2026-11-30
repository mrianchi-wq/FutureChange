import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { Pool } from "pg";
import { createHmac } from "node:crypto";
import { registerOwnerIdentityRoutes } from "../src/owner-identity.js";

const owner = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "owner@example.com",
  display_name: "Owner",
  role: "master_owner"
};
const pepper = "test-only-owner-verification-pepper-32-bytes-minimum";

function otpHash(code: string) {
  return createHmac("sha256", pepper).update(code, "utf8").digest("hex");
}

async function buildApp(pool: Pool, delivery: (message: any) => Promise<void>) {
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  const app = Fastify({ logger: false });
  await registerOwnerIdentityRoutes(app, pool, delivery);
  return app;
}

test("bootstrap email challenge uses configured deployment identity and never returns the OTP", async () => {
  const previous = {
    token: process.env.OWNER_SETUP_TOKEN,
    email: process.env.OWNER_SETUP_EMAIL,
    pepper: process.env.OWNER_VERIFICATION_PEPPER
  };
  process.env.OWNER_SETUP_TOKEN = "private-deployment-bootstrap-token-value-32";
  process.env.OWNER_SETUP_EMAIL = "owner@example.com";
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  let storedHash = "";
  let delivered: any = null;
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM platform_roles")) return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO owner_identity_challenges")) {
        storedHash = String(params?.[4] ?? "");
        return { rows: [{ id: "challenge-1" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = await buildApp(pool, async message => { delivered = message; });
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/owner/setup/email/request",
      payload: { email: "owner@example.com", setupToken: process.env.OWNER_SETUP_TOKEN }
    });
    assert.equal(response.statusCode, 202);
    assert.equal(response.json().verificationRequired, true);
    assert.equal(response.body.includes(delivered.code), false);
    assert.equal(delivered.channel, "email");
    assert.equal(delivered.destination, "owner@example.com");
    assert.equal(delivered.event, "bootstrap_email");
    assert.match(storedHash, /^[a-f0-9]{64}$/);
    assert.notEqual(storedHash, delivered.code);
  } finally {
    await app.close();
    if (previous.token === undefined) delete process.env.OWNER_SETUP_TOKEN; else process.env.OWNER_SETUP_TOKEN = previous.token;
    if (previous.email === undefined) delete process.env.OWNER_SETUP_EMAIL; else process.env.OWNER_SETUP_EMAIL = previous.email;
    if (previous.pepper === undefined) delete process.env.OWNER_VERIFICATION_PEPPER; else process.env.OWNER_VERIFICATION_PEPPER = previous.pepper;
  }
});

test("unconfigured verification delivery fails closed without issuing a challenge", async () => {
  const previous = {
    token: process.env.OWNER_SETUP_TOKEN,
    email: process.env.OWNER_SETUP_EMAIL,
    pepper: process.env.OWNER_VERIFICATION_PEPPER
  };
  process.env.OWNER_SETUP_TOKEN = "private-deployment-bootstrap-token-value-32";
  process.env.OWNER_SETUP_EMAIL = "owner@example.com";
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  let challengeWrites = 0;
  const pool = {
    query: async (sql: string) => {
      if (sql.includes("FROM platform_roles")) return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO owner_identity_challenges")) challengeWrites++;
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = await buildApp(pool, async () => { throw new Error("provider unavailable"); });
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/owner/setup/email/request",
      payload: { email: "owner@example.com", setupToken: process.env.OWNER_SETUP_TOKEN }
    });
    assert.equal(response.statusCode, 503);
    assert.equal(challengeWrites, 1);
  } finally {
    await app.close();
    if (previous.token === undefined) delete process.env.OWNER_SETUP_TOKEN; else process.env.OWNER_SETUP_TOKEN = previous.token;
    if (previous.email === undefined) delete process.env.OWNER_SETUP_EMAIL; else process.env.OWNER_SETUP_EMAIL = previous.email;
    if (previous.pepper === undefined) delete process.env.OWNER_VERIFICATION_PEPPER; else process.env.OWNER_VERIFICATION_PEPPER = previous.pepper;
  }
});

test("Owner email confirmation activates only the verified replacement and notifies the old address", async () => {
  const previousPepper = process.env.OWNER_VERIFICATION_PEPPER;
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  const code = "381927";
  const challenge = { id: "challenge-2", target_value: "new-owner@example.com", code_hash: otpHash(code), failed_attempts: 0 };
  let consumed = false;
  let emailUpdated = false;
  const notices: any[] = [];
  const query = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    if (sql.includes("FROM owner_identity_challenges")) {
      return consumed ? { rows: [], rowCount: 0 } : { rows: [challenge], rowCount: 1 };
    }
    if (sql.includes("SELECT email,phone_number FROM app_users")) {
      return { rows: [{ email: "owner@example.com", phone_number: "+919876543210" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE app_users SET email=")) emailUpdated = true;
    if (sql.includes("UPDATE owner_identity_challenges SET consumed_at")) consumed = true;
    return { rows: [], rowCount: 1 };
  };
  const pool = {
    query,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = await buildApp(pool, async message => { notices.push(message); });
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/owner/identity/confirm",
      headers: { cookie: "fc_session=active-owner-session" },
      payload: { code, purpose: "email_change" }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().changed, true);
    assert.equal(emailUpdated, true);
    assert.ok(notices.some(item => item.event === "owner_email_changed" && item.destination === "owner@example.com"));
    const replay = await app.inject({
      method: "POST", url: "/auth/owner/identity/confirm",
      headers: { cookie: "fc_session=active-owner-session" },
      payload: { code, purpose: "email_change" }
    });
    assert.equal(replay.statusCode, 400);
  } finally {
    await app.close();
    if (previousPepper === undefined) delete process.env.OWNER_VERIFICATION_PEPPER; else process.env.OWNER_VERIFICATION_PEPPER = previousPepper;
  }
});

test("lost-contact recovery consumes an offline identity code and revokes all sessions", async () => {
  const previousPepper = process.env.OWNER_VERIFICATION_PEPPER;
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  const code = "728194";
  const challenge = {
    id: "challenge-3", user_id: owner.id, target_value: "replacement@example.com",
    code_hash: otpHash(code), failed_attempts: 0, recovery_code_id: "recovery-1"
  };
  let recoveryConsumed = false;
  let sessionsRevoked = false;
  let emailUpdated = false;
  const notices: any[] = [];
  const clientQuery = async (sql: string) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    if (sql.includes("FROM owner_identity_challenges ch JOIN app_users")) return { rows: [challenge], rowCount: 1 };
    if (sql.includes("UPDATE owner_identity_recovery_codes")) {
      if (recoveryConsumed) return { rows: [], rowCount: 0 };
      recoveryConsumed = true;
      return { rows: [{ id: "recovery-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT email,phone_number FROM app_users")) {
      return { rows: [{ email: "owner@example.com", phone_number: null }], rowCount: 1 };
    }
    if (sql.includes("UPDATE app_users SET email=")) emailUpdated = true;
    if (sql.includes("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=")) sessionsRevoked = true;
    return { rows: [], rowCount: 1 };
  };
  const pool = { connect: async () => ({ query: clientQuery, release: () => undefined }), query: async () => ({ rows: [], rowCount: 1 }) } as unknown as Pool;
  const app = await buildApp(pool, async message => { notices.push(message); });
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/owner/identity/recover/confirm",
      payload: { currentEmail: "owner@example.com", code, channel: "email" }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().signInRequired, true);
    assert.equal(recoveryConsumed, true);
    assert.equal(sessionsRevoked, true);
    assert.equal(emailUpdated, true);
    assert.ok(notices.some(item => item.event === "owner_email_recovered"));
  } finally {
    await app.close();
    if (previousPepper === undefined) delete process.env.OWNER_VERIFICATION_PEPPER; else process.env.OWNER_VERIFICATION_PEPPER = previousPepper;
  }
});

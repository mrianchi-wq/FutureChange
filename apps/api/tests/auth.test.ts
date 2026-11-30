import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import argon2 from "argon2";
import type { Pool } from "pg";
import { consumeOwnerActionGrant, isValidOwnerSecurityPin, loadSession, registerAuthRoutes } from "../src/auth.js";

const hashOptions = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1
};

async function buildApp(account: Record<string, unknown> | null) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const poolStub = {
    query: async (sql: string, params?: unknown[]) => {
      statements.push({ sql, params });
      if (sql.includes("FROM app_users u") && sql.includes("JOIN user_credentials")) {
        return { rows: account ? [account] : [], rowCount: account ? 1 : 0 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;

  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);
  return { app, statements };
}

test("unknown-account login performs dummy verification and returns generic failure", async () => {
  const { app, statements } = await buildApp(null);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "unknown@example.com", password: "long-enough-password" }
    });

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { error: "Invalid email or password." });
    const audit = statements.find(({ sql }) => sql.includes("auth.login.failed"));
    assert.ok(audit, "unknown-account failure should be audited");
    assert.equal(audit?.params, undefined, "submitted email must not be stored in the audit event");
  } finally {
    await app.close();
  }
});

test("incorrect password increments a rolling counter and applies the lockout threshold", async () => {
  const passwordHash = await argon2.hash("a-different-correct-password", hashOptions);
  const account = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "member@example.com",
    display_name: "Member",
    password_hash: passwordHash,
    failed_login_count: 9,
    role: null
  };
  const { app, statements } = await buildApp(account);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: account.email, password: "incorrect-password-value" }
    });

    assert.equal(response.statusCode, 401);
    const counterUpdate = statements.find(({ sql }) => sql.includes("UPDATE user_credentials"));
    assert.ok(counterUpdate, "failed login should update the counter");
    assert.match(counterUpdate!.sql, /updated_at < now\(\) - interval '15 minutes'/);
    assert.match(counterUpdate!.sql, /locked_until = CASE/);
    assert.match(counterUpdate!.sql, />=\s*10/);
    assert.match(counterUpdate!.sql, /interval '15 minutes'/);
  } finally {
    await app.close();
  }
});


test("Master Owner Security PIN accepts only 6 to 12 decimal digits", () => {
  assert.equal(isValidOwnerSecurityPin("123456"), true);
  assert.equal(isValidOwnerSecurityPin("012345678901"), true);
  assert.equal(isValidOwnerSecurityPin("12345"), false);
  assert.equal(isValidOwnerSecurityPin("1234567890123"), false);
  assert.equal(isValidOwnerSecurityPin("12a456"), false);
  assert.equal(isValidOwnerSecurityPin("123 56"), false);
  assert.equal(isValidOwnerSecurityPin(""), false);
});


test("Owner action grant is bound to its scope and consumed once", async () => {
  let consumed = false;
  const grantParams: unknown[][] = [];
  const query = async (sql: string, params?: unknown[]) => {
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: [{ id: "owner-1", email: "owner@example.com", display_name: "Owner", role: "master_owner" }], rowCount: 1 };
    }
    if (sql.includes("SELECT s.id FROM auth_sessions s")) return { rows: [{ id: "session-1" }], rowCount: 1 };
    if (sql.includes("UPDATE owner_action_grants")) {
      grantParams.push(params ?? []);
      if (consumed) return { rows: [], rowCount: 0 };
      consumed = true;
      return { rows: [{ id: "grant-1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query,
    connect: async () => ({ query, release: () => undefined })
  } as unknown as Pool;
  const request = {
    headers: { cookie: "fc_session=session-token; fc_owner_action=one-time-token" }
  } as unknown as import("fastify").FastifyRequest;
  const reply = { header: () => undefined } as unknown as import("fastify").FastifyReply;

  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "platform.settings.manage"), true);
  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "platform.settings.manage"), false);
  assert.equal(grantParams.length, 2);
  assert.equal(grantParams[0][3], "platform.settings.manage");
  assert.equal(typeof grantParams[0][1], "string", "grant must be bound to the active session digest");
});

test("Owner action grant cannot be consumed for a different scope", async () => {
  const query = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: [{ id: "owner-1", email: "owner@example.com", display_name: "Owner", role: "master_owner" }], rowCount: 1 };
    }
    if (sql.includes("SELECT s.id FROM auth_sessions s")) return { rows: [{ id: "session-1" }], rowCount: 1 };
    if (sql.includes("UPDATE owner_action_grants")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query,
    connect: async () => ({ query, release: () => undefined })
  } as unknown as Pool;
  const request = {
    headers: { cookie: "fc_session=session-token; fc_owner_action=one-time-token" }
  } as unknown as import("fastify").FastifyRequest;
  const reply = { header: () => undefined } as unknown as import("fastify").FastifyReply;

  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "billing.manage"), false);
});


test("successful Owner PIN verification issues only a hashed, scoped, session-bound grant", async () => {
  const pinHash = await argon2.hash("246810", hashOptions);
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const owner = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "owner@example.com",
    display_name: "Owner",
    role: "master_owner"
  };
  const poolQuery = async (sql: string, params?: unknown[]) => {
    statements.push({ sql, params });
    if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
    if (sql.includes("SELECT pin_hash, failed_attempts, locked_until")) {
      return { rows: [{ pin_hash: pinHash, failed_attempts: 0, locked_until: null }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: poolQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/owner/security-pin/verify",
      headers: { cookie: "fc_session=active-session-token" },
      payload: { pin: "246810", scope: "platform.settings.manage" }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      verified: true,
      scope: "platform.settings.manage",
      expiresInSeconds: 300
    });
    const cookie = response.headers["set-cookie"];
    assert.ok(String(cookie).includes("fc_owner_action="));
    assert.ok(String(cookie).includes("HttpOnly"));
    assert.ok(String(cookie).includes("Max-Age=300"));
    assert.ok(statements.some(({ sql }) =>
      sql.includes("DELETE FROM owner_action_grants") && sql.includes("session_token_hash")
    ), "a new PIN verification replaces any outstanding grant for this session");
    const grantInsert = statements.find(({ sql }) => sql.includes("INSERT INTO owner_action_grants"));
    assert.ok(grantInsert);
    assert.equal(grantInsert?.params?.[3], "platform.settings.manage");
    assert.match(String(grantInsert?.params?.[1]), /^[a-f0-9]{64}$/);
    assert.match(String(grantInsert?.params?.[2]), /^[a-f0-9]{64}$/);
    assert.equal(response.body.includes(String(grantInsert?.params?.[2])), false);
  } finally {
    await app.close();
  }
});


test("ordinary user cannot access Master Owner PIN status or verification", async () => {
  const statements: string[] = [];
  const poolStub = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM auth_sessions s")) {
        return { rows: [{
          id: "00000000-0000-4000-8000-000000000002",
          email: "member@example.com",
          display_name: "Member",
          role: null
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const status = await app.inject({
      method: "GET",
      url: "/auth/owner/security-pin/status",
      headers: { cookie: "fc_session=member-session" }
    });
    const verify = await app.inject({
      method: "POST",
      url: "/auth/owner/security-pin/verify",
      headers: { cookie: "fc_session=member-session" },
      payload: { pin: "246810", scope: "platform.settings.manage" }
    });
    assert.equal(status.statusCode, 403);
    assert.equal(verify.statusCode, 403);
    assert.equal(statements.some(sql => sql.includes("owner_security_credentials")), false);
  } finally {
    await app.close();
  }
});


test("Owner PIN setup stores only an Argon2id hash and never persists the submitted password", async () => {
  const ownerPassword = "owner-password-used-only-for-this-test";
  const pin = "864209";
  const passwordHash = await argon2.hash(ownerPassword, hashOptions);
  const storedValues: unknown[][] = [];
  const poolQuery = async (sql: string, params?: unknown[]) => {
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: [{
        id: "00000000-0000-4000-8000-000000000001",
        email: "owner@example.com",
        display_name: "Owner",
        role: "master_owner"
      }], rowCount: 1 };
    }
    if (sql.includes("SELECT password_hash FROM user_credentials")) {
      return { rows: [{ password_hash: passwordHash }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    if (sql.includes("INSERT INTO owner_security_credentials")) {
      storedValues.push(params ?? []);
      return { rows: [{ user_id: "00000000-0000-4000-8000-000000000001" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/owner/security-pin/setup",
      headers: { cookie: "fc_session=active-session-token" },
      payload: { pin, confirmPin: pin, password: ownerPassword }
    });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(response.json(), { configured: true });
    assert.equal(storedValues.length, 1);
    const persistedPinHash = String(storedValues[0][1]);
    assert.notEqual(persistedPinHash, pin);
    assert.equal(persistedPinHash.startsWith("$argon2id$"), true);
    assert.equal(await argon2.verify(persistedPinHash, pin), true);
    assert.equal(JSON.stringify(storedValues).includes(ownerPassword), false);
    assert.equal(JSON.stringify(storedValues).includes(pin), false);
  } finally {
    await app.close();
  }
});


test("Owner action grant is rejected when the underlying login session is revoked or expired", async () => {
  const statements: string[] = [];
  const poolQuery = async (sql: string) => {
    statements.push(sql);
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: [{
        id: "owner-1",
        email: "owner@example.com",
        display_name: "Owner",
        role: "master_owner"
      }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string) => {
    statements.push(sql);
    if (sql.includes("SELECT s.id FROM auth_sessions s")) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const request = {
    headers: { cookie: "fc_session=revoked-session; fc_owner_action=one-time-token" }
  } as unknown as import("fastify").FastifyRequest;
  const reply = { header: () => undefined } as unknown as import("fastify").FastifyReply;

  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "platform.settings.manage"), false);
  assert.equal(statements.some(sql => sql.includes("UPDATE owner_action_grants")), false);
  assert.ok(statements.some(sql => sql.includes("ROLLBACK")));
});

test("ordinary users cannot consume Master Owner action grants", async () => {
  let connected = false;
  const poolStub = {
    query: async (sql: string) => {
      if (sql.includes("FROM auth_sessions s")) {
        return { rows: [{
          id: "member-1",
          email: "member@example.com",
          display_name: "Member",
          role: null
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    connect: async () => {
      connected = true;
      throw new Error("ordinary users must not reach grant storage");
    }
  } as unknown as Pool;
  const request = {
    headers: { cookie: "fc_session=member-session; fc_owner_action=one-time-token" }
  } as unknown as import("fastify").FastifyRequest;
  const reply = { header: () => undefined } as unknown as import("fastify").FastifyReply;

  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "platform.settings.manage"), false);
  assert.equal(connected, false);
});


test("Master Owner PIN change requires a scoped PIN grant and password reauthentication", async () => {
  const ownerPassword = "owner-password-for-pin-rotation-test";
  const newPin = "753159";
  const passwordHash = await argon2.hash(ownerPassword, hashOptions);
  const writes: Array<{ sql: string; params?: unknown[] }> = [];
  const poolQuery = async (sql: string, params?: unknown[]) => {
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: [{
        id: "00000000-0000-4000-8000-000000000001",
        email: "owner@example.com", display_name: "Owner", role: "master_owner"
      }], rowCount: 1 };
    }
    if (sql.includes("SELECT password_hash FROM user_credentials")) {
      return { rows: [{ password_hash: passwordHash }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    writes.push({ sql, params });
    if (sql.includes("SELECT s.id FROM auth_sessions s")) {
      return { rows: [{ id: "session-1" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE owner_action_grants")) {
      return { rows: [{ id: "grant-1" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE owner_security_credentials")) {
      return { rows: [{ user_id: "00000000-0000-4000-8000-000000000001" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/owner/security-pin/change",
      headers: { cookie: "fc_session=active-owner-session; fc_owner_action=single-use-grant" },
      payload: { pin: newPin, confirmPin: newPin, password: ownerPassword }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { changed: true });
    const update = writes.find(item => item.sql.includes("UPDATE owner_security_credentials"));
    assert.ok(update);
    const storedHash = String(update?.params?.[1]);
    assert.ok(storedHash.startsWith("$argon2id$"));
    assert.equal(await argon2.verify(storedHash, newPin), true);
    assert.equal(JSON.stringify(writes).includes(ownerPassword), false);
    assert.ok(writes.some(item => item.sql.includes("DELETE FROM owner_action_grants")));
  } finally {
    await app.close();
  }
});


test("Owner security session inventory is restricted to Master Owner accounts", async () => {
  const poolStub = {
    query: async (sql: string) => {
      if (sql.includes("FROM auth_sessions s")) {
        return { rows: [{
          id: "member-1", email: "member@example.com",
          display_name: "Member", role: null
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);
  try {
    const response = await app.inject({
      method: "GET", url: "/auth/owner/security/sessions",
      headers: { cookie: "fc_session=member-session" }
    });
    assert.equal(response.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("Owner session revocation cannot proceed without a fresh security grant", async () => {
  const owner = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "owner@example.com", display_name: "Owner", role: "master_owner"
  };
  const poolQuery = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string) => {
    if (sql.includes("SELECT s.id FROM auth_sessions s")) return { rows: [{ id: "session-1" }], rowCount: 1 };
    if (sql.includes("UPDATE owner_action_grants")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT token_hash FROM auth_sessions")) {
      throw new Error("session revocation must not run without a grant");
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/owner/security/sessions/00000000-0000-4000-8000-000000000002/revoke",
      headers: { cookie: "fc_session=active-owner-session; fc_owner_action=missing-grant" },
      payload: {}
    });
    assert.equal(response.statusCode, 403);
    assert.match(response.json().error, /Security PIN/);
  } finally {
    await app.close();
  }
});


test("login enforces an active account lockout and records the denial", async () => {
  const passwordHash = await argon2.hash("correct-password-for-locked-account", hashOptions);
  const account = {
    id: "00000000-0000-4000-8000-000000000009",
    email: "locked@example.com",
    display_name: "Locked",
    password_hash: passwordHash,
    failed_login_count: 10,
    locked_until: new Date(Date.now() + 60_000),
    role: null
  };
  const { app, statements } = await buildApp(account);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: account.email, password: "correct-password-for-locked-account" }
    });
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { error: "Invalid email or password." });
    assert.ok(statements.some(({ sql }) => sql.includes("auth.login.locked")));
    assert.equal(statements.some(({ sql }) => sql.includes("INSERT INTO auth_sessions")), false);
  } finally {
    await app.close();
  }
});

test("sensitive Owner credential mutations reject requests without a fresh Security PIN grant", async () => {
  const statements: string[] = [];
  const owner = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "owner@example.com",
    display_name: "Owner",
    role: "master_owner"
  };
  const poolStub = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  const cases = [
    {
      url: "/auth/owner/security-pin/change",
      payload: { pin: "123456", confirmPin: "123456", password: "owner-password-long-enough" }
    },
    {
      url: "/auth/owner/password/change",
      payload: {
        currentPassword: "owner-password-long-enough",
        newPassword: "new-owner-password-long-enough",
        confirmPassword: "new-owner-password-long-enough"
      }
    },
    {
      url: "/auth/owner/recovery-codes/regenerate",
      payload: { currentPassword: "owner-password-long-enough" }
    }
  ];

  try {
    for (const item of cases) {
      const response = await app.inject({
        method: "POST",
        url: item.url,
        headers: { cookie: "fc_session=active-owner-session" },
        payload: item.payload
      });
      assert.equal(response.statusCode, 403, item.url + " must require a PIN grant");
      assert.match(response.json().error, /Security PIN/, item.url + " should explain the step-up requirement");
    }

    assert.equal(
      statements.some(sql =>
        sql.includes("UPDATE user_credentials") ||
        sql.includes("UPDATE owner_security_credentials") ||
        sql.includes("INSERT INTO owner_password_recovery_codes")
      ),
      false,
      "credential and recovery-code mutations must not run when PIN authorization is missing"
    );
  } finally {
    await app.close();
  }
});

test("Master Owner password change consumes a PIN grant and revokes previous sessions", async () => {
  const ownerId = "00000000-0000-4000-8000-000000000001";
  const currentPassword = "current-owner-password-for-test";
  const newPassword = "replacement-owner-password-for-test";
  const currentHash = await argon2.hash(currentPassword, hashOptions);
  const writes: Array<{ sql: string; params?: unknown[] }> = [];
  const owner = { id: ownerId, email: "owner@example.com", display_name: "Owner", role: "master_owner" };
  const poolQuery = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
    if (sql.includes("SELECT password_hash FROM user_credentials")) {
      return { rows: [{ password_hash: currentHash }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    writes.push({ sql, params });
    if (sql.includes("SELECT s.id FROM auth_sessions s")) return { rows: [{ id: "session-1" }], rowCount: 1 };
    if (sql.includes("UPDATE owner_action_grants")) return { rows: [{ id: "grant-1" }], rowCount: 1 };
    if (sql.includes("UPDATE user_credentials")) return { rows: [{ user_id: ownerId }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/owner/password/change",
      headers: { cookie: "fc_session=active-owner-session; fc_owner_action=password-change-grant" },
      payload: { currentPassword, newPassword, confirmPassword: newPassword }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { changed: true, sessionsRevoked: true });
    const passwordUpdate = writes.find(item => item.sql.includes("UPDATE user_credentials"));
    assert.ok(passwordUpdate);
    const storedHash = String(passwordUpdate?.params?.[1]);
    assert.ok(storedHash.startsWith("$argon2id$"));
    assert.equal(await argon2.verify(storedHash, newPassword), true);
    assert.equal(JSON.stringify(writes).includes(currentPassword), false);
    assert.equal(JSON.stringify(writes).includes(newPassword), false);
    assert.ok(writes.some(item => item.sql.includes("UPDATE auth_sessions SET revoked_at")));
    assert.ok(writes.some(item => item.sql.includes("INSERT INTO auth_sessions")));
    assert.ok(writes.some(item => item.sql.includes("DELETE FROM owner_action_grants")));
  } finally {
    await app.close();
  }
});


test("Owner recovery-code regeneration consumes a PIN grant and stores only digests", async () => {
  const ownerId = "00000000-0000-4000-8000-000000000001";
  const currentPassword = "owner-password-for-recovery-codes-test";
  const currentHash = await argon2.hash(currentPassword, hashOptions);
  const writes: Array<{ sql: string; params?: unknown[] }> = [];
  const storedHashes: string[] = [];
  const owner = { id: ownerId, email: "owner@example.com", display_name: "Owner", role: "master_owner" };
  const poolQuery = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) return { rows: [owner], rowCount: 1 };
    if (sql.includes("SELECT password_hash FROM user_credentials")) {
      return { rows: [{ password_hash: currentHash }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    writes.push({ sql, params });
    if (sql.includes("SELECT s.id FROM auth_sessions s")) return { rows: [{ id: "session-1" }], rowCount: 1 };
    if (sql.includes("UPDATE owner_action_grants")) return { rows: [{ id: "grant-1" }], rowCount: 1 };
    if (sql.includes("INSERT INTO owner_password_recovery_codes")) storedHashes.push(String(params?.[1]));
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/owner/recovery-codes/regenerate",
      headers: { cookie: "fc_session=active-owner-session; fc_owner_action=recovery-code-grant" },
      payload: { currentPassword }
    });
    assert.equal(response.statusCode, 200);
    const codes = response.json().recoveryCodes as string[];
    assert.equal(codes.length, 10);
    assert.equal(storedHashes.length, 10);
    const expectedHashes = codes.map(code => createHash("sha256").update(code, "utf8").digest("hex"));
    assert.deepEqual(storedHashes, expectedHashes);
    assert.equal(JSON.stringify(writes).includes(currentPassword), false);
    assert.equal(expectedHashes.some(hash => codes.includes(hash)), false);
    assert.ok(writes.some(item => item.sql.includes("DELETE FROM owner_password_recovery_codes")));
  } finally {
    await app.close();
  }
});

test("a concurrent failed-login lockout blocks session creation after a valid password check", async () => {
  const password = "correct-password-for-login-race-test";
  const passwordHash = await argon2.hash(password, hashOptions);
  const account = {
    id: "00000000-0000-4000-8000-000000000011",
    email: "racing-owner@example.com",
    display_name: "Racing account",
    password_hash: passwordHash,
    failed_login_count: 9,
    locked_until: null,
    role: null
  };
  const statements: string[] = [];
  let sessionsCreated = 0;
  const poolStub = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM app_users u") && sql.includes("JOIN user_credentials")) {
        return { rows: [account], rowCount: 1 };
      }
      if (sql.includes("UPDATE user_credentials") && sql.includes("RETURNING user_id")) {
        // Simulate another request setting locked_until after this request's
        // initial account read but before it can issue a session.
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO auth_sessions")) sessionsCreated += 1;
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: account.email, password }
    });
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { error: "Invalid email or password." });
    assert.equal(sessionsCreated, 0, "a stale unlocked account snapshot must not create a session");
    assert.ok(statements.some(sql => sql.includes("auth.login.locked")));
    assert.ok(statements.some(sql => sql.includes("locked_until <= now()") && sql.includes("RETURNING user_id")));
  } finally {
    await app.close();
  }
});

test("Master Owner offline recovery code is consumed once and rejects replay", async () => {
  const ownerId = "00000000-0000-4000-8000-000000000001";
  const recoveryCode = "a".repeat(48);
  let consumed = false;
  let passwordUpdates = 0;
  let sessionsCreated = 0;
  const writes: string[] = [];
  const clientQuery = async (sql: string) => {
    writes.push(sql);
    if (sql.includes("SELECT rc.id, rc.user_id")) {
      return consumed
        ? { rows: [], rowCount: 0 }
        : { rows: [{ id: "recovery-code-1", user_id: ownerId }], rowCount: 1 };
    }
    if (sql.includes("UPDATE owner_password_recovery_codes SET used_at = now() WHERE id = $1")) {
      if (consumed) return { rows: [], rowCount: 0 };
      consumed = true;
      return { rows: [{ id: "recovery-code-1" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE user_credentials")) passwordUpdates += 1;
    if (sql.includes("INSERT INTO auth_sessions")) sessionsCreated += 1;
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: async () => ({ rows: [], rowCount: 1 }),
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);

  const payload = {
    email: "owner@example.com",
    recoveryCode,
    newPassword: "recovered-owner-password-value",
    confirmPassword: "recovered-owner-password-value"
  };
  try {
    const first = await app.inject({ method: "POST", url: "/auth/owner/password/recover", payload });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json(), { recovered: true, sessionsRevoked: true });

    const replay = await app.inject({ method: "POST", url: "/auth/owner/password/recover", payload });
    assert.equal(replay.statusCode, 400);
    assert.deepEqual(replay.json(), { error: "Recovery could not be completed. Check the supplied details." });
    assert.equal(passwordUpdates, 1, "replayed recovery code must not change the password again");
    assert.equal(sessionsCreated, 1, "replayed recovery code must not create another session");
    assert.equal(writes.filter(sql => sql.includes("SELECT rc.id, rc.user_id")).length, 2);
  } finally {
    await app.close();
  }
});



test("Owner action grant discards its database connection when rollback fails", async () => {
  let releaseError: Error | undefined;
  const poolQuery = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: [{ id: "owner-1", email: "owner@example.com", display_name: "Owner", role: "master_owner" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string) => {
    if (sql === "BEGIN") return { rows: [], rowCount: 1 };
    if (sql === "ROLLBACK") throw new Error("connection is unusable");
    throw new Error("forced transaction failure");
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: (error?: Error) => { releaseError = error; } })
  } as unknown as Pool;
  const request = {
    headers: { cookie: "fc_session=session-token; fc_owner_action=one-time-token" }
  } as unknown as import("fastify").FastifyRequest;
  const reply = { header: () => undefined } as unknown as import("fastify").FastifyReply;

  await assert.rejects(
    consumeOwnerActionGrant(poolStub, request, reply, "platform.settings.manage"),
    /forced transaction failure/
  );
  assert.match(releaseError?.message ?? "", /discard connection/);
});


test("mobile bearer authentication resolves only an active access-token session", async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const expectedUser = {
    id: "00000000-0000-4000-8000-000000000009",
    email: "mobile@example.com",
    display_name: "Mobile User",
    role: null
  };
  const poolStub = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes("FROM mobile_access_tokens a")) {
        return { rows: [expectedUser], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const request = {
    headers: { authorization: "Bearer mobile-access-token-value" }
  } as unknown as import("fastify").FastifyRequest;

  const user = await loadSession(poolStub, request);
  assert.deepEqual(user, expectedUser);
  assert.match(calls[0].sql, /mobile_access_tokens/);
  assert.match(String(calls[0].params?.[0]), /^[a-f0-9]{64}$/);
  assert.notEqual(calls[0].params?.[0], "mobile-access-token-value");
  assert.ok(calls.some(({ sql }) => sql.includes("UPDATE auth_sessions SET last_seen_at")));
});

test("mobile bearer authentication rejects an unknown access token", async () => {
  const poolStub = {
    query: async () => ({ rows: [], rowCount: 0 })
  } as unknown as Pool;
  const request = {
    headers: { authorization: "Bearer unknown-token" }
  } as unknown as import("fastify").FastifyRequest;
  assert.equal(await loadSession(poolStub, request), null);
});


test("mobile login creates an opaque access token and stores only token digests", async () => {
  const password = "correct-mobile-password";
  const passwordHash = await argon2.hash(password, hashOptions);
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const account = {
    id: "00000000-0000-4000-8000-000000000010",
    email: "mobile-login@example.com",
    display_name: "Mobile Login",
    password_hash: passwordHash,
    failed_login_count: 0,
    locked_until: null,
    role: null
  };
  const poolQuery = async (sql: string, params?: unknown[]) => {
    statements.push({ sql, params });
    if (sql.includes("FROM app_users u JOIN user_credentials")) return { rows: [account], rowCount: 1 };
    if (sql.includes("UPDATE user_credentials")) return { rows: [{ user_id: account.id }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    statements.push({ sql, params });
    if (sql.includes("INSERT INTO auth_sessions")) return { rows: [{ id: "00000000-0000-4000-8000-000000000099" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/mobile/login",
      headers: { "user-agent": "FutureChange Android test" },
      payload: { email: account.email, password }
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.tokenType, "Bearer");
    assert.equal(body.expiresInSeconds, 900);
    assert.equal(body.refreshExpiresInSeconds, 2592000);
    assert.ok(body.accessToken.length >= 40);
    assert.ok(body.refreshToken.length >= 60);
    const accessInsert = statements.find(({ sql }) => sql.includes("INSERT INTO mobile_access_tokens"));
    const refreshInsert = statements.find(({ sql }) => sql.includes("INSERT INTO mobile_refresh_tokens"));
    assert.ok(accessInsert);
    assert.ok(refreshInsert);
    assert.equal(accessInsert?.params?.[0], "00000000-0000-4000-8000-000000000099");
    assert.equal(accessInsert?.params?.[1], createHash("sha256").update(body.accessToken).digest("hex"));
    assert.equal(refreshInsert?.params?.[1], createHash("sha256").update(body.refreshToken).digest("hex"));
    assert.notEqual(accessInsert?.params?.[1], body.accessToken);
    assert.notEqual(refreshInsert?.params?.[1], body.refreshToken);
  } finally {
    await app.close();
  }
});


test("mobile owner action grant is bound to the active bearer token and consumed once", async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  let consumed = false;
  const owner = {
    id: "00000000-0000-4000-8000-000000000011",
    email: "mobile-owner@example.com",
    display_name: "Mobile Owner",
    role: "master_owner"
  };
  const poolQuery = async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (sql.includes("FROM mobile_access_tokens a")) return { rows: [owner], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (sql.includes("SELECT s.id FROM auth_sessions s")) return { rows: [{ id: "session-mobile-1" }], rowCount: 1 };
    if (sql.includes("UPDATE owner_action_grants")) {
      if (consumed) return { rows: [], rowCount: 0 };
      consumed = true;
      return { rows: [{ id: "grant-mobile-1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const poolStub = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const request = {
    headers: {
      authorization: "Bearer mobile-access-token",
      "x-owner-action-token": "mobile-one-time-grant"
    }
  } as unknown as import("fastify").FastifyRequest;
  const reply = { header: () => undefined } as unknown as import("fastify").FastifyReply;

  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "owner.security.manage"), true);
  assert.equal(await consumeOwnerActionGrant(poolStub, request, reply, "owner.security.manage"), false);
  const consume = calls.find(({ sql }) => sql.includes("UPDATE owner_action_grants"));
  assert.ok(consume);
  assert.equal(consume?.params?.[1], createHash("sha256").update("mobile-access-token").digest("hex"));
  assert.equal(consume?.params?.[2], createHash("sha256").update("mobile-one-time-grant").digest("hex"));
});

import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import argon2 from "argon2";
import type { Pool } from "pg";
import { isValidOwnerSecurityPin, registerAuthRoutes } from "../src/auth.js";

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

test("incorrect password records a rolling counter without locking the account", async () => {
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
    assert.match(counterUpdate!.sql, /locked_until = NULL/);
    assert.doesNotMatch(counterUpdate!.sql, />=\s*10/);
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

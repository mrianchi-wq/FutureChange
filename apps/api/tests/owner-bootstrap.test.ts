import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "pg";
import { createHmac } from "node:crypto";
import { registerAuthRoutes } from "../src/auth.js";

test("verified bootstrap creates one Owner once and rejects repeat enrollment", async () => {
  const previous = {
    token: process.env.OWNER_SETUP_TOKEN,
    email: process.env.OWNER_SETUP_EMAIL,
    pepper: process.env.OWNER_VERIFICATION_PEPPER
  };
  const setupToken = "private-owner-bootstrap-token-with-32-bytes-minimum";
  const pepper = "test-only-owner-verification-pepper-32-bytes-minimum";
  process.env.OWNER_SETUP_TOKEN = setupToken;
  process.env.OWNER_SETUP_EMAIL = "owner@example.com";
  process.env.OWNER_VERIFICATION_PEPPER = pepper;
  let challengeConsumed = false;
  let ownerExists = false;
  let userInserts = 0;
  let sessionsCreated = 0;
  const challenge = "492817";
  const challengeHash = createHmac("sha256", pepper).update(challenge, "utf8").digest("hex");
  const clientQuery = async (sql: string) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      if (sql === "ROLLBACK") challengeConsumed = false;
      return { rows: [], rowCount: null };
    }
    if (sql.includes("FROM owner_identity_challenges")) {
      return challengeConsumed ? { rows: [], rowCount: 0 } : { rows: [{ id: "bootstrap-challenge" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE owner_identity_challenges SET consumed_at")) {
      challengeConsumed = true;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM platform_roles")) return { rows: ownerExists ? [{ exists: 1 }] : [], rowCount: ownerExists ? 1 : 0 };
    if (sql.includes("INSERT INTO app_users")) {
      userInserts++;
      return { rows: [{ id: "00000000-0000-4000-8000-000000000001" }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO platform_roles")) ownerExists = true;
    return { rows: [], rowCount: 1 };
  };
  const pool = {
    query: async (sql: string) => {
      if (sql.includes("INSERT INTO auth_sessions")) sessionsCreated++;
      return { rows: [], rowCount: 1 };
    },
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, pool);
  try {
    const first = await app.inject({
      method: "POST", url: "/auth/owner/setup",
      payload: {
        email: "owner@example.com",
        password: "owner-chosen-password-with-enough-length",
        displayName: "Owner",
        setupToken,
        emailVerificationCode: challenge
      }
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.json().user.role, "master_owner");
    assert.equal(userInserts, 1);
    assert.equal(sessionsCreated, 1);
    assert.ok(String(first.headers["set-cookie"]).includes("HttpOnly"));

    const replay = await app.inject({
      method: "POST", url: "/auth/owner/setup",
      payload: {
        email: "owner@example.com",
        password: "another-owner-chosen-password",
        displayName: "Owner",
        setupToken,
        emailVerificationCode: challenge
      }
    });
    assert.equal(replay.statusCode, 403);
    assert.equal(userInserts, 1);

    // Even a newly issued bootstrap challenge cannot enroll a second Owner.
    challengeConsumed = false;
    const duplicate = await app.inject({
      method: "POST", url: "/auth/owner/setup",
      payload: {
        email: "owner@example.com",
        password: "another-owner-chosen-password",
        displayName: "Owner",
        setupToken,
        emailVerificationCode: "183746"
      }
    });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(userInserts, 1);
  } finally {
    await app.close();
    if (previous.token === undefined) delete process.env.OWNER_SETUP_TOKEN; else process.env.OWNER_SETUP_TOKEN = previous.token;
    if (previous.email === undefined) delete process.env.OWNER_SETUP_EMAIL; else process.env.OWNER_SETUP_EMAIL = previous.email;
    if (previous.pepper === undefined) delete process.env.OWNER_VERIFICATION_PEPPER; else process.env.OWNER_VERIFICATION_PEPPER = previous.pepper;
  }
});

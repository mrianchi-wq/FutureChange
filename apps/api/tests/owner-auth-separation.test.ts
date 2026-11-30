import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import argon2 from "argon2";
import type { Pool } from "pg";
import { registerAuthRoutes } from "../src/auth.js";

test("Master Owner credentials cannot authenticate through ordinary login", async () => {
  const password = "owner-password-that-is-long-enough";
  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
  });
  const statements: string[] = [];
  const account = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "owner@example.com",
    display_name: "Owner",
    password_hash: passwordHash,
    failed_login_count: 0,
    locked_until: null,
    role: "master_owner"
  };
  const poolStub = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM app_users u") && sql.includes("JOIN user_credentials")) {
        return { rows: [account], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: account.email, password }
    });
    assert.equal(response.statusCode, 401);
    assert.equal(statements.some(sql => sql.includes("INSERT INTO auth_sessions")), false);
    assert.ok(statements.some(sql => sql.includes("auth.login.owner_route_required")));
  } finally {
    await app.close();
  }
});

test("Master Owner can authenticate only through the dedicated Owner sign-in route", async () => {
  const password = "owner-password-that-is-long-enough";
  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
  });
  const statements: string[] = [];
  const account = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "owner@example.com",
    display_name: "Owner",
    password_hash: passwordHash,
    failed_login_count: 0,
    locked_until: null,
    role: "master_owner"
  };
  const poolStub = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM app_users u") && sql.includes("JOIN user_credentials") && sql.includes("JOIN platform_roles")) {
        return { rows: [account], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerAuthRoutes(app, poolStub);
  try {
    const response = await app.inject({
      method: "POST", url: "/auth/owner/login",
      payload: { email: account.email, password }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().user.role, "master_owner");
    assert.ok(String(response.headers["set-cookie"]).includes("HttpOnly"));
    assert.ok(statements.some(sql => sql.includes("INSERT INTO auth_sessions")));
  } finally {
    await app.close();
  }
});

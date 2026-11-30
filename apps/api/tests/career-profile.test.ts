import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "pg";
import { registerCareerProfileRoutes } from "../src/career-profile.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const profile = {
  headline: "Customer Support Professional",
  summary: "Applicant-owned career summary.",
  location: "Meghalaya, India",
  desiredJobTitles: ["Customer Support"],
  preferredLocations: ["Remote"],
  workModes: ["remote"],
  employmentTypes: ["full_time"],
  skills: ["Communication", "MS Excel"],
  experience: [],
  education: [],
  certifications: [],
  languages: [{ name: "English", proficiency: "professional" }],
  links: []
};

async function buildApp(authenticated = true) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const poolQuery = async (sql: string) => {
    if (sql.includes("FROM auth_sessions s")) {
      return { rows: authenticated ? [{ id: USER_ID, email: "applicant@example.com", display_name: "Applicant", role: null }] : [], rowCount: authenticated ? 1 : 0 };
    }
    return { rows: [], rowCount: 1 };
  };
  const clientQuery = async (sql: string, params?: unknown[]) => {
    statements.push({ sql, params });
    if (sql.includes("SELECT profile_data")) {
      return { rows: [{ profile_data: profile, profile_version: 2 }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO career_profiles")) {
      return { rows: [{ profile_data: profile, profile_version: 1 }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const pool = {
    query: poolQuery,
    connect: async () => ({ query: clientQuery, release: () => undefined })
  } as unknown as Pool;
  const app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await registerCareerProfileRoutes(app, pool);
  return { app, statements };
}

test("career profile is available only to an authenticated individual", async () => {
  const { app } = await buildApp(false);
  try {
    const response = await app.inject({ method: "GET", url: "/career-profile" });
    assert.equal(response.statusCode, 401);
  } finally {
    await app.close();
  }
});

test("career profile reads the authenticated individual's own record", async () => {
  const { app, statements } = await buildApp();
  try {
    const response = await app.inject({
      method: "GET", url: "/career-profile",
      headers: { cookie: "fc_session=valid-session" }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().profile.profile_version, 2);
    const select = statements.find(item => item.sql.includes("SELECT profile_data"));
    assert.deepEqual(select?.params, [USER_ID]);
  } finally {
    await app.close();
  }
});

test("career profile saves only under the verified session user and audits the change", async () => {
  const { app, statements } = await buildApp();
  try {
    const response = await app.inject({
      method: "PUT", url: "/career-profile",
      headers: { cookie: "fc_session=valid-session" },
      payload: { profile }
    });
    assert.equal(response.statusCode, 200);
    const insert = statements.find(item => item.sql.includes("INSERT INTO career_profiles"));
    assert.deepEqual(insert?.params?.[0], USER_ID);
    assert.equal(JSON.parse(String(insert?.params?.[1])).headline, profile.headline);
    assert.ok(statements.some(item => item.sql.includes("career_profile.saved")));
  } finally {
    await app.close();
  }
});

test("career profile rejects caller-supplied ownership fields and unsafe links", async () => {
  const { app, statements } = await buildApp();
  try {
    const ownership = await app.inject({
      method: "PUT", url: "/career-profile",
      headers: { cookie: "fc_session=valid-session" },
      payload: { userId: "another-user", profile }
    });
    assert.equal(ownership.statusCode, 200);
    const insert = statements.find(item => item.sql.includes("INSERT INTO career_profiles"));
    assert.deepEqual(insert?.params?.[0], USER_ID, "caller-supplied ownership must never override the session user");
    const unsafeLink = await app.inject({
      method: "PUT", url: "/career-profile",
      headers: { cookie: "fc_session=valid-session" },
      payload: { profile: { ...profile, links: [{ label: "Portfolio", url: "javascript:alert(1)" }] } }
    });
    assert.equal(unsafeLink.statusCode, 400);
  } finally {
    await app.close();
  }
});

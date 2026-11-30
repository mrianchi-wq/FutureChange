import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { Pool } from "pg";
import { registerResumeRoutes } from "../src/resume.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
function fixture(authenticated = true) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const profile = { id: "20000000-0000-4000-8000-000000000001", profile_name: "My Resume", profile_data: {}, version: 1, created_at: new Date(), updated_at: new Date() };
  const pool = {
    query: async (sql: string) => {
      if (sql.includes("FROM auth_sessions s")) return authenticated ? { rows: [{ id: USER_ID, email: "applicant@example.com", display_name: "Applicant", role: null }], rowCount: 1 } : { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    },
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        if (sql.includes("INSERT INTO applicant_resume_profiles")) return { rows: [{ ...profile, profile_data: JSON.parse(String(params?.[2])) , profile_name: params?.[1], version: 1 }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      },
      release: () => undefined
    })
  } as unknown as Pool;
  return { pool, statements };
}
async function createApp(pool: Pool) { const app = Fastify({ logger: false }); await registerResumeRoutes(app, pool); return app; }
test("resume profile requires an authenticated applicant", async () => {
  const stub = fixture(false); const app = await createApp(stub.pool);
  try { const response = await app.inject({ method: "GET", url: "/resume/profile" }); assert.equal(response.statusCode, 401); }
  finally { await app.close(); }
});
test("new applicant receives an empty private resume profile", async () => {
  const stub = fixture(); const app = await createApp(stub.pool);
  try { const response = await app.inject({ method: "GET", url: "/resume/profile", headers: { cookie: "fc_session=valid-session" } });
    assert.equal(response.statusCode, 200); assert.equal(response.json().profile.version, 0); assert.deepEqual(response.json().profile.profile_data.skills, []);
  } finally { await app.close(); }
});
test("resume save normalizes structured fields and binds ownership to session", async () => {
  const stub = fixture(); const app = await createApp(stub.pool);
  try { const response = await app.inject({ method: "PUT", url: "/resume/profile", headers: { cookie: "fc_session=valid-session" }, payload: { profileData: { fullName: "  Ada Applicant  ", email: "ada@example.com", skills: [" TypeScript ", "", "PostgreSQL"], experience: [{ role: "Developer", employer: "Example", details: "Built systems" }], unexpectedSecret: "discard me" } } });
    assert.equal(response.statusCode, 200); const body = response.json(); assert.equal(body.saved, true); assert.equal(body.profile.profile_data.fullName, "Ada Applicant"); assert.deepEqual(body.profile.profile_data.skills, ["TypeScript", "PostgreSQL"]); assert.equal(body.profile.profile_data.unexpectedSecret, undefined);
    const insert = stub.statements.find(x => x.sql.includes("INSERT INTO applicant_resume_profiles")); assert.equal(insert?.params?.[0], USER_ID);
    assert.ok(stub.statements.some(x => x.sql.includes("INSERT INTO applicant_resume_profile_versions")));
  } finally { await app.close(); }
});
test("resume save rejects missing name and malformed email", async () => {
  const stub = fixture(); const app = await createApp(stub.pool);
  try {
    const missing = await app.inject({ method: "PUT", url: "/resume/profile", headers: { cookie: "fc_session=valid-session" }, payload: { profileData: { fullName: "" } } }); assert.equal(missing.statusCode, 400);
    const invalid = await app.inject({ method: "PUT", url: "/resume/profile", headers: { cookie: "fc_session=valid-session" }, payload: { profileData: { fullName: "Applicant", email: "not-an-email" } } }); assert.equal(invalid.statusCode, 400);
    assert.equal(stub.statements.some(x => x.sql.includes("INSERT INTO applicant_resume_profiles")), false);
  } finally { await app.close(); }
});
test("resume version history is restricted to the authenticated applicant", async () => {
  const stub = fixture(); const app = await createApp(stub.pool);
  try { const response = await app.inject({ method: "GET", url: "/resume/versions", headers: { cookie: "fc_session=valid-session" } }); assert.equal(response.statusCode, 200);
    const query = stub.statements.find(x => x.sql.includes("FROM applicant_resume_profile_versions")); assert.deepEqual(query?.params, [USER_ID]);
  } finally { await app.close(); }
});
test("resume version restore requires an authenticated applicant", async () => {
  const stub = fixture(false); const app = await createApp(stub.pool);
  try {
    const response = await app.inject({ method: "POST", url: "/resume/versions/1/restore", payload: {} });
    assert.equal(response.statusCode, 401);
  } finally { await app.close(); }
});

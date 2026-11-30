import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerCsrfProtection } from "../src/csrf.js";

test("CSRF protection rejects missing token and untrusted Origin", async () => {
  const previousOrigins = process.env.APP_ALLOWED_ORIGINS;
  process.env.APP_ALLOWED_ORIGINS = "https://futurechange.test";
  const app = Fastify({ logger: false });
  await registerCsrfProtection(app);
  app.post("/mutate", async () => ({ changed: true }));
  try {
    const csrf = await app.inject({ method: "GET", url: "/auth/csrf" });
    assert.equal(csrf.statusCode, 200);
    const token = csrf.json().token as string;
    const setCookie = String(csrf.headers["set-cookie"]);
    const cookie = setCookie.split(";")[0];

    const missing = await app.inject({
      method: "POST", url: "/mutate",
      headers: { origin: "https://futurechange.test", cookie }
    });
    assert.equal(missing.statusCode, 403);

    const wrongOrigin = await app.inject({
      method: "POST", url: "/mutate",
      headers: { origin: "https://attacker.test", cookie, "x-csrf-token": token }
    });
    assert.equal(wrongOrigin.statusCode, 403);

    const valid = await app.inject({
      method: "POST", url: "/mutate",
      headers: { origin: "https://futurechange.test", cookie, "x-csrf-token": token }
    });
    assert.equal(valid.statusCode, 200);
    assert.deepEqual(valid.json(), { changed: true });
  } finally {
    await app.close();
    if (previousOrigins === undefined) delete process.env.APP_ALLOWED_ORIGINS;
    else process.env.APP_ALLOWED_ORIGINS = previousOrigins;
  }
});

test("CORS preflight is limited to configured browser and Android origins", async () => {
  const previousOrigins = process.env.APP_ALLOWED_ORIGINS;
  process.env.APP_ALLOWED_ORIGINS = "https://futurechange.test,https://localhost,capacitor://localhost";
  const app = Fastify({ logger: false });
  await registerCsrfProtection(app);
  try {
    const allowed = await app.inject({ method: "OPTIONS", url: "/auth/login", headers: { origin: "https://localhost", "access-control-request-method": "POST" } });
    assert.equal(allowed.statusCode, 204);
    assert.equal(allowed.headers["access-control-allow-origin"], "https://localhost");
    assert.equal(allowed.headers["access-control-allow-credentials"], "true");
    const blocked = await app.inject({ method: "OPTIONS", url: "/auth/login", headers: { origin: "https://attacker.test" } });
    assert.equal(blocked.statusCode, 403);
  } finally {
    await app.close();
    if (previousOrigins === undefined) delete process.env.APP_ALLOWED_ORIGINS;
    else process.env.APP_ALLOWED_ORIGINS = previousOrigins;
  }
});

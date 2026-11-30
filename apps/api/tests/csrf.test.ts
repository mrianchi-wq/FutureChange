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

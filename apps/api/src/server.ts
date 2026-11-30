import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { Pool } from "pg";
import { registerAuthRoutes } from "./auth.js";
import { registerTenantRoutes } from "./tenancy.js";
import { registerJobApplicationRoutes } from "./job-applications.js";
import { registerResumeRoutes } from "./resume.js";
import { registerPortfolioRoutes } from "./portfolio.js";
import { registerJobSourceRoutes } from "./job-source-connectors.js";
import { registerNotificationRoutes } from "./notifications.js";
import { registerAssistantRoutes } from "./assistant.js";
import { registerReferralRoutes } from "./referrals.js";
import { registerRecruitmentRoutes } from "./recruitment.js";
import { registerOwnerIdentityRoutes } from "./owner-identity.js";
import { registerCsrfProtection } from "./csrf.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL must be configured before the API can start.");
}

const pool = new Pool({
  connectionString: databaseUrl,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000
});

const app = Fastify({
  logger: {
    redact: ["req.headers.authorization", "req.headers.cookie"]
  },
  bodyLimit: 16 * 1024
});

await app.register(rateLimit, {
  global: false,
  hook: "preHandler"
});

await registerCsrfProtection(app);

app.get("/health", async (_request, reply) => {
  try {
    await pool.query("SELECT 1");
    return reply.send({ status: "ok", service: "futurechange-api", version: "0.2.0" });
  } catch {
    return reply.code(503).send({ status: "unhealthy", service: "futurechange-api" });
  }
});

await registerAuthRoutes(app, pool);
await registerOwnerIdentityRoutes(app, pool);
await registerTenantRoutes(app, pool);
await registerJobApplicationRoutes(app, pool);
await registerResumeRoutes(app, pool);
await registerPortfolioRoutes(app, pool);
await registerJobSourceRoutes(app, pool);
await registerNotificationRoutes(app, pool);
await registerAssistantRoutes(app, pool);
await registerReferralRoutes(app, pool);
await registerRecruitmentRoutes(app, pool);

app.addHook("onClose", async () => {
  await pool.end();
});

const port = Number(process.env.API_PORT ?? 4000);
await app.listen({ port, host: "0.0.0.0" });

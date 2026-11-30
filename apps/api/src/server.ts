import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import cors from "@fastify/cors";
import { Pool } from "pg";
import { registerAuthRoutes } from "./auth.js";
import { registerTenantRoutes } from "./tenancy.js";
import { registerJobApplicationRoutes } from "./job-applications.js";
import { registerCareerProfileRoutes } from "./career-profile.js";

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
    redact: ["req.headers.authorization", "req.headers.cookie", "req.headers.x-owner-action-token"]
  },
  bodyLimit: 16 * 1024
});

const allowedOrigins = new Set([
  "https://localhost",
  "capacitor://localhost",
  "http://localhost:5173",
  ...(process.env.WEB_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean)
]);

await app.register(cors, {
  origin(origin, callback) {
    if (!origin) return callback(null, false);
    callback(null, allowedOrigins.has(origin));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Owner-Action-Token"]
});

await app.register(rateLimit, {
  global: false,
  hook: "preHandler"
});

app.get("/health", async () => ({
  status: "ok",
  service: "futurechange-api",
  version: "0.2.0"
}));

await registerAuthRoutes(app, pool);
await registerTenantRoutes(app, pool);
await registerJobApplicationRoutes(app, pool);
await registerCareerProfileRoutes(app, pool);

app.addHook("onClose", async () => {
  await pool.end();
});

const port = Number(process.env.API_PORT ?? 4000);
await app.listen({ port, host: "0.0.0.0" });

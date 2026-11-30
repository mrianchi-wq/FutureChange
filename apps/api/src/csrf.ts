import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

const COOKIE = "fc_csrf";
const TOKEN_TTL_SECONDS = 60 * 60 * 2;
const cookieSameSite = () => process.env.NODE_ENV === "production" ? "None" : "Strict";

function readCookie(request: FastifyRequest): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index >= 0 && part.slice(0, index).trim() === COOKIE) {
      try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function equal(leftValue: string, rightValue: string): boolean {
  const left = Buffer.from(leftValue, "utf8");
  const right = Buffer.from(rightValue, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function allowedOrigins(): Set<string> {
  const configured = (process.env.APP_ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (configured.length) return new Set(configured);
  if (process.env.NODE_ENV === "production") return new Set();
  return new Set(["http://localhost:5173", "http://127.0.0.1:5173", "capacitor://localhost", "https://localhost"]);
}

export async function registerCsrfProtection(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (!origin) return;
    if (!allowedOrigins().has(origin)) return reply.code(403).send({ error: "Request origin is not allowed." });
    reply.header("Access-Control-Allow-Origin", origin);
    reply.header("Access-Control-Allow-Credentials", "true");
    reply.header("Access-Control-Allow-Headers", "Content-Type, x-csrf-token");
    reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    reply.header("Access-Control-Max-Age", "600");
    reply.header("Vary", "Origin");
  });
  app.options("/*", async (_request, reply) => reply.code(204).send());

  app.get("/auth/csrf", async (_request, reply) => {
    const token = randomBytes(32).toString("base64url");
    const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
    reply.header("Set-Cookie", `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=${cookieSameSite()};${secure} Max-Age=${TOKEN_TTL_SECONDS}`);
    return reply.send({ token, expiresInSeconds: TOKEN_TTL_SECONDS });
  });

  app.addHook("preHandler", async (request, reply) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return;
    const origin = request.headers.origin;
    const tokenCookie = readCookie(request);
    const tokenHeader = request.headers["x-csrf-token"];
    if (!origin || !allowedOrigins().has(origin) || !tokenCookie || typeof tokenHeader !== "string" || !equal(tokenCookie, tokenHeader)) {
      return reply.code(403).send({ error: "Request origin or CSRF verification failed." });
    }
  });
}

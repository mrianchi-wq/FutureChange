import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import argon2 from "argon2";

const SESSION_COOKIE = "fc_session";
const OWNER_ACTION_COOKIE = "fc_owner_action";
const OWNER_ACTION_GRANT_TTL_SECONDS = 5 * 60;
const OWNER_ACTION_SCOPES = [
  "owner.security.manage",
  "platform.settings.manage",
  "accounts.manage",
  "organizations.manage",
  "monitoring.manage",
  "billing.manage",
  "data_access.manage"
] as const;
export type OwnerActionScope = typeof OWNER_ACTION_SCOPES[number];
const SESSION_TTL_SECONDS = 60 * 60 * 8;
const PASSWORD_MIN_BYTES = 12;
const PASSWORD_MAX_BYTES = 128;

type AuthBody = { email: string; password: string };
type OwnerSetupBody = AuthBody & { displayName: string; setupToken: string };
type SecurityPinBody = { pin: string; confirmPin?: string; scope?: OwnerActionScope; password?: string };
export type SessionUser = {
  id: string;
  email: string;
  display_name: string | null;
  role: string | null;
};

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function isValidOwnerSecurityPin(value: string): boolean {
  return /^\d{6,12}$/.test(value);
}

function validPassword(value: string): boolean {
  const bytes = Buffer.byteLength(value, "utf8");
  return bytes >= PASSWORD_MIN_BYTES && bytes <= PASSWORD_MAX_BYTES;
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function cookieValue(request: FastifyRequest, name: string): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function setSessionCookie(reply: FastifyReply, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  reply.header(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict;${secure} Max-Age=${SESSION_TTL_SECONDS}`
  );
}

function clearSessionCookie(reply: FastifyReply): void {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  reply.header(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict;${secure} Max-Age=0`
  );
}

function setOwnerActionCookie(reply: FastifyReply, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  reply.header(
    "Set-Cookie",
    `${OWNER_ACTION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict;${secure} Max-Age=${OWNER_ACTION_GRANT_TTL_SECONDS}`
  );
}

function clearOwnerActionCookie(reply: FastifyReply): void {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  reply.header(
    "Set-Cookie",
    `${OWNER_ACTION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict;${secure} Max-Age=0`
  );
}

export async function consumeOwnerActionGrant(
  pool: Pool,
  request: FastifyRequest,
  reply: FastifyReply,
  requiredScope: OwnerActionScope
): Promise<boolean> {
  const owner = await loadSession(pool, request);
  const token = cookieValue(request, OWNER_ACTION_COOKIE);
  const sessionToken = cookieValue(request, SESSION_COOKIE);
  if (!owner || owner.role !== "master_owner" || !token || token.length > 200 || !sessionToken) {
    clearOwnerActionCookie(reply);
    return false;
  }

  const client = await pool.connect();
  let authorized = false;
  try {
    await client.query("BEGIN");
    const activeSession = await client.query(
      "SELECT id FROM auth_sessions WHERE user_id = $1 AND token_hash = $2 AND revoked_at IS NULL AND expires_at > now() FOR UPDATE",
      [owner.id, digest(sessionToken)]
    );
    if (!activeSession.rowCount) {
      await client.query("ROLLBACK");
      return false;
    }

    const consumed = await client.query<{ id: string }>(
      "UPDATE owner_action_grants SET consumed_at = now() WHERE user_id = $1 AND session_token_hash = $2 AND token_hash = $3 AND scope = $4 AND consumed_at IS NULL AND expires_at > now() RETURNING id",
      [owner.id, digest(sessionToken), digest(token), requiredScope]
    );
    if (!consumed.rowCount) {
      await client.query(
        "INSERT INTO audit_events (actor_user_id, action, target_type, outcome) VALUES ($1, 'owner.action_grant.denied', 'owner_action', 'denied')",
        [owner.id]
      );
    } else {
      await client.query(
        "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.action_grant.consumed', 'owner_action', $2, 'success')",
        [owner.id, consumed.rows[0].id]
      );
      authorized = true;
    }
    await client.query("COMMIT");
    return authorized;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
    throw error;
  } finally {
    client.release();
    clearOwnerActionCookie(reply);
  }
}

function setupTokenMatches(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

async function createSession(pool: Pool, userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = digest(token);
  await pool.query(
    `INSERT INTO auth_sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '8 hours')`,
    [userId, tokenHash]
  );
  return token;
}

export async function loadSession(pool: Pool, request: FastifyRequest): Promise<SessionUser | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 200) return null;

  const result = await pool.query<SessionUser>(
    `SELECT u.id, u.email, u.display_name, pr.role
       FROM auth_sessions s
       JOIN app_users u ON u.id = s.user_id
       LEFT JOIN platform_roles pr
         ON pr.user_id = u.id AND pr.revoked_at IS NULL
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
      LIMIT 1`,
    [digest(token)]
  );
  if (!result.rows[0]) return null;

  await pool.query(
    "UPDATE auth_sessions SET last_seen_at = now() WHERE token_hash = $1",
    [digest(token)]
  );
  return result.rows[0];
}

function passwordBodySchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["email", "password"],
    properties: {
      email: { type: "string", minLength: 3, maxLength: 254 },
      password: { type: "string", minLength: 12, maxLength: 128 }
    }
  } as const;
}

export async function registerAuthRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  // A process-local dummy hash equalizes the expensive password-verification
  // path for unknown accounts without introducing a permanent account lockout.
  const dummyPasswordHash = await argon2.hash(randomBytes(32).toString("hex"), {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1
  });
  app.post<{ Body: OwnerSetupBody }>(
    "/auth/owner/setup",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["email", "password", "displayName", "setupToken"],
          properties: {
            email: { type: "string", minLength: 3, maxLength: 254 },
            password: { type: "string", minLength: 12, maxLength: 128 },
            displayName: { type: "string", minLength: 1, maxLength: 100 },
            setupToken: { type: "string", minLength: 32, maxLength: 512 }
          }
        }
      }
    },
    async (request, reply) => {
      const expectedToken = process.env.OWNER_SETUP_TOKEN;
      if (!expectedToken || expectedToken.length < 32) {
        return reply.code(503).send({ error: "Owner setup is not configured." });
      }

      const email = normalizeEmail(request.body.email);
      const displayName = request.body.displayName.trim();
      if (!validEmail(email) || !displayName || !validPassword(request.body.password)) {
        return reply.code(400).send({ error: "Please check the supplied details and password requirements." });
      }
      if (!setupTokenMatches(request.body.setupToken, expectedToken)) {
        return reply.code(403).send({ error: "Owner setup is unavailable or the setup authorization is invalid." });
      }

      const client: PoolClient = await pool.connect();
      let userId: string;
      try {
        await client.query("BEGIN");
        const existing = await client.query(
          "SELECT 1 FROM platform_roles WHERE role = 'master_owner' AND revoked_at IS NULL LIMIT 1"
        );
        if (existing.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(409).send({ error: "Master Owner setup has already been completed." });
        }

        const user = await client.query<{ id: string }>(
          "INSERT INTO app_users (email, display_name) VALUES ($1, $2) RETURNING id",
          [email, displayName]
        );
        userId = user.rows[0].id;
        const passwordHash = await argon2.hash(request.body.password, {
          type: argon2.argon2id,
          memoryCost: 19456,
          timeCost: 2,
          parallelism: 1
        });
        await client.query(
          "INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)",
          [userId, passwordHash]
        );
        await client.query(
          "INSERT INTO platform_roles (user_id, role) VALUES ($1, 'master_owner')",
          [userId]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.bootstrap.completed', 'user', $1, 'success')",
          [userId]
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        app.log.error({ err: error }, "Owner setup failed");
        return reply.code(409).send({ error: "Owner setup could not be completed." });
      } finally {
        client.release();
      }

      const token = await createSession(pool, userId!);
      setSessionCookie(reply, token);
      return reply.code(201).send({
        user: { id: userId!, email, displayName, role: "master_owner" }
      });
    }
  );

  app.post<{ Body: AuthBody }>(
    "/auth/login",
    {
      config: { rateLimit: { max: 8, timeWindow: "15 minutes" } },
      schema: { body: passwordBodySchema() }
    },
    async (request, reply) => {
      const email = normalizeEmail(request.body.email);
      if (!validEmail(email) || !validPassword(request.body.password)) {
        return reply.code(401).send({ error: "Invalid email or password." });
      }

      const result = await pool.query<{
        id: string;
        email: string;
        display_name: string | null;
        password_hash: string;
        failed_login_count: number;
        role: string | null;
      }>(
        `SELECT u.id, u.email, u.display_name, c.password_hash,
                c.failed_login_count, pr.role
           FROM app_users u
           JOIN user_credentials c ON c.user_id = u.id
           LEFT JOIN platform_roles pr
             ON pr.user_id = u.id AND pr.revoked_at IS NULL
          WHERE u.email = $1
          LIMIT 1`,
        [email]
      );
      const account = result.rows[0];
      const genericFailure = () => reply.code(401).send({ error: "Invalid email or password." });

      if (!account) {
        // Perform a dummy Argon2 verification so unknown accounts do not return
        // substantially faster than accounts with an incorrect password.
        await argon2.verify(dummyPasswordHash, request.body.password);
        // Record the failed attempt without storing the submitted email address.
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, outcome) VALUES (NULL, 'auth.login.failed', 'account', 'denied')"
        );
        return genericFailure();
      }

      const matches = await argon2.verify(account.password_hash, request.body.password);
      if (!matches) {
        await pool.query(
          `UPDATE user_credentials
              SET failed_login_count = CASE
                    WHEN updated_at < now() - interval '15 minutes' THEN 1
                    ELSE failed_login_count + 1
                  END,
                  locked_until = NULL,
                  updated_at = now()
            WHERE user_id = $1`,
          [account.id]
        );
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.login.failed', 'user', $1, 'denied')",
          [account.id]
        );
        return genericFailure();
      }

      await pool.query(
        "UPDATE user_credentials SET failed_login_count = 0, locked_until = NULL, updated_at = now() WHERE user_id = $1",
        [account.id]
      );
      await pool.query(
        "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.login.succeeded', 'user', $1, 'success')",
        [account.id]
      );

      const token = await createSession(pool, account.id);
      setSessionCookie(reply, token);
      return reply.send({
        user: { id: account.id, email: account.email, displayName: account.display_name, role: account.role }
      });
    }
  );

  app.get("/auth/owner/security-pin/status", async (request, reply) => {
    const owner = await loadSession(pool, request);
    if (!owner) return reply.code(401).send({ error: "Authentication required." });
    if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
    const result = await pool.query(
      "SELECT 1 FROM owner_security_credentials WHERE user_id = $1 LIMIT 1",
      [owner.id]
    );
    return reply.send({ configured: Boolean(result.rowCount) });
  });

  app.post<{ Body: SecurityPinBody }>(
    "/auth/owner/security-pin/setup",
    {
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["pin", "confirmPin", "password"],
          properties: {
            pin: { type: "string", minLength: 6, maxLength: 12, pattern: "^[0-9]+$" },
            confirmPin: { type: "string", minLength: 6, maxLength: 12, pattern: "^[0-9]+$" },
            password: { type: "string", minLength: 12, maxLength: 128 }
          }
        }
      }
    },
    async (request, reply) => {
      const owner = await loadSession(pool, request);
      if (!owner) return reply.code(401).send({ error: "Authentication required." });
      if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
      if (!isValidOwnerSecurityPin(request.body.pin) || request.body.pin !== request.body.confirmPin) {
        return reply.code(400).send({ error: "PINs must match and contain 6 to 12 digits." });
      }
      if (!request.body.password || !validPassword(request.body.password)) {
        return reply.code(400).send({ error: "Re-enter your Master Owner password to configure the Security PIN." });
      }
      const credentialResult = await pool.query<{ password_hash: string }>(
        "SELECT password_hash FROM user_credentials WHERE user_id = $1",
        [owner.id]
      );
      const passwordHash = credentialResult.rows[0]?.password_hash;
      if (!passwordHash || !(await argon2.verify(passwordHash, request.body.password))) {
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.security_pin.setup_reauth_failed', 'user', $1, 'denied')",
          [owner.id]
        );
        return reply.code(401).send({ error: "Owner password verification failed." });
      }

      const pinHash = await argon2.hash(request.body.pin, {
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1
      });
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          "INSERT INTO owner_security_credentials (user_id, pin_hash) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING RETURNING user_id",
          [owner.id, pinHash]
        );
        if (!inserted.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(409).send({ error: "Master Owner Security PIN is already configured." });
        }
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.security_pin.created', 'user', $1, 'success')",
          [owner.id]
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        app.log.error({ err: error }, "Owner Security PIN setup failed");
        return reply.code(500).send({ error: "Security PIN setup could not be completed." });
      } finally {
        client.release();
      }
      return reply.code(201).send({ configured: true });
    }
  );

  app.post<{ Body: SecurityPinBody }>(
    "/auth/owner/security-pin/verify",
    {
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["pin", "scope"],
          properties: {
            pin: { type: "string", minLength: 6, maxLength: 12, pattern: "^[0-9]+$" },
            scope: { type: "string", enum: OWNER_ACTION_SCOPES }
          }
        }
      }
    },
    async (request, reply) => {
      const owner = await loadSession(pool, request);
      if (!owner) return reply.code(401).send({ error: "Authentication required." });
      if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });

      const result = await pool.query<{ pin_hash: string; failed_attempts: number; locked_until: Date | null }>(
        "SELECT pin_hash, failed_attempts, locked_until FROM owner_security_credentials WHERE user_id = $1",
        [owner.id]
      );
      const credential = result.rows[0];
      if (!credential) return reply.code(409).send({ error: "Master Owner Security PIN has not been configured." });
      if (credential.locked_until && credential.locked_until.getTime() > Date.now()) {
        return reply.code(429).send({ error: "PIN verification is temporarily locked. Try again later." });
      }

      const matches = await argon2.verify(credential.pin_hash, request.body.pin);
      if (!matches) {
        await pool.query(
          `UPDATE owner_security_credentials
              SET failed_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1 ELSE failed_attempts + 1 END,
                  locked_until = CASE
                    WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1 ELSE failed_attempts + 1 END) >= 5
                    THEN now() + interval '15 minutes'
                    ELSE NULL
                  END,
                  updated_at = now()
            WHERE user_id = $1`,
          [owner.id]
        );
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.security_pin.verify_failed', 'user', $1, 'denied')",
          [owner.id]
        );
        return reply.code(401).send({ verified: false, error: "Security PIN is incorrect." });
      }

      await pool.query(
        "UPDATE owner_security_credentials SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE user_id = $1",
        [owner.id]
      );
      const sessionToken = cookieValue(request, SESSION_COOKIE);
      if (!sessionToken) return reply.code(401).send({ error: "Authentication required." });
      const grantToken = randomBytes(32).toString("base64url");
      await pool.query(
        "DELETE FROM owner_action_grants WHERE user_id = $1 AND (expires_at <= now() OR consumed_at IS NOT NULL)",
        [owner.id]
      );
      await pool.query(
        `INSERT INTO owner_action_grants (user_id, session_token_hash, token_hash, scope, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '5 minutes')`,
        [owner.id, digest(sessionToken), digest(grantToken), request.body.scope]
      );
      await pool.query(
        "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1, 'owner.security_pin.verified', 'user', $1, 'success', jsonb_build_object('scope', $2))",
        [owner.id, request.body.scope]
      );
      setOwnerActionCookie(reply, grantToken);
      return reply.send({ verified: true, scope: request.body.scope, expiresInSeconds: OWNER_ACTION_GRANT_TTL_SECONDS });
    }
  );

  app.get("/auth/me", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    return reply.send({
      user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role }
    });
  });

  app.post("/auth/logout", async (request, reply) => {
    const owner = await loadSession(pool, request);
    const token = cookieValue(request, SESSION_COOKIE);
    if (token && token.length <= 200) {
      await pool.query(
        "UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
        [digest(token)]
      );
    }
    if (owner?.role === "master_owner") {
      await pool.query(
        "DELETE FROM owner_action_grants WHERE user_id = $1 AND consumed_at IS NULL",
        [owner.id]
      );
    }
    clearSessionCookie(reply);
    clearOwnerActionCookie(reply);
    return reply.code(204).send();
  });
}

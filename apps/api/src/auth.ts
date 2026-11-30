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
type OwnerPasswordChangeBody = { currentPassword: string; newPassword: string; confirmPassword: string };
type OwnerRecoveryCodesBody = { currentPassword: string };
type OwnerPasswordRecoveryBody = { email: string; recoveryCode: string; newPassword: string; confirmPassword: string };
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
  const mobileGrant = request.headers.authorization?.startsWith("Bearer ") ? request.headers["x-owner-action-token"] : undefined;
  const token = (typeof mobileGrant === "string" ? mobileGrant : null) || cookieValue(request, OWNER_ACTION_COOKIE);
  const sessionToken = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7).trim() : cookieValue(request, SESSION_COOKIE);
  if (!owner || owner.role !== "master_owner" || !token || token.length > 200 || !sessionToken) {
    clearOwnerActionCookie(reply);
    return false;
  }

  const client = await pool.connect();
  let authorized = false;
  let discardClient = false;
  try {
    await client.query("BEGIN");
    const activeSession = await client.query(
      `SELECT s.id FROM auth_sessions s
        WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND (s.token_hash = $2 OR EXISTS (
            SELECT 1 FROM mobile_access_tokens a
             WHERE a.session_id = s.id AND a.token_hash = $2 AND a.expires_at > now()
          ))
        FOR UPDATE`,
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
    try {
      await client.query("ROLLBACK");
    } catch {
      // Do not return a connection with uncertain transaction state to the pool.
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient ? new Error("Owner grant rollback failed; discard connection.") : undefined);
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
  const authorization = request.headers.authorization;
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : null;
  const token = bearer || cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 200) return null;

  if (bearer) {
    const result = await pool.query<SessionUser>(
      `SELECT u.id, u.email, u.display_name, pr.role
         FROM mobile_access_tokens a
         JOIN auth_sessions s ON s.id = a.session_id
         JOIN app_users u ON u.id = s.user_id
         LEFT JOIN platform_roles pr ON pr.user_id = u.id AND pr.revoked_at IS NULL
        WHERE a.token_hash = $1 AND a.expires_at > now()
          AND s.revoked_at IS NULL AND s.expires_at > now()
        LIMIT 1`,
      [digest(token)]
    );
    if (!result.rows[0]) return null;
    await pool.query(
      "UPDATE auth_sessions SET last_seen_at = now() WHERE id = (SELECT session_id FROM mobile_access_tokens WHERE token_hash = $1)",
      [digest(token)]
    );
    return result.rows[0];
  }

  const result = await pool.query<SessionUser>(
    `SELECT u.id, u.email, u.display_name, pr.role
       FROM auth_sessions s
       JOIN app_users u ON u.id = s.user_id
       LEFT JOIN platform_roles pr ON pr.user_id = u.id AND pr.revoked_at IS NULL
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
      LIMIT 1`,
    [digest(token)]
  );
  if (!result.rows[0]) return null;
  await pool.query("UPDATE auth_sessions SET last_seen_at = now() WHERE token_hash = $1", [digest(token)]);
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
        locked_until: Date | null;
        role: string | null;
      }>(
        `SELECT u.id, u.email, u.display_name, c.password_hash,
                c.failed_login_count, c.locked_until, pr.role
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

      // Locked accounts still perform an Argon2id verification to avoid
      // exposing account lock state through a noticeably faster response.
      const matches = await argon2.verify(account.password_hash, request.body.password);
      if (account.locked_until && account.locked_until.getTime() > Date.now()) {
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.login.locked', 'user', $1, 'denied')",
          [account.id]
        );
        return genericFailure();
      }
      if (!matches) {
        await pool.query(
          `UPDATE user_credentials
              SET failed_login_count = CASE
                    WHEN updated_at < now() - interval '15 minutes' THEN 1
                    ELSE failed_login_count + 1
                  END,
                  locked_until = CASE
                    WHEN (CASE
                      WHEN updated_at < now() - interval '15 minutes' THEN 1
                      ELSE failed_login_count + 1
                    END) >= 10
                    THEN now() + interval '15 minutes'
                    ELSE NULL
                  END,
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

      // Re-check lockout atomically after password verification. A concurrent
      // failed login may have reached the lockout threshold after the initial
      // account read; a stale unlocked snapshot must never issue a new session.
      const unlocked = await pool.query<{ user_id: string }>(
        `UPDATE user_credentials
            SET failed_login_count = 0, locked_until = NULL, updated_at = now()
          WHERE user_id = $1
            AND (locked_until IS NULL OR locked_until <= now())
          RETURNING user_id`,
        [account.id]
      );
      if (!unlocked.rowCount) {
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.login.locked', 'user', $1, 'denied')",
          [account.id]
        );
        return genericFailure();
      }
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

  // Native mobile authentication uses opaque bearer tokens. Access tokens
  // expire after 15 minutes; refresh tokens rotate on every use and are stored
  // only as SHA-256 digests in the database.
  app.post<{ Body: AuthBody }>("/auth/mobile/login", {
    config: { rateLimit: { max: 8, timeWindow: "15 minutes" } },
    schema: { body: passwordBodySchema() }
  }, async (request, reply) => {
    const email = normalizeEmail(request.body.email);
    if (!validEmail(email) || !validPassword(request.body.password)) {
      return reply.code(401).send({ error: "Invalid email or password." });
    }
    const result = await pool.query<{
      id: string; email: string; display_name: string | null; password_hash: string;
      failed_login_count: number; locked_until: Date | null; role: string | null;
    }>(
      `SELECT u.id, u.email, u.display_name, c.password_hash,
              c.failed_login_count, c.locked_until, pr.role
         FROM app_users u JOIN user_credentials c ON c.user_id = u.id
         LEFT JOIN platform_roles pr ON pr.user_id = u.id AND pr.revoked_at IS NULL
        WHERE u.email = $1 LIMIT 1`,
      [email]
    );
    const account = result.rows[0];
    if (!account) {
      await argon2.verify(dummyPasswordHash, request.body.password);
      await pool.query("INSERT INTO audit_events (actor_user_id, action, target_type, outcome) VALUES (NULL, 'auth.mobile.login.failed', 'account', 'denied')");
      return reply.code(401).send({ error: "Invalid email or password." });
    }
    const matches = await argon2.verify(account.password_hash, request.body.password);
    if (account.locked_until && account.locked_until.getTime() > Date.now()) {
      return reply.code(401).send({ error: "Invalid email or password." });
    }
    if (!matches) {
      await pool.query(
        `UPDATE user_credentials SET failed_login_count = CASE WHEN updated_at < now() - interval '15 minutes' THEN 1 ELSE failed_login_count + 1 END,
          locked_until = CASE WHEN (CASE WHEN updated_at < now() - interval '15 minutes' THEN 1 ELSE failed_login_count + 1 END) >= 10
            THEN now() + interval '15 minutes' ELSE NULL END, updated_at = now() WHERE user_id = $1`,
        [account.id]
      );
      await pool.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.mobile.login.failed', 'user', $1, 'denied')", [account.id]);
      return reply.code(401).send({ error: "Invalid email or password." });
    }
    const unlocked = await pool.query("UPDATE user_credentials SET failed_login_count = 0, locked_until = NULL, updated_at = now() WHERE user_id = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING user_id", [account.id]);
    if (!unlocked.rowCount) return reply.code(401).send({ error: "Invalid email or password." });

    const accessToken = randomBytes(32).toString("base64url");
    const refreshToken = randomBytes(48).toString("base64url");
    const client = await pool.connect();
    let discardClient = false;
    try {
      await client.query("BEGIN");
      const session = await client.query<{ id: string }>(
        "INSERT INTO auth_sessions (user_id, token_hash, expires_at, user_agent) VALUES ($1, $2, now() + interval '30 days', $3) RETURNING id",
        [account.id, digest(refreshToken), request.headers["user-agent"]?.slice(0, 500) ?? null]
      );
      await client.query("INSERT INTO mobile_access_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '15 minutes')", [session.rows[0].id, digest(accessToken)]);
      await client.query("INSERT INTO mobile_refresh_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [session.rows[0].id, digest(refreshToken)]);
      await client.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.mobile.login.succeeded', 'user', $1, 'success')", [account.id]);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { discardClient = true; }
      throw error;
    } finally {
      client.release(discardClient ? new Error("Mobile login rollback failed; discard connection.") : undefined);
    }
    return reply.send({
      accessToken, refreshToken, tokenType: "Bearer",
      expiresInSeconds: 900, refreshExpiresInSeconds: 2592000,
      user: { id: account.id, email: account.email, displayName: account.display_name, role: account.role }
    });
  });

  app.post<{ Body: { refreshToken: string } }>("/auth/mobile/refresh", {
    config: { rateLimit: { max: 30, timeWindow: "15 minutes" } },
    schema: { body: { type: "object", additionalProperties: false, required: ["refreshToken"], properties: { refreshToken: { type: "string", minLength: 40, maxLength: 200 } } } }
  }, async (request, reply) => {
    const oldHash = digest(request.body.refreshToken);
    const client = await pool.connect();
    let response: { accessToken: string; refreshToken: string } | null = null;
    let denied = false;
    let discardClient = false;
    try {
      await client.query("BEGIN");
      const found = await client.query<{ id: string; session_id: string; user_id: string; used_at: Date | null; revoked_at: Date | null; expires_at: Date; session_revoked_at: Date | null; session_expires_at: Date }>(
        `SELECT r.id, r.session_id, s.user_id, r.used_at, r.revoked_at, r.expires_at, s.revoked_at AS session_revoked_at, s.expires_at AS session_expires_at
           FROM mobile_refresh_tokens r JOIN auth_sessions s ON s.id = r.session_id
          WHERE r.token_hash = $1 FOR UPDATE OF r, s`, [oldHash]
      );
      const token = found.rows[0];
      if (!token || token.revoked_at || token.session_revoked_at || token.expires_at.getTime() <= Date.now() || token.session_expires_at.getTime() <= Date.now()) {
        denied = true;
      } else if (token.used_at) {
        // Reuse of a rotated token indicates theft: revoke the entire device session.
        await client.query("UPDATE auth_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [token.session_id]);
        await client.query("UPDATE mobile_refresh_tokens SET revoked_at = now() WHERE session_id = $1 AND revoked_at IS NULL", [token.session_id]);
        await client.query("DELETE FROM mobile_access_tokens WHERE session_id = $1", [token.session_id]);
        await client.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'auth.mobile.refresh.reuse_detected', 'session', $2, 'denied')", [token.user_id, token.session_id]);
        denied = true;
      } else {
        const accessToken = randomBytes(32).toString("base64url");
        const refreshToken = randomBytes(48).toString("base64url");
        await client.query("UPDATE mobile_refresh_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL", [token.id]);
        await client.query("UPDATE auth_sessions SET expires_at = now() + interval '30 days', last_seen_at = now() WHERE id = $1", [token.session_id]);
        await client.query("INSERT INTO mobile_access_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '15 minutes')", [token.session_id, digest(accessToken)]);
        await client.query("INSERT INTO mobile_refresh_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')", [token.session_id, digest(refreshToken)]);
        response = { accessToken, refreshToken };
      }
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { discardClient = true; }
      throw error;
    } finally {
      client.release(discardClient ? new Error("Mobile refresh rollback failed; discard connection.") : undefined);
    }
    if (denied || !response) return reply.code(401).send({ error: "Mobile session is invalid. Sign in again." });
    return reply.send({ ...response, tokenType: "Bearer", expiresInSeconds: 900, refreshExpiresInSeconds: 2592000 });
  });

  app.post<{ Body: { refreshToken: string } }>("/auth/mobile/logout", {
    schema: { body: { type: "object", additionalProperties: false, required: ["refreshToken"], properties: { refreshToken: { type: "string", minLength: 40, maxLength: 200 } } } }
  }, async (request, reply) => {
    await pool.query(
      `UPDATE auth_sessions SET revoked_at = now()
        WHERE id = (SELECT session_id FROM mobile_refresh_tokens WHERE token_hash = $1)
          AND revoked_at IS NULL`, [digest(request.body.refreshToken)]
    );
    await pool.query(
      "UPDATE mobile_refresh_tokens SET revoked_at = now() WHERE session_id = (SELECT session_id FROM mobile_refresh_tokens WHERE token_hash = $1) AND revoked_at IS NULL",
      [digest(request.body.refreshToken)]
    );
    await pool.query(
      "DELETE FROM mobile_access_tokens WHERE session_id = (SELECT session_id FROM mobile_refresh_tokens WHERE token_hash = $1)",
      [digest(request.body.refreshToken)]
    );
    return reply.code(204).send();
  });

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
      clearOwnerActionCookie(reply);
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

      // A failed or locked verification must never leave an older grant cookie
      // available for accidental use by a later sensitive request.
      clearOwnerActionCookie(reply);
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

      // A concurrent failed verification may have locked the PIN after the
      // initial read but before Argon2 verification completed. Re-check the
      // lock atomically before issuing any privileged authorization grant.
      const unlocked = await pool.query(
        "UPDATE owner_security_credentials SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE user_id = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING user_id",
        [owner.id]
      );
      if (!unlocked.rowCount) {
        return reply.code(429).send({ error: "PIN verification is temporarily locked. Try again later." });
      }
      const sessionToken = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7).trim() : cookieValue(request, SESSION_COOKIE);
      if (!sessionToken) return reply.code(401).send({ error: "Authentication required." });
      const grantToken = randomBytes(32).toString("base64url");
      const grantClient = await pool.connect();
      let discardGrantClient = false;
      try {
        await grantClient.query("BEGIN");
        await grantClient.query(
          "DELETE FROM owner_action_grants WHERE user_id = $1 AND (expires_at <= now() OR consumed_at IS NOT NULL)",
          [owner.id]
        );
        // Keep only one outstanding authorization for this owner session. The
        // delete and insert share a transaction so parallel PIN checks cannot
        // leave multiple usable grants behind.
        await grantClient.query(
          "DELETE FROM owner_action_grants WHERE user_id = $1 AND session_token_hash = $2 AND consumed_at IS NULL",
          [owner.id, digest(sessionToken)]
        );
        await grantClient.query(
          `INSERT INTO owner_action_grants (user_id, session_token_hash, token_hash, scope, expires_at)
           VALUES ($1, $2, $3, $4, now() + interval '5 minutes')`,
          [owner.id, digest(sessionToken), digest(grantToken), request.body.scope]
        );
        await grantClient.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1, 'owner.security_pin.verified', 'user', $1, 'success', jsonb_build_object('scope', $2))",
          [owner.id, request.body.scope]
        );
        await grantClient.query("COMMIT");
      } catch (error) {
        try { await grantClient.query("ROLLBACK"); } catch { discardGrantClient = true; }
        throw error;
      } finally {
        grantClient.release(discardGrantClient ? new Error("Owner PIN grant rollback failed; discard connection.") : undefined);
      }
      if (request.headers.authorization?.startsWith("Bearer ")) {
        return reply.send({
          verified: true, scope: request.body.scope,
          expiresInSeconds: OWNER_ACTION_GRANT_TTL_SECONDS,
          ownerActionToken: grantToken
        });
      }
      setOwnerActionCookie(reply, grantToken);
      return reply.send({ verified: true, scope: request.body.scope, expiresInSeconds: OWNER_ACTION_GRANT_TTL_SECONDS });
    }
  );


  // Owner security management: session inventory, revocation, and PIN rotation.
  // Sensitive mutations consume a fresh, session-bound owner.security.manage grant.
  app.get("/auth/owner/security/sessions", async (request, reply) => {
    const owner = await loadSession(pool, request);
    if (!owner) return reply.code(401).send({ error: "Authentication required." });
    if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
    const currentToken = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7).trim() : cookieValue(request, SESSION_COOKIE);
    if (!currentToken) return reply.code(401).send({ error: "Authentication required." });
    const sessions = await pool.query<{
      id: string; created_at: Date; last_seen_at: Date; expires_at: Date;
      user_agent: string | null; current: boolean;
    }>(
      `SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.user_agent,
              (s.token_hash = $2 OR EXISTS (
                SELECT 1 FROM mobile_access_tokens a
                 WHERE a.session_id = s.id AND a.token_hash = $2 AND a.expires_at > now()
              )) AS current
         FROM auth_sessions s
        WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        ORDER BY s.last_seen_at DESC
        LIMIT 100`,
      [owner.id, digest(currentToken)]
    );
    return reply.send({ sessions: sessions.rows });
  });

  app.post<{ Params: { sessionId: string } }>(
    "/auth/owner/security/sessions/:sessionId/revoke",
    {
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
      schema: {
        params: {
          type: "object", additionalProperties: false, required: ["sessionId"],
          properties: { sessionId: { type: "string", format: "uuid" } }
        }
      }
    },
    async (request, reply) => {
      const owner = await loadSession(pool, request);
      if (!owner) return reply.code(401).send({ error: "Authentication required." });
      if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
        return reply.code(403).send({ error: "Verify your Security PIN to authorize this action." });
      }
      const currentToken = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7).trim() : cookieValue(request, SESSION_COOKIE);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const target = await client.query<{ id: string; token_hash: string }>(
          "SELECT id, token_hash FROM auth_sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL FOR UPDATE",
          [request.params.sessionId, owner.id]
        );
        if (!target.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(404).send({ error: "Active session not found." });
        }
        const currentSession = await client.query(
          `SELECT id FROM auth_sessions s WHERE s.user_id = $1 AND s.revoked_at IS NULL
            AND (s.token_hash = $2 OR EXISTS (
              SELECT 1 FROM mobile_access_tokens a
               WHERE a.session_id = s.id AND a.token_hash = $2 AND a.expires_at > now()
            )) LIMIT 1`,
          [owner.id, digest(currentToken ?? "")]
        );
        if (target.rows[0].id === currentSession.rows[0]?.id) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "Use sign out to end the current session." });
        }
        await client.query(
          "UPDATE auth_sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
          [request.params.sessionId, owner.id]
        );
        await client.query(
          "DELETE FROM owner_action_grants WHERE user_id = $1 AND session_token_hash = $2 AND consumed_at IS NULL",
          [owner.id, target.rows[0].token_hash]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.security.session_revoked', 'auth_session', $2, 'success')",
          [owner.id, request.params.sessionId]
        );
        await client.query("COMMIT");
        return reply.send({ revoked: true });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.get("/auth/owner/security/audit", async (request, reply) => {
    const owner = await loadSession(pool, request);
    if (!owner) return reply.code(401).send({ error: "Authentication required." });
    if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
    if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
      return reply.code(403).send({ error: "Verify your Security PIN to view security history." });
    }
    const events = await pool.query<{
      id: string; action: string; target_type: string | null; outcome: string;
      metadata: Record<string, unknown>; created_at: Date;
    }>(
      `SELECT id, action, target_type, outcome, metadata, created_at
         FROM audit_events
        WHERE actor_user_id = $1
          AND (
            action LIKE 'owner.security.%'
            OR action LIKE 'owner.action_grant.%'
            OR action LIKE 'owner.password.%'
            OR action LIKE 'owner.recovery_codes.%'
            OR action LIKE 'auth.%'
          )
        ORDER BY created_at DESC
        LIMIT 100`,
      [owner.id]
    );
    return reply.send({ events: events.rows });
  });

  app.post<{ Body: SecurityPinBody }>(
    "/auth/owner/security-pin/change",
    {
      config: { rateLimit: { max: 3, timeWindow: "15 minutes" } },
      schema: {
        body: {
          type: "object", additionalProperties: false,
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
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
        return reply.code(403).send({ error: "Verify your Security PIN to authorize this action." });
      }
      if (!isValidOwnerSecurityPin(request.body.pin) || request.body.pin !== request.body.confirmPin) {
        return reply.code(400).send({ error: "PINs must match and contain 6 to 12 digits." });
      }
      const ownerPassword = request.body.password;
      if (!ownerPassword || !validPassword(ownerPassword)) {
        return reply.code(400).send({ error: "Re-enter your Master Owner password to change the Security PIN." });
      }
      const credentials = await pool.query<{ password_hash: string }>(
        "SELECT password_hash FROM user_credentials WHERE user_id = $1",
        [owner.id]
      );
      if (!credentials.rows[0] || !(await argon2.verify(credentials.rows[0].password_hash, ownerPassword))) {
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.security_pin.change_reauth_failed', 'user', $1, 'denied')",
          [owner.id]
        );
        return reply.code(401).send({ error: "Owner password verification failed." });
      }
      const pinHash = await argon2.hash(request.body.pin, {
        type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
      });
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const changed = await client.query(
          `UPDATE owner_security_credentials
              SET pin_hash = $2, failed_attempts = 0, locked_until = NULL, updated_at = now()
            WHERE user_id = $1
            RETURNING user_id`,
          [owner.id, pinHash]
        );
        if (!changed.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(409).send({ error: "Configure your Security PIN before changing it." });
        }
        await client.query(
          "DELETE FROM owner_action_grants WHERE user_id = $1 AND consumed_at IS NULL",
          [owner.id]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.security_pin.changed', 'user', $1, 'success')",
          [owner.id]
        );
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally {
        client.release();
      }
      clearOwnerActionCookie(reply);
      return reply.send({ changed: true });
    }
  );

  app.post<{ Body: OwnerRecoveryCodesBody }>(
    "/auth/owner/recovery-codes/regenerate",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object", additionalProperties: false, required: ["currentPassword"],
          properties: { currentPassword: { type: "string", minLength: 12, maxLength: 128 } }
        }
      }
    },
    async (request, reply) => {
      const owner = await loadSession(pool, request);
      if (!owner) return reply.code(401).send({ error: "Authentication required." });
      if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
        return reply.code(403).send({ error: "Verify your Security PIN to authorize this action." });
      }
      const credentials = await pool.query<{ password_hash: string }>(
        "SELECT password_hash FROM user_credentials WHERE user_id = $1",
        [owner.id]
      );
      if (!credentials.rows[0] || !(await argon2.verify(credentials.rows[0].password_hash, request.body.currentPassword))) {
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.recovery_codes.regeneration_denied', 'user', $1, 'denied')",
          [owner.id]
        );
        return reply.code(401).send({ error: "Owner password verification failed." });
      }

      const codes = Array.from({ length: 10 }, () => randomBytes(24).toString("hex"));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "DELETE FROM owner_password_recovery_codes WHERE user_id = $1 AND used_at IS NULL",
          [owner.id]
        );
        for (const code of codes) {
          await client.query(
            "INSERT INTO owner_password_recovery_codes (user_id, code_hash) VALUES ($1, $2)",
            [owner.id, digest(code)]
          );
        }
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1, 'owner.recovery_codes.regenerated', 'user', $1, 'success', jsonb_build_object('count', 10))",
          [owner.id]
        );
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally {
        client.release();
      }
      return reply.send({
        recoveryCodes: codes,
        warning: "These codes are shown once. Store them offline in a secure place. Generating new codes invalidates all previous unused codes."
      });
    }
  );

  app.post<{ Body: OwnerPasswordRecoveryBody }>(
    "/auth/owner/password/recover",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object", additionalProperties: false,
          required: ["email", "recoveryCode", "newPassword", "confirmPassword"],
          properties: {
            email: { type: "string", minLength: 3, maxLength: 254 },
            recoveryCode: { type: "string", minLength: 48, maxLength: 48, pattern: "^[a-f0-9]{48}$" },
            newPassword: { type: "string", minLength: 12, maxLength: 128 },
            confirmPassword: { type: "string", minLength: 12, maxLength: 128 }
          }
        }
      }
    },
    async (request, reply) => {
      const email = normalizeEmail(request.body.email);
      const { recoveryCode, newPassword, confirmPassword } = request.body;
      if (!validEmail(email) || !validPassword(newPassword) || newPassword !== confirmPassword) {
        return reply.code(400).send({ error: "Recovery could not be completed. Check the supplied details." });
      }
      const replacementPasswordHash = await argon2.hash(newPassword, {
        type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
      });
      const replacementSessionToken = randomBytes(32).toString("base64url");
      const client = await pool.connect();
      let recoveredUserId: string | null = null;
      try {
        await client.query("BEGIN");
        const match = await client.query<{ id: string; user_id: string }>(
          `SELECT rc.id, rc.user_id
             FROM owner_password_recovery_codes rc
             JOIN app_users u ON u.id = rc.user_id
             JOIN platform_roles pr ON pr.user_id = u.id
            WHERE lower(u.email) = $1
              AND rc.code_hash = $2
              AND rc.used_at IS NULL
              AND pr.role = 'master_owner'
              AND pr.revoked_at IS NULL
            FOR UPDATE OF rc`,
          [email, digest(recoveryCode)]
        );
        const recovery = match.rows[0];
        if (!recovery) {
          await client.query(
            "INSERT INTO audit_events (actor_user_id, action, target_type, outcome) VALUES (NULL, 'owner.password.recovery_denied', 'owner_account', 'denied')"
          );
          await client.query("COMMIT");
          return reply.code(400).send({ error: "Recovery could not be completed. Check the supplied details." });
        }
        recoveredUserId = recovery.user_id;
        const consumed = await client.query(
          "UPDATE owner_password_recovery_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id",
          [recovery.id]
        );
        if (!consumed.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "Recovery could not be completed. Check the supplied details." });
        }
        await client.query(
          "UPDATE owner_password_recovery_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
          [recovery.user_id]
        );
        const changed = await client.query(
          `UPDATE user_credentials
              SET password_hash = $2, password_changed_at = now(),
                  password_version = password_version + 1,
                  failed_login_count = 0, locked_until = NULL, updated_at = now()
            WHERE user_id = $1
            RETURNING user_id`,
          [recovery.user_id, replacementPasswordHash]
        );
        if (!changed.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "Recovery could not be completed. Check the supplied details." });
        }
        await client.query(
          "UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
          [recovery.user_id]
        );
        await client.query(
          "DELETE FROM owner_action_grants WHERE user_id = $1",
          [recovery.user_id]
        );
        await client.query(
          "INSERT INTO auth_sessions (user_id, token_hash, expires_at, user_agent) VALUES ($1, $2, now() + interval '8 hours', $3)",
          [recovery.user_id, digest(replacementSessionToken), request.headers["user-agent"] ?? null]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.password.recovered', 'user', $1, 'success')",
          [recovery.user_id]
        );
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally {
        client.release();
      }
      if (!recoveredUserId) return reply.code(400).send({ error: "Recovery could not be completed. Check the supplied details." });
      setSessionCookie(reply, replacementSessionToken);
      clearOwnerActionCookie(reply);
      return reply.send({ recovered: true, sessionsRevoked: true });
    }
  );

  app.post<{ Body: OwnerPasswordChangeBody }>(
    "/auth/owner/password/change",
    {
      config: { rateLimit: { max: 3, timeWindow: "15 minutes" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["currentPassword", "newPassword", "confirmPassword"],
          properties: {
            currentPassword: { type: "string", minLength: 12, maxLength: 128 },
            newPassword: { type: "string", minLength: 12, maxLength: 128 },
            confirmPassword: { type: "string", minLength: 12, maxLength: 128 }
          }
        }
      }
    },
    async (request, reply) => {
      const owner = await loadSession(pool, request);
      if (!owner) return reply.code(401).send({ error: "Authentication required." });
      if (owner.role !== "master_owner") return reply.code(403).send({ error: "Master Owner access required." });
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
        return reply.code(403).send({ error: "Verify your Security PIN to authorize this action." });
      }

      const { currentPassword, newPassword, confirmPassword } = request.body;
      if (!validPassword(currentPassword) || !validPassword(newPassword) || newPassword !== confirmPassword) {
        return reply.code(400).send({ error: "Passwords must match and contain 12 to 128 UTF-8 bytes." });
      }
      const credentials = await pool.query<{ password_hash: string }>(
        "SELECT password_hash FROM user_credentials WHERE user_id = $1",
        [owner.id]
      );
      const currentHash = credentials.rows[0]?.password_hash;
      if (!currentHash || !(await argon2.verify(currentHash, currentPassword))) {
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.password.change_reauth_failed', 'user', $1, 'denied')",
          [owner.id]
        );
        return reply.code(401).send({ error: "Current Owner password verification failed." });
      }
      if (await argon2.verify(currentHash, newPassword)) {
        return reply.code(400).send({ error: "Choose a new password that is different from the current password." });
      }

      const isMobileSession = request.headers.authorization?.startsWith("Bearer ") ?? false;
      const sessionToken = isMobileSession
        ? request.headers.authorization!.slice(7).trim()
        : cookieValue(request, SESSION_COOKIE);
      if (!sessionToken) return reply.code(401).send({ error: "Authentication required." });
      const replacementSessionToken = randomBytes(32).toString("base64url");
      const replacementAccessToken = isMobileSession ? randomBytes(32).toString("base64url") : null;
      const replacementPasswordHash = await argon2.hash(newPassword, {
        type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
      });
      const client = await pool.connect();
      let discardClient = false;
      try {
        await client.query("BEGIN");
        const changed = await client.query(
          `UPDATE user_credentials
              SET password_hash = $2, password_changed_at = now(),
                  password_version = password_version + 1,
                  failed_login_count = 0, locked_until = NULL, updated_at = now()
            WHERE user_id = $1
            RETURNING user_id`,
          [owner.id, replacementPasswordHash]
        );
        if (!changed.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(409).send({ error: "Owner password credentials are not configured." });
        }
        await client.query(
          "UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
          [owner.id]
        );
        const newSession = await client.query<{ id: string }>(
          "INSERT INTO auth_sessions (user_id, token_hash, expires_at, user_agent) VALUES ($1, $2, now() + CASE WHEN $4 THEN interval '30 days' ELSE interval '8 hours' END, $3) RETURNING id",
          [owner.id, digest(replacementSessionToken), request.headers["user-agent"] ?? null, isMobileSession]
        );
        if (isMobileSession && replacementAccessToken) {
          await client.query(
            "INSERT INTO mobile_access_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '15 minutes')",
            [newSession.rows[0].id, digest(replacementAccessToken)]
          );
          await client.query(
            "INSERT INTO mobile_refresh_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')",
            [newSession.rows[0].id, digest(replacementSessionToken)]
          );
        }
        await client.query(
          "DELETE FROM owner_action_grants WHERE user_id = $1",
          [owner.id]
        );
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1, 'owner.password.changed', 'user', $1, 'success')",
          [owner.id]
        );
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { discardClient = true; }
        throw error;
      } finally {
        client.release(discardClient ? new Error("Owner password rollback failed; discard connection.") : undefined);
      }
      clearOwnerActionCookie(reply);
      if (isMobileSession && replacementAccessToken) {
        return reply.send({
          changed: true, sessionsRevoked: true,
          accessToken: replacementAccessToken,
          refreshToken: replacementSessionToken,
          tokenType: "Bearer", expiresInSeconds: 900, refreshExpiresInSeconds: 2592000
        });
      }
      setSessionCookie(reply, replacementSessionToken);
      return reply.send({ changed: true, sessionsRevoked: true });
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

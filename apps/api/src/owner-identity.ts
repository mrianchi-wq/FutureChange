import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import argon2 from "argon2";
import { consumeOwnerActionGrant, loadSession } from "./auth.js";

type Channel = "email" | "sms";
type Purpose = "bootstrap_email" | "email_change" | "phone_change" | "recover_email" | "recover_phone";
type DeliveryMessage = { channel: Channel; destination: string; event: string; code?: string; expiresInMinutes?: number };
type Delivery = (message: DeliveryMessage) => Promise<void>;

const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function otpHash(value: string): string {
  const pepper = process.env.OWNER_VERIFICATION_PEPPER;
  if (!pepper || Buffer.byteLength(pepper, "utf8") < 32) throw new Error("Owner verification pepper is not configured.");
  return createHmac("sha256", pepper).update(value, "utf8").digest("hex");
}
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+[1-9][0-9]{7,14}$/;

function cookie(request: FastifyRequest, name: string): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index >= 0 && part.slice(0, index).trim() === name) {
      try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function code6(): string {
  return String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

async function configuredDelivery(message: DeliveryMessage): Promise<void> {
  const endpoint = process.env.OWNER_VERIFICATION_DELIVERY_URL;
  const token = process.env.OWNER_VERIFICATION_DELIVERY_TOKEN;
  if (!endpoint || !token) throw new Error("Owner verification delivery is not configured.");
  const url = new URL(endpoint);
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:") {
    throw new Error("Owner verification delivery must use HTTPS in production.");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error("Owner verification delivery failed.");
}

export async function requireOwner(pool: Pool, request: FastifyRequest, reply: FastifyReply) {
  const owner = await loadSession(pool, request);
  if (!owner) {
    reply.code(401).send({ error: "Authentication required." });
    return null;
  }
  if (owner.role !== "master_owner") {
    reply.code(403).send({ error: "Master Owner access required." });
    return null;
  }
  return owner;
}

async function reauthenticate(pool: Pool, userId: string, password: string): Promise<boolean> {
  if (Buffer.byteLength(password, "utf8") < 12 || Buffer.byteLength(password, "utf8") > 128) return false;
  const result = await pool.query<{ password_hash: string }>(
    "SELECT password_hash FROM user_credentials WHERE user_id = $1",
    [userId]
  );
  return Boolean(result.rows[0] && await argon2.verify(result.rows[0].password_hash, password));
}

async function issueChallenge(
  pool: Pool,
  userId: string | null,
  channel: Channel,
  purpose: Purpose,
  destination: string,
  delivery: Delivery,
  recoveryCodeId?: string
): Promise<string> {
  const code = code6();
  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO owner_identity_challenges
       (user_id, channel, purpose, target_value, code_hash, recovery_code_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,now() + interval '10 minutes')
     RETURNING id`,
    [userId, channel, purpose, destination, otpHash(code), recoveryCodeId ?? null]
  );
  try {
    await delivery({ channel, destination, event: purpose, code, expiresInMinutes: 10 });
  } catch {
    await pool.query("DELETE FROM owner_identity_challenges WHERE id = $1 AND consumed_at IS NULL", [inserted.rows[0].id]);
    throw new Error("Verification delivery is unavailable. No contact information was changed.");
  }
  return inserted.rows[0].id;
}

async function notifyOldContact(delivery: Delivery, channel: Channel, destination: string, event: string) {
  try { await delivery({ channel, destination, event }); return true; } catch { return false; }
}

export async function registerOwnerIdentityRoutes(
  app: FastifyInstance,
  pool: Pool,
  delivery: Delivery = configuredDelivery
): Promise<void> {
  // Deployment-bootstrap email proof. The setup token remains a private deployment
  // secret; the OTP is delivered only through the configured provider.
  app.post<{ Body: { email: string; setupToken: string } }>(
    "/auth/owner/setup/email/request",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: { body: {
        type: "object", additionalProperties: false, required: ["email", "setupToken"],
        properties: { email: { type: "string", minLength: 3, maxLength: 254 }, setupToken: { type: "string", minLength: 32, maxLength: 512 } }
      } }
    },
    async (request, reply) => {
      const expectedToken = process.env.OWNER_SETUP_TOKEN ?? "";
      const expectedEmail = (process.env.OWNER_SETUP_EMAIL ?? "").trim().toLowerCase();
      const email = request.body.email.trim().toLowerCase();
      if (!expectedToken || expectedToken.length < 32 || !expectedEmail || !safeEqual(request.body.setupToken, expectedToken)) {
        return reply.code(503).send({ error: "Owner bootstrap verification is not configured." });
      }
      if (!emailPattern.test(email) || email !== expectedEmail) {
        return reply.code(403).send({ error: "Owner bootstrap verification is unavailable for this identity." });
      }
      const existing = await pool.query(
        "SELECT 1 FROM platform_roles WHERE role = 'master_owner' AND revoked_at IS NULL LIMIT 1"
      );
      if (existing.rowCount) return reply.code(409).send({ error: "Master Owner enrollment has already been completed." });
      try {
        await issueChallenge(pool, null, "email", "bootstrap_email", email, delivery);
      } catch {
        return reply.code(503).send({ error: "Email verification delivery is unavailable. Configure the delivery provider and retry." });
      }
      await pool.query(
        "INSERT INTO audit_events (actor_user_id, action, target_type, outcome) VALUES (NULL, 'owner.bootstrap.email_challenge_issued', 'owner_account', 'success')"
      );
      return reply.code(202).send({ verificationRequired: true, expiresInMinutes: 10 });
    }
  );

  app.get("/auth/owner/account", async (request, reply) => {
    const owner = await requireOwner(pool, request, reply);
    if (!owner) return;
    const result = await pool.query<{
      email: string; email_verified_at: Date | null; phone_number: string | null; phone_verified_at: Date | null;
    }>(
      "SELECT email, email_verified_at, phone_number, phone_verified_at FROM app_users WHERE id = $1",
      [owner.id]
    );
    const identity = result.rows[0];
    if (!identity) return reply.code(404).send({ error: "Owner account not found." });
    return reply.send({
      email: identity.email,
      emailVerified: Boolean(identity.email_verified_at),
      phoneNumber: identity.phone_number,
      phoneVerified: Boolean(identity.phone_verified_at)
    });
  });

  app.post<{ Body: { currentPassword: string; newEmail: string } }>(
    "/auth/owner/identity/email/request",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: { body: {
        type: "object", additionalProperties: false, required: ["currentPassword", "newEmail"],
        properties: { currentPassword: { type: "string", minLength: 12, maxLength: 128 }, newEmail: { type: "string", minLength: 3, maxLength: 254 } }
      } }
    },
    async (request, reply) => {
      const owner = await requireOwner(pool, request, reply);
      if (!owner) return;
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
        return reply.code(403).send({ error: "A fresh Owner Security PIN authorization is required." });
      }
      const newEmail = request.body.newEmail.trim().toLowerCase();
      if (!emailPattern.test(newEmail) || newEmail.length > 254) return reply.code(400).send({ error: "Enter a valid email address." });
      if (!(await reauthenticate(pool, owner.id, request.body.currentPassword))) {
        await pool.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1,'owner.identity.email.reauth_denied','user',$1,'denied')", [owner.id]);
        return reply.code(401).send({ error: "Owner password verification failed." });
      }
      const exists = await pool.query("SELECT 1 FROM app_users WHERE lower(email) = $1 AND id <> $2", [newEmail, owner.id]);
      if (exists.rowCount) return reply.code(409).send({ error: "That email address is already in use." });
      try {
        await issueChallenge(pool, owner.id, "email", "email_change", newEmail, delivery);
      } catch {
        return reply.code(503).send({ error: "Email verification delivery is unavailable. The current email remains active." });
      }
      const old = await pool.query<{ email: string }>("SELECT email FROM app_users WHERE id = $1", [owner.id]);
      if (old.rows[0]) {
        const notified = await notifyOldContact(delivery, "email", old.rows[0].email, "owner_email_change_requested");
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1,'owner.identity.email.old_contact_notice','user',$1,$2,jsonb_build_object('delivered',$3))",
          [owner.id, notified ? "success" : "failure", notified]
        );
      }
      await pool.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1,'owner.identity.email.challenge_issued','user',$1,'success')", [owner.id]);
      return reply.code(202).send({ verificationRequired: true, expiresInMinutes: 10 });
    }
  );

  app.post<{ Body: { currentPassword: string; newPhone: string } }>(
    "/auth/owner/identity/phone/request",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: { body: {
        type: "object", additionalProperties: false, required: ["currentPassword", "newPhone"],
        properties: { currentPassword: { type: "string", minLength: 12, maxLength: 128 }, newPhone: { type: "string", minLength: 8, maxLength: 16 } }
      } }
    },
    async (request, reply) => {
      const owner = await requireOwner(pool, request, reply);
      if (!owner) return;
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) {
        return reply.code(403).send({ error: "A fresh Owner Security PIN authorization is required." });
      }
      const newPhone = request.body.newPhone.trim();
      if (!phonePattern.test(newPhone)) return reply.code(400).send({ error: "Enter a phone number in international E.164 format." });
      if (!(await reauthenticate(pool, owner.id, request.body.currentPassword))) {
        await pool.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1,'owner.identity.phone.reauth_denied','user',$1,'denied')", [owner.id]);
        return reply.code(401).send({ error: "Owner password verification failed." });
      }
      try {
        await issueChallenge(pool, owner.id, "sms", "phone_change", newPhone, delivery);
      } catch {
        return reply.code(503).send({ error: "SMS verification delivery is unavailable. The current phone remains active." });
      }
      const old = await pool.query<{ phone_number: string | null }>("SELECT phone_number FROM app_users WHERE id = $1", [owner.id]);
      if (old.rows[0]?.phone_number) {
        const notified = await notifyOldContact(delivery, "sms", old.rows[0].phone_number, "owner_phone_change_requested");
        await pool.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, metadata) VALUES ($1,'owner.identity.phone.old_contact_notice','user',$1,$2,jsonb_build_object('delivered',$3))",
          [owner.id, notified ? "success" : "failure", notified]
        );
      }
      await pool.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1,'owner.identity.phone.challenge_issued','user',$1,'success')", [owner.id]);
      return reply.code(202).send({ verificationRequired: true, expiresInMinutes: 10 });
    }
  );

  app.post<{ Body: { code: string; purpose: "email_change" | "phone_change" }; }>(
    "/auth/owner/identity/confirm",
    {
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
      schema: { body: {
        type: "object", additionalProperties: false, required: ["code", "purpose"],
        properties: { code: { type: "string", minLength: 6, maxLength: 6, pattern: "^[0-9]{6}$" }, purpose: { type: "string", enum: ["email_change", "phone_change"] } }
      } }
    },
    async (request, reply) => {
      const owner = await requireOwner(pool, request, reply);
      if (!owner) return;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const challenge = await client.query<{ id: string; target_value: string; code_hash: string; failed_attempts: number }>(
          `SELECT id,target_value,code_hash,failed_attempts FROM owner_identity_challenges
            WHERE user_id=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at>now()
            ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [owner.id, request.body.purpose]
        );
        const item = challenge.rows[0];
        if (!item || item.failed_attempts >= 5 || !safeEqual(item.code_hash, otpHash(request.body.code))) {
          if (item) await client.query("UPDATE owner_identity_challenges SET failed_attempts=failed_attempts+1 WHERE id=$1", [item.id]);
          await client.query("INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1,'owner.identity.verification_denied','user',$1,'denied')", [owner.id]);
          await client.query("COMMIT");
          return reply.code(400).send({ error: "Verification could not be completed. Request a new code if it has expired." });
        }
        const previousContact = await client.query<{ email: string; phone_number: string | null }>(
          "SELECT email,phone_number FROM app_users WHERE id=$1",
          [owner.id]
        );
        if (request.body.purpose === "email_change") {
          await client.query("UPDATE app_users SET email=$2,email_verified_at=now(),updated_at=now() WHERE id=$1", [owner.id, item.target_value]);
        } else {
          await client.query("UPDATE app_users SET phone_number=$2,phone_verified_at=now(),updated_at=now() WHERE id=$1", [owner.id, item.target_value]);
        }
        await client.query("UPDATE owner_identity_challenges SET consumed_at=now() WHERE id=$1", [item.id]);
        const currentToken = cookie(request, "fc_session");
        if (currentToken) {
          await client.query(
            "UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND token_hash<>$2",
            [owner.id, hash(currentToken)]
          );
        }
        await client.query("DELETE FROM owner_action_grants WHERE user_id=$1", [owner.id]);
        await client.query(
          "INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome) VALUES ($1,$2,'user',$1,'success')",
          [owner.id, request.body.purpose === "email_change" ? "owner.identity.email.changed" : "owner.identity.phone.changed"]
        );
        await client.query("COMMIT");
        const previous = previousContact.rows[0];
        if (request.body.purpose === "email_change" && previous?.email) {
          const notified = await notifyOldContact(delivery, "email", previous.email, "owner_email_changed");
          await pool.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome,metadata) VALUES($1,'owner.identity.email.change_notice','user',$1,$2,jsonb_build_object('delivered',$3))", [owner.id, notified ? "success" : "failure", notified]);
        } else if (request.body.purpose === "phone_change" && previous?.phone_number) {
          const notified = await notifyOldContact(delivery, "sms", previous.phone_number, "owner_phone_changed");
          await pool.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome,metadata) VALUES($1,'owner.identity.phone.change_notice','user',$1,$2,jsonb_build_object('delivered',$3))", [owner.id, notified ? "success" : "failure", notified]);
        }
        return reply.send({ changed: true, otherSessionsRevoked: true });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally { client.release(); }
    }
  );

  app.post<{ Body: { currentPassword: string } }>(
    "/auth/owner/identity/recovery-codes",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: { body: { type: "object", additionalProperties: false, required: ["currentPassword"], properties: { currentPassword: { type: "string", minLength: 12, maxLength: 128 } } } }
    },
    async (request, reply) => {
      const owner = await requireOwner(pool, request, reply);
      if (!owner) return;
      if (!(await consumeOwnerActionGrant(pool, request, reply, "owner.security.manage"))) return reply.code(403).send({ error: "A fresh Owner Security PIN authorization is required." });
      if (!(await reauthenticate(pool, owner.id, request.body.currentPassword))) return reply.code(401).send({ error: "Owner password verification failed." });
      const codes = Array.from({ length: 8 }, () => randomBytes(24).toString("hex"));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE owner_identity_recovery_codes SET used_at=now() WHERE user_id=$1 AND used_at IS NULL", [owner.id]);
        for (const code of codes) {
          await client.query("INSERT INTO owner_identity_recovery_codes(user_id,code_hash) VALUES($1,$2)", [owner.id, hash(code)]);
        }
        await client.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome) VALUES($1,'owner.identity.recovery_codes.generated','user',$1,'success')", [owner.id]);
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally { client.release(); }
      return reply.send({ recoveryCodes: codes, warning: "Shown once only. Store offline. These are separate from password recovery codes." });
    }
  );

  app.post<{ Body: { currentEmail: string; currentPassword: string; recoveryCode: string; channel: Channel; newValue: string } }>(
    "/auth/owner/identity/recover/request",
    {
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: { body: {
        type: "object", additionalProperties: false, required: ["currentEmail","currentPassword","recoveryCode","channel","newValue"],
        properties: {
          currentEmail: { type: "string", minLength: 3, maxLength: 254 },
          currentPassword: { type: "string", minLength: 12, maxLength: 128 },
          recoveryCode: { type: "string", minLength: 48, maxLength: 48, pattern: "^[a-f0-9]{48}$" },
          channel: { type: "string", enum: ["email","sms"] },
          newValue: { type: "string", minLength: 3, maxLength: 254 }
        }
      } }
    },
    async (request, reply) => {
      const currentEmail = request.body.currentEmail.trim().toLowerCase();
      const account = await pool.query<{ id: string; email: string; phone_number: string | null }>(
        `SELECT u.id,u.email,u.phone_number FROM app_users u JOIN platform_roles pr ON pr.user_id=u.id
          WHERE lower(u.email)=$1 AND pr.role='master_owner' AND pr.revoked_at IS NULL LIMIT 1`,
        [currentEmail]
      );
      const owner = account.rows[0];
      if (!owner || !(await reauthenticate(pool, owner.id, request.body.currentPassword))) {
        return reply.code(400).send({ error: "Identity recovery could not be completed." });
      }
      const code = await pool.query<{ id: string }>(
        "SELECT id FROM owner_identity_recovery_codes WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL LIMIT 1",
        [owner.id, hash(request.body.recoveryCode)]
      );
      if (!code.rows[0]) return reply.code(400).send({ error: "Identity recovery could not be completed." });
      const purpose: Purpose = request.body.channel === "email" ? "recover_email" : "recover_phone";
      const destination = request.body.newValue.trim();
      if (request.body.channel === "email" ? !emailPattern.test(destination) : !phonePattern.test(destination)) {
        return reply.code(400).send({ error: "Enter a valid replacement contact." });
      }
      try {
        await issueChallenge(pool, owner.id, request.body.channel, purpose, destination, delivery, code.rows[0].id);
      } catch {
        return reply.code(503).send({ error: "Replacement contact verification delivery is unavailable." });
      }
      await pool.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome) VALUES($1,'owner.identity.recovery.challenge_issued','user',$1,'success')", [owner.id]);
      return reply.code(202).send({ verificationRequired: true, expiresInMinutes: 10 });
    }
  );

  app.post<{ Body: { currentEmail: string; code: string; channel: Channel } }>(
    "/auth/owner/identity/recover/confirm",
    {
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
      schema: { body: {
        type: "object", additionalProperties: false, required: ["currentEmail","code","channel"],
        properties: {
          currentEmail: { type: "string", minLength: 3, maxLength: 254 },
          code: { type: "string", minLength: 6, maxLength: 6, pattern: "^[0-9]{6}$" },
          channel: { type: "string", enum: ["email","sms"] }
        }
      } }
    },
    async (request, reply) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const purpose = request.body.channel === "email" ? "recover_email" : "recover_phone";
        const challenge = await client.query<{ id: string; user_id: string; target_value: string; code_hash: string; failed_attempts: number; recovery_code_id: string }>(
          `SELECT ch.id,ch.user_id,ch.target_value,ch.code_hash,ch.failed_attempts,ch.recovery_code_id
             FROM owner_identity_challenges ch JOIN app_users u ON u.id=ch.user_id
            WHERE lower(u.email)=$1 AND ch.purpose=$2 AND ch.consumed_at IS NULL AND ch.expires_at>now()
            ORDER BY ch.created_at DESC LIMIT 1 FOR UPDATE OF ch`,
          [request.body.currentEmail.trim().toLowerCase(), purpose]
        );
        const item = challenge.rows[0];
        if (!item || item.failed_attempts >= 5 || !safeEqual(item.code_hash, otpHash(request.body.code))) {
          if (item) await client.query("UPDATE owner_identity_challenges SET failed_attempts=failed_attempts+1 WHERE id=$1", [item.id]);
          await client.query("INSERT INTO audit_events(actor_user_id,action,target_type,outcome) VALUES(NULL,'owner.identity.recovery.denied','owner_account','denied')");
          await client.query("COMMIT");
          return reply.code(400).send({ error: "Identity recovery could not be completed." });
        }
        const recovery = await client.query(
          "UPDATE owner_identity_recovery_codes SET used_at=now() WHERE id=$1 AND user_id=$2 AND used_at IS NULL RETURNING id",
          [item.recovery_code_id, item.user_id]
        );
        if (!recovery.rowCount) {
          await client.query("ROLLBACK");
          return reply.code(400).send({ error: "Identity recovery could not be completed." });
        }
        const previousContact = await client.query<{ email: string; phone_number: string | null }>(
          "SELECT email,phone_number FROM app_users WHERE id=$1",
          [item.user_id]
        );
        if (request.body.channel === "email") {
          await client.query("UPDATE app_users SET email=$2,email_verified_at=now(),updated_at=now() WHERE id=$1", [item.user_id,item.target_value]);
        } else {
          await client.query("UPDATE app_users SET phone_number=$2,phone_verified_at=now(),updated_at=now() WHERE id=$1", [item.user_id,item.target_value]);
        }
        await client.query("UPDATE owner_identity_challenges SET consumed_at=now() WHERE id=$1", [item.id]);
        await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [item.user_id]);
        await client.query("DELETE FROM owner_action_grants WHERE user_id=$1", [item.user_id]);
        await client.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome) VALUES($1,'owner.identity.recovered','user',$1,'success')", [item.user_id]);
        await client.query("COMMIT");
        const previous = previousContact.rows[0];
        if (request.body.channel === "email" && previous?.email) {
          const notified = await notifyOldContact(delivery, "email", previous.email, "owner_email_recovered");
          await pool.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome,metadata) VALUES($1,'owner.identity.recovery.old_email_notice','user',$1,$2,jsonb_build_object('delivered',$3))", [item.user_id, notified ? "success" : "failure", notified]);
        } else if (request.body.channel === "sms" && previous?.phone_number) {
          const notified = await notifyOldContact(delivery, "sms", previous.phone_number, "owner_phone_recovered");
          await pool.query("INSERT INTO audit_events(actor_user_id,action,target_type,target_id,outcome,metadata) VALUES($1,'owner.identity.recovery.old_phone_notice','user',$1,$2,jsonb_build_object('delivered',$3))", [item.user_id, notified ? "success" : "failure", notified]);
        }
        return reply.send({ changed: true, sessionsRevoked: true, signInRequired: true });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally { client.release(); }
    }
  );
}

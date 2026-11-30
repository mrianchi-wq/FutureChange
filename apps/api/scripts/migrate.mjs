import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import pg from "pg";

const { Pool } = pg;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrationDirectory = resolve(root, "database");
const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!connectionString) throw new Error("MIGRATION_DATABASE_URL or DATABASE_URL is required to run migrations.");

const pool = new Pool({ connectionString, max: 1 });
const client = await pool.connect();
try {
  await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
  await client.query("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text");
  const appliedCount = await client.query("SELECT count(*)::int AS count FROM schema_migrations");
  const existingSchema = await client.query("SELECT to_regclass('public.app_users') AS table_name");
  if (Number(appliedCount.rows[0].count) === 0 && existingSchema.rows[0].table_name) {
    throw new Error("This database already contains a FutureChange schema but has no migration history. Do not re-run the baseline migrations against it; restore its migration history or use a fresh development database.");
  }
  const files = (await readdir(migrationDirectory)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/i.test(name)).sort();
  for (const file of files) {
    const sql = await readFile(resolve(migrationDirectory, file), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const exists = await client.query("SELECT checksum FROM schema_migrations WHERE version=$1", [file]);
    if (exists.rowCount) {
      if (exists.rows[0].checksum !== checksum) throw new Error("Applied migration has no matching checksum or was modified: " + file + ". Create a new additive migration instead.");
      continue;
    }
    console.log("Applying " + file);
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)", [file,checksum]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO futurechange_runtime");
  await client.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO futurechange_runtime");
  const appLoginRole = (process.env.APP_DATABASE_LOGIN_ROLE ?? "").trim();
  if (appLoginRole) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(appLoginRole)) throw new Error("APP_DATABASE_LOGIN_ROLE must be a valid PostgreSQL role name.");
    const password = process.env.APP_DATABASE_LOGIN_PASSWORD;
    if (!password || password.length < 20) throw new Error("APP_DATABASE_LOGIN_PASSWORD must contain at least 20 characters.");
    const existingRole = await client.query(
      "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname=$1",
      [appLoginRole]
    );
    const roleDdl = existingRole.rowCount
      ? await client.query("SELECT format('ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', $1::text, $2::text) AS ddl", [appLoginRole, password])
      : await client.query("SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', $1::text, $2::text) AS ddl", [appLoginRole, password]);
    if (existingRole.rowCount) {
      const role = existingRole.rows[0];
      if (role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.rolreplication) {
        throw new Error("APP_DATABASE_LOGIN_ROLE already exists with privileged attributes; use a dedicated non-privileged API login.");
      }
    }
    await client.query(roleDdl.rows[0].ddl);
    await client.query(`GRANT futurechange_runtime TO "${appLoginRole}"`);
  }
  console.log("Database migrations are up to date.");
} finally {
  client.release();
  await pool.end();
}

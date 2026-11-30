import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrationDirectory = resolve(root, "database");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required to run migrations.");

const pool = new Pool({ connectionString, max: 1 });
const client = await pool.connect();
try {
  await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const appliedCount = await client.query("SELECT count(*)::int AS count FROM schema_migrations");
  const existingSchema = await client.query("SELECT to_regclass('public.app_users') AS table_name");
  if (Number(appliedCount.rows[0].count) === 0 && existingSchema.rows[0].table_name) {
    throw new Error("This database already contains a FutureChange schema but has no migration history. Do not re-run the baseline migrations against it; restore its migration history or use a fresh development database.");
  }
  const files = (await readdir(migrationDirectory)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/i.test(name)).sort();
  for (const file of files) {
    const exists = await client.query("SELECT 1 FROM schema_migrations WHERE version=$1", [file]);
    if (exists.rowCount) continue;
    const sql = await readFile(resolve(migrationDirectory, file), "utf8");
    console.log("Applying " + file);
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(version) VALUES($1)", [file]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  console.log("Database migrations are up to date.");
} finally {
  client.release();
  await pool.end();
}

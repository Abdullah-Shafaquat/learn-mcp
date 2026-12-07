import { Client } from "@neondatabase/serverless";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import ws from "ws";

function loadDevVars(filePath) {
  return fs.readFile(filePath, "utf8").then((content) => {
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let value = trimmed.slice(idx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  }).catch(() => {});
}

async function main() {
  const cwd = process.cwd();
  await loadDevVars(path.join(cwd, ".dev.vars"));
  const databaseUrl = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL_DIRECT or DATABASE_URL is not set. Add it to .dev.vars or export it.");
  }
  const migrationsDir = path.join(cwd, "db", "migrations");
  const statusOnly = process.argv.includes("--status");
  const files = (await fs.readdir(migrationsDir)).filter((f) => /^\d+.*\.sql$/.test(f)).sort();
  const client = new Client({ connectionString: databaseUrl, webSocketConstructor: ws });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(8505)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const applied = await client.query("SELECT version FROM schema_migrations ORDER BY version");
    const appliedSet = new Set(applied.rows.map((r) => r.version));
    if (statusOnly) {
      for (const file of files) {
        console.log(`${appliedSet.has(file) ? "applied" : "pending"} ${file}`);
      }
      return;
    }
    for (const file of files) {
      if (appliedSet.has(file)) {
        console.log(`skip ${file}`);
        continue;
      }
      const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");
      console.log(`apply ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(version) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    console.log("migrations complete");
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(8505)");
    } catch {}
    await client.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

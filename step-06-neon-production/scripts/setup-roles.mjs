import { Client } from "@neondatabase/serverless";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import ws from "ws";

async function loadDevVars(filePath) {
  try {
    const content = await fs.readFile(filePath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let value = trimmed.slice(idx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {}
}

function sqlIdent(name) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return `"${name}"`;
}

async function main() {
  const cwd = process.cwd();
  await loadDevVars(path.join(cwd, ".dev.vars"));
  const databaseUrl = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
  const appUser = process.env.APP_DB_USER || "stockroom_app";
  const appPassword = process.env.APP_DB_PASSWORD;
  if (!databaseUrl) throw new Error("DATABASE_URL_DIRECT or DATABASE_URL is not set.");
  if (!appPassword) throw new Error("APP_DB_PASSWORD is not set.");
  const client = new Client({ connectionString: databaseUrl, webSocketConstructor: ws });
  await client.connect();
  try {
    const role = sqlIdent(appUser);
    const pass = appPassword.replace(/'/g, "''");
    const roleLiteral = appUser.replace(/'/g, "''");
    try {
      await client.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleLiteral}') THEN EXECUTE 'CREATE ROLE ${role} LOGIN PASSWORD ''${pass}'' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS'; ELSE EXECUTE 'ALTER ROLE ${role} WITH LOGIN PASSWORD ''${pass}'' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS'; END IF; END $$;`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const existing = await client.query("SELECT rolname, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = $1", [appUser]);
      const row = existing.rows[0];
      const ok = row && row.rolcanlogin === true && row.rolbypassrls === false;
      if (!ok) throw error;
      console.warn(`skipping role alter for ${appUser}: ${message}`);
    }
    await client.query(`GRANT CONNECT ON DATABASE neondb TO ${role}`);
    await client.query(`GRANT USAGE ON SCHEMA public, staging TO ${role}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
    await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA staging TO ${role}`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${role}`);
    await client.query(`REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM ${role}`);
    await client.query(`REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM ${role}`);
    console.log(`configured role ${appUser}`);
  } finally {
    await client.end();
  }
}
main().catch((e)=>{ console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });

import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAdapter } from "better-auth/db/adapter";
import { getMigrations } from "better-auth/db/migration";
import { buildAuthOptions } from "../src/auth-options.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const stepDir = resolve(__dirname, "..");
const outFile = resolve(stepDir, "migrations", "0001_better_auth.sql");

const database = new DatabaseSync(":memory:");
const options = buildAuthOptions({
  env: {
    BETTER_AUTH_URL: "https://example.com",
    BETTER_AUTH_SECRET: "migration-secret-migration-secret-migration-secret",
  },
  database: database as unknown as any,
  createOrganization: async () => {},
});

const db = await getAdapter(options as any);
const { compileMigrations } = await getMigrations(options as any, db as any);
const sql = await compileMigrations();
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, sql.trimEnd() + "\n", "utf8");
console.log(`wrote ${outFile}`);
database.close();

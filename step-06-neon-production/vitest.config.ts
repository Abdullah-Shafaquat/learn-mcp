import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import fs from "node:fs";

function readDevDb() {
  try {
    const content = fs.readFileSync(".dev.vars", "utf8");
    const m = content.match(/^DATABASE_URL=(.*)$/m);
    if (m) return m[1].trim();
  } catch {}
  return process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE || process.env.DATABASE_URL || "postgresql://user:pass@127.0.0.1:5432/neondb";
}

const localDb = readDevDb();
if (!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE && localDb) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = localDb;
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "https://example.com",
          BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
          DATABASE_URL: localDb,
        },
        hyperdrives: {
          HYPERDRIVE: localDb,
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});

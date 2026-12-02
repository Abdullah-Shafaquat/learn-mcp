import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "https://example.com",
          BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});

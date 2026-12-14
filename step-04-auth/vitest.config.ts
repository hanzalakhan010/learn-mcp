import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run in the Workers runtime (workerd), reading the same config as
// `cf dev` — cloudflare.config.ts. Tests supply a throwaway signing secret and
// apply the committed auth migrations to their local D1 copy, so no real
// secret is needed.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-in-production-0123456789abcdef",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
});

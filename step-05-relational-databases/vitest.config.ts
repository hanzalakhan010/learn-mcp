import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run in the Workers runtime (workerd), reading the same config as
// `cf dev` — cloudflare.config.ts. Tests supply a throwaway signing secret and
// apply the committed auth migrations to their local D1 copy, so no real
// secret is needed.
const migrations = await readD1Migrations("./migrations");
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to the dedicated step-05-test Neon branch before running tests.",
  );
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-in-production-0123456789abcdef",
          DATABASE_URL: testDatabaseUrl,
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
});

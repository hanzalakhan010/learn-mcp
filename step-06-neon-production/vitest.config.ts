import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run in the Workers runtime (workerd), reading the same config as
// `cf dev` — cloudflare.config.ts. Tests supply a throwaway signing secret and
// apply the committed auth migrations to their local D1 copy, so no real
// secret is needed.
const migrations = await readD1Migrations("./migrations");
const testDatabaseUrl = process.env.TEST_CONNECTOR_DATABASE_URL;
const testOwnerDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl || !testOwnerDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL and TEST_CONNECTOR_DATABASE_URL for the dedicated test branch.",
  );
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-in-production-0123456789abcdef",
          TEST_OWNER_DATABASE_URL: testOwnerDatabaseUrl,
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
});

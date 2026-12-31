import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run in the Workers runtime (workerd), reading the same config as
// `cf dev` — cloudflare.config.ts. Tests supply a throwaway signing secret and
// apply the committed auth migrations to their local D1 copy, so no real
// secret is needed.
const migrations = await readD1Migrations("./migrations");
const testDatabaseUrl = process.env.SHARED_TEST_CONNECTOR_DATABASE_URL;
const testOwnerDatabaseUrl = process.env.SHARED_TEST_DATABASE_URL;
const enterpriseTestOwnerDatabaseUrl = process.env.ENTERPRISE_TEST_DATABASE_URL;
const enterpriseTestDatabaseUrl =
  process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL;

if (
  !testDatabaseUrl ||
  !testOwnerDatabaseUrl ||
  !enterpriseTestOwnerDatabaseUrl ||
  !enterpriseTestDatabaseUrl
) {
  throw new Error(
    "Set shared and enterprise test database URLs.",
  );
}

export default defineConfig({
  test: {
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
  plugins: [
    cloudflareTest({
      config: true,
      // Tests use the deterministic embedder, so they need no Cloudflare sign-in.
      remoteBindings: false,
      miniflare: {
        // The deployed Worker uses today's UTC date. The installed workerd
        // binary (1.20261217.1, the newest published as of this build) only
        // supports compatibility dates through 2026-12-17 locally.
        compatibilityDate: "2026-12-17",
        hyperdrives: {
          SHARED_DATABASE: testDatabaseUrl,
          ENTERPRISE_DATABASE: enterpriseTestDatabaseUrl,
        },
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-in-production-0123456789abcdef",
          CONFIRMATION_SECRET: "test-only-confirmation-key-0123456789abcdef",
          EMBEDDING_PROVIDER: "deterministic",
          TEST_SHARED_CONNECTOR_DATABASE_URL: testDatabaseUrl,
          TEST_ENTERPRISE_CONNECTOR_DATABASE_URL: enterpriseTestDatabaseUrl,
          TEST_OWNER_DATABASE_URL: testOwnerDatabaseUrl,
          ENTERPRISE_TEST_OWNER_DATABASE_URL: enterpriseTestOwnerDatabaseUrl,
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
});

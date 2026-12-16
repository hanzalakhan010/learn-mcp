import { bindings, defineConfig } from "cf/config";

const isTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
const sharedLocalConnection = isTest
	? process.env.SHARED_TEST_CONNECTOR_DATABASE_URL
	: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING;
const enterpriseLocalConnection = isTest
	? process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL
	: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING;

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-16",
		entrypoint: "src/index.ts",
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "d375b5c0-291e-413f-adcd-62e689f76263",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			SETTINGS: bindings.kv({
				id: "5b8b63f00de242dab98c3ba417083bd0",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			SHARED_DATABASE: bindings.hyperdrive({
				id: "cb7ea6dac7c440b8934c6c456e4830e5",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				id: "a6558c1232304e499eb9e707d4681b4c",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

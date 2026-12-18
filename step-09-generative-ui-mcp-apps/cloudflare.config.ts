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
		name: "learn-mcp-step-09",
		compatibilityDate: "2026-12-17",
		entrypoint: "src/index.ts",
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "b7e9173b-ac6c-4fe0-8457-ae5a31ea1468",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			AI: bindings.ai({
				// Tests select the deterministic embedder and never contact Workers AI.
				dev: { remote: false },
			}),
			EMBEDDING_PROVIDER: bindings.text("workers-ai"),
			SETTINGS: bindings.kv({
				id: "f2b36e8f3cce42dcbfddaf39590b831c",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			SHARED_DATABASE: bindings.hyperdrive({
				id: "6d4fa92c40104e499821851d6203e18d",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				id: "5ae39dbed6b249b28595fdfb820da644",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

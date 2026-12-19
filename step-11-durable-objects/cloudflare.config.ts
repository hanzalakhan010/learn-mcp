import { bindings, defineConfig, exports } from "cf/config";

const isTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
const sharedLocalConnection = isTest
	? process.env.SHARED_TEST_CONNECTOR_DATABASE_URL
	: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING;
const enterpriseLocalConnection = isTest
	? process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL
	: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING;

export default defineConfig({
	worker: {
		name: "learn-mcp-step-11",
		compatibilityDate: "2026-12-18",
		entrypoint: "src/index.ts",
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "5f73666f-8fc5-43a0-bb8d-d48e0044258b",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			AI: bindings.ai({
				// Tests select the deterministic embedder and never contact Workers AI.
				dev: { remote: false },
			}),
			EMBEDDING_PROVIDER: bindings.text("workers-ai"),
			SETTINGS: bindings.kv({
				// Replace with the step-11 SETTINGS namespace ID.
				id: "00000000000000000000000000000011",
			}),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-11",
				exportName: "UserState",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			SHARED_DATABASE: bindings.hyperdrive({
				// Replace with the step-11 shared Hyperdrive configuration ID.
				id: "00000000000000000000000000000012",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				// Replace with the step-11 enterprise Hyperdrive configuration ID.
				id: "00000000000000000000000000000013",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { ImportMessageBody } from "./src/imports/consumer";

const ORDER_IMPORTS_QUEUE = "learn-mcp-step-13-order-imports";
const ORDER_IMPORTS_DLQ = "learn-mcp-step-13-order-imports-dlq";

const isTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
const sharedLocalConnection = isTest
	? process.env.SHARED_TEST_CONNECTOR_DATABASE_URL
	: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING;
const enterpriseLocalConnection = isTest
	? process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL
	: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING;

export default defineConfig({
	worker: {
		name: "learn-mcp-step-13",
		compatibilityDate: "2026-12-20",
		entrypoint: "src/index.ts",
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			GenerateSalesReport: exports.workflow({ name: "learn-mcp-step-13-generate-sales-report" }),
		},
		triggers: [
			// maxRetries: 3 matches the plain Queues default; a message that still
			// fails goes to the dead-letter queue instead of retrying forever.
			triggers.queue({
				name: ORDER_IMPORTS_QUEUE,
				deadLetterQueue: ORDER_IMPORTS_DLQ,
				maxBatchSize: 10,
				maxRetries: 3,
			}),
			// The dead-letter queue has no further dead-letter queue of its own:
			// after its own retries, a message is dropped, logged by the consumer
			// before that happens in every normal case (see imports/consumer.ts).
			triggers.queue({
				name: ORDER_IMPORTS_DLQ,
				maxBatchSize: 10,
				maxRetries: 3,
			}),
		],
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "bb03cfd4-2451-42e3-8a4a-9aefa2dcd06e",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			AI: bindings.ai({
				// Tests select the deterministic embedder and never contact Workers AI.
				dev: { remote: false },
			}),
			EMBEDDING_PROVIDER: bindings.text("workers-ai"),
			SETTINGS: bindings.kv({
				id: "7aca08af436243988c18b94a50e9220c",
			}),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-13",
				exportName: "UserState",
			}),
			ORDER_IMPORTS: bindings.queue<ImportMessageBody>({
				name: ORDER_IMPORTS_QUEUE,
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-13-generate-sales-report",
				worker: "learn-mcp-step-13",
				exportName: "GenerateSalesReport",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			// Both configs live on the second Cloudflare account, bound to this folder
			// with `cf auth activate second-account`.
			SHARED_DATABASE: bindings.hyperdrive({
				id: "6d8e4ab766d64452991f7bbe0a712477",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				id: "24c03a9c08ab466a9d8705496ef8b65a",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

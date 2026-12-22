import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { ImportMessageBody } from "./src/imports/consumer";
const ORDER_IMPORTS_QUEUE = "learn-mcp-step-14-order-imports";
const ORDER_IMPORTS_DLQ = "learn-mcp-step-14-order-imports-dlq";

const isTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
const sharedLocalConnection = isTest
	? process.env.SHARED_TEST_CONNECTOR_DATABASE_URL
	: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING;
const enterpriseLocalConnection = isTest
	? process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL
	: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING;

export default defineConfig({
	worker: {
		name: "learn-mcp-step-14",
		compatibilityDate: "2026-12-20",
		entrypoint: "src/index.ts",
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			GenerateSalesReport: exports.workflow({ name: "learn-mcp-step-14-generate-sales-report" }),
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
				id: "49640d36-7df8-4115-b422-1edeb05dab48",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			AI: bindings.ai({
				// Tests select the deterministic embedder and never contact Workers AI.
				dev: { remote: false },
			}),
			EMBEDDING_PROVIDER: bindings.text("workers-ai"),
			SETTINGS: bindings.kv({
				id: "fbea2cccd40f4f32ab08ce29e9051eef",
			}),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-14",
				exportName: "UserState",
			}),
			ORDER_IMPORTS: bindings.queue<ImportMessageBody>({
				name: ORDER_IMPORTS_QUEUE,
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-14-generate-sales-report",
				worker: "learn-mcp-step-14",
				exportName: "GenerateSalesReport",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			//
			SHARED_DATABASE: bindings.hyperdrive({
				id: "573fde4204284d29b0c9876082bd16f2",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				id: "1b567ef5b0c14c4fbb6e8dc5b2355062",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

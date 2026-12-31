import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { ImportMessageBody } from "./src/imports/consumer";
import type { EventMessageBody } from "./src/events/consumer";
const ORDER_IMPORTS_QUEUE = "learn-mcp-step-15-order-imports";
const ORDER_IMPORTS_DLQ = "learn-mcp-step-15-order-imports-dlq";
const EVENTS_QUEUE = "learn-mcp-step-15-events";
const EVENTS_DLQ = "learn-mcp-step-15-events-dlq";

const isTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
const sharedLocalConnection = isTest
	? process.env.SHARED_TEST_CONNECTOR_DATABASE_URL
	: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING;
const enterpriseLocalConnection = isTest
	? process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL
	: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING;

export default defineConfig({
	worker: {
		name: "learn-mcp-step-15",
		compatibilityDate: "2026-12-22",
		entrypoint: "src/index.ts",
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			CompanyEvents: exports.durableObject({ storage: "sqlite" }),
			GenerateSalesReport: exports.workflow({ name: "learn-mcp-step-15-generate-sales-report" }),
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
			// Small batches: one slow receiver should not hold up many events.
			triggers.queue({
				name: EVENTS_QUEUE,
				deadLetterQueue: EVENTS_DLQ,
				maxBatchSize: 5,
				maxRetries: 3,
			}),
			triggers.queue({ name: EVENTS_DLQ, maxBatchSize: 10, maxRetries: 3 }),
		],
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "267e26a2-06e6-4cf5-93c4-f12212f3cff5",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			AI: bindings.ai({
				// Tests select the deterministic embedder and never contact Workers AI.
				dev: { remote: false },
			}),
			EMBEDDING_PROVIDER: bindings.text("workers-ai"),
			SETTINGS: bindings.kv({
				id: "22034d0befc04294abc0cf07c57e100c",
			}),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-15",
				exportName: "UserState",
			}),
			COMPANY_EVENTS: bindings.durableObject({
				worker: "learn-mcp-step-15",
				exportName: "CompanyEvents",
			}),
			EVENTS: bindings.queue<EventMessageBody>({ name: EVENTS_QUEUE }),
			ORDER_IMPORTS: bindings.queue<ImportMessageBody>({
				name: ORDER_IMPORTS_QUEUE,
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-15-generate-sales-report",
				worker: "learn-mcp-step-15",
				exportName: "GenerateSalesReport",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			//
			SHARED_DATABASE: bindings.hyperdrive({
				id: "08d3fd72092d4a3ab088ba0ce5d7ace5",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				id: "d3c8c97e8ab84748bef36bfe1bb2a2c6",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

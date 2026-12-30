import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { ImportMessageBody } from "./src/imports/consumer";
import type { EventMessageBody } from "./src/events/consumer";
const ORDER_IMPORTS_QUEUE = "learn-mcp-step-17-order-imports";
const ORDER_IMPORTS_DLQ = "learn-mcp-step-17-order-imports-dlq";
const EVENTS_QUEUE = "learn-mcp-step-17-events";
const EVENTS_DLQ = "learn-mcp-step-17-events-dlq";

const isTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
const sharedLocalConnection = isTest
	? process.env.SHARED_TEST_CONNECTOR_DATABASE_URL
	: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING;
const enterpriseLocalConnection = isTest
	? process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL
	: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING;

export default defineConfig({
	worker: {
		name: "learn-mcp-step-17",
		compatibilityDate: "2026-12-28",
		entrypoint: "src/index.ts",
		// Run beside the Neon databases. One transaction is several round trips, and
		// from Asia each took about 230 ms (see OBSERVABILITY.md).
		placement: { region: "aws:us-east-2" },
		observability: {
			// Sign-in redirects carry one-time codes in the query string. Never store them.
			redactQueryString: true,
			// Every request is kept: the free plan stores 0.5 GB a day for seven days.
			logs: { enabled: true, headSamplingRate: 1 },
			traces: { enabled: true, headSamplingRate: 1 },
		},
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			CompanyEvents: exports.durableObject({ storage: "sqlite" }),
			SignInAttempts: exports.durableObject({ storage: "sqlite" }),
			GenerateSalesReport: exports.workflow({ name: "learn-mcp-step-17-generate-sales-report" }),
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
				id: "54f1df82-501a-481c-a9ba-39b98d944b8d",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			// Signs the state of a confirmation. Its own key, so it can be changed alone.
			CONFIRMATION_SECRET: bindings.secret(),
			// Sign-in and sign-up attempts, one object per network address.
			SIGN_IN_ATTEMPTS: bindings.durableObject({
				worker: "learn-mcp-step-17",
				exportName: "SignInAttempts",
			}),
			AI: bindings.ai({
				// Tests select the deterministic embedder and never contact Workers AI.
				dev: { remote: false },
			}),
			EMBEDDING_PROVIDER: bindings.text("workers-ai"),
			SETTINGS: bindings.kv({
				id: "806648fc8ce94f8b9028afa76a48e5d3",
			}),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-17",
				exportName: "UserState",
			}),
			COMPANY_EVENTS: bindings.durableObject({
				worker: "learn-mcp-step-17",
				exportName: "CompanyEvents",
			}),
			EVENTS: bindings.queue<EventMessageBody>({ name: EVENTS_QUEUE }),
			ORDER_IMPORTS: bindings.queue<ImportMessageBody>({
				name: ORDER_IMPORTS_QUEUE,
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-17-generate-sales-report",
				worker: "learn-mcp-step-17",
				exportName: "GenerateSalesReport",
			}),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			//
			SHARED_DATABASE: bindings.hyperdrive({
				id: "ff3b9d1ca2da4eafb0f3aa4058edf032",
				dev: sharedLocalConnection
					? { connectionString: sharedLocalConnection }
					: undefined,
			}),
			ENTERPRISE_DATABASE: bindings.hyperdrive({
				id: "111808f93cf4430d9e060f469e41ddb9",
				dev: enterpriseLocalConnection
					? { connectionString: enterpriseLocalConnection }
					: undefined,
			}),
		},
	},
});

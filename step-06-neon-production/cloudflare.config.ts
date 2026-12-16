import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-16",
		entrypoint: "src/index.ts",
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "337c1643-5d28-4764-a3fc-fb7f491f180e",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			// Query caching stays off on the Hyperdrive configuration because its
			// cache key cannot include the transaction-local tenant setting.
			DATABASE: bindings.hyperdrive({
				id: "1240e9212eba4844b106da8c8a7cfcc3",
				dev: process.env.HYPERDRIVE_LOCAL_CONNECTION_STRING
					? { connectionString: process.env.HYPERDRIVE_LOCAL_CONNECTION_STRING }
					: undefined,
			}),
		},
	},
});

import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-15",
		entrypoint: "src/index.ts",
		env: {
			// Better Auth's sign-in data stays separate from business data in Neon.
			AUTH_DB: bindings.d1({
				id: "a1984669-63b9-4284-a468-e66e6a73031e",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			// Temporary direct Neon connection for step 05. Step 06 replaces this
			// with Hyperdrive and a least-privilege connector role.
			DATABASE_URL: bindings.secret(),
		},
	},
});

import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		env: {
			NOTES: bindings.kv({
				id: "42da49a60cce46d4bd5b3d5132bd1da9",
			}),
			// Better Auth's sign-in data (users, sessions, registered clients).
			// Step 04's build adds the auth code that reads and writes it; the
			// binding name can be changed there if the build prefers another.
			AUTH_DB: bindings.d1({
				id: "4a74c416-32f1-4d53-9af8-0fb8edc38a02",
			}),
			// Better Auth's signing secret. Set it in .dev.vars locally and with
			// `cf workers secrets update BETTER_AUTH_SECRET` when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
});

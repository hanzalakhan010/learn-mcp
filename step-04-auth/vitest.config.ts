import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run in the Workers runtime (workerd), reading the same config as
// `cf dev` — cloudflare.config.ts, not the old wrangler.jsonc.
export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
    }),
  ],
});

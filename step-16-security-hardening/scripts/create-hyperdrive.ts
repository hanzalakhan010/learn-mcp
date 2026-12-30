import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * Creates this step's two Hyperdrive configs. The password goes straight from
 * .dev.vars into the request, so it is never typed, printed or saved in the JSON files.
 */
const password = process.env.CONNECTOR_DATABASE_PASSWORD;
if (!password) throw new Error("CONNECTOR_DATABASE_PASSWORD is missing from .dev.vars.");

for (const tier of ["shared", "enterprise"]) {
  const config = JSON.parse(readFileSync(`hyperdrive-${tier}.json`, "utf8")) as {
    name: string;
    origin: { password: string };
  };
  config.origin.password = password;
  console.log(`\nCreating ${config.name}…`);
  const result = spawnSync(
    process.execPath,
    ["node_modules/cf/bin/cf", "hyperdrive", "create", "--body", JSON.stringify(config)],
    { stdio: "inherit" },
  );
  if (result.status !== 0) process.exitCode = 1;
}

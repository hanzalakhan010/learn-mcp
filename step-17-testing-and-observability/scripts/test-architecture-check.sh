#!/usr/bin/env bash
# Proves that check-architecture.sh can fail. It breaks every rule once, in a
# temporary copy, and expects the check to name that rule.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

copy=$(mktemp -d)
trap 'rm -rf "$copy"' EXIT
mkdir "$copy/scripts"
cp scripts/check-architecture.sh "$copy/scripts/"
bad=0

# expect <exit code> <words the output must contain> <what was done>
expect() {
  local output status
  output=$("$copy/scripts/check-architecture.sh" 2>&1)
  status=$?
  if [ "$status" -eq "$1" ] && [[ "$output" == *"$2"* ]]; then
    echo "ok    $3"
  else
    echo "WRONG $3: exit $status"
    echo "$output"
    bad=1
  fi
}

reset() {
  rm -rf "${copy:?}/src" "${copy:?}/widgets"
  cp -R src widgets "$copy/"
}

# plant <rule number> <file> <line of code>
plant() {
  reset
  printf '%s\n' "$3" >>"$copy/$2"
  expect 1 "FAIL  $1 " "rule $1 catches: $3"
}

reset
expect 0 "All rules hold." "the real code passes"
plant 1 src/sales/tools.ts 'import { Client } from "pg";'
plant 1 src/sales/tools.ts 'const { Client } = await import("pg");'
plant 2 src/sales/tools.ts "await client.query(\"SELECT set_config('app.tenant_id', 'x', false)\");"
plant 3 src/sales/tools.ts 'const url = env.SHARED_DATABASE;'
plant 4 src/sales/tools.ts 'import { unsafeRawSharedConnectionForSecurityTest } from "../db/client";'
plant 5 src/company.ts 'const key = `org:${orgId}:settings`;'
plant 6 src/sales/tools.ts 'env.USER_STATE.idFromName("someone");'
plant 7 src/sales/tools.ts 'await env.SETTINGS.get("settings");'
plant 8 src/sales/tools.ts 'const key = env.CONFIRMATION_SECRET;'
plant 9 src/sales/tools.ts 'const input = z.object({ orgId: z.string() });'
plant 9 src/sales/tools.ts 'const input = z.object({ "userId": z.string() });'
plant 10 src/sales/tools.ts 'console.log(args);'
plant 11 src/sales/tools.ts 'const second = new McpServer(info);'
plant 12 src/sales/tools.ts 'import { connectAs } from "../../scripts/live-client";'
plant 13 widgets/order-form/main.tsx 'import { env } from "../../src/index";'

reset
rm -rf "${copy:?}/widgets"
expect 2 "folder widgets is missing" "a missing folder fails the check"
reset
mv "$copy/src/user-state.ts" "$copy/src/state.ts"
expect 2 "which does not exist" "an exception for a file that moved fails the check"
exit "$bad"

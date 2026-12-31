#!/usr/bin/env bash
# Checks the rules in ARCHITECTURE.md by searching the source. CI runs it on
# every push. It prints the rule, file and line of anything that crosses one.
#
# What it cannot catch, because it reads text and not meaning:
#   - a rule broken in pieces, such as a name built from two strings, or a
#     binding first copied into a variable with another name;
#   - a wrong value from the right place, such as another company's ID passed to
#     tenantKey(). The cross-tenant tests cover that;
#   - a query that forgets the company. Row-level security and the test
#     "requires an explicit org_id predicate" cover that;
#   - anything a package in node_modules does.
# A forbidden word inside a comment also counts. Reword the comment.
#
# Never change a rule here in the same commit as the code it governs.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

failed=0

broken() {
  echo "The architecture check itself is broken: $1" >&2
  exit 2
}

# rule <name> <pattern> <folder> [files that may contain it...]
rule() {
  local name=$1 pattern=$2 folder=$3
  shift 3
  [ -d "$folder" ] || broken "folder $folder is missing"
  [ -n "$(find "$folder" -name '*.ts*' -print -quit)" ] || broken "folder $folder has no TypeScript files"

  local file
  for file in "$@"; do
    # An exception for a file that moved would silently allow nothing, or the wrong thing.
    [ -f "$file" ] || broken "rule '$name' names $file, which does not exist"
  done

  # grep: 0 is found, 1 is not found, anything else is an error.
  local found status
  found=$(grep -rnE --include='*.ts' --include='*.tsx' -e "$pattern" "$folder")
  status=$?
  [ "$status" -le 1 ] || broken "the search for '$name' failed"

  local line allowed bad=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    allowed=0
    for file in "$@"; do
      [ "${line%%:*}" = "$file" ] && allowed=1
    done
    if [ "$allowed" -eq 0 ]; then
      echo "FAIL  $name"
      echo "      $line"
      bad=1
    fi
  done <<<"$found"

  if [ "$bad" -eq 0 ]; then echo "ok    $name"; else failed=1; fi
}

quote="[\"'\`]"
id_field='(orgId|org_id|organizationId|companyId|company_id|tenantId|tenant_id|userId|user_id)'

rule "1 only the database module imports a database driver" \
  "${quote}(pg|pg-[a-z-]+|postgres|@neondatabase/[a-z-]+)(/[^\"']*)?${quote}" src src/db/client.ts
rule "2 only the database module sets the company of a transaction" \
  "set_config|app\.tenant_id|SET (LOCAL|SESSION)" src src/db/client.ts
rule "3 only the database module touches the Hyperdrive bindings" \
  "(SHARED|ENTERPRISE)_DATABASE\b|\.connectionString" src src/db/client.ts
rule "4 the unprotected test connection is never used by the server" \
  "unsafeRawSharedConnectionForSecurityTest" src src/db/client.ts
rule "5 only the tenant module writes a company prefix" \
  "${quote}org:" src src/tenant.ts
rule "6 only these modules open a Durable Object" \
  "\.(idFromName|idFromString|newUniqueId|getByName)\(" src \
  src/user-state.ts src/events/company-events.ts src/security/sign-in-attempts.ts
rule "7 only these modules read or write KV" \
  "\bSETTINGS\b" src src/company.ts src/skills/playbook.ts
rule "8 only these modules read a secret" \
  "[A-Z]_SECRET\b" src src/auth.ts src/security/confirm.ts
rule "9 no schema has a company or user ID field" \
  "\b${id_field}${quote}?[[:space:]]*:[[:space:]]*z\b" src
rule "10 only the log module writes to the console" \
  "\bconsole\." src src/observability/log.ts
rule "11 only server.ts builds an MCP server, so every tool is guarded" \
  "new McpServer\(" src src/server.ts
rule "12 the server never imports tests or scripts" \
  "(from|import)[[:space:](]*${quote}[^\"']*/(test|scripts)/" src
rule "13 widgets never import server code" \
  "(from|import)[[:space:](]*${quote}[^\"']*/src/" widgets

if [ "$failed" -ne 0 ]; then
  echo
  echo "A change crossed a boundary in ARCHITECTURE.md. Move the code, or change the rule in a commit of its own."
  exit 1
fi
echo
echo "All rules hold."

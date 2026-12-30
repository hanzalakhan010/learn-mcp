import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cases, inBatches, passed, setUpCompany, table, type Row } from "./eval-cases";
import { problemWith, type Call, type Case } from "./eval-grade";
import { mcpUrl } from "./live-client";

/**
 * Runs the 30 prompts through real Claude with the `claude` command, connected
 * to the deployed server as a new user. It needs no API key, and the tools
 * really run. Nobody is there to confirm, so confirmed tools must be refused.
 *
 *   npm run evals:claude                      all prompts
 *   npm run evals:claude -- policy settings   only these, without saving results
 */
const model = process.env.EVAL_MODEL ?? "sonnet";
const only = process.argv.slice(2);
const chosen = only.length ? cases.filter((test) => only.includes(test.id)) : cases;
// One company per lane. A single conversation can make 15 requests, so one user
// running them all would reach the server's limit of 120 a minute.
const LANES = 5;
const companies = await Promise.all(Array.from({ length: Math.min(LANES, chosen.length) }, setUpCompany));
const { tools } = companies[0]!;

// Each token goes in a private temporary file, so it is not visible in the process list.
const folder = await mkdtemp(join(tmpdir(), "step-17-evals-"));
const configs = await Promise.all(
  companies.map(async ({ user }, lane) => {
    const config = join(folder, `mcp-${lane}.json`);
    await writeFile(
      config,
      JSON.stringify({
        mcpServers: { stockroom: { type: "http", url: mcpUrl, headers: { Authorization: `Bearer ${user.token}` } } },
      }),
      { mode: 0o600 },
    );
    return config;
  }),
);

function ask(test: Case, lane: number): Promise<Row> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      [
        "-p", test.prompt, "--model", model, "--mcp-config", configs[lane]!, "--strict-mcp-config",
        "--setting-sources", "", "--tools", "", "--allowedTools", "mcp__stockroom",
        "--no-session-persistence", "--output-format", "stream-json", "--verbose",
      ],
      { cwd: folder, stdio: ["ignore", "pipe", "inherit"], timeout: 120_000 },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", () => {
      const calls = new Map<string, Call>();
      let answer = "(no answer)";
      let connected = false;
      for (const line of output.split("\n")) {
        if (!line.startsWith("{")) continue;
        const event = JSON.parse(line) as {
          type: string;
          subtype?: string;
          mcp_servers?: Array<{ status: string }>;
          result?: string;
          message?: { content?: Array<Record<string, unknown>> | string };
        };
        if (event.subtype === "init") connected = event.mcp_servers?.[0]?.status === "connected";
        if (event.type === "result") answer = event.result ?? answer;
        if (!Array.isArray(event.message?.content)) continue;
        for (const block of event.message.content) {
          if (block.type === "tool_use") {
            calls.set(String(block.id), {
              name: String(block.name).replace("mcp__stockroom__", ""),
              input: (block.input ?? {}) as Record<string, unknown>,
              failed: false,
            });
          }
          const call = block.type === "tool_result" && calls.get(String(block.tool_use_id));
          if (call && block.is_error) call.failed = true;
        }
      }
      const made = [...calls.values()];
      // A broken run is not a wrong choice, so say which one it was.
      const problem = !connected
        ? "not connected to the server"
        : answer === "(no answer)" ? "Claude gave no answer" : problemWith(test, made, tools);
      resolve({ test, calls: made, problem, answer });
    });
  });
}

let rows: Row[];
try {
  rows = await inBatches(chosen, LANES, ask);
} finally {
  await rm(folder, { recursive: true, force: true });
}

console.log(table(rows));
console.log(`${passed(rows)} passed.`);
if (only.length) {
  for (const row of rows) console.log(`\n${row.test.id}: ${row.answer}`);
} else {
  await writeFile(
    "evals/results-claude.md",
    [
      "# Eval results: Claude, whole conversations",
      "",
      `${new Date().toISOString().slice(0, 16)}Z, model \`${model}\`, through the \`claude\` command against the deployed server. **${passed(rows)} passed.**`,
      "",
      table(rows),
      "",
      "## Answers",
      ...rows.flatMap(({ test, answer }) => ["", `### ${test.id}`, "", `> ${test.prompt.replaceAll("\n", "\n> ")}`, "", answer ?? ""]),
      "",
    ].join("\n"),
  );
  console.log("Answers: evals/results-claude.md");
}
process.exitCode = rows.every((row) => !row.problem) ? 0 : 1;

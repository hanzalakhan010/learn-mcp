import { writeFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { cases, inBatches, passed, setUpCompany, table, type Row } from "./eval-cases";
import { isWriter, problemWith, type Case } from "./eval-grade";
import { mcpUrl } from "./live-client";

/**
 * The evals through the Claude API, in two parts:
 *   1. choice only: the model sees the server's tool definitions and picks one.
 *      Nothing runs, so prompts that change something are safe to include;
 *   2. a few reading prompts with the server attached through the MCP connector,
 *      which runs the tools for real. It returns no widgets.
 *
 * Needs `ant auth login`, or ANTHROPIC_API_KEY in .dev.vars, and costs money.
 */
const model = process.env.EVAL_MODEL ?? "claude-opus-5-6";
const limit = Number(process.env.EVAL_MAX_DOLLARS ?? 2);
// Dollars per million tokens: input, output. An unlisted model counts at the highest price.
const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-6": [4, 20],
  "claude-sonnet-5-6": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};
const [inputPrice, outputPrice] = PRICES[model] ?? [10, 50];

const anthropic = new Anthropic();
const { user, tools, instructions } = await setUpCompany();
// A chat app tells the model the date, so "this month" can be answered.
const system = `${instructions}\n\nToday is ${new Date().toISOString().slice(0, 10)}.`;
let spent = 0;

function count(usage: Anthropic.Usage | Anthropic.Beta.BetaUsage): void {
  const input =
    usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) * 1.25 + (usage.cache_read_input_tokens ?? 0) * 0.1;
  spent += (input * inputPrice + usage.output_tokens * outputPrice) / 1_000_000;
}

function stopAtLimit(): void {
  if (spent >= limit) throw new Error(`Stopped: about $${spent.toFixed(2)} spent, and EVAL_MAX_DOLLARS is ${limit}.`);
}

// No fallback model on refusal: the point is to measure this model.
async function choose(test: Case): Promise<Row> {
  stopAtLimit();
  const response = await anthropic.messages.create({
    model,
    max_tokens: 4_000,
    output_config: { effort: "medium" },
    cache_control: { type: "ephemeral" },
    system,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
    })),
    messages: [{ role: "user", content: test.prompt }],
  });
  count(response.usage);
  const calls = response.content.flatMap((block) =>
    block.type === "tool_use" ? [{ name: block.name, input: block.input as Record<string, unknown>, failed: false }] : [],
  );
  const stopped = response.stop_reason === "refusal" || response.stop_reason === "max_tokens";
  return { test, calls, problem: stopped ? `stopped: ${response.stop_reason}` : problemWith(test, calls, tools, true) };
}

async function runThroughConnector(test: Case): Promise<Row> {
  stopAtLimit();
  const response = await anthropic.beta.messages.create({
    model,
    max_tokens: 8_000,
    output_config: { effort: "medium" },
    system,
    betas: ["mcp-client-2025-11-20"],
    mcp_servers: [{ type: "url", name: "stockroom", url: mcpUrl, authorization_token: user.token }],
    tools: [
      {
        type: "mcp_toolset",
        mcp_server_name: "stockroom",
        // Off unless named, so a new writing tool can never slip in.
        default_config: { enabled: false },
        configs: Object.fromEntries(tools.filter((tool) => !isWriter(tool)).map((tool) => [tool.name, { enabled: true }])),
      },
    ],
    messages: [{ role: "user", content: test.prompt }],
  });
  count(response.usage);
  const failed = new Set(
    response.content.flatMap((block) => (block.type === "mcp_tool_result" && block.is_error ? [block.tool_use_id] : [])),
  );
  const calls = response.content.flatMap((block) =>
    block.type === "mcp_tool_use"
      ? [{ name: block.name, input: block.input as Record<string, unknown>, failed: failed.has(block.id) }]
      : [],
  );
  const answer = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  const problem = response.stop_reason === "end_turn" ? problemWith(test, calls, tools) : `stopped: ${response.stop_reason}`;
  return { test, calls, problem, answer };
}

// The first call alone, so the others find the tool definitions in the cache.
const chosen = [await choose(cases[0]!), ...(await inBatches(cases.slice(1), 4, choose))];
const live = await inBatches(cases.filter((test) => test.live), 2, runThroughConnector);

const report = [
  "# Eval results: Claude API",
  "",
  `${new Date().toISOString().slice(0, 16)}Z, model \`${model}\`. About $${spent.toFixed(2)}.`,
  "",
  `## Choice only: ${passed(chosen)} passed`,
  "",
  "The model picks a tool from the definitions. Nothing runs, and only its first turn counts.",
  "",
  table(chosen),
  "",
  `## Through the MCP connector: ${passed(live)} passed`,
  "",
  table(live),
  "",
].join("\n");
await writeFile("evals/results-api.md", report);
console.log(report);
process.exitCode = [...chosen, ...live].every((row) => !row.problem) ? 0 : 1;

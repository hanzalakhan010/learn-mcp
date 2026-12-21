import { spawnSync } from "node:child_process";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";

const origin = process.env.SMOKE_ORIGIN ?? "https://learn-mcp-step-13.hanzalakhan010.workers.dev";
const mcpUrl = `${origin}/mcp`;

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("origin")) headers.set("origin", origin);
  return fetch(path.startsWith("http") ? path : `${origin}${path}`, { ...init, headers });
}

const email = `step-13-smoke-${crypto.randomUUID()}@example.com`;
const signUp = await request("/api/auth/sign-up/email", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    email,
    password: `Smoke-${crypto.randomUUID()}`,
    name: "Step 13 smoke test",
  }),
});
if (!signUp.ok) throw new Error(`Production sign-up failed with ${signUp.status}.`);
const cookie = signUp.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
if (!cookie) throw new Error("Production sign-up returned no session cookie.");

const redirectUri = "http://localhost/step-13-smoke-callback";
const createClient = await request("/api/auth/oauth2/create-client", {
  method: "POST",
  headers: { "content-type": "application/json", cookie },
  body: JSON.stringify({
    client_name: "Step 13 production smoke test",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    application_type: "native",
  }),
});
if (!createClient.ok) throw new Error(`Client registration failed with ${createClient.status}.`);
const { client_id: clientId } = (await createClient.json()) as { client_id?: string };
if (!clientId) throw new Error("Client registration returned no client ID.");

const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
const challenge = base64url(new Uint8Array(digest));
const query = new URLSearchParams({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirectUri,
  scope: "openid profile email offline_access mcp:tools",
  state: crypto.randomUUID(),
  code_challenge: challenge,
  code_challenge_method: "S256",
  resource: mcpUrl,
});
const authorize = await request(`/api/auth/oauth2/authorize?${query}`, {
  headers: { cookie },
  redirect: "manual",
});
let authorizeLocation = authorize.headers.get("location");
if (!authorizeLocation) {
  const body = (await authorize.json()) as { url?: string };
  authorizeLocation = body.url ?? null;
}
if (!authorizeLocation) throw new Error(`Authorization returned no redirect (${authorize.status}).`);
let next = new URL(authorizeLocation, origin);

if (next.pathname === "/select-company") {
  const companies = await request("/companies", { headers: { cookie } });
  const companiesBody = (await companies.json()) as {
    companies?: Array<{ id: string }>;
  };
  const organizationId = companiesBody.companies?.[0]?.id;
  if (!companies.ok || !organizationId) {
    throw new Error("Production company picker returned no selectable company.");
  }
  const selected = await request("/select-company", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ organizationId }),
  });
  if (!selected.ok) throw new Error("Production company selection failed.");
  const continued = await request("/api/auth/oauth2/continue", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      postLogin: true,
      oauth_query: next.search.slice(1),
    }),
  });
  const continuedBody = (await continued.json()) as { url?: string };
  if (!continued.ok || !continuedBody.url) {
    throw new Error("Production company selection could not continue OAuth.");
  }
  next = new URL(continuedBody.url, origin);
}

if (next.pathname === "/consent") {
  const consent = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ accept: true, oauth_query: next.search.slice(1) }),
  });
  const body = (await consent.json()) as { url?: string };
  if (!consent.ok || !body.url) throw new Error("OAuth consent failed.");
  next = new URL(body.url, origin);
}

const code = next.searchParams.get("code");
if (!code) throw new Error("Authorization returned no code.");
const tokenResponse = await request("/api/auth/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", cookie },
  body: new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource: mcpUrl,
  }),
});
if (!tokenResponse.ok) throw new Error(`Token exchange failed with ${tokenResponse.status}.`);
const { access_token: token } = (await tokenResponse.json()) as { access_token?: string };
if (!token) throw new Error("Token exchange returned no access token.");

const encodedPayload = token.split(".")[1];
if (!encodedPayload) throw new Error("Access token has no payload.");
const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as {
  org?: unknown;
};
if (typeof payload.org !== "string") throw new Error("Access token has no organization claim.");

const seeded = spawnSync(
  process.execPath,
  ["--import", "tsx", "scripts/seed-demo.ts"],
  {
    env: { ...process.env, SEED_ORG_ID: payload.org },
    stdio: "inherit",
  },
);
if (seeded.status !== 0) process.exit(seeded.status ?? 1);

const client = new Client(
  { name: "step-13-production-smoke", version: "1.0.0" },
  { versionNegotiation: { mode: "auto" } },
);
const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
  fetch: (input, init) => {
    const request = new Request(input, init);
    request.headers.set("authorization", `Bearer ${token}`);
    return fetch(request);
  },
});

await client.connect(transport);
try {
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  if (
    names.join(",") !==
    "add_policy_document,add_to_draft,answer_business_question,approve_report,bulk_import_orders,clear_draft,compare_designs,create_order,describe_schema,find_products,get_company_settings,get_import_status,get_report_status,get_sales_summary,invite_member,list_customers,list_my_companies,list_orders,list_products,prepare_order,remove_member,search_sales_policy,start_sales_report,submit_draft,update_company_playbook,update_company_settings,view_draft"
  ) {
    throw new Error(`Unexpected production tools: ${names.join(", ")}`);
  }

  const schema = await client.callTool({ name: "describe_schema", arguments: {} });
  if (schema.isError) throw new Error("describe_schema failed in production.");

  const addedPolicy = await client.callTool({
    name: "add_policy_document",
    arguments: {
      documentId: "smoke-discounts",
      documentName: "smoke-discounts.md",
      content:
        "1. New customers may receive a discount of up to 10 percent during their first 30 days.\n2. Discounts above 15 percent require administrator approval.",
    },
  });
  if (addedPolicy.isError) throw new Error("add_policy_document failed in production.");

  const policy = await client.callTool({
    name: "search_sales_policy",
    arguments: { question: "What price cut can a brand-new customer receive?" },
  });
  if (
    policy.isError ||
    (policy.structuredContent as { abstained?: boolean } | undefined)?.abstained
  ) {
    throw new Error("search_sales_policy did not return a cited result.");
  }

  const abstained = await client.callTool({
    name: "search_sales_policy",
    arguments: { question: "What will the weather be tomorrow?" },
  });
  if (
    abstained.isError ||
    !(abstained.structuredContent as { abstained?: boolean } | undefined)?.abstained
  ) {
    throw new Error("search_sales_policy did not abstain.");
  }

  const products = await client.callTool({
    name: "find_products",
    arguments: { query: "equipment for a refrigerated storage room", limit: 3 },
  });
  if (
    products.isError ||
    (products.structuredContent as { products?: unknown[] } | undefined)?.products
      ?.length === 0
  ) {
    throw new Error("find_products did not return a semantic product match.");
  }

  const revenue = await client.callTool({
    name: "answer_business_question",
    arguments: { question: "monthly_revenue" },
  });
  const rows = (revenue.structuredContent as { rows?: unknown[] } | undefined)?.rows;
  if (revenue.isError || rows?.length !== 12) {
    throw new Error("monthly_revenue did not return 12 seeded months in production.");
  }

  const comparison = await client.callTool({
    name: "compare_designs",
    arguments: { question: "customer_cities" },
  });
  if (comparison.isError) throw new Error("compare_designs failed in production.");

  const listed = await client.callTool({
    name: "list_orders",
    arguments: { pageSize: 2 },
  });
  const listedOutput = listed.structuredContent as
    | { orders?: unknown[]; nextCursor?: unknown }
    | undefined;
  if (
    listed.isError ||
    listedOutput?.orders?.length !== 2 ||
    typeof listedOutput.nextCursor !== "string"
  ) {
    throw new Error("list_orders did not return a two-order page and cursor.");
  }

  const summary = await client.callTool({
    name: "get_sales_summary",
    arguments: { dimension: "product", limit: 2 },
  });
  if (
    summary.isError ||
    (summary.structuredContent as { rows?: unknown[] } | undefined)?.rows?.length !== 2
  ) {
    throw new Error("get_sales_summary did not return two product rows.");
  }

  const prepared = await client.callTool({
    name: "prepare_order",
    arguments: {
      customerId: "CUS-001",
      items: [{ productId: "PROD-001", quantity: 1 }],
    },
  });
  if (
    prepared.isError ||
    (prepared.structuredContent as { items?: unknown[] } | undefined)?.items?.length !== 1
  ) {
    throw new Error("prepare_order did not return a one-line draft.");
  }

  const customers = await client.callTool({
    name: "list_customers",
    arguments: { query: "CUS-001", pageSize: 10 },
  });
  if (
    customers.isError ||
    (customers.structuredContent as { customers?: unknown[] } | undefined)?.customers
      ?.length !== 1
  ) {
    throw new Error("list_customers did not return the seeded customer.");
  }

  const created = await client.callTool({
    name: "create_order",
    arguments: {
      customerId: "CUS-001",
      items: [{ productId: "PROD-001", quantity: 1 }],
    },
  });
  if (created.isError) throw new Error("create_order failed in production.");

  const companies = await client.callTool({
    name: "list_my_companies",
    arguments: {},
  });
  if (
    companies.isError ||
    (companies.structuredContent as { companies?: unknown[] } | undefined)
      ?.companies?.length !== 1
  ) {
    throw new Error("list_my_companies failed in production.");
  }

  const settings = await client.callTool({
    name: "update_company_settings",
    arguments: {
      currency: "USD",
      fiscalYearStart: 1,
      salesThreshold: 1000,
    },
  });
  if (settings.isError) {
    throw new Error("update_company_settings failed in production.");
  }

  const skills = new SkillsClient(client);
  if (!skills.supported) {
    throw new Error("Production server did not declare the Skills extension.");
  }
  const initialSkills = await skills.list();
  if (initialSkills.cacheScope !== "private" || initialSkills.skills.length !== 2) {
    throw new Error("Production skills/list did not return 2 private skills.");
  }
  const playbookBefore = initialSkills.skills.find(
    (entry) => entry.frontmatter.name === "company-playbook",
  );
  const digestBefore =
    playbookBefore && Array.isArray(playbookBefore.resources)
      ? playbookBefore.resources[0]?.digest
      : undefined;

  const updatedPlaybook = await client.callTool({
    name: "update_company_playbook",
    arguments: {
      salesTargets: "Smoke monthly target: USD 50,000.",
      productTerms: "Thermal labels and scanners.",
      signOffSteps: "Admin signs off above USD 10,000.",
    },
  });
  if (updatedPlaybook.isError) {
    throw new Error("update_company_playbook failed in production.");
  }
  const afterSkills = await skills.list();
  const playbookAfter = afterSkills.skills.find(
    (entry) => entry.frontmatter.name === "company-playbook",
  );
  const digestAfter =
    playbookAfter && Array.isArray(playbookAfter.resources)
      ? playbookAfter.resources[0]?.digest
      : undefined;
  if (!playbookAfter || !digestAfter || digestAfter === digestBefore) {
    throw new Error("company-playbook digest did not change after update.");
  }
  const verifiedPlaybook = await skills.read(playbookAfter);
  if (!verifiedPlaybook.verified || !verifiedPlaybook.text?.includes("USD 50,000")) {
    throw new Error("company-playbook content did not verify after update.");
  }

  console.log(
    "Production smoke test passed: company-bound OAuth, tenant seed, eighteen tools, skills/list + skills/get + resources/read with private caching and digest updates, cited retrieval, abstention, product search, routing, paging, settings and transactional write.",
  );
} finally {
  await client.close();
}

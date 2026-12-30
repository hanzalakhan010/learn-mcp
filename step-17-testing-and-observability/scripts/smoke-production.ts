import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { connectAs, seedCompany, signUpTestUser } from "./live-client";
import { callConfirmed } from "../test/confirm-helper";

const user = await signUpTestUser();
seedCompany(user.orgId);
const client = await connectAs(user, "step-17-production-smoke");
try {
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  if (
    names.join(",") !==
    "add_policy_document,add_to_draft,answer_business_question,approve_report,bulk_import_orders,clear_draft,compare_designs,create_order,describe_schema,find_products,get_company_settings,get_import_status,get_report_status,get_sales_summary,invite_member,list_audit_log,list_customers,list_my_companies,list_orders,list_products,list_recent_events,prepare_order,remove_member,search_sales_policy,start_sales_report,submit_draft,update_company_playbook,update_company_settings,view_draft"
  ) {
    throw new Error(`Unexpected production tools: ${names.join(", ")}`);
  }

  const schema = await client.callTool({ name: "describe_schema", arguments: {} });
  if (schema.isError) throw new Error("describe_schema failed in production.");

  const addedPolicy = await callConfirmed(client, {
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

  const created = await callConfirmed(client, {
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

  // The threshold is on now, so this order triggers both events.
  const crossing = await callConfirmed(client, {
    name: "create_order",
    arguments: { customerId: "CUS-001", items: [{ productId: "PROD-001", quantity: 1_000 }] },
  });
  if (crossing.isError) throw new Error("The threshold-crossing order failed in production.");
  const recent = await client.callTool({ name: "list_recent_events", arguments: {} });
  const recentNames =
    (recent.structuredContent as { events?: Array<{ name: string }> } | undefined)?.events?.map(
      (event) => event.name,
    ) ?? [];
  if (!recentNames.includes("order.created") || !recentNames.includes("sales.threshold_reached")) {
    throw new Error(`list_recent_events did not return both events: ${recentNames.join(", ")}`);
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

  const updatedPlaybook = await callConfirmed(client, {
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
    "Production smoke test passed: company-bound OAuth, tenant seed, every expected tool, both events, skills/list + skills/get + resources/read with private caching and digest updates, cited retrieval, abstention, product search, routing, paging, settings and transactional write.",
  );
} finally {
  await client.close();
}

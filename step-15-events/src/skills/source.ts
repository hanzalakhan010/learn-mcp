import type { McpServer } from "@modelcontextprotocol/server";
import {
  SkillsExtension,
  skillEntry,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import type { Identity } from "../identity";
import monthlySalesReviewMd from "./monthly-sales-review/SKILL.md?raw";
import reviewTemplateMd from "./monthly-sales-review/references/review-template.md?raw";
import {
  readCompanyPlaybook,
  renderCompanyPlaybookSkill,
} from "./playbook";

export const SKILLS_BASE_URI = "skill://stockroom/";
export const MONTHLY_SALES_REVIEW_SKILL_PATH = "monthly-sales-review";
export const MONTHLY_SALES_REVIEW_URI =
  `${SKILLS_BASE_URI}${MONTHLY_SALES_REVIEW_SKILL_PATH}/SKILL.md`;
export const MONTHLY_SALES_REVIEW_TEMPLATE_URI =
  `${SKILLS_BASE_URI}${MONTHLY_SALES_REVIEW_SKILL_PATH}/references/review-template.md`;

export function companyPlaybookSkillPath(orgId: string): string {
  return `org/${orgId}/company-playbook`;
}

export function companyPlaybookSkillUri(orgId: string): string {
  return `${SKILLS_BASE_URI}org/${encodeURIComponent(orgId)}/company-playbook/SKILL.md`;
}

const SHARED_SKILL_FILES = {
  "SKILL.md": monthlySalesReviewMd,
  "references/review-template.md": reviewTemplateMd,
} as const;

export const SHARED_SKILL_MARKDOWN = monthlySalesReviewMd;

async function buildSharedSkillEntry(): Promise<Skill> {
  return skillEntry(MONTHLY_SALES_REVIEW_SKILL_PATH, SHARED_SKILL_FILES, {
    baseUri: SKILLS_BASE_URI,
  });
}

async function buildCompanyPlaybookSkill(
  identity: Identity,
): Promise<{ entry: Skill; markdown: string }> {
  const playbook = await readCompanyPlaybook(identity);
  const markdown = renderCompanyPlaybookSkill(playbook);
  const entry = await skillEntry(
    companyPlaybookSkillPath(identity.orgId),
    { "SKILL.md": markdown },
    { baseUri: SKILLS_BASE_URI },
  );
  return { entry, markdown };
}

/**
 * Per-request SkillSource bound strictly to the verified caller's identity.
 *
 * Every company receives the shared `monthly-sales-review` skill plus only its
 * own `company-playbook` skill. Requests for any other company's playbook URI
 * return `undefined` across `skills/get` and `resources/read`.
 */
export function createCompanySkillSource(identity: Identity): SkillSource {
  return {
    async list() {
      const [shared, company] = await Promise.all([
        buildSharedSkillEntry(),
        buildCompanyPlaybookSkill(identity),
      ]);
      return { skills: [shared, company.entry] };
    },

    async get(uri: string): Promise<Skill | undefined> {
      if (uri === MONTHLY_SALES_REVIEW_URI) {
        return buildSharedSkillEntry();
      }
      if (uri === companyPlaybookSkillUri(identity.orgId)) {
        const { entry } = await buildCompanyPlaybookSkill(identity);
        return entry;
      }
      return undefined;
    },

    async read(uri: string): Promise<SkillReadResult | undefined> {
      if (uri === MONTHLY_SALES_REVIEW_URI) {
        return { text: monthlySalesReviewMd, mimeType: "text/markdown" };
      }
      if (uri === MONTHLY_SALES_REVIEW_TEMPLATE_URI) {
        return { text: reviewTemplateMd, mimeType: "text/markdown" };
      }
      if (uri === companyPlaybookSkillUri(identity.orgId)) {
        const { markdown } = await buildCompanyPlaybookSkill(identity);
        return { text: markdown, mimeType: "text/markdown" };
      }
      return undefined;
    },
  };
}

/**
 * Attaches the MCP Skills extension (`io.modelcontextprotocol/skills`) to a
 * per-request `McpServer`.
 *
 * The SDK extension registers `skills/list`, `skills/get`, the `skill://`
 * resource template, and the server capability. We decide which skills each
 * caller may see (via `createCompanySkillSource`) and enforce private caching
 * (`cacheScope: "private"`, `ttlMs: 0`) so no shared cache leaks one company's
 * playbook to another.
 */
export function registerSkillsExtension(
  server: McpServer,
  identity: Identity,
): void {
  const skills = new SkillsExtension({
    source: createCompanySkillSource(identity),
    baseUri: SKILLS_BASE_URI,
    cacheHint: { ttlMs: 0, cacheScope: "private" },
    strict: true,
  });
  skills.attach(server);
}

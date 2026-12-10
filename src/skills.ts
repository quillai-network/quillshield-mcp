/**
 * Skills served with the MCP server (Skills over MCP, SEP-2640): each skill file is a
 * resource under skill://, and the server answers skills/list and skills/get with the
 * skill's frontmatter and the sha256 digest and size of its files. Hosts without the
 * extension can still read the skill: the server instructions name its URI.
 */
import { createHash } from "node:crypto";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import preAuditSkill from "../skills/quillshield-pre-audit/SKILL.md" with { type: "text" };
import { TOPUP_URL } from "./config.ts";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
export const PRE_AUDIT_SKILL_URI = "skill://quillshield-pre-audit/SKILL.md";
export const PRE_AUDIT_SKILL_TEXT: string = preAuditSkill;

/**
 * What a host shows the agent on initialize: 8 lines at most, plain text. Covers what the server
 * does, the usual tool path, the money and key rules, the scope and the review's limits.
 */
export const SERVER_INSTRUCTIONS = [
  "QuillShield runs an AI-Powered Code Review of Solidity code in Foundry projects: it quotes a fixed price, starts a review only after a confirm step, follows it, and returns the findings and a report.",
  "Typical path: get_wallet, submit_audit with pay: false (the quote), apply_coupon if the user has a code, pay_quote with confirm: true, then watch_audit, list_findings and get_report.",
  `Before quoting or paying, read the skill ${PRE_AUDIT_SKILL_URI} (resources/read) and follow it.`,
  "Never spend without the user's explicit yes to the quoted price.",
  "Never ask for, print or repeat the API key, and never put it in chat: an organization owner or admin creates it in Settings, API keys and adds it to the MCP config as QUILLSHIELD_API_KEY.",
  "Scope is Solidity in Foundry projects. For other languages, say so and stop.",
  `Card payments and top-ups happen in the dashboard (${TOPUP_URL}); these tools pay only from the organization wallet.`,
  "An AI review does not replace a manual audit by human auditors.",
].join("\n");

/** The YAML frontmatter of a SKILL.md as a flat object of strings (name and description). */
export function parseFrontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error("SKILL.md has no frontmatter");
  const out: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const i = line.indexOf(":");
    if (i < 1) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!out.name || !out.description) throw new Error("SKILL.md frontmatter needs name and description");
  return out;
}

export type SkillEntry = {
  uri: string;
  frontmatter: Record<string, string>;
  resources: { uri: string; digest: string; size: number }[];
};

export function skillEntry(uri = PRE_AUDIT_SKILL_URI, text = PRE_AUDIT_SKILL_TEXT): SkillEntry {
  const bytes = Buffer.from(text, "utf8");
  return {
    uri,
    frontmatter: parseFrontmatter(text),
    resources: [{ uri, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length }],
  };
}

const SkillsListRequest = z.object({
  method: z.literal("skills/list"),
  params: z.object({ cursor: z.string().optional() }).passthrough().optional(),
});

const SkillsGetRequest = z.object({
  method: z.literal("skills/get"),
  params: z.object({ uri: z.string() }).passthrough(),
});

/** Serve the pre-audit skill as a resource and answer skills/list and skills/get. */
export function registerSkills(server: McpServer): void {
  const entry = skillEntry();
  server.registerResource(
    entry.frontmatter.name!,
    PRE_AUDIT_SKILL_URI,
    { title: "QuillShield pre-audit review", description: entry.frontmatter.description, mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: PRE_AUDIT_SKILL_TEXT }] }),
  );
  server.server.setRequestHandler(SkillsListRequest, async () => ({ resultType: "complete", skills: [entry] }));
  server.server.setRequestHandler(SkillsGetRequest, async (request) => {
    if (request.params.uri !== PRE_AUDIT_SKILL_URI) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown skill: ${request.params.uri}`);
    }
    return { resultType: "complete", skill: entry };
  });
}

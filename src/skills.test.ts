/**
 * The quillshield-pre-audit skill (GTM handoff E3, 30 Nov 2026), served over MCP per
 * SEP-2640: a skill:// resource, skills/list and skills/get, and a pointer in the server
 * instructions. Also pins the skill's rules, since agents follow it with real money.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createQuillShieldMcpServer } from "./server.ts";
import { PRE_AUDIT_SKILL_URI, SKILLS_EXTENSION, parseFrontmatter } from "./skills.ts";
import type { QuillShieldApi } from "./cli/api.ts";

const SKILL_FILE = readFileSync(join(import.meta.dir, "..", "skills", "quillshield-pre-audit", "SKILL.md"), "utf8");
const DESCRIPTION =
  "Run a QuillShield AI-Powered Code Review on a Foundry Solidity repository, show the fixed price, wait for confirmation, then triage findings, help apply fixes, and re-scan.";

const Entry = z.object({
  uri: z.string(),
  frontmatter: z.record(z.string()),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});
const ListResult = z.object({ resultType: z.string(), skills: z.array(Entry) }).passthrough();
const GetResult = z.object({ resultType: z.string(), skill: Entry }).passthrough();

async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const server = createQuillShieldMcpServer({ api: {} as QuillShieldApi });
  const client = new Client({ name: "skills-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

describe("quillshield-pre-audit over MCP", () => {
  test("the server declares the skills extension and points to the skill", async () => {
    await withClient(async (client) => {
      const caps = client.getServerCapabilities() as Record<string, any>;
      expect(caps.extensions?.[SKILLS_EXTENSION]).toEqual({});
      expect(caps.resources).toBeDefined();
      expect(client.getInstructions()).toContain(PRE_AUDIT_SKILL_URI);
    });
  });

  test("SKILL.md is a markdown resource with the frontmatter name and description", async () => {
    await withClient(async (client) => {
      const { resources } = await client.listResources();
      expect(resources.find((r) => r.uri === PRE_AUDIT_SKILL_URI)).toMatchObject({
        name: "quillshield-pre-audit",
        description: DESCRIPTION,
        mimeType: "text/markdown",
      });
      const read = await client.readResource({ uri: PRE_AUDIT_SKILL_URI });
      expect(read.contents).toEqual([{ uri: PRE_AUDIT_SKILL_URI, mimeType: "text/markdown", text: SKILL_FILE }]);
    });
  });

  test("skills/list and skills/get return the entry with the file digest and size", async () => {
    const bytes = Buffer.from(SKILL_FILE, "utf8");
    const expected = {
      uri: PRE_AUDIT_SKILL_URI,
      frontmatter: { name: "quillshield-pre-audit", description: DESCRIPTION },
      resources: [{ uri: PRE_AUDIT_SKILL_URI, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length }],
    };
    await withClient(async (client) => {
      const list = await client.request({ method: "skills/list", params: {} }, ListResult);
      expect(list.resultType).toBe("complete");
      expect(list.skills).toEqual([expected]);
      const got = await client.request({ method: "skills/get", params: { uri: PRE_AUDIT_SKILL_URI } }, GetResult);
      expect(got.skill).toEqual(expected);
      // The last segment of the skill path is the skill name.
      expect(PRE_AUDIT_SKILL_URI.split("/").at(-2)).toBe(expected.frontmatter.name);
      await expect(
        client.request({ method: "skills/get", params: { uri: "skill://other/SKILL.md" } }, GetResult),
      ).rejects.toMatchObject({ code: -32602 });
    });
  });
});

describe("the skill's rules", () => {
  const body = SKILL_FILE;

  test("frontmatter is the agreed name and description", () => {
    expect(parseFrontmatter(body)).toEqual({ name: "quillshield-pre-audit", description: DESCRIPTION });
  });

  test("it keeps the money rules: quote first, explicit yes, wallet only, top-up link", () => {
    expect(body).toContain("Call `get_wallet` first");
    expect(body).toContain("`submit_audit` with `pay: false`");
    expect(body).toContain("Spend nothing until the user clearly agrees to this price.");
    expect(body).toContain("`pay_quote` with `confirm: true`");
    expect(body).toContain("Never ask for a card");
    expect(body).toContain("https://shield.quillaudits.com/topup");
    expect(body).toContain("QuillShield needs a wallet top-up before this audit can start");
    expect(body).toContain("Take prices only from the quote; never estimate one.");
  });

  test("it scopes Foundry Solidity and stops on other stacks", () => {
    expect(body).toContain("`foundry.toml`");
    expect(body).toMatch(/Hardhat-only project, or its code is Solana, Move, Cairo or Rust only, stop/);
    expect(body).toContain("Leave out tests, `lib/`, mocks and scripts unless the user asks for them.");
  });

  test("its claims follow the rules for public copy", () => {
    expect(body).toContain("It does not replace a manual audit, and never say that AI replaces auditors.");
    expect(body).toContain('"During private beta, 90% of the findings our auditors reviewed on client Solidity code were valid."');
    expect(body).toContain("five pull request checks");
    expect(body).toContain("$5 for up to 50 added lines of Solidity plus $0.10 for each added line after that");
    expect(body).not.toMatch(/quill\s*ai|wachai|clawlens|\bplume\b/i);
    expect(body).not.toMatch(/[–—]/);
    expect(body).not.toMatch(/evm\s*bench/i);
  });
});

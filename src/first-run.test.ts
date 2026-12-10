/**
 * A first run in a new agent (QS Chief of Staff, 4 Dec 2026): initialize carries the
 * instructions, prompts/list offers quillshield_onboarding, a server without a key says a
 * person makes it, the money guards hold, and a paid start returns the wallet after the spend.
 */
import { describe, expect, mock, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuditOrder, PriceQuote, QuillShieldApi, SubmitCheckoutResult, UserWallet } from "./cli/api.ts";
import { MCP_NOT_CONFIGURED } from "./config.ts";
import { ONBOARDING_BULLETS, ONBOARDING_PROMPT } from "./onboarding.ts";
import { createQuillShieldMcpServer } from "./server.ts";
import { PRE_AUDIT_SKILL_URI, SERVER_INSTRUCTIONS } from "./skills.ts";

const QUOTE = "01KXQ0TE0000000000000000AB";
const JOB = "01KXJ0B0000000000000000000";
/** Copy the claim rules ban (seo/state/claims.md and the 4 Dec brief); "does not replace" is the allowed limit. */
const BANNED = [/98\s*\/\s*117/, /EVMbench/i, /QUILL40/i, /Aderyn/i, /(?<!not )replaces? (an? )?(manual )?audit/i];

type FakeApi = Partial<Record<keyof QuillShieldApi, unknown>>;

function quote(over: Partial<PriceQuote> = {}): PriceQuote {
  return {
    id: QUOTE,
    org_id: "01KXORG",
    project_version_id: "01KXVERS10N000000000000000",
    bloc_total: 1000,
    scope_files: ["src/Vault.sol"],
    tier: "standard",
    tier_label: "Standard",
    base_price_cents: 37900,
    coupon_code: null,
    coupon_discount_cents: 0,
    cashback_cents: 0,
    prepaid_credit_applied_cents: 0,
    refund_credit_applied_cents: 0,
    signup_bonus_applied_cents: 0,
    final_price_cents: 37900,
    currency: "USD",
    pricing_version: "v1",
    status: "open",
    workflow_version_id: null,
    expires_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    ...over,
  };
}

function wallet(over: Partial<UserWallet> = {}): UserWallet {
  return {
    user_id: "01KXUSER",
    bonus_credit_cents: 0,
    prepaid_credit_cents: 0,
    refund_credit_cents: 0,
    signup_bonus_granted_at: null,
    signup_bonus_remaining_cents: 0,
    signup_bonus_expires_at: null,
    ...over,
  };
}

function order(over: Partial<AuditOrder> = {}): AuditOrder {
  return {
    id: "01KX0RDER00000000000000000",
    org_id: "01KXORG",
    quote_id: QUOTE,
    project_version_id: "01KXVERS10N000000000000000",
    final_price_cents: 0,
    payment_method: "stripe",
    payment_status: "paid",
    refunded_cents: 0,
    paid_amount_cents: 0,
    stripe_checkout_url: null,
    stripe_checkout_session_id: null,
    audit_job_id: JOB,
    created_at: new Date().toISOString(),
    ...over,
  };
}

/** $379 quote that $379 of prepaid credit covers exactly: $0 due. */
const covered = quote({ prepaid_credit_applied_cents: 37900, final_price_cents: 0 });

async function withClient<T>(api: FakeApi, fn: (client: Client) => Promise<T>): Promise<T> {
  const server = createQuillShieldMcpServer({ api: api as unknown as QuillShieldApi });
  const client = new Client({ name: "first-run-test", version: "1.0.0" });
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

async function call(api: FakeApi, name: string, args: Record<string, unknown>) {
  return withClient(api, async (client) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? "null";
    return { isError: result.isError === true, body: JSON.parse(text) };
  });
}

function promptText(result: { messages: Array<{ content: { type: string; text?: string } }> }): string {
  return result.messages.map((m) => m.content.text ?? "").join("\n");
}

describe("first run", () => {
  test("initialize returns the instructions: 8 lines at most, with the path, the money, key and scope rules", async () => {
    await withClient({}, async (client) => {
      const text = client.getInstructions() ?? "";
      expect(text).toBe(SERVER_INSTRUCTIONS);
      expect(text.split("\n").length).toBeLessThanOrEqual(8);
      for (const part of [
        "get_wallet, submit_audit with pay: false",
        "apply_coupon",
        "pay_quote with confirm: true",
        "watch_audit, list_findings and get_report",
        "explicit yes",
        "Never ask for, print or repeat the API key",
        "Scope is Solidity in Foundry projects. For other languages, say so and stop.",
        "https://shield.quillaudits.com/topup",
        "does not replace a manual audit",
        PRE_AUDIT_SKILL_URI,
      ]) expect(text).toContain(part);
      for (const banned of BANNED) expect(text).not.toMatch(banned);
      // llms.txt lists workflows and the Workflow Marketplace as coming soon, so the scope rule
      // must not point the agent at them.
      expect(text).not.toContain("list_workflows");
      expect(text.toLowerCase()).not.toContain("workflow");
    });
  });

  test("package.json carries no repository or bugs link until a QuillAudits-named public repo exists", async () => {
    const pkg = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as Record<string, unknown>;
    expect(pkg.repository).toBeUndefined();
    expect(pkg.bugs).toBeUndefined();
    expect(JSON.stringify(pkg)).not.toContain("quillai-network");
  });

  test("prompts/list offers quillshield_onboarding; with a key it lists 4 bullets and ends with get_wallet", async () => {
    await withClient({}, async (client) => {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((p) => p.name)).toEqual([ONBOARDING_PROMPT]);
      const text = promptText(await client.getPrompt({ name: ONBOARDING_PROMPT }));
      expect(ONBOARDING_BULLETS).toHaveLength(4);
      for (const bullet of ONBOARDING_BULLETS) expect(text).toContain(`- ${bullet}`);
      expect(text).toContain("call get_wallet and tell me the balance");
      expect(text).toContain("Never ask me to paste a key into chat");
      for (const banned of BANNED) expect(text).not.toMatch(banned);
    });
  });

  test("without a key, every tool says a person makes it, and the onboarding prompt explains the setup", () => {
    // A fresh process with an empty home folder: no env key and no ~/.quillshield/config.json.
    const home = mkdtempSync(join(tmpdir(), "qs-mcp-first-run-"));
    const script = `
      const { createQuillShieldMcpServer } = await import(${JSON.stringify(join(import.meta.dir, "server.ts"))});
      const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
      const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
      const server = createQuillShieldMcpServer();
      const client = new Client({ name: "no-key", version: "1.0.0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      await client.connect(a);
      const tool = await client.callTool({ name: "get_wallet", arguments: {} });
      const prompt = await client.getPrompt({ name: "quillshield_onboarding" });
      console.log(JSON.stringify({ tool, prompt }));
      await client.close();
      await server.close();
    `;
    const env = { ...process.env, HOME: home, QUILLSHIELD_API_KEY: "", QUILLSHIELD_API_URL: "", QUILLSHIELD_ORG_ID: "" };
    const run = Bun.spawnSync({ cmd: [process.execPath, "-e", script], cwd: join(import.meta.dir, ".."), env });
    expect(run.exitCode).toBe(0);
    const { tool, prompt } = JSON.parse(run.stdout.toString().trim().split("\n").pop()!);
    expect(tool.isError).toBe(true);
    const error = JSON.parse(tool.content[0].text);
    expect(error.message).toBe(MCP_NOT_CONFIGURED);
    expect(error.message).toContain(
      "A person must create a qs_live_ key (organization owner or admin: Settings, API keys at https://shield.quillaudits.com), " +
        "add it to the MCP config env as QUILLSHIELD_API_KEY, and restart.",
    );
    expect(error.message).toContain("Do not ask the user to paste the key into chat.");
    expect(error.message).toContain("npx @quillaudits/cli init");
    const text = promptText(prompt);
    expect(text).toContain("don't call get_wallet");
    expect(text).toContain("organization owner or admin creates a qs_live_ key in Settings, API keys");
    expect(text).toContain("also shows the MCP config");
    expect(text).toContain("Never ask me to paste the key into chat");
  });
});

describe("money guards hold", () => {
  test("a quote the wallet covers exactly, without confirm, stays confirm_required and orders nothing", async () => {
    const createOrder = mock(async () => order());
    const { isError, body } = await call(
      { getQuote: async () => covered, getWallet: async () => wallet({ prepaid_credit_cents: 37900 }), createOrder },
      "pay_quote",
      { quote_id: QUOTE },
    );
    expect(isError).toBe(true);
    expect(body.code).toBe("confirm_required");
    expect(body).not.toHaveProperty("wallet_after");
    expect(createOrder).not.toHaveBeenCalled();
  });

  test("a short wallet stays wallet_topup_required and orders nothing", async () => {
    const createOrder = mock(async () => order());
    const { isError, body } = await call(
      {
        getQuote: async () => quote({ signup_bonus_applied_cents: 5000, final_price_cents: 32900 }),
        getWallet: async () => wallet({ bonus_credit_cents: 5000, signup_bonus_remaining_cents: 5000 }),
        createOrder,
      },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: "wallet_topup_required", code: "wallet_topup_required", shortfall_usd: "329.00", wallet_balance_usd: "50.00" });
    expect(body).not.toHaveProperty("wallet_after");
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe("wallet_after on a paid start", () => {
  test("pay_quote returns the wallet after the spend, the same object get_wallet returns", async () => {
    const after = wallet({ prepaid_credit_cents: 1200, bonus_credit_cents: 0 });
    const { isError, body } = await call(
      { getQuote: async () => covered, getWallet: async () => after, createOrder: async () => order() },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(isError).toBe(false);
    expect(body.audit_job_id).toBe(JOB);
    expect(body.wallet_after).toEqual(after);
  });

  test("submit_audit with pay and confirm returns it too", async () => {
    const after = wallet({ refund_credit_cents: 700 });
    const submitted: SubmitCheckoutResult = {
      quote_id: QUOTE,
      quote: covered,
      project: { id: "01KXPR0JECT", name: "vault" },
      version: { id: covered.project_version_id, sloc: 1000, commit_sha: null },
      scope: { file_count: 1, files: ["src/Vault.sol"], total_files: 1 },
    };
    const { isError, body } = await call(
      {
        submitForCheckout: async () => submitted,
        getQuote: async () => covered,
        getWallet: async () => after,
        createOrder: async () => order(),
      },
      "submit_audit",
      { git_url: "https://github.com/acme/vault", pay: true, confirm: true },
    );
    expect(isError).toBe(false);
    expect(body.audit_job_id).toBe(JOB);
    expect(body.wallet_after).toEqual(after);
  });

  test("a wallet that can't be read after the spend gives null, and the start still reports ok", async () => {
    const { isError, body } = await call(
      { getQuote: async () => covered, getWallet: async () => { throw new Error("down"); }, createOrder: async () => order() },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(isError).toBe(false);
    expect(body.audit_job_id).toBe(JOB);
    expect(body.wallet_after).toBeNull();
  });
});

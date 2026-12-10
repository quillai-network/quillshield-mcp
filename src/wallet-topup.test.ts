/**
 * The wallet shortfall payload (GTM handoff E2, 30 Nov 2026): pay_quote, submit_audit
 * with pay, and start_audit return it when the org wallet cannot cover a quote, never
 * when it can, and a covered quote without confirm stays confirm_required.
 */
import { describe, expect, mock, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createQuillShieldMcpServer } from "./server.ts";
import type { AuditOrder, PriceQuote, QuillShieldApi, SubmitCheckoutResult, UserWallet } from "./cli/api.ts";
import { TOPUP_AGENT_INSTRUCTION, usdString, walletTopupRequired } from "./wallet-pay.ts";

const QUOTE = "01KXQ0TE0000000000000000AB";
const ORDER = "01KX0RDER00000000000000000";
const TOPUP = "https://shield.quillaudits.com/topup";

function quote(over: Partial<PriceQuote> = {}): PriceQuote {
  return {
    id: QUOTE,
    org_id: "01KXORG",
    project_version_id: "01KXVERS10N000000000000000",
    bloc_total: 1000,
    scope_files: ["src/Vault.sol"],
    tier: "standard",
    tier_label: "Standard",
    base_price_cents: 4900,
    coupon_code: null,
    coupon_discount_cents: 0,
    cashback_cents: 0,
    prepaid_credit_applied_cents: 0,
    refund_credit_applied_cents: 0,
    signup_bonus_applied_cents: 0,
    final_price_cents: 4900,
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
    id: ORDER,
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
    audit_job_id: null,
    created_at: new Date().toISOString(),
    ...over,
  };
}

/** $49 quote, empty wallet. */
const fortyNine = quote();
/** $379 quote with the $50 new-account credit applied: $329 due. */
const threeSeventyNine = quote({ base_price_cents: 37900, signup_bonus_applied_cents: 5000, final_price_cents: 32900 });
/** $379 quote fully covered by prepaid credits. */
const covered = quote({ base_price_cents: 37900, prepaid_credit_applied_cents: 37900, final_price_cents: 0 });

async function call(api: Partial<Record<keyof QuillShieldApi, unknown>>, name: string, args: Record<string, unknown>) {
  const server = createQuillShieldMcpServer({ api: api as unknown as QuillShieldApi });
  const client = new Client({ name: "wallet-topup-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? "null";
    return { isError: result.isError === true, body: JSON.parse(text) };
  } finally {
    await client.close();
    await server.close();
  }
}

function handoff(q: PriceQuote): SubmitCheckoutResult {
  return {
    quote_id: q.id,
    quote: q,
    project: { id: "01KXPR0JECT", name: "vault" },
    version: { id: q.project_version_id, sloc: 1000, commit_sha: null },
    scope: { file_count: 1, files: ["src/Vault.sol"], total_files: 1 },
  };
}

describe("wallet_topup_required payload", () => {
  test("empty wallet and a $49 quote", () => {
    expect(walletTopupRequired(fortyNine, 0)).toEqual({
      error: "wallet_topup_required",
      code: "wallet_topup_required",
      message: `The org wallet is $49.00 short of this $49.00 quote. Open ${TOPUP} to add funds, then retry the audit.`,
      cta_label: "Top up credits",
      topup_url: TOPUP,
      quote_usd: "49.00",
      wallet_balance_usd: "0.00",
      shortfall_usd: "49.00",
      quote_id: QUOTE,
      agent_instruction: TOPUP_AGENT_INSTRUCTION,
      final_price_cents: 4900,
    });
    expect(TOPUP_AGENT_INSTRUCTION).toBe(
      `Show the user the Top up credits link (${TOPUP}). Tell them QuillShield needs a wallet top-up before this audit can start. ` +
        "Do not take a card in chat and do not invent a payment flow. After they top up, call get_wallet, and if the balance covers the quote, call pay_quote with confirm true.",
    );
  });

  test("$50 wallet and a $379 quote", () => {
    expect(walletTopupRequired(threeSeventyNine, 5000)).toMatchObject({
      message: `The org wallet is $329.00 short of this $379.00 quote. Open ${TOPUP} to add funds, then retry the audit.`,
      quote_usd: "379.00",
      wallet_balance_usd: "50.00",
      shortfall_usd: "329.00",
    });
  });

  test("dollar strings", () => {
    expect(usdString(0)).toBe("0.00");
    expect(usdString(37900)).toBe("379.00");
    expect(usdString(32950)).toBe("329.50");
    expect(usdString(-5)).toBe("0.00");
  });
});

describe("pay_quote", () => {
  test("empty wallet, $49 quote: top-up payload, nothing ordered", async () => {
    const createOrder = mock(async () => order());
    const { isError, body } = await call(
      { getQuote: async () => fortyNine, getWallet: async () => wallet(), createOrder },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: "wallet_topup_required", quote_usd: "49.00", wallet_balance_usd: "0.00", shortfall_usd: "49.00", quote_id: QUOTE, topup_url: TOPUP, cta_label: "Top up credits" });
    expect(createOrder).not.toHaveBeenCalled();
  });

  test("$50 wallet, $379 quote: $329 short", async () => {
    const { isError, body } = await call(
      { getQuote: async () => threeSeventyNine, getWallet: async () => wallet({ bonus_credit_cents: 5000, signup_bonus_remaining_cents: 5000 }), createOrder: mock(async () => order()) },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: "wallet_topup_required", quote_usd: "379.00", wallet_balance_usd: "50.00", shortfall_usd: "329.00" });
  });

  test("a wallet that covers the quote exactly starts the audit, no top-up error", async () => {
    const createOrder = mock(async () => order({ audit_job_id: "01KXJ0B0000000000000000000" }));
    const { isError, body } = await call(
      { getQuote: async () => covered, getWallet: async () => wallet({ prepaid_credit_cents: 37900 }), createOrder },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(isError).toBe(false);
    expect(body.audit_job_id).toBe("01KXJ0B0000000000000000000");
    expect(body).not.toHaveProperty("error");
    expect(createOrder).toHaveBeenCalledTimes(1);
  });

  test("a covered quote without confirm stays confirm_required", async () => {
    const createOrder = mock(async () => order());
    const { isError, body } = await call(
      { getQuote: async () => covered, getWallet: async () => wallet({ prepaid_credit_cents: 37900 }), createOrder },
      "pay_quote",
      { quote_id: QUOTE },
    );
    expect(isError).toBe(true);
    expect(body.code).toBe("confirm_required");
    expect(body).not.toHaveProperty("error");
    expect(createOrder).not.toHaveBeenCalled();
  });

  test("a wallet that cannot be read falls back to the credits the quote counts", async () => {
    const { body } = await call(
      { getQuote: async () => threeSeventyNine, getWallet: async () => { throw new Error("down"); } },
      "pay_quote",
      { quote_id: QUOTE, confirm: true },
    );
    expect(body).toMatchObject({ error: "wallet_topup_required", wallet_balance_usd: "50.00", shortfall_usd: "329.00" });
  });
});

describe("submit_audit with pay", () => {
  test("returns the top-up payload when paying would spend more than the wallet holds", async () => {
    const createOrder = mock(async () => order());
    const { isError, body } = await call(
      {
        submitForCheckout: async () => handoff(threeSeventyNine),
        getQuote: async () => threeSeventyNine,
        getWallet: async () => wallet({ bonus_credit_cents: 5000 }),
        createOrder,
      },
      "submit_audit",
      { git_url: "https://github.com/org/vault", pay: true, confirm: true },
    );
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: "wallet_topup_required", shortfall_usd: "329.00", quote_usd: "379.00" });
    expect(createOrder).not.toHaveBeenCalled();
  });

  test("without pay it only quotes, never a top-up error", async () => {
    const { isError, body } = await call(
      { submitForCheckout: async () => handoff(threeSeventyNine) },
      "submit_audit",
      { git_url: "https://github.com/org/vault" },
    );
    expect(isError).toBe(false);
    expect(body.quote_id).toBe(QUOTE);
    expect(body).not.toHaveProperty("error");
  });
});

describe("start_audit", () => {
  test("an unpaid order the wallet cannot cover returns the top-up payload", async () => {
    const startAudit = mock(async () => ({ audit_job_id: "x" }));
    const { isError, body } = await call(
      {
        getOrder: async () => order({ payment_status: "pending", final_price_cents: 32900 }),
        getQuote: async () => threeSeventyNine,
        getWallet: async () => wallet({ bonus_credit_cents: 5000 }),
        startAudit,
      },
      "start_audit",
      { order_id: ORDER },
    );
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: "wallet_topup_required", quote_usd: "379.00", wallet_balance_usd: "50.00", shortfall_usd: "329.00", quote_id: QUOTE });
    expect(startAudit).not.toHaveBeenCalled();
  });

  test("an unpaid order with nothing due keeps order_not_paid", async () => {
    const { isError, body } = await call(
      { getOrder: async () => order({ payment_status: "pending", final_price_cents: 0 }) },
      "start_audit",
      { order_id: ORDER },
    );
    expect(isError).toBe(true);
    expect(body.code).toBe("order_not_paid");
  });

  test("a paid order starts as before", async () => {
    const { isError, body } = await call(
      { getOrder: async () => order(), startAudit: async () => ({ audit_job_id: "01KXJ0B0000000000000000000" }) },
      "start_audit",
      { order_id: ORDER },
    );
    expect(isError).toBe(false);
    expect(body.audit_job_id).toBe("01KXJ0B0000000000000000000");
  });
});

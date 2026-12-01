import { describe, expect, it, mock } from "bun:test";
import {
  payQuoteWithWalletOnly,
  walletTopupRequired,
  confirmRequired,
} from "./wallet-pay.ts";
import type { AuditOrder, PriceQuote, QuillShieldApi } from "./cli/api.ts";
import { ApiClientError, formatUsd } from "./cli/api.ts";
import { TOPUP_URL } from "./config.ts";

function quote(partial: Partial<PriceQuote> & Pick<PriceQuote, "id" | "final_price_cents">): PriceQuote {
  return {
    org_id: "01ORG",
    project_version_id: "01VER",
    bloc_total: 100,
    tier: "standard",
    tier_label: "Standard",
    base_price_cents: partial.final_price_cents || 4900,
    coupon_code: null,
    coupon_discount_cents: 0,
    cashback_cents: 0,
    prepaid_credit_applied_cents: 0,
    refund_credit_applied_cents: 0,
    signup_bonus_applied_cents: 0,
    currency: "USD",
    pricing_version: "v1",
    status: "open",
    expires_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    ...partial,
  };
}

function order(partial: Partial<AuditOrder> & Pick<AuditOrder, "id" | "payment_status">): AuditOrder {
  return {
    org_id: "01ORG",
    quote_id: "01QUOTE",
    project_version_id: "01VER",
    final_price_cents: 0,
    payment_method: "stripe",
    refunded_cents: 0,
    paid_amount_cents: 0,
    stripe_checkout_url: null,
    stripe_checkout_session_id: null,
    audit_job_id: null,
    created_at: new Date().toISOString(),
    ...partial,
  };
}

describe("walletTopupRequired", () => {
  it("includes topup URL and due amount", () => {
    const q = quote({ id: "01Q", final_price_cents: 59900 });
    const err = walletTopupRequired(q);
    expect(err.code).toBe("wallet_topup_required");
    expect(err.topup_url).toBe(TOPUP_URL);
    expect(err.final_price_cents).toBe(59900);
    expect(err.message).toContain(formatUsd(59900));
    expect(err.message).toContain(TOPUP_URL);
  });
});

describe("payQuoteWithWalletOnly", () => {
  it("refreshes a draft after topping up and enforces wallet-only acceptance on the server", async () => {
    const createOrder = mock(async () => order({ id: "01O", payment_status: "paid", audit_job_id: "01J" }));
    const api = {
      getQuote: async () => quote({ id: "01Q", status: "draft", final_price_cents: 5000 }),
      refreshQuoteWallet: async () => quote({ id: "01Q", status: "draft", final_price_cents: 0 }),
      createOrder,
    } as unknown as QuillShieldApi;
    expect((await payQuoteWithWalletOnly(api, "01Q", { confirm: true, log: silentLog })).ok).toBe(true);
    expect(createOrder).toHaveBeenCalledWith("01Q", "stripe", true);
  });

  it("reports a wallet race without creating a payable Stripe order", async () => {
    const api = {
      getQuote: async () => quote({ id: "01Q", final_price_cents: 0 }),
      createOrder: async () => { throw new ApiClientError(402, "payment_required", "Wallet changed", { final_price_cents: 500 }); },
    } as unknown as QuillShieldApi;
    const result = await payQuoteWithWalletOnly(api, "01Q", { confirm: true, log: silentLog });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.final_price_cents).toBe(500);
  });
  const silentLog = {
    info: () => {},
    success: () => {},
    warn: () => {},
  };

  it("returns wallet_topup_required when due > 0 and does not createOrder", async () => {
    const createOrder = mock(() => {
      throw new Error("createOrder must not be called");
    });
    const api = {
      getQuote: async () => quote({ id: "01Q", final_price_cents: 9900 }),
      applyCoupon: async () => quote({ id: "01Q", final_price_cents: 9900 }),
      createOrder,
      getOrder: async () => order({ id: "01O", payment_status: "awaiting_payment" }),
      startAudit: async () => ({ audit_job_id: "01J" }),
    } as unknown as QuillShieldApi;

    const result = await payQuoteWithWalletOnly(api, "01Q", { confirm: true, log: silentLog });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("wallet_topup_required");
      expect(result.error).toMatchObject({ final_price_cents: 9900, topup_url: TOPUP_URL });
    }
    expect(createOrder).not.toHaveBeenCalled();
  });

  it("requires confirm:true before creating a $0 order", async () => {
    const createOrder = mock(() => {
      throw new Error("createOrder must not be called");
    });
    const api = {
      getQuote: async () => quote({ id: "01Q", final_price_cents: 0, prepaid_credit_applied_cents: 4900 }),
      createOrder,
      startAudit: async () => ({ audit_job_id: "01J" }),
    } as unknown as QuillShieldApi;

    const result = await payQuoteWithWalletOnly(api, "01Q", { confirm: false, log: silentLog });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("confirm_required");
    }
    expect(createOrder).not.toHaveBeenCalled();
  });

  it("creates order and starts audit when due is $0 and confirm is true", async () => {
    const createOrder = mock(async () =>
      order({ id: "01O", payment_status: "paid", audit_job_id: "01JOB", final_price_cents: 0 }),
    );
    const startAudit = mock(async () => ({ audit_job_id: "01JOB" }));
    const api = {
      getQuote: async () => quote({ id: "01Q", final_price_cents: 0 }),
      createOrder,
      startAudit,
      getOrder: async () => order({ id: "01O", payment_status: "paid", audit_job_id: "01JOB" }),
    } as unknown as QuillShieldApi;

    const result = await payQuoteWithWalletOnly(api, "01Q", { confirm: true, log: silentLog });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.audit_job_id).toBe("01JOB");
      expect(result.order?.id).toBe("01O");
    }
    expect(createOrder).toHaveBeenCalled();
  });

  it("applies coupon before checking due amount", async () => {
    const applyCoupon = mock(async () =>
      quote({ id: "01Q", final_price_cents: 0, coupon_code: "SAVE", coupon_discount_cents: 5000 }),
    );
    const createOrder = mock(async () =>
      order({ id: "01O", payment_status: "paid", audit_job_id: "01J", final_price_cents: 0 }),
    );
    const api = {
      getQuote: async () => quote({ id: "01Q", final_price_cents: 5000 }),
      applyCoupon,
      createOrder,
      startAudit: async () => ({ audit_job_id: "01J" }),
    } as unknown as QuillShieldApi;

    const result = await payQuoteWithWalletOnly(api, "01Q", {
      coupon: "SAVE",
      confirm: true,
      log: silentLog,
    });
    expect(result.ok).toBe(true);
    expect(applyCoupon).toHaveBeenCalledWith("01Q", "SAVE");
    expect(createOrder).toHaveBeenCalled();
  });

  it("calls startAudit when paid order has no job id yet", async () => {
    const startAudit = mock(async () => ({ audit_job_id: "01NEW" }));
    const api = {
      getQuote: async () => quote({ id: "01Q", final_price_cents: 0 }),
      createOrder: async () =>
        order({ id: "01O", payment_status: "paid", audit_job_id: null, final_price_cents: 0 }),
      startAudit,
    } as unknown as QuillShieldApi;

    const result = await payQuoteWithWalletOnly(api, "01Q", { confirm: true, log: silentLog });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.audit_job_id).toBe("01NEW");
    expect(startAudit).toHaveBeenCalledWith("01O");
  });
});

describe("confirmRequired", () => {
  it("asks for confirm:true", () => {
    const err = confirmRequired(quote({ id: "01Q", final_price_cents: 0 }));
    expect(err.code).toBe("confirm_required");
    expect(err.message).toContain("confirm: true");
  });
});

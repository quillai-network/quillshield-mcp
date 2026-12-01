/**
 * Wallet-only payment helpers for MCP.
 * Same frontend checkout path (quote → coupon → wallet → order), but never Stripe.
 */

import {
  QuillShieldApi,
  ApiClientError,
  formatUsd,
  type AuditOrder,
  type PriceQuote,
} from "./cli/api.ts";
import { TOPUP_URL } from "./config.ts";

export type WalletTopupRequired = {
  code: "wallet_topup_required";
  message: string;
  final_price_cents: number;
  quote_id: string;
  topup_url: string;
  quote: PriceQuote;
};

export type ConfirmRequired = {
  code: "confirm_required";
  message: string;
  final_price_cents: number;
  quote_id: string;
  quote: PriceQuote;
};

export type PayWalletOk = {
  ok: true;
  quote: PriceQuote;
  order: AuditOrder | null;
  audit_job_id: string;
};

export type PayWalletErr = {
  ok: false;
  error: WalletTopupRequired | ConfirmRequired;
};

export type PayWalletResult = PayWalletOk | PayWalletErr;

export function walletTopupRequired(quote: PriceQuote): WalletTopupRequired {
  return {
    code: "wallet_topup_required",
    message:
      `This full audit still costs ${formatUsd(quote.final_price_cents)} after coupons and wallet credits. ` +
      `Top up prepaid balance in the dashboard (${TOPUP_URL}), then retry.`,
    final_price_cents: quote.final_price_cents,
    quote_id: quote.id,
    topup_url: TOPUP_URL,
    quote,
  };
}

export function confirmRequired(quote: PriceQuote): ConfirmRequired {
  return {
    code: "confirm_required",
    message:
      "Set confirm: true to spend wallet credits and start this audit. " +
      `Due after wallet: ${formatUsd(quote.final_price_cents)}.`,
    final_price_cents: quote.final_price_cents,
    quote_id: quote.id,
    quote,
  };
}

export type PayWalletOpts = {
  /** Required to create an order / spend wallet when due is $0. */
  confirm?: boolean;
  /** Apply coupon before checking due amount (same as frontend). */
  coupon?: string;
  /** stderr logger — never write to stdout (stdio MCP). */
  log?: {
    info: (msg: string) => void;
    success: (msg: string) => void;
    warn: (msg: string) => void;
  };
};

function stderrLog() {
  return {
    info: (msg: string) => console.error(`● ${msg}`),
    success: (msg: string) => console.error(`✓ ${msg}`),
    warn: (msg: string) => console.error(`⚠ ${msg}`),
  };
}

/**
 * Apply optional coupon, then start the audit only if wallet covers the quote ($0 due).
 * Does not open Stripe Checkout or create top-up orders.
 */
export async function payQuoteWithWalletOnly(
  api: QuillShieldApi,
  quoteId: string,
  opts: PayWalletOpts = {},
): Promise<PayWalletResult> {
  const log = opts.log ?? stderrLog();

  let quote = await api.getQuote(quoteId);
  if (quote.reused_audit_job_id) {
    log.success(`Existing report reused at no charge: ${quote.reused_audit_job_id}`);
    return { ok: true, quote, order: null, audit_job_id: quote.reused_audit_job_id };
  }
  if (quote.status === "draft") quote = await api.refreshQuoteWallet(quoteId);
  if (opts.coupon && quote.status !== "accepted") {
    log.info(`Applying coupon ${opts.coupon}...`);
    quote = await api.applyCoupon(quoteId, opts.coupon);
  }

  if (quote.final_price_cents > 0) {
    return { ok: false, error: walletTopupRequired(quote) };
  }

  if (!opts.confirm) {
    return { ok: false, error: confirmRequired(quote) };
  }

  log.info("Creating order (wallet-covered)...");
  // payment_method is required by the API; wallet-covered orders auto-pay regardless.
  let order: AuditOrder;
  try {
    order = await api.createOrder(quoteId, "stripe", true);
  } catch (err) {
    if (!(err instanceof ApiClientError) || err.status !== 402) throw err;
    const details = err.details as { final_price_cents?: number } | undefined;
    return { ok: false, error: walletTopupRequired({ ...quote, final_price_cents: details?.final_price_cents ?? quote.final_price_cents }) };
  }
  log.success(`Order ${order.id} — ${order.payment_status}`);

  if (order.payment_status !== "paid") {
    // Should not happen when final_price_cents was 0; treat as top-up required.
    order = await api.getOrder(order.id);
    if (order.payment_status !== "paid") {
      return {
        ok: false,
        error: walletTopupRequired({
          ...quote,
          final_price_cents: order.final_price_cents || quote.final_price_cents,
        }),
      };
    }
  }

  let jobId = order.audit_job_id;
  if (!jobId) {
    log.info("Starting audit...");
    const started = await api.startAudit(order.id);
    jobId = started.audit_job_id;
  }

  log.success(`Audit job ${jobId}`);
  return { ok: true, quote, order, audit_job_id: jobId };
}

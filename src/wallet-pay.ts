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
  type UserWallet,
} from "./cli/api.ts";
import { TOPUP_URL } from "./config.ts";

export const TOPUP_CTA_LABEL = "Top up credits";

/** What the agent tells the user when the wallet is short. Never a card or a payment flow in chat. */
export const TOPUP_AGENT_INSTRUCTION =
  `Show the user the Top up credits link (${TOPUP_URL}). ` +
  "Tell them QuillShield needs a wallet top-up before this audit can start. " +
  "Do not take a card in chat and do not invent a payment flow. " +
  "After they top up, call get_wallet, and if the balance covers the quote, call pay_quote with confirm true.";

/**
 * The org wallet cannot cover a quote. `error` and the USD strings are the agreed
 * payload (GTM handoff E2, 30 Nov 2026); `code` and `final_price_cents` stay for
 * clients that already read them.
 */
export type WalletTopupRequired = {
  error: "wallet_topup_required";
  code: "wallet_topup_required";
  message: string;
  cta_label: typeof TOPUP_CTA_LABEL;
  topup_url: string;
  /** Price of the quote after coupons, before wallet credits, e.g. "379.00". */
  quote_usd: string;
  /** Prepaid, refund and bonus credits in the org wallet, e.g. "50.00". */
  wallet_balance_usd: string;
  /** Still due after wallet credits, e.g. "329.00". */
  shortfall_usd: string;
  quote_id: string;
  agent_instruction: string;
  /** shortfall_usd in cents. */
  final_price_cents: number;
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
  /**
   * The org wallet after the spend, the same object get_wallet returns (prepaid, refund and
   * bonus credits in cents), so the agent needs no extra call. null if it could not be read.
   */
  wallet_after: UserWallet | null;
};

export type PayWalletErr = {
  ok: false;
  error: WalletTopupRequired | ConfirmRequired;
};

export type PayWalletResult = PayWalletOk | PayWalletErr;

/** Cents as a plain USD string with two decimals: 37900 -> "379.00". */
export function usdString(cents: number): string {
  return (Math.max(0, Math.round(cents)) / 100).toFixed(2);
}

/** Wallet credits a quote already counts (prepaid, refund, signup bonus). */
function walletAppliedCents(quote: PriceQuote): number {
  return quote.prepaid_credit_applied_cents + quote.refund_credit_applied_cents + quote.signup_bonus_applied_cents;
}

/** Spendable org wallet: prepaid, refund and bonus credits (the signup credit is part of bonus). */
export function walletBalanceCents(wallet: Pick<UserWallet, "prepaid_credit_cents" | "refund_credit_cents" | "bonus_credit_cents">): number {
  return wallet.prepaid_credit_cents + wallet.refund_credit_cents + wallet.bonus_credit_cents;
}

/**
 * Payload for a quote the wallet cannot cover. `walletCents` is the org wallet
 * balance (from get_wallet); without it, the credits the quote already counts are
 * used. `dueCents` overrides the quote's due amount when the server reported a
 * newer one (a wallet that changed between quote and order).
 */
export function walletTopupRequired(
  quote: PriceQuote,
  walletCents?: number,
  dueCents: number = quote.final_price_cents,
): WalletTopupRequired {
  const shortfall = usdString(dueCents);
  const price = usdString(Math.max(quote.final_price_cents + walletAppliedCents(quote), dueCents));
  return {
    error: "wallet_topup_required",
    code: "wallet_topup_required",
    message: `The org wallet is $${shortfall} short of this $${price} quote. Open ${TOPUP_URL} to add funds, then retry the audit.`,
    cta_label: TOPUP_CTA_LABEL,
    topup_url: TOPUP_URL,
    quote_usd: price,
    wallet_balance_usd: usdString(walletCents ?? walletAppliedCents(quote)),
    shortfall_usd: shortfall,
    quote_id: quote.id,
    agent_instruction: TOPUP_AGENT_INSTRUCTION,
    final_price_cents: Math.max(0, Math.round(dueCents)),
  };
}

/** The org wallet, or null if it can't be read: a payment that went through never fails on this. */
async function readWallet(api: QuillShieldApi): Promise<UserWallet | null> {
  try {
    return await api.getWallet();
  } catch {
    return null;
  }
}

/** walletTopupRequired with the balance read from the org wallet (best effort: never fails the tool). */
export async function topupRequired(
  api: QuillShieldApi,
  quote: PriceQuote,
  dueCents: number = quote.final_price_cents,
): Promise<WalletTopupRequired> {
  let walletCents: number | undefined;
  try {
    walletCents = walletBalanceCents(await api.getWallet());
  } catch {
    walletCents = undefined;
  }
  return walletTopupRequired(quote, walletCents, dueCents);
}

/** For an unpaid order: the numbers of its quote when the API returns it, else the order's own due amount. */
export async function topupRequiredForOrder(api: QuillShieldApi, order: AuditOrder): Promise<WalletTopupRequired> {
  let quote: PriceQuote;
  try {
    quote = await api.getQuote(order.quote_id);
  } catch {
    quote = {
      id: order.quote_id,
      final_price_cents: order.final_price_cents,
      prepaid_credit_applied_cents: 0,
      refund_credit_applied_cents: 0,
      signup_bonus_applied_cents: 0,
    } as PriceQuote;
  }
  return topupRequired(api, quote, order.final_price_cents);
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
    return { ok: true, quote, order: null, audit_job_id: quote.reused_audit_job_id, wallet_after: await readWallet(api) };
  }
  if (quote.status === "draft") quote = await api.refreshQuoteWallet(quoteId);
  if (opts.coupon && quote.status !== "accepted") {
    log.info(`Applying coupon ${opts.coupon}...`);
    quote = await api.applyCoupon(quoteId, opts.coupon);
  }

  if (quote.final_price_cents > 0) {
    return { ok: false, error: await topupRequired(api, quote) };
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
    return { ok: false, error: await topupRequired(api, quote, details?.final_price_cents ?? quote.final_price_cents) };
  }
  log.success(`Order ${order.id} — ${order.payment_status}`);

  if (order.payment_status !== "paid") {
    // Should not happen when final_price_cents was 0; treat as top-up required.
    order = await api.getOrder(order.id);
    if (order.payment_status !== "paid") {
      return {
        ok: false,
        error: await topupRequired(api, quote, order.final_price_cents || quote.final_price_cents),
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
  return { ok: true, quote, order, audit_job_id: jobId, wallet_after: await readWallet(api) };
}

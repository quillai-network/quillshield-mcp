/**
 * Thin API client for the QuillShield control plane.
 * Uses the API key for auth, same as any external integration.
 */

import type { CliConfig } from "./config.ts";

/** Envelope returned by the API on non-2xx responses. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/** Typed error thrown by QuillShieldApi.request. */
export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface RuntimeConfig {
  stripe_mock: boolean;
  crypto_enabled: boolean;
  [key: string]: unknown;
}

export interface PriceQuote {
  reused_audit_job_id?: string | null;
  id: string;
  org_id: string;
  project_version_id: string;
  bloc_total: number;
  scope_files?: string[] | null;
  tier: string;
  tier_label: string;
  base_price_cents: number;
  coupon_code: string | null;
  coupon_discount_cents: number;
  cashback_cents: number;
  prepaid_credit_applied_cents: number;
  refund_credit_applied_cents: number;
  signup_bonus_applied_cents: number;
  final_price_cents: number;
  currency: string;
  pricing_version: string;
  status: string;
  expires_at: string;
  created_at: string;
}

export interface AuditOrder {
  id: string;
  org_id: string;
  quote_id: string;
  project_version_id: string | null;
  final_price_cents: number;
  payment_method: string | null;
  payment_status: string;
  refunded_cents: number;
  paid_amount_cents: number | null;
  stripe_checkout_url: string | null;
  stripe_checkout_session_id: string | null;
  audit_job_id: string | null;
  created_at: string;
}

export interface UserWallet {
  user_id: string;
  bonus_credit_cents: number;
  prepaid_credit_cents: number;
  refund_credit_cents: number;
  signup_bonus_granted_at: string | null;
  signup_bonus_remaining_cents: number;
  signup_bonus_expires_at: string | null;
}

export interface WalletTopupOrder {
  id: string;
  org_id: string;
  user_id: string;
  amount_cents: number;
  currency: string;
  payment_method?: string;
  payment_status: string;
  stripe_checkout_url: string | null;
  created_at: string;
}

export interface PaymentHistoryEntry {
  id: string;
  kind: "audit" | "topup";
  project_name: string;
  audit_job_id: string | null;
  final_price_cents: number;
  currency: string;
  payment_method: string | null;
  payment_status: string;
  created_at: string;
}

export interface SubmitScope {
  file_count: number;
  files: string[];
  total_files: number;
}

export interface SubmitProject {
  id: string;
  name: string;
  source_type?: string;
  repo_url?: string | null;
}

export interface SubmitVersion {
  id: string;
  project_id?: string;
  sloc: number | null;
  dependency_count?: number | null;
  commit_sha: string | null;
  created_at?: string;
}

/** Payload in 402 payment_required details from POST /v1/audit/submit. */
export interface PaymentRequiredDetails {
  quote_id: string;
  project_id: string;
  project_version_id: string;
  next?: string;
  project: SubmitProject;
  version: SubmitVersion;
  quote: PriceQuote;
  scope: SubmitScope;
}

/** Result of a successful submit → checkout handoff (always via 402 today). */
export interface SubmitCheckoutResult {
  project: SubmitProject;
  version: SubmitVersion;
  quote: PriceQuote;
  scope: SubmitScope;
  quote_id: string;
}

export function isPaymentRequiredDetails(d: unknown): d is PaymentRequiredDetails {
  if (!d || typeof d !== "object") return false;
  const o = d as Record<string, unknown>;
  return (
    typeof o.quote_id === "string" &&
    typeof o.project_id === "string" &&
    typeof o.project_version_id === "string" &&
    o.quote != null &&
    typeof o.quote === "object" &&
    o.project != null &&
    typeof o.project === "object" &&
    o.version != null &&
    typeof o.version === "object"
  );
}

/** One path segment; ids chosen by an LLM-driven MCP host must not reach another route. */
function seg(value: string | number): string {
  return encodeURIComponent(String(value));
}

export class QuillShieldApi {
  constructor(
    private cfg: CliConfig,
    private client: "cli" | "mcp" = "cli",
  ) {}

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = {
      Authorization: `Bearer ${this.cfg.api_key}`,
      "X-QuillShield-Client": this.client,
      ...extra,
    };
    if (this.cfg.org_id) h["X-Org-Id"] = this.cfg.org_id;
    return h;
  }

  async request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    const base = this.cfg.api_url.replace(/\/+$/, "");
    const url = `${base}${path}`;
    // The resolved pathname must be exactly the path asked for; a `..` or `#`
    // inside an id would otherwise reach a different route.
    const resolved = new URL(url);
    const expected = new URL(base).pathname.replace(/\/+$/, "") + path.split("?")[0];
    if (resolved.pathname !== expected) throw new Error("Invalid API path");
    const isJson = opts.body !== undefined && !(opts.body instanceof FormData);
    const res = await fetch(url, {
      method,
      headers: this.headers({
        ...(isJson ? { "Content-Type": "application/json" } : {}),
        ...opts.headers,
      }),
      body: opts.body instanceof FormData
        ? opts.body
        : isJson
          ? JSON.stringify(opts.body)
          : undefined,
    });

    if (res.status === 204) return null as T;

    const text = await res.text();
    if (!res.ok) {
      let parsed: ApiErrorBody | null = null;
      try {
        parsed = JSON.parse(text) as ApiErrorBody;
      } catch {
        throw new ApiClientError(res.status, "http_error", `API error ${res.status}: ${text.slice(0, 200)}`);
      }
      throw new ApiClientError(
        res.status,
        parsed.error?.code ?? "http_error",
        parsed.error?.message ?? `API error ${res.status}`,
        parsed.error?.details as Record<string, unknown> | undefined,
      );
    }

    if (!text) return null as T;
    return JSON.parse(text) as T;
  }

  // ── Config ──────────────────────────────────────────────────────────

  async getConfig(): Promise<RuntimeConfig> {
    return this.request<RuntimeConfig>("GET", "/v1/config");
  }

  // ── Projects ────────────────────────────────────────────────────────

  async listProjects(): Promise<any[]> {
    return this.request<any[]>("GET", "/v1/projects");
  }

  async getProject(id: string): Promise<any> {
    return this.request<any>("GET", `/v1/projects/${seg(id)}`);
  }

  async listVersions(projectId: string): Promise<any[]> {
    return this.request<any[]>("GET", `/v1/projects/${seg(projectId)}/versions`);
  }

  // ── Workflows (read-only; choose them in the dashboard) ─────────────

  async listWorkflows(): Promise<any[]> {
    return (await this.request<{ items: any[] }>("GET", "/v1/workflows")).items;
  }

  // ── One-shot submit (returns checkout handoff via 402) ──────────────

  /**
   * POST /v1/audit/submit — creates project/version/scope + draft quote.
   * Backend returns 402 payment_required with quote details (does not start a job).
   */
  async submitForCheckout(args: {
    kind: "git" | "zip";
    repo_url?: string;
    git_ref?: string;
    project_name?: string;
    scope_files?: string[];
    file?: Buffer;
    filename?: string;
  }): Promise<SubmitCheckoutResult> {
    try {
      if (args.kind === "git") {
        await this.request("POST", "/v1/audit/submit", {
          body: {
            repo_url: args.repo_url,
            git_ref: args.git_ref,
            project_name: args.project_name,
            scope_files: args.scope_files,
          },
        });
      } else {
        const form = new FormData();
        const blob = new Blob([new Uint8Array(args.file!)], { type: "application/zip" });
        form.append("file", blob, args.filename!);
        if (args.project_name) form.append("project_name", args.project_name);
        if (args.scope_files?.length) {
          form.append("scope_files", args.scope_files.join("\n"));
        }
        await this.request("POST", "/v1/audit/submit", { body: form });
      }
      throw new Error("Unexpected success from /audit/submit — expected payment_required");
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "payment_required" && isPaymentRequiredDetails(err.details)) {
        const d = err.details;
        return {
          quote_id: d.quote_id,
          project: d.project,
          version: d.version,
          quote: d.quote,
          scope: d.scope ?? { file_count: 0, files: [], total_files: 0 },
        };
      }
      throw err;
    }
  }

  // ── Quotes / orders / payment ───────────────────────────────────────

  async createQuote(projectVersionId: string): Promise<PriceQuote> {
    return this.request<PriceQuote>("POST", "/v1/quotes", {
      body: { project_version_id: projectVersionId },
    });
  }

  async getQuote(quoteId: string): Promise<PriceQuote> {
    return this.request<PriceQuote>("GET", `/v1/quotes/${seg(quoteId)}`);
  }

  async refreshQuoteWallet(quoteId: string): Promise<PriceQuote> {
    return this.request<PriceQuote>("POST", `/v1/quotes/${seg(quoteId)}/refresh-wallet`, { body: {} });
  }

  async applyCoupon(quoteId: string, couponCode: string): Promise<PriceQuote> {
    return this.request<PriceQuote>("POST", `/v1/quotes/${seg(quoteId)}/apply-coupon`, {
      body: { coupon_code: couponCode },
    });
  }

  async removeCoupon(quoteId: string): Promise<PriceQuote> {
    return this.request<PriceQuote>("POST", `/v1/quotes/${seg(quoteId)}/remove-coupon`, {
      body: {},
    });
  }

  async createOrder(quoteId: string, paymentMethod: "stripe" | "crypto", walletOnly = false): Promise<AuditOrder> {
    return this.request<AuditOrder>("POST", `/v1/quotes/${seg(quoteId)}/orders`, {
      body: { payment_method: paymentMethod, ...(walletOnly ? { wallet_only: true } : {}) },
    });
  }

  async getOrder(orderId: string): Promise<AuditOrder> {
    return this.request<AuditOrder>("GET", `/v1/orders/${seg(orderId)}`);
  }

  async listOrders(): Promise<PaymentHistoryEntry[]> {
    return this.request<PaymentHistoryEntry[]>("GET", "/v1/orders");
  }

  async confirmStripePayment(orderId: string): Promise<AuditOrder> {
    return this.request<AuditOrder>("POST", `/v1/orders/${seg(orderId)}/confirm-stripe-payment`, {
      body: {},
    });
  }

  async refreshCheckoutSession(orderId: string): Promise<AuditOrder> {
    return this.request<AuditOrder>("POST", `/v1/orders/${seg(orderId)}/refresh-checkout-session`, {
      body: {},
    });
  }

  async startAudit(orderId: string): Promise<{ audit_job_id: string }> {
    return this.request<{ audit_job_id: string }>("POST", `/v1/orders/${seg(orderId)}/start-audit`, {
      body: {},
    });
  }

  // ── Wallet ──────────────────────────────────────────────────────────

  async getWallet(): Promise<UserWallet> {
    return this.request<UserWallet>("GET", "/v1/wallet");
  }

  async getWalletTransactions(): Promise<any[]> {
    return this.request<any[]>("GET", "/v1/wallet/transactions");
  }

  async createWalletTopup(
    amountCents: number,
    paymentMethod: "stripe" | "crypto" = "stripe",
  ): Promise<WalletTopupOrder> {
    return this.request<WalletTopupOrder>("POST", "/v1/wallet/topups", {
      body: { amount_cents: amountCents, payment_method: paymentMethod },
    });
  }

  async getWalletTopup(topupOrderId: string): Promise<WalletTopupOrder> {
    return this.request<WalletTopupOrder>("GET", `/v1/wallet/topups/${seg(topupOrderId)}`);
  }

  async confirmWalletTopupPayment(topupOrderId: string): Promise<WalletTopupOrder> {
    return this.request<WalletTopupOrder>(
      "POST",
      `/v1/wallet/topups/${seg(topupOrderId)}/confirm-stripe-payment`,
      { body: {} },
    );
  }

  async refreshWalletTopupCheckoutSession(topupOrderId: string): Promise<WalletTopupOrder> {
    return this.request<WalletTopupOrder>(
      "POST",
      `/v1/wallet/topups/${seg(topupOrderId)}/refresh-checkout-session`,
      { body: {} },
    );
  }

  // ── Audit status / results ──────────────────────────────────────────

  async getAudit(jobId: string): Promise<any> {
    return this.request<any>("GET", `/v1/audits/${seg(jobId)}`);
  }

  async listAudits(opts?: { project_id?: string; status?: string }): Promise<any[]> {
    const params = new URLSearchParams();
    if (opts?.project_id) params.set("project_id", opts.project_id);
    if (opts?.status) params.set("status", opts.status);
    const q = params.toString();
    return this.request<any[]>("GET", `/v1/audits${q ? `?${q}` : ""}`);
  }

  async cancelAudit(jobId: string): Promise<void> {
    await this.request<void>("POST", `/v1/audits/${seg(jobId)}/cancel`);
  }

  async getFindings(jobId: string): Promise<any[]> {
    return this.request<any[]>("GET", `/v1/audits/${seg(jobId)}/findings`);
  }

  async getReportUrl(jobId: string, format: "pdf" | "json" | "md" = "pdf"): Promise<string> {
    const res = await this.request<any>("GET", `/v1/audits/${seg(jobId)}/report?format=${seg(format)}`);
    if (typeof res === "string") return res;
    return res.url ?? JSON.stringify(res);
  }

  async downloadReport(
    jobId: string,
    format: "pdf" | "json" | "md" = "pdf",
  ): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
    const url = `${this.cfg.api_url}/v1/audits/${jobId}/report?format=${format}`;
    const res = await fetch(url, { headers: this.headers({ Accept: "*/*" }) });
    if (!res.ok) {
      const text = await res.text();
      throw new ApiClientError(res.status, "http_error", text.slice(0, 200) || `Report download failed (${res.status})`);
    }
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    // Consume the response once: JSON is also a downloadable report format.
    const bytes = Buffer.from(await res.arrayBuffer());
    // JSON body with { url } → follow redirect
    if (contentType.includes("application/json")) {
      const body: unknown = JSON.parse(bytes.toString("utf8"));
      if (body && typeof body === "object" && Object.keys(body).length === 1 &&
          "url" in body && typeof body.url === "string" && /^https?:\/\//i.test(body.url)) {
        const fileRes = await fetch(body.url);
        if (!fileRes.ok) throw new Error(`Failed to download report from URL (${fileRes.status})`);
        const bytes = Buffer.from(await fileRes.arrayBuffer());
        return { bytes, contentType: fileRes.headers.get("content-type") ?? contentType, filename: `report-${jobId}.${format}` };
      }
    }
    return { bytes, contentType, filename: `report-${jobId}.${format}` };
  }

  // ── SSE stream for live progress ────────────────────────────────────

  streamEvents(
    jobId: string,
    onEvent: (event: string, data: any) => void,
    onError: (err: Error) => void,
  ): { close: () => void } {
    const url = `${this.cfg.api_url}/v1/audits/${jobId}/events`;
    const controller = new AbortController();
    let closed = false;

    (async () => {
      try {
        const res = await fetch(url, {
          method: "GET",
          headers: this.headers({ Accept: "text/event-stream" }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          onError(new Error(`SSE connection failed: ${res.status}`));
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let idx;
          while ((idx = buffer.indexOf("\n\n")) !== -1) {
            const raw = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const event = parseSse(raw);
            if (event) onEvent(event.event, event.data);
          }
        }
      } catch (err) {
        if (!closed) onError(err as Error);
      }
    })();

    return {
      close: () => {
        closed = true;
        controller.abort();
      },
    };
  }
}

/** Parse a raw SSE block into { event, data }. */
function parseSse(raw: string): { event: string; data: any } | null {
  let event = "message";
  let dataStr = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
  }
  if (!dataStr) return null;
  try {
    return { event, data: JSON.parse(dataStr) };
  } catch {
    return { event, data: dataStr };
  }
}

/** Format cents as USD for CLI display. */
export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

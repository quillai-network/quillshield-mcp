/**
 * QuillAudits MCP server — registers tools that wrap the CLI HTTP client.
 * Checkout matches the frontend (quote → coupon → wallet → order); no Stripe.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Ids the API mints are ULIDs; anything else never reaches a URL path. */
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { QuillShieldApi, ApiClientError, formatUsd } from "./cli/api.ts";
import { zipFolder, folderName } from "./cli/folder-zip.ts";
import { zipSync } from "fflate";
import { MCP_NOT_CONFIGURED, requireMcpConfig, TOPUP_URL, type McpConfig } from "./config.ts";
import { ONBOARDING_PROMPT, onboardingPrompt } from "./onboarding.ts";
import { payQuoteWithWalletOnly, topupRequiredForOrder } from "./wallet-pay.ts";
import { okJson, errJson, formatApiError, truncateText } from "./result.ts";
import { registerSkills, SERVER_INSTRUCTIONS, SKILLS_EXTENSION } from "./skills.ts";

const WATCH_CAP_MS = 20_000;

function stderrLog() {
  return {
    info: (msg: string) => console.error(`● ${msg}`),
    success: (msg: string) => console.error(`✓ ${msg}`),
    warn: (msg: string) => console.error(`⚠ ${msg}`),
  };
}

async function getApi(cfg?: McpConfig): Promise<QuillShieldApi> {
  return new QuillShieldApi(cfg ?? (await requireMcpConfig()), "mcp");
}

function toolErr(err: unknown) {
  if (err instanceof ApiClientError) {
    return errJson(formatApiError(err));
  }
  return errJson(formatApiError(err));
}

export function createQuillShieldMcpServer(opts?: {
  /** Inject config for tests. */
  config?: McpConfig;
  /** Inject API client for tests. */
  api?: QuillShieldApi;
}): McpServer {
  const server = new McpServer(
    {
      name: "quillaudits",
      version: "0.1.1",
    },
    {
      // Skills over MCP (SEP-2640): skills/list and skills/get, skill files as resources.
      capabilities: { resources: {}, extensions: { [SKILLS_EXTENSION]: {} } },
      instructions: SERVER_INSTRUCTIONS,
    },
  );
  registerSkills(server);

  const resolveApi = async () => opts?.api ?? (await getApi(opts?.config));

  /** Whether a key is set (env or ~/.quillshield/config.json). A bad URL counts as set: get_wallet reports it. */
  const hasKey = async () => {
    if (opts?.api || opts?.config) return true;
    try {
      await requireMcpConfig();
      return true;
    } catch (err) {
      return !(err instanceof Error && err.message === MCP_NOT_CONFIGURED);
    }
  };

  server.registerPrompt(
    ONBOARDING_PROMPT,
    {
      title: "Get started with QuillShield",
      description:
        "Say what QuillShield can do from this agent, then show the organization wallet, " +
        "or explain how a person sets up the API key if there is none yet.",
    },
    async () => onboardingPrompt(await hasKey()),
  );

  // ── Read: projects ─────────────────────────────────────────────────

  server.registerTool(
    "list_projects",
    {
      description: "List QuillAudits projects for the authenticated org.",
    },
    async () => {
      try {
        const api = await resolveApi();
        return okJson(await api.listProjects());
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "list_versions",
    {
      description: "List versions for a project.",
      inputSchema: {
        project_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Project id"),
      },
    },
    async ({ project_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.listVersions(project_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  // ── Read: audits / findings / report ───────────────────────────────

  server.registerTool(
    "list_audits",
    {
      description: "List audit jobs. Optional filters: project_id, status.",
      inputSchema: {
        project_id: z.string().regex(ULID_RE, "must be an id as returned by the API").optional().describe("Filter by project id"),
        status: z.string().optional().describe("Filter by job status"),
      },
    },
    async ({ project_id, status }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.listAudits({ project_id, status }));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "get_audit",
    {
      description: "Get a single audit job by id.",
      inputSchema: {
        job_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Audit job id"),
      },
    },
    async ({ job_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.getAudit(job_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "list_findings",
    {
      description: "List findings for an audit job.",
      inputSchema: {
        job_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Audit job id"),
      },
    },
    async ({ job_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.getFindings(job_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "get_report",
    {
      description:
        "Fetch the audit report. md/json returned inline (md truncated if huge). pdf returns an embedded PDF resource or writes to out_path.",
      inputSchema: {
        job_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Audit job id"),
        format: z.enum(["md", "json", "pdf"]).optional().describe("Report format (default md)"),
        out_path: z.string().optional().describe("New filename in the current directory (existing files are not overwritten)"),
      },
    },
    async ({ job_id, format, out_path }) => {
      try {
        const api = await resolveApi();
        const fmt = format ?? "md";
        const { bytes, contentType, filename } = await api.downloadReport(job_id, fmt);
        if (out_path) {
          // Reject absolute paths and traversal to prevent arbitrary file writes.
          if (out_path !== basename(out_path)) {
            return errJson({
              code: "invalid_path",
              message: "out_path must be a simple filename (no directories or absolute paths).",
            });
          }
          const safePath = resolve(process.cwd(), basename(out_path));
          // Exclusive creation also prevents a pre-existing symlink from
          // redirecting this otherwise constrained write outside the workspace.
          writeFileSync(safePath, bytes, { flag: "wx", mode: 0o600 });
          return okJson({ format: fmt, saved_to: safePath, bytes: bytes.length, content_type: contentType });
        }
        if (fmt === "pdf") {
          return {
            content: [{
              type: "resource" as const,
              resource: {
                uri: `quillshield://audits/${encodeURIComponent(job_id)}/report.pdf`,
                mimeType: "application/pdf",
                blob: bytes.toString("base64"),
              },
            }],
          };
        }
        if (fmt === "json") {
          return okJson({ format: "json", report: JSON.parse(bytes.toString("utf8")) });
        }
        const text = truncateText(bytes.toString("utf8"));
        return okJson({ format: fmt, filename, content_type: contentType, report: text });
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  // ── Read: wallet / orders / quotes ─────────────────────────────────

  server.registerTool(
    "get_wallet",
    {
      description:
        "Show wallet balances (prepaid top-up, refund, bonus). Read-only — top up at " + TOPUP_URL,
    },
    async () => {
      try {
        const api = await resolveApi();
        return okJson(await api.getWallet());
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      description: "List recent payment orders (audit + top-up history).",
    },
    async () => {
      try {
        const api = await resolveApi();
        return okJson(await api.listOrders());
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "get_order",
    {
      description: "Get a single order by id.",
      inputSchema: {
        order_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Order id"),
      },
    },
    async ({ order_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.getOrder(order_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "get_quote",
    {
      description: "Get a price quote by id (full breakdown: base, coupon, wallet applied, due).",
      inputSchema: {
        quote_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Quote id"),
      },
    },
    async ({ quote_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.getQuote(quote_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  // ── Mutate: quotes / coupons ───────────────────────────────────────

  server.registerTool(
    "create_quote",
    {
      description: "Create a full-audit price quote for a project version (same as dashboard checkout).",
      inputSchema: {
        project_version_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Project version id"),
      },
    },
    async ({ project_version_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.createQuote(project_version_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "apply_coupon",
    {
      description: "Apply a coupon code to a quote (same as frontend checkout).",
      inputSchema: {
        quote_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Quote id"),
        coupon_code: z.string().describe("Coupon code"),
      },
    },
    async ({ quote_id, coupon_code }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.applyCoupon(quote_id, coupon_code));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "remove_coupon",
    {
      description: "Remove the coupon from a quote.",
      inputSchema: {
        quote_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Quote id"),
      },
    },
    async ({ quote_id }) => {
      try {
        const api = await resolveApi();
        return okJson(await api.removeCoupon(quote_id));
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  // ── Mutate: submit / pay (wallet only) ─────────────────────────────

  server.registerTool(
    "submit_audit",
    {
      description:
        "Submit a project for full-audit pricing (git URL or local zip/dir). " +
        "Same as frontend: creates project/version/scope + quote. " +
        "With pay:true + confirm:true, starts the audit only when wallet covers the quote; " +
        "otherwise returns wallet_topup_required with a dashboard top-up URL.",
      inputSchema: {
        git_url: z.string().optional().describe("Git repository URL"),
        git_ref: z.string().optional().describe("Branch, tag, or commit"),
        zip_path: z.string().optional().describe("Local path to a .zip or .sol file"),
        dir_path: z.string().optional().describe("Local folder to zip and upload"),
        project_name: z.string().optional().describe("Override project name"),
        scope: z
          .array(z.string())
          .optional()
          .describe("Scope file paths (default: all .sol)"),
        coupon: z.string().optional().describe("Coupon code to apply before pay"),
        pay: z
          .boolean()
          .optional()
          .describe("If true, attempt wallet-covered start after quote (default false)"),
        confirm: z
          .boolean()
          .optional()
          .describe("Required with pay:true to spend wallet credits and start the audit"),
      },
    },
    async (args) => {
      try {
        const api = await resolveApi();
        const log = stderrLog();
        const sources = [args.git_url, args.zip_path, args.dir_path].filter(Boolean);
        if (sources.length !== 1) {
          return errJson({
            code: "invalid_input",
            message: "Provide exactly one of git_url, zip_path, or dir_path",
          });
        }

        let submitted;
        if (args.git_url) {
          log.info(`Submitting git ${args.git_url}...`);
          submitted = await api.submitForCheckout({
            kind: "git",
            repo_url: args.git_url,
            git_ref: args.git_ref,
            project_name: args.project_name,
            scope_files: args.scope,
          });
        } else if (args.dir_path) {
          const dir = resolve(args.dir_path);
          if (!existsSync(dir) || !statSync(dir).isDirectory()) {
            return errJson({ code: "invalid_input", message: `Not a directory: ${dir}` });
          }
          log.info(`Zipping ${dir}...`);
          const zip = Buffer.from(zipFolder(dir));
          const name = args.project_name || folderName(dir);
          submitted = await api.submitForCheckout({
            kind: "zip",
            file: zip,
            filename: `${name}.zip`,
            project_name: name,
            scope_files: args.scope,
          });
        } else {
          const path = resolve(args.zip_path!);
          if (!existsSync(path)) {
            return errJson({ code: "invalid_input", message: `File not found: ${path}` });
          }
          const ext = extname(path).toLowerCase();
          if (ext !== ".zip" && ext !== ".sol") {
            return errJson({
              code: "invalid_input",
              message: `zip_path must be a .zip or .sol file, got "${ext || "no extension"}"`,
            });
          }
          // Guard against oversized files before reading into memory.
          const st = statSync(path);
          const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
          if (st.size > MAX_UPLOAD_BYTES) {
            return errJson({
              code: "file_too_large",
              message: `File is ${(st.size / 1024 / 1024).toFixed(1)} MB; max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`,
            });
          }
          const raw = readFileSync(path);
          const filename = basename(path);
          const name = args.project_name || filename.replace(/\.(zip|sol)$/i, "");
          const isSol = ext === ".sol";
          // .sol files must be zipped; raw .sol content is not a valid zip archive.
          const file = isSol ? Buffer.from(zipSync({ [filename]: new Uint8Array(raw) })) : raw;
          const outFilename = isSol ? filename.replace(/\.sol$/i, ".zip") : filename;
          log.info(`Uploading ${filename}...`);
          submitted = await api.submitForCheckout({
            kind: "zip",
            file,
            filename: outFilename,
            project_name: name,
            scope_files: args.scope,
          });
        }

        let quote = submitted.quote;
        if (args.coupon) {
          quote = await api.applyCoupon(submitted.quote_id, args.coupon);
        }

        const handoff = {
          quote_id: submitted.quote_id,
          project: submitted.project,
          version: submitted.version,
          scope: submitted.scope,
          quote,
        };

        if (!args.pay) {
          return okJson({
            ...handoff,
            next:
              quote.final_price_cents > 0
                ? `Wallet does not fully cover this quote (${formatUsd(quote.final_price_cents)} due). Top up at ${TOPUP_URL}, or call pay_quote after topping up / applying a coupon.`
                : "Quote is fully covered by wallet. Call pay_quote with confirm:true (or re-call submit_audit with pay:true and confirm:true) to start.",
          });
        }

        const paid = await payQuoteWithWalletOnly(api, submitted.quote_id, {
          confirm: args.confirm,
          // coupon already applied above
          log,
        });
        if (!paid.ok) {
          return errJson(paid.error);
        }
        return okJson({
          ...handoff,
          quote: paid.quote,
          order: paid.order,
          audit_job_id: paid.audit_job_id,
          wallet_after: paid.wallet_after,
        });
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "pay_quote",
    {
      description:
        "Pay a quote and start the audit using wallet credits only (same finalizeCheckout as the frontend). " +
        "If anything is still due after coupons/wallet, returns wallet_topup_required — top up in the dashboard, do not Stripe from MCP. " +
        "Requires confirm:true when the quote is $0 due (spends prepaid/refund/bonus).",
      inputSchema: {
        quote_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Quote id"),
        coupon: z.string().optional().describe("Optional coupon to apply first"),
        confirm: z
          .boolean()
          .optional()
          .describe("Must be true to create the order and spend wallet credits"),
      },
    },
    async ({ quote_id, coupon, confirm }) => {
      try {
        const api = await resolveApi();
        const paid = await payQuoteWithWalletOnly(api, quote_id, {
          coupon,
          confirm,
          log: stderrLog(),
        });
        if (!paid.ok) {
          return errJson(paid.error);
        }
        return okJson({
          quote: paid.quote,
          order: paid.order,
          audit_job_id: paid.audit_job_id,
          wallet_after: paid.wallet_after,
        });
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "start_audit",
    {
      description:
        "Retry starting an audit for an order that is already paid (idempotent start-audit). " +
        "An unpaid order the wallet cannot cover returns wallet_topup_required with the top-up link.",
      inputSchema: {
        order_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Paid order id"),
      },
    },
    async ({ order_id }) => {
      try {
        const api = await resolveApi();
        const order = await api.getOrder(order_id);
        if (order.payment_status !== "paid" && order.final_price_cents > 0) {
          return errJson(await topupRequiredForOrder(api, order));
        }
        if (order.payment_status !== "paid") {
          return errJson({
            code: "order_not_paid",
            message: `Order is ${order.payment_status}, not paid. Top up at ${TOPUP_URL} if needed.`,
            order,
            topup_url: TOPUP_URL,
          });
        }
        if (order.audit_job_id) {
          return okJson({ audit_job_id: order.audit_job_id, order });
        }
        const started = await api.startAudit(order_id);
        return okJson({ audit_job_id: started.audit_job_id, order_id });
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "cancel_audit",
    {
      description: "Cancel a running audit job.",
      inputSchema: {
        job_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Audit job id"),
      },
    },
    async ({ job_id }) => {
      try {
        const api = await resolveApi();
        await api.cancelAudit(job_id);
        return okJson({ cancelled: true, job_id });
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  server.registerTool(
    "watch_audit",
    {
      description:
        "Poll audit status for up to ~20 seconds. Call again to continue watching; does not hang the MCP session.",
      inputSchema: {
        job_id: z.string().regex(ULID_RE, "must be an id as returned by the API").describe("Audit job id"),
        timeout_ms: z
          .number()
          .optional()
          .describe(`Max wait in ms (capped at ${WATCH_CAP_MS})`),
      },
    },
    async ({ job_id, timeout_ms }) => {
      try {
        const api = await resolveApi();
        const raw = timeout_ms ?? WATCH_CAP_MS;
        const cap = Number.isFinite(raw)
          ? Math.min(Math.max(raw, 1000), WATCH_CAP_MS)
          : WATCH_CAP_MS;
        const deadline = Date.now() + cap;
        let job = await api.getAudit(job_id);
        const terminal = new Set(["completed", "failed", "cancelled", "canceled"]);
        // Paused: the org's own AI stopped mid-run; nothing happens until someone resumes it.
        const settled = (status: unknown) => terminal.has(String(status)) || status === "paused";
        while (Date.now() < deadline && !settled(job.status)) {
          await sleep(2000);
          job = await api.getAudit(job_id);
        }
        return okJson({
          job,
          timed_out: !settled(job.status),
          hint: job.status === "paused"
            ? "Paused: the AI this audit runs on stopped (see job.pause). Finished work is saved; resume it from the dashboard."
            : terminal.has(String(job.status))
              ? undefined
              : "Still running — call watch_audit again to continue.",
        });
      } catch (err) {
        return toolErr(err);
      }
    },
  );

  return server;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

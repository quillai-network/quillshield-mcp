/**
 * MCP config — same env / ~/.quillshield/config.json as the CLI,
 * but default API URL is production (not localhost).
 */

import { assertSafeApiUrl, loadConfig, type CliConfig } from "./cli/config.ts";

export const DEFAULT_MCP_API_URL = "https://api-production-7027.up.railway.app";
export const TOPUP_URL = "https://shield.quillaudits.com/topup";

export type McpConfig = CliConfig;

/** Load API credentials for the MCP server. Throws if no API key is found. */
export async function requireMcpConfig(): Promise<McpConfig> {
  const envKey = process.env.QUILLSHIELD_API_KEY;
  const envUrl = process.env.QUILLSHIELD_API_URL;
  const envOrg = process.env.QUILLSHIELD_ORG_ID;

  if (envKey) {
    const api_url = (envUrl || DEFAULT_MCP_API_URL).replace(/\/$/, "");
    assertSafeApiUrl(api_url);
    return { api_url, api_key: envKey, org_id: envOrg || undefined };
  }

  const fileCfg = await loadConfig();
  if (fileCfg?.api_key) {
    const api_url = (envUrl || fileCfg.api_url || DEFAULT_MCP_API_URL).replace(/\/$/, "");
    assertSafeApiUrl(api_url);
    return { api_url, api_key: fileCfg.api_key, org_id: envOrg || fileCfg.org_id };
  }

  throw new Error(
    "Not configured. Set QUILLSHIELD_API_KEY (and optional QUILLSHIELD_API_URL) " +
      "or run `npx @quillaudits/cli init` to save ~/.quillshield/config.json.",
  );
}

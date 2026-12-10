/**
 * MCP config — same env / ~/.quillshield/config.json as the CLI,
 * but default API URL is production (not localhost).
 */

import { assertSafeApiUrl, loadConfig, type CliConfig } from "./cli/config.ts";

export const DEFAULT_MCP_API_URL = "https://api-production-7027.up.railway.app";
export const TOPUP_URL = "https://shield.quillaudits.com/topup";

/**
 * Every tool returns this when no key is set. It starts with the words the docs quote, and it
 * tells the agent that a person has to create the key, so the agent asks instead of retrying
 * or asking for the key in chat. The last sentence is the CLI route, for a person at a terminal.
 */
export const MCP_NOT_CONFIGURED =
  "Not configured. A person must create a qs_live_ key (organization owner or admin: Settings, API keys at " +
  "https://shield.quillaudits.com), add it to the MCP config env as QUILLSHIELD_API_KEY, and restart. " +
  "Do not ask the user to paste the key into chat. " +
  "Or run `npx @quillaudits/cli init` to save ~/.quillshield/config.json (QUILLSHIELD_API_URL is optional).";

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

  throw new Error(MCP_NOT_CONFIGURED);
}

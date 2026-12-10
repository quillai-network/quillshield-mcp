/**
 * Config storage for the QuillShield CLI.
 * Stores the API key + API URL in ~/.quillshield/config.json.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";

const CONFIG_DIR = join(homedir(), ".quillshield");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

export interface CliConfig {
  api_url: string;
  api_key: string;
  org_id?: string;
}

const DEFAULT_API_URL = "https://api-production-7027.up.railway.app";

/**
 * A bearer API key may only travel over TLS, or to the loopback interface for
 * local development. The old default sent production keys to whatever owned
 * localhost:3001 in clear text.
 */
export function assertSafeApiUrl(apiUrl: string): void {
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new Error(`Invalid API URL: ${apiUrl}`);
  }
  if (url.protocol === "https:") return;
  const host = url.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (url.protocol === "http:" && (loopback || process.env.QUILLSHIELD_ALLOW_INSECURE_API_URL === "1")) return;
  throw new Error(`Refusing to send the API key over plain HTTP to ${url.host}. Use an https:// API URL (set QUILLSHIELD_ALLOW_INSECURE_API_URL=1 for a trusted private network).`);
}

/**
 * Where an organization owner or admin creates a `qs_live_` key, once signed in (the sign-in
 * page doesn't keep this link: sanitizeSafeNext() in the app allows no /settings destination).
 * An agent can't create a key, so a person has to.
 */
export const API_KEYS_URL = "https://shield.quillaudits.com/settings?tab=keys";

/** What to tell someone with no key: how to configure, and who makes the key. */
export const NOT_CONFIGURED_HINT =
  `Set QUILLSHIELD_API_KEY, or run: qs init. A person (an org owner or admin) creates the key at ${API_KEYS_URL}; an agent can't.`;

/** The environment variables the CLI reads. */
export interface ConfigEnv {
  QUILLSHIELD_API_KEY?: string;
  QUILLSHIELD_API_URL?: string;
  QUILLSHIELD_ORG_ID?: string;
}

/**
 * Merge the environment over the saved config file (`file` is null when there is none).
 *
 * - Key and URL both in the environment: the file is ignored (CI keeps its own org).
 * - Otherwise the environment overrides the file field by field.
 * - A key with no URL anywhere uses the production API, as the MCP server does, so an
 *   agent or a CI job needs only QUILLSHIELD_API_KEY and never has to answer qs init.
 *
 * Returns null without a key.
 */
export function resolveConfig(env: ConfigEnv, file: Partial<CliConfig> | null): CliConfig | null {
  const envKey = env.QUILLSHIELD_API_KEY || undefined;
  const envUrl = env.QUILLSHIELD_API_URL || undefined;
  const envOrg = env.QUILLSHIELD_ORG_ID || undefined;
  if (envKey && envUrl) {
    return { api_url: envUrl, api_key: envKey, org_id: envOrg };
  }
  if (file) {
    const cfg = { ...file } as CliConfig;
    if (envKey) cfg.api_key = envKey;
    if (envUrl) cfg.api_url = envUrl;
    if (envOrg) cfg.org_id = envOrg;
    if (!cfg.api_key) return null;
    if (!cfg.api_url) cfg.api_url = DEFAULT_API_URL;
    return cfg;
  }
  if (envKey) return { api_url: DEFAULT_API_URL, api_key: envKey, org_id: envOrg };
  return null;
}

/** Load config from disk + env overrides. Returns null if not configured. */
async function loadConfigUnchecked(): Promise<CliConfig | null> {
  let file: Partial<CliConfig> | null = null;
  try {
    const parsed: unknown = JSON.parse(await readFile(CONFIG_FILE, "utf8"));
    if (parsed && typeof parsed === "object") file = parsed as Partial<CliConfig>;
  } catch {
    // No saved config, or not readable as JSON: the environment alone decides.
  }
  return resolveConfig(process.env, file);
}

/** Save config to disk. */
export async function saveConfig(cfg: CliConfig): Promise<void> {
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await writeFile(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  // Restrict permissions to the owner only (contains API key).
  try {
    const { chmod } = await import("node:fs/promises");
    await chmod(CONFIG_FILE, 0o600);
  } catch {
    // Best-effort — Windows doesn't support Unix permissions.
  }
}

/** Delete config (logout). */
export async function clearConfig(): Promise<void> {
  try {
    await unlink(CONFIG_FILE);
  } catch {
    // Ignore if file doesn't exist.
  }
}

/** Load config or exit with an error message. */
export async function requireConfig(): Promise<CliConfig> {
  const cfg = await loadConfig();
  if (!cfg) {
    console.error(`Not configured. ${NOT_CONFIGURED_HINT}`);
    process.exit(1);
  }
  return cfg as CliConfig;
}

/** Load config from disk + env overrides, refusing an API URL that would leak the key. */
export async function loadConfig(): Promise<CliConfig | null> {
  const cfg = await loadConfigUnchecked();
  if (cfg) assertSafeApiUrl(cfg.api_url);
  return cfg;
}

export { DEFAULT_API_URL, CONFIG_FILE };

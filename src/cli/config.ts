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

/** Load config from disk + env overrides. Returns null if not configured. */
async function loadConfigUnchecked(): Promise<CliConfig | null> {
  // Env vars override file config (useful for CI/CD).
  const envKey = process.env.QUILLSHIELD_API_KEY;
  const envUrl = process.env.QUILLSHIELD_API_URL;
  const envOrg = process.env.QUILLSHIELD_ORG_ID;
  if (envKey && envUrl) {
    return {
      api_url: envUrl,
      api_key: envKey,
      org_id: envOrg,
    };
  }

  try {
    const raw = await readFile(CONFIG_FILE, "utf8");
    const cfg = JSON.parse(raw) as CliConfig;
    // Env vars can override individual fields too.
    if (envKey) cfg.api_key = envKey;
    if (envUrl) cfg.api_url = envUrl;
    if (envOrg) cfg.org_id = envOrg;
    if (!cfg.api_key || !cfg.api_url) return null;
    return cfg;
  } catch {
    return null;
  }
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
    console.error("Not configured. Run: qs init");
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

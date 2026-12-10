import { afterEach, describe, expect, it } from "bun:test";
import { DEFAULT_MCP_API_URL, MCP_NOT_CONFIGURED, requireMcpConfig } from "./config.ts";

const saved = {
  key: process.env.QUILLSHIELD_API_KEY,
  url: process.env.QUILLSHIELD_API_URL,
  org: process.env.QUILLSHIELD_ORG_ID,
};

afterEach(() => {
  for (const [name, value] of [
    ["QUILLSHIELD_API_KEY", saved.key],
    ["QUILLSHIELD_API_URL", saved.url],
    ["QUILLSHIELD_ORG_ID", saved.org],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("MCP config", () => {
  it("needs only QUILLSHIELD_API_KEY: the API host defaults to production", async () => {
    process.env.QUILLSHIELD_API_KEY = "qs_live_test";
    delete process.env.QUILLSHIELD_API_URL;
    delete process.env.QUILLSHIELD_ORG_ID;
    const cfg = await requireMcpConfig();
    expect(cfg.api_url).toBe(DEFAULT_MCP_API_URL);
    expect(DEFAULT_MCP_API_URL).toBe("https://api-production-7027.up.railway.app");
  });

  it("the not-configured error says a person makes the key and keeps the CLI route", () => {
    // docs/MCP.md quotes the start of this message.
    expect(MCP_NOT_CONFIGURED.startsWith("Not configured. A person must create a qs_live_ key")).toBe(true);
    expect(MCP_NOT_CONFIGURED).toContain("organization owner or admin: Settings, API keys at https://shield.quillaudits.com");
    expect(MCP_NOT_CONFIGURED).toContain("add it to the MCP config env as QUILLSHIELD_API_KEY, and restart.");
    expect(MCP_NOT_CONFIGURED).toContain("Do not ask the user to paste the key into chat.");
    expect(MCP_NOT_CONFIGURED).toContain("npx @quillaudits/cli init");
  });
});

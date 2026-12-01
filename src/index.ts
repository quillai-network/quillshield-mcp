#!/usr/bin/env node
/**
 * QuillAudits MCP server entry — stdio transport for Cursor / Claude.
 * Never write to stdout except the MCP JSON-RPC stream.
 */

import { runMcpStdio } from "./run.ts";

runMcpStdio().catch((err) => {
  console.error("QuillAudits MCP failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});

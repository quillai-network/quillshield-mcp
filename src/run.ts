/**
 * Shared stdio runner — used by @quillaudits/mcp and `qs mcp`.
 * Never write to stdout except the MCP JSON-RPC stream.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createQuillShieldMcpServer } from "./server.ts";

export async function runMcpStdio(): Promise<void> {
  const server = createQuillShieldMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("QuillAudits MCP server running on stdio");
}

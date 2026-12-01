import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createQuillShieldMcpServer } from "./server.ts";
import type { QuillShieldApi } from "./cli/api.ts";

async function callReport(args: Record<string, unknown>) {
  const server = createQuillShieldMcpServer({ api: {
    downloadReport: async () => ({
      bytes: Buffer.from("%PDF-report"),
      contentType: "application/pdf",
      filename: "report.pdf",
    }),
  } as unknown as QuillShieldApi });
  const client = new Client({ name: "report-regression", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await client.callTool({ name: "get_report", arguments: { job_id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", format: "pdf", ...args } });
  } finally {
    await client.close();
    await server.close();
  }
}

test("PDF reports without an output filename are returned as embedded resources", async () => {
  const result = await callReport({});
  expect(result.isError).not.toBe(true);
  expect(result.content).toEqual([{
    type: "resource",
    resource: {
      uri: "quillshield://audits/01ARZ3NDEKTSV4RRFFQ69G5FAV/report.pdf",
      mimeType: "application/pdf",
      blob: Buffer.from("%PDF-report").toString("base64"),
    },
  }]);
});

test("report output cannot follow an existing symlink outside the current directory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qs-report-test-"));
  const target = join(dir, "private.txt");
  const filename = `.qs-report-test-${randomUUID()}.pdf`;
  const output = join(process.cwd(), filename);
  try {
    writeFileSync(target, "keep original contents");
    symlinkSync(target, output);
    const result = await callReport({ out_path: filename });
    expect(result.isError).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("keep original contents");
  } finally {
    rmSync(output, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report output writes a new file in the current directory", async () => {
  const filename = `.qs-report-test-${randomUUID()}.pdf`;
  const output = join(process.cwd(), filename);
  try {
    const result = await callReport({ out_path: filename });
    expect(result.isError).not.toBe(true);
    expect(readFileSync(output, "utf8")).toBe("%PDF-report");
  } finally {
    rmSync(output, { force: true });
  }
});

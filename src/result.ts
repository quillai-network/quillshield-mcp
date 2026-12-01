/** Shared helpers for MCP tool responses (JSON text, never console.log). */

export function okJson(data: unknown): { content: [{ type: "text"; text: string }] } {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function errJson(
  error: unknown,
  isError = true,
): { content: [{ type: "text"; text: string }]; isError?: boolean } {
  const payload =
    error && typeof error === "object"
      ? error
      : { code: "error", message: String(error) };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

export function formatApiError(err: unknown): Record<string, unknown> {
  if (err && typeof err === "object" && "code" in err && "message" in err) {
    const e = err as { status?: number; code: string; message: string; details?: unknown };
    return {
      code: e.code,
      message: e.message,
      ...(e.status != null ? { status: e.status } : {}),
      ...(e.details != null ? { details: e.details } : {}),
    };
  }
  if (err instanceof Error) {
    return { code: "error", message: err.message };
  }
  return { code: "error", message: String(err) };
}

const MD_TRUNCATE = 100_000;

export function truncateText(text: string, max = MD_TRUNCATE): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n\n… truncated (${text.length} chars total; max ${max})`;
}

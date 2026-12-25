import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Tool results: plain text, or JSON as text. */
export const text = (value: string, isError = false): CallToolResult => ({ content: [{ type: "text", text: value }], isError });
export const json = (value: unknown) => text(JSON.stringify(value, null, 2));
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

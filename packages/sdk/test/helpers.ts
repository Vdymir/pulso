import { memoryStorage } from "../src/index.js";
import type { StorageAdapter } from "../src/types.js";

export interface Call {
  url: string;
  path: string;
  key: string | null;
  contentType: string | undefined;
  body: any;
}

/** Servidor falso: `handler` decide la respuesta por ruta. */
export const fakeServer = (
  handler: (path: string, body: any) => { status?: number; json?: unknown; text?: string } | "network-error" = () => ({ json: { ok: true } }),
) => {
  const calls: Call[] = [];
  const fetch = (async (input: string, init: RequestInit) => {
    const u = new URL(input);
    const body = JSON.parse(String(init.body));
    const call = {
      url: input,
      path: u.pathname,
      key: u.searchParams.get("key"),
      contentType: (init.headers as Record<string, string>)["content-type"],
      body,
    };
    calls.push(call);
    const r = handler(u.pathname, body);
    if (r === "network-error") throw new TypeError("Failed to fetch");
    const status = r.status ?? 200;
    const text = r.text ?? (r.json === undefined ? "" : JSON.stringify(r.json));
    return new Response(status === 204 ? null : text, { status });
  }) as unknown as typeof globalThis.fetch;
  const events = () => calls.filter((c) => c.path === "/v1/ingest").flatMap((c) => c.body.events);
  return { fetch, calls, events };
};

export const options = (extra: Record<string, unknown> = {}) => ({
  endpoint: "https://pulso.test",
  publicKey: "pk_test_123",
  storage: memoryStorage() as StorageAdapter,
  refreshIntervalMs: 0,
  captureUnhandled: false,
  app: { version: "1.2.0", platform: "ios" },
  ...extra,
});

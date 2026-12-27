// The HTTP request that carries a notification to a destination.

export interface OutboundRequest {
  /** POST when missing. */
  method?: "POST" | "PATCH";
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** JSON for a channel. Half an emoji sent by an app is not valid Unicode, and a strict parser refuses the whole body. */
export const jsonBody = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\ufffd") : v));

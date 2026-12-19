const secret = /password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card/i;
export function redact<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, v) => {
      if (secret.test(key)) return "[redacted]";
      if (typeof v !== "string" || ["id", "userId", "anonymousId", "externalId", "sessionId"].includes(key)) return v;
      return v
        .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
        .replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]")
        .replace(/([?&](?:token|key|password|secret)=)[^&\s]+/gi, "$1[redacted]");
    }),
  );
}

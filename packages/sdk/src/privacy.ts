const secret = /password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card/i;
/** The end is optional, so that a long word without it is read once and not again from each of its characters. */
const email = /[\w.+-]+(@[\w.-]+\.[a-z]{2,})?/gi;
export function redact<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, v) => {
      if (secret.test(key)) return "[redacted]";
      if (typeof v !== "string" || ["id", "userId", "anonymousId", "externalId", "sessionId"].includes(key)) return v;
      return (v.includes("@") ? v.replace(email, (word, end) => (end ? "[email]" : word)) : v)
        .replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]")
        .replace(/([?&](?:token|key|password|secret)=)[^&\s]+/gi, "$1[redacted]");
    }),
  );
}

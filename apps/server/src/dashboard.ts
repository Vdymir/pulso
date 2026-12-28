// The built dashboard (apps/dashboard/dist), served from the API's origin with SPA fallback.
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerRespondable, HttpServerResponse, HttpStaticServer } from "effect/http";

/** Encodings that the dashboard build keeps next to each text file (apps/dashboard/precompress.ts), best first. */
const ENCODINGS = [
  { name: "br", extension: ".br" },
  { name: "gzip", extension: ".gz" },
] as const;

/** The types that the build compresses. A compressed copy keeps the type of its original. */
const TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml; charset=utf-8",
};

/** Vite names everything in /assets after its content, so a URL never changes. The rest must be checked each time. */
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";

/**
 * The encodings a client accepts, best first, by weight and then by our own order (RFC 9110 §12.5.3). An
 * encoding that the client likes less than the plain file is left out.
 */
export const acceptedEncodings = (header: string | undefined) => {
  const weights = new Map<string, number>();
  for (const part of (header ?? "").split(",")) {
    const [name = "", ...params] = part.split(";").map((x) => x.trim().toLowerCase());
    const q = params.find((x) => x.startsWith("q="))?.slice(2) ?? "1";
    if (name) weights.set(name === "x-gzip" ? "gzip" : name, /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q) ? Number(q) : 0);
  }
  const plain = weights.get("identity") ?? 0;
  const weightOf = (name: string) => weights.get(name) ?? weights.get("*") ?? 0;
  return ENCODINGS.filter(({ name }) => weightOf(name) > 0 && weightOf(name) >= plain).sort(
    (a, b) => weightOf(b.name) - weightOf(a.name),
  );
};

const exists = (path: string) => Effect.promise(() => Bun.file(path).exists());

/** Serves the build in `root`: the smallest copy each client can read, with the caching its name allows. */
export const dashboardLayer = (root: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* HttpRouter.HttpRouter;
      const hashed = yield* HttpStaticServer.make({ root, cacheControl: IMMUTABLE });
      const pages = yield* HttpStaticServer.make({ root, spa: true, cacheControl: REVALIDATE });

      const serve = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = request.url.split("?")[0] ?? "/";
        const name = path === "/" ? "/index.html" : path;
        // Names as the build writes them. Anything else, such as an SPA route, takes the plain way.
        const type = TYPES[/^\/(?:assets\/)?[\w-][\w.-]*\.([a-z]+)$/.exec(name)?.[1] ?? ""];
        const isHashed = /^\/assets\/[\w.-]+$/.test(path) && (yield* exists(root + path));
        const files = isHashed ? hashed : pages;
        if (!type) return yield* files;

        const copies = yield* Effect.filter(ENCODINGS, ({ extension }) => exists(root + name + extension));
        if (copies.length === 0) return yield* files;
        const encoding = acceptedEncodings(request.headers["accept-encoding"]).find((x) => copies.includes(x));
        // The static server reads the copy as any other file, so its ETag, conditions and ranges are the copy's own.
        const response = yield* encoding
          ? Effect.provideService(files, HttpServerRequest.HttpServerRequest, request.modify({ url: name + encoding.extension }))
          : files;
        const varied = HttpServerResponse.setHeader(response, "vary", "accept-encoding");
        return encoding && (response.status === 200 || response.status === 206)
          ? HttpServerResponse.setHeaders(varied, { "content-type": type, "content-encoding": encoding.name })
          : varied;
      });
      yield* router.add("GET", "/*", serve.pipe(Effect.catch(HttpServerRespondable.toResponse)));
    }),
  );

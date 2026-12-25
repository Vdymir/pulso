import { clip, clipOptional, LIMITS, MAX_METADATA_CHARS, safeRecord } from "./sanitize.js";
import { readJson, type Writer } from "./storage.js";
import { delivered, PulsoClosedError, TimeoutError, type Transport } from "./transport.js";
import type { FeedbackKind, FeedbackPayload, FeedbackResult, Props, StorageAdapter } from "./types.js";
import { backoff, randomId, unref } from "./util.js";

const MAX_QUEUE = 5;
/** A queued submission over ~1 MB drops its screenshot, because mobile storage is small. */
const MAX_QUEUED_BYTES = 1_000_000;
const RETRY_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;
/** After this many timeouts (a slow upload, not a missing network), it retries without the screenshot. */
const ATTEMPTS_WITH_SCREENSHOT = 3;

export interface FeedbackBody {
  id: string;
  kind: FeedbackKind;
  message: string;
  email?: string;
  screenshot?: string;
  userId?: string;
  anonymousId?: string;
  sessionId?: string;
  appVersion?: string;
  platform?: string;
  metadata: Props;
}

class RetryableError extends Error {
  readonly slow: boolean;
  constructor(message: string, slow = false) {
    super(message);
    this.slow = slow;
  }
}

const withoutScreenshot = (body: FeedbackBody): FeedbackBody => {
  const { screenshot: _s, ...rest } = body;
  return { ...rest, metadata: { ...rest.metadata, screenshotDiscarded: true } };
};

export const createFeedback = (opts: {
  transport: Transport;
  storage: StorageAdapter;
  writer: Writer;
  key: string;
  isClosed: () => boolean;
  log: (...args: unknown[]) => void;
}) => {
  let queue: FeedbackBody[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retries = 0;
  let slowAttempts = 0;
  let inflight: Promise<void> | null = null;
  const persist = () => opts.writer.json(opts.key, () => queue);

  const post = async (body: FeedbackBody): Promise<{ id: string }> => {
    const reply = await opts.transport.post("/v1/feedback", body).catch((e: unknown) => {
      if (e instanceof PulsoClosedError) throw e;
      throw new RetryableError(e instanceof Error ? e.message : String(e), e instanceof TimeoutError);
    });
    if (reply.status === 408 || reply.status === 429 || reply.status >= 500) throw new RetryableError(`HTTP ${reply.status}`);
    if (reply.ok && !delivered(reply)) throw new RetryableError("unexpected 2xx response from outside Pulso");
    const data = reply.data as { id?: unknown; message?: unknown } | null;
    if (!reply.ok) {
      throw new Error((typeof data?.message === "string" && data.message) || `Could not send feedback (HTTP ${reply.status})`);
    }
    return { id: typeof data?.id === "string" ? data.id : "" };
  };

  const schedule = (delay?: number) => {
    if (timer || opts.isClosed() || queue.length === 0) return;
    timer = unref(
      setTimeout(
        () => {
          timer = null;
          void flush();
        },
        opts.transport.pausedMs() || (delay ?? backoff(Math.max(retries, 1), RETRY_MS, RETRY_MAX_MS)),
      ),
    );
  };

  /** Retries in order and stops at the first network failure. */
  const flush = (): Promise<void> => {
    if (inflight) return inflight;
    if (timer) clearTimeout(timer);
    timer = null;
    if (opts.isClosed()) return Promise.resolve();
    const paused = opts.transport.pausedMs();
    if (paused) {
      // The remainder is passed on: it may run out before `schedule` reads it again.
      schedule(paused);
      return Promise.resolve();
    }
    const run = (async () => {
      while (queue.length > 0 && !opts.isClosed()) {
        const item = queue[0] as FeedbackBody;
        try {
          await post(item);
          retries = 0;
          slowAttempts = 0;
        } catch (e) {
          if (e instanceof PulsoClosedError) return;
          if (e instanceof RetryableError) {
            // Throttled: not a failure of this upload, so the backoff stays as it was.
            if (!opts.transport.pausedMs()) retries++;
            if (e.slow) slowAttempts++;
            if (slowAttempts >= ATTEMPTS_WITH_SCREENSHOT && item.screenshot !== undefined) {
              slowAttempts = 0;
              queue = queue.map((x) => (x === item ? withoutScreenshot(x) : x));
              await persist();
            }
            schedule();
            return;
          }
          opts.log("server rejected feedback, dropping it", e);
        }
        queue = queue.filter((x) => x !== item);
        await persist();
      }
    })().finally(() => {
      inflight = null;
    });
    inflight = run;
    return run;
  };

  return {
    pending: () => queue.length,
    flush,
    async load() {
      const stored = await readJson(opts.storage, opts.key);
      if (Array.isArray(stored) && stored.length > 0) {
        queue = [...(stored as FeedbackBody[]), ...queue].slice(-MAX_QUEUE);
        schedule(2000);
      }
    },
    build(
      kind: FeedbackKind,
      payload: FeedbackPayload,
      ctx: Omit<FeedbackBody, "id" | "kind" | "message" | "metadata">,
      extra: Props,
    ): FeedbackBody {
      const body: FeedbackBody = {
        id: randomId(),
        kind,
        message: clip(String(payload.message ?? ""), LIMITS.feedbackMessage),
        metadata: { ...safeRecord(payload.metadata, MAX_METADATA_CHARS), ...extra },
      };
      const email = clipOptional(payload.email, LIMITS.email);
      if (email) body.email = email;
      if (payload.screenshot) body.screenshot = payload.screenshot;
      for (const [k, v] of Object.entries(ctx)) if (v !== undefined) (body as unknown as Record<string, unknown>)[k] = v;
      return body;
    },
    async submit(body: FeedbackBody): Promise<FeedbackResult> {
      try {
        const { id } = await post(body);
        if (queue.length > 0) void flush(); // the network works: use it to empty the queue
        return { queued: false, id };
      } catch (e) {
        if (!(e instanceof RetryableError)) throw e;
        opts.log("feedback queued for retry", e);
        const tooBig = body.screenshot !== undefined && JSON.stringify(body).length > MAX_QUEUED_BYTES;
        queue = [...queue, tooBig ? withoutScreenshot(body) : body].slice(-MAX_QUEUE);
        await persist();
        schedule();
        return { queued: true };
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
};

// Feedback side of the client. The module that stores and sends feedback loads on first use.
import type { ClientCore } from "./core.js";
import type { createFeedback } from "./feedback.js";
import { redact } from "./privacy.js";
import { PulsoClosedError } from "./transport.js";
import type { FeedbackKind, FeedbackPayload, Props } from "./types.js";

type Feedback = ReturnType<typeof createFeedback>;

export const createLazyFeedback = (core: ClientCore, ready: () => Promise<void>) => {
  const { options, state, ctx, device, sessions, storage, writer, transport, keys, log } = core;
  let feedback: Feedback | undefined;
  let loadingFeedback: Promise<Feedback> | undefined;
  const getFeedback = () =>
    (loadingFeedback ??= import("./feedback.js")
      .then((module) => {
        if (state.closed) throw new PulsoClosedError();
        return (feedback = module.createFeedback({
          transport,
          storage,
          writer,
          key: keys.feedback,
          isClosed: () => state.closed,
          log,
        }));
      })
      .catch((error) => {
        loadingFeedback = undefined;
        throw error;
      }));

  const submitFeedback = async (kind: FeedbackKind, payload: FeedbackPayload, extra: Props = {}) => {
    if (state.closed) throw new PulsoClosedError();
    await ready();
    const store = await getFeedback();
    if (state.closed) throw new PulsoClosedError();
    const body = store.build(
      kind,
      payload,
      {
        ...(state.userId != null ? { userId: state.userId } : {}),
        ...(state.anonymousId != null ? { anonymousId: state.anonymousId } : {}),
        sessionId: sessions.id,
        ...(ctx.appVersion !== undefined ? { appVersion: ctx.appVersion } : {}),
        ...(ctx.platform !== undefined ? { platform: ctx.platform } : {}),
      },
      { ...(options.redact === false ? extra : redact(extra)), ...(device ? { device } : {}), ctx },
    );
    if (options.redact !== false) body.metadata = redact(body.metadata);
    return store.submit(body);
  };

  return {
    submit: submitFeedback,
    /** Sends what an earlier launch left on the device. */
    load: () => getFeedback().then((store) => store.load()),
    pending: () => feedback?.pending() ?? 0,
    flush: async () => {
      if (feedback && feedback.pending() > 0) await feedback.flush();
    },
    close: () => feedback?.close(),
  };
};

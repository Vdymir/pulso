// An app with a stable update and a newer one in a rollout, three days after it started, and the people of each.
import { makeSigner, otaServer, type Signer } from "./ota.ts";
import type { Config } from "../../src/config.ts";
import { shortId } from "../../src/util.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
let shared: Promise<Signer> | undefined;
/** One key for the whole file: making them is slow. */
export const theSigner = () => (shared ??= makeSigner());

/** Fewer people than an app would ask for, so tests stay fast. */
export const FEW = { minUsers: 100 };
export type Behavior = {
  crash?: number;
  error?: number;
  sessions?: number;
  /** Hours since the last person was seen. */ ago?: number;
};

export const rollout = async (options: Partial<Config> & { percentage?: number | null; stable?: boolean } = {}) => {
  const { percentage = 50, stable: hasStable = true, ...config } = options;
  const signer = await theSigner();
  const server = await otaServer(config);
  const { db, call, clock } = server;
  const appId = await server.createOtaApp(signer);
  const { public_key: key } = db.prepare("SELECT public_key FROM apps WHERE id = ?").get(appId) as { public_key: string };
  const publish = (content: string, share?: number) => server.release(appId, signer, content, {}, "main", share);
  const stable = hasStable ? await publish("stable") : null;
  const candidate = await publish("candidate", percentage ?? undefined);
  const start = clock.now;
  const publishedAgo = (id: string, ago: number) =>
    db.prepare("UPDATE ota_updates SET published_at = ? WHERE id = ?").run(start - ago, id);
  if (stable) publishedAgo(stable, 30 * DAY);
  publishedAgo(candidate, 3 * DAY);

  const base = `/api/apps/${appId}`;
  const ingest = async (events: object[]) => {
    for (let i = 0; i < events.length; i += 200) {
      const batch = { events: events.slice(i, i + 200).map((e) => ({ id: `e-${shortId()}`, ...e })) };
      const res = await server.app.request(`/v1/ingest?key=${key}`, { method: "POST", body: JSON.stringify(batch) });
      const { rejected } = (await res.json()) as { rejected: number };
      if (rejected) throw new Error("Rejected events");
    }
  };
  /** People seen on one update over the last days, where the first ones crash or have an error. */
  const seen = (
    updateId: string,
    prefix: string,
    count: number,
    { crash = 0, error = 0, sessions = 1, ago = 10 }: Behavior = {},
  ) =>
    ingest(
      Array.from({ length: count }, (_, i) => i).flatMap((i) =>
        Array.from({ length: sessions }, (_n, n) => n).flatMap((n) => {
          const at = {
            userId: `${prefix}${i}`,
            sessionId: `${prefix}${i}-${updateId}-${n}`,
            ts: start - (ago + (i % 50)) * HOUR + n * 60_000,
            ctx: { platform: "ios", appVersion: "1.0.0", updateId, channel: "production", runtimeVersion: "1.0.0" },
          };
          const report = (fatal: boolean) => ({
            ...at,
            ts: at.ts + 1_000,
            kind: "error",
            type: "TypeError",
            message: "x",
            fingerprint: "x",
            fatal,
          });
          return [
            { ...at, kind: "session_start" },
            ...(n === 0 && i < crash ? [report(true)] : []),
            ...(n === 0 && i < error ? [report(false)] : []),
          ];
        }),
      ),
    );
  const settings = (body: object) => call(`${base}/release-recommendations/settings`, { method: "PUT", body });
  const list = async () => {
    const { status, body } = await call(`${base}/release-recommendations`);
    if (status !== 200) throw new Error(JSON.stringify(body));
    return body.recommendations as any[];
  };
  /** Everything that an evaluation must leave as it was. */
  const otaState = () =>
    JSON.stringify([
      db.prepare("SELECT * FROM ota_rollouts ORDER BY update_id").all(),
      db.prepare("SELECT * FROM ota_updates ORDER BY id").all(),
    ]);
  return { ...server, appId, base, stable: stable!, candidate, start, publish, publishedAgo, seen, settings, list, otaState };
};
export type Rollout = Awaited<ReturnType<typeof rollout>>;

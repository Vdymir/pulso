// A service with monitors that fall and recover when a test says so, and the notices about it, which go nowhere.
import { Effect } from "effect";
import { fails, monitorServer, SECOND, status, URL_OK } from "./monitors.ts";

export const HOOK = "https://hooks.example.invalid/pulso";
export const HOOK2 = "https://hooks.example.invalid/second";
export const destinations = [
  { id: "hook", name: "Hook", type: "webhook", url: HOOK },
  { id: "second", name: "Second", type: "webhook", url: HOOK2 },
  { id: "issues", name: "Issues", type: "github", repo: "example/app", token: "ghp_0123456789abcdef" },
];
type Options = Parameters<typeof monitorServer>[0] & { settings?: object };

export const watchedService = async (options: Options = {}) => {
  const s = await monitorServer({ destinations, ...options });
  const appId = await s.createApplication("Shop");
  const serviceId = await s.service(appId, "checkout-api");
  await s.tick();
  const { id } = await s.monitor(appId, serviceId, options.settings);
  // The first check, so that the rest fall on whole intervals from the start.
  await s.tick();
  return watch(s, { appId, serviceId, id, settings: options.settings });
};

type Known = { appId: string; serviceId: string; id: string; settings?: object | undefined };
export const watch = (s: Awaited<ReturnType<typeof monitorServer>>, { appId, serviceId, id, settings }: Known) => {
  const base = `/api/apps/${appId}`;
  const notify = async () => {
    s.app.serviceAlerts.tick();
    await Effect.runPromise(s.app.alerts.dispatch(100));
  };
  /** Lets time pass as the server does: a look at the checks each second, and at the notices each 30. */
  const run = async (ms: number) => {
    for (const end = s.clock.now + ms; s.clock.now < end;) {
      s.clock.now += SECOND;
      await s.tick();
      if (s.clock.now % (30 * SECOND) === 0) await notify();
    }
  };
  const up = () => void (s.network.serve = () => status(200));
  const down = (code = 503) => void (s.network.serve = () => status(code));
  const blind = () => void (s.network.serve = () => fails("no_network"));
  const list = async (query = "") => (await s.call(`${base}/service-incidents${query}`)).body;
  const incidents = async () => (await list()).incidents as any[];
  const detail = async (incidentId: string) => (await s.call(`${base}/service-incidents/${incidentId}`)).body;
  const edit = (more: object) => s.call(`${base}/monitors/${id}`, "PUT", { name: "health", url: URL_OK, ...settings, ...more });
  const rule = async (more: object = {}) =>
    (await s.call(`${base}/alerts`, "POST", { name: "Services", kind: "service", destinations: ["hook"], ...more })).body;
  const maintain = (more: object) => s.call(`${base}/maintenance`, "POST", { serviceId, ...more });
  const token = async (scopes: string[], appIds = [appId]) =>
    (await s.call("/api/access/tokens", "POST", { name: `t-${scopes.join("-")}`, scopes, appIds })).body.secret as string;
  /** The kinds of what arrived at a destination, in order. */
  const told = (url = HOOK) => s.mail.sent.filter((x) => x.url === url).map((x) => x.body.kind as string);
  const count = (table: string) => Number((s.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n);
  const known = { appId, serviceId, id, settings };
  return {
    ...s,
    ...known,
    base,
    notify,
    run,
    up,
    down,
    blind,
    list,
    incidents,
    detail,
    edit,
    rule,
    maintain,
    token,
    told,
    count,
  };
};
export type Watched = ReturnType<typeof watch>;

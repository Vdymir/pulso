// Warnings about certificates: a few fixed moments, once for each certificate.
import { expect, it } from "bun:test";
import { markOf } from "../src/service-alert-certificates.ts";
import { watchedService } from "./helpers/incidents.ts";
import { START } from "./helpers/monitors.ts";

const DAY = 86_400_000;
/** A monitor whose last check saw a certificate just now, and what a look at the notices says each time. */
const setup = async (rule: object = {}) => {
  const s = await watchedService();
  await s.rule(rule);
  const save = s.db.prepare(
    `INSERT OR REPLACE INTO monitor_certificates (monitor_id, problem, valid_from, valid_to, fingerprint, redirects, checked_at, since)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
  );
  const sees = (validTo: number | null, more: { problem?: string; fingerprint?: string | null; validFrom?: number } = {}) => {
    const { problem = null, fingerprint = "a", validFrom = START - 60 * DAY } = more;
    save.run(s.id, problem, validTo === null ? null : validFrom, validTo, fingerprint, s.clock.now, s.clock.now);
  };
  const says = async () => {
    const before = s.mail.sent.length;
    await s.notify();
    return s.mail.sent.slice(before).map((x) => x.body.text.split("\n")[0] as string);
  };
  return { ...s, sees, says };
};

it("tells each moment once, from 14 days to the end", async () => {
  const s = await setup();
  const end = START + 20 * DAY;
  const days: number[] = [];
  for (let i = 0; i < 23 * 4; i++) {
    s.sees(end);
    for (const text of await s.says()) {
      days.push(i / 4);
      if (i / 4 === 6) expect(text).toBe("checkout-api (production), health: it expires in 14 days, at 2027-01-17 12:00 UTC");
      if (i / 4 === 20) expect(text).toBe("checkout-api (production), health: it expired");
    }
    s.clock.now += DAY / 4;
  }
  expect(days).toEqual([6, 13, 17, 19, 20]);
});

it("tells only the closest moment when it is seen late, and begins again with the next certificate", async () => {
  const s = await setup();
  s.sees(START + 2 * DAY);
  expect(await s.says()).toHaveLength(1);
  expect(await s.says()).toEqual([]);
  s.clock.now += 2 * DAY - 1;
  s.sees(START + 90 * DAY, { fingerprint: "b" });
  expect(await s.says()).toEqual([]);
  s.clock.now += 80 * DAY;
  s.sees(START + 90 * DAY, { fingerprint: "b" });
  expect(await s.says()).toHaveLength(1);
});

it("counts only the last third of one that is made to last little", () => {
  const of = (life: number, left: number) =>
    markOf({ problem: null, valid_from: START - (life - left) * DAY, valid_to: START + left * DAY }, START);
  expect([of(90, 14), of(90, 15), of(6, 5), of(6, 1), of(30, 9), of(30, 7), of(30, 0)]).toEqual([
    "14",
    null,
    null,
    "1",
    null,
    "7",
    "expired",
  ]);
});

it("says what is wrong with one, also when its dates could not be read, and not twice a day when two take turns", async () => {
  const s = await setup();
  s.sees(null, { problem: "untrusted", fingerprint: null });
  expect(await s.says()).toEqual(["checkout-api (production), health: Pulso does not trust who signs it"]);
  for (let i = 0; i < 8; i++) {
    s.clock.now += DAY / 10;
    s.sees(START + 9 * DAY, { problem: "other_name", fingerprint: i % 2 ? "a" : "b" });
    expect(await s.says()).toHaveLength(i === 0 ? 1 : 0);
  }
});

it("says nothing of a monitor that is paused, was not checked lately or is in maintenance, nor when it is not wanted", async () => {
  const s = await setup();
  s.sees(START + 5 * DAY);
  await s.edit({ paused: true });
  expect(await s.says()).toEqual([]);
  await s.edit({ paused: false });
  const { body: window } = await s.maintain({ endsAt: START + DAY });
  expect(await s.says()).toEqual([]);
  await s.call(`${s.base}/maintenance/${window.id}`, "DELETE");
  s.clock.now += DAY / 24;
  expect(await s.says()).toEqual([]);
  s.sees(START + 5 * DAY);
  expect(await s.says()).toHaveLength(1);

  const quiet = await setup({ certificates: false });
  quiet.sees(START + 5 * DAY);
  expect(await quiet.says()).toEqual([]);
});

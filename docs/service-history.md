# Availability, latency and certificates of your services

English · [Español](service-history.es.md) · [Service monitors](service-monitors.md) · [Protocol](../protocol/monitors.md#history)

Every [monitor](service-monitors.md) keeps how it did over time: how long it was up, how long its answers took, why they failed, and the TLS certificate it saw. Open **Setup › Services**, choose **Results** in a monitor, and look under **History**. You can see 24 hours, 7, 30 or 90 days, or a year. **Show table** gives the same figures as text, and you can download them as CSV.

There is nothing to turn on. A monitor from before this version starts its history with the 20 results that it had. Pulso does not send alerts from any of this yet.

## What availability means

> **Availability** is the time up out of the time that checks observed. **Coverage** is how much of the period they observed.

Each check stands for the time from its result until the next one. If the next one does not come, it stands for one interval, 5% more, the timeout of the monitor and 5 seconds, and after that nobody knows.

| Time           | When                                                                                                        | Counts as              |
| -------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------- |
| Up             | After a check that went well                                                                                | Up                     |
| Down           | After a check that failed, even a single one                                                                | Down                   |
| Could not look | After a check that says something about Pulso and not about the service: no network, DNS or blocked address | Unknown                |
| Paused         | While the monitor is paused                                                                                 | Unknown                |
| Not observed   | Pulso was off, asleep or restarting, `PULSO_MONITORS=off`, or checks came late                              | Unknown                |
| Before         | Before the monitor existed                                                                                  | Not part of the period |

Unknown time is never up or down. That is why the coverage is always next to the availability: 100% of 12% of the month is not a good month, it is a month that nobody watched.

Some consequences:

- **It is a share of time, not of checks.** If you change the interval from 10 minutes to 1, the minutes that follow do not weigh ten times more. The same goes for the checks that you ask for by hand.
- **A shorter interval sees more.** With a check an hour, an outage of 20 minutes may pass unseen, or count as a whole hour.
- **It is not the state of the monitor.** The state needs several failures in a row to be **Down**. Availability counts from the first one.
- **There is no percentage with fewer than 20 checks that say something, or with less than 10% of the period observed.** It would look exact without being so. The times are still there.
- 99.9996% is shown as 99.999%: it never rounds up to 100%.

After a restart nothing is counted twice, and a check that was running does not count.

## When the monitor changes

If you change what it asks for (URL, method, timeout, expected status or text, redirects), its history starts a new part, because it is about something else. The parts are never added together: choose which one to see in **What it asked for**. A new name does not start a new part.

**What changed** lists those edits, new intervals, pauses, and when the monitor became up, down or unknown after a check. It also becomes unknown by itself when results stop coming, which is not in the list but shows as time not observed.

## Time to answer

The **p50** is the time that half of the checks beat, and the **p95** the one that 95% of them beat. They only include checks that went well: a timeout would only measure the timeout.

Each check opens a new connection, so its time includes DNS, connection, TLS, redirects and the answer, measured from your Pulso server. The people who use your app are somewhere else and reuse connections: compare it with itself, not with what they notice.

- Percentiles of a long period come from all its checks. They are not an average of the ones of each day. They may be up to 2.5% off, plus 1 ms for rounding.
- With few checks, the p95 is close to the slowest one.
- The time of each phase is not told apart. A check may try several addresses and follow redirects, so there is no single DNS or connection time to show.

## Certificates

With `https`, Pulso notes the certificate of each check: whether it is valid, its dates, and when it first saw it. A renewal shows as a new date. From 14 days before it expires, or when it is not valid, the list of monitors says so.

| Reason                  | Meaning                                                                          |
| ----------------------- | -------------------------------------------------------------------------------- |
| It expired              | It, or a certificate that signs it, expired. Look at the date to tell them apart |
| It is not valid yet     | Its first day has not come, or the clock of the server is wrong                  |
| It is for another name  | It does not include the host of the URL                                          |
| It is signed by itself  | No authority signed it                                                           |
| Pulso does not trust it | A private authority, or the server does not send the certificates in between     |
| It is not valid         | Any other reason, such as a purpose that is not a web server                     |

- A certificate that is not valid is always a failed check, and the request is never sent.
- If redirects go through several hosts, it is the one that is not valid, or else the one that expires first. Pulso says when it belongs to a redirect.
- With plain `http` there is none. When you change what the monitor asks for, Pulso forgets the old one.
- It is what the last check saw. If several machines answer with different certificates, it may change from one check to the next.
- Pulso keeps the dates and the hash of the certificate, not its names or who issued it.

When a certificate is refused, the connection closes without saying its dates. To know them, Pulso makes one more TLS handshake to the same address that it already checked, sends nothing over it, and closes it. It takes at most 3 seconds within the timeout, counts as a request, and is made at most once an hour while the reason stays the same.

## Days and hours

Hours and days are the ones of UTC, whatever your time zone is, and the charts and the table say so. Clock changes do not make any day longer or shorter. The dates of changes and certificates are in your time. Up to 7 days are shown hour by hour, and longer periods day by day.

## How long it is kept

Whoever runs the server chooses it for all its monitors, from 7 to 1,095 days:

```sh
PULSO_MONITOR_HISTORY_DAYS=365
```

The default is a year. Hours are kept for 9 days, and days for the whole time. Older ones are deleted every hour. Choosing fewer days deletes the rest at the next start, and it cannot be undone.

A monitor takes about 250 KiB a year when it checks every minute, and never much more. The 300 monitors that one server can check every minute take about 75 MiB with a year, and 193 MiB with the three years that are the most. If the disk is small, choose fewer days.

Deleting a monitor, its service or the app deletes its history. [Backups](https://pulso.vdymirlabs.com/docs/deploy/#backups) include it, and after restoring one, the time since the copy shows as not observed. It says nothing about people, so it is not part of the export of a user.

## With the API

```sh
curl -H "authorization: Bearer $PULSO_API_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/monitors/$MONITOR_ID/history?days=30"
```

Any token with the `read` scope can read it. See every field in the [protocol](../protocol/monitors.md#history). AI agents have the `pulso_monitor_history` [MCP tool](mcp-tools.md).

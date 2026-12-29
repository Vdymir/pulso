# Know when Pulso itself is down

English · [Español](external-probes.es.md) · [Service monitors](service-monitors.md) · [Deploy](https://pulso.vdymirlabs.com/docs/deploy/) · [Protocol](../protocol/probes.md)

Pulso tells you when your backend is down, but it cannot tell you that its own server is: a machine that is off sends nothing. A **probe** is a small program on **another machine** that looks at Pulso from outside and tells you by itself.

It is optional. Without a probe nothing changes. It comes with the CLI, needs Node.js 22.13 or Bun 1.5, and neither the source nor the database of Pulso. One probe is enough to be told. It is not a network that watches from all over the world.

## Start a probe

Run it where a failure of the server of Pulso does not reach: another provider, your office or a small computer at home. Not on the same machine, and better not in the same data center.

1. Write where to tell you, in a file that only you can read. It takes the same format as the [alert destinations](alert-destinations.md) of Pulso, with the types `webhook`, `slack`, `discord`, `telegram` and `email`, up to 10:

   ```sh
   (umask 077 && cat > destinations.json <<'JSON'
   [{ "id": "phone", "name": "My phone", "type": "telegram", "botToken": "123456:REPLACE_WITH_YOUR_BOT_TOKEN", "chatId": 123456789 }]
   JSON
   )
   export PULSO_PROBE_DESTINATIONS_FILE="$PWD/destinations.json"
   ```

2. Send a test to each destination:

   ```sh
   npx @vdymirlabs/pulso-cli probe test --endpoint https://pulso.example.invalid
   ```

   A `webhook` gets the same [signed envelope](alert-destinations.md) as the alerts of Pulso, with `pulso` as the ID of the app and the kinds `pulso_down`, `pulso_still_down`, `pulso_recovered` and `test`.

3. Start it, with the address that your apps use, so that it also sees your proxy and your certificate:

   ```sh
   npx @vdymirlabs/pulso-cli probe --endpoint https://pulso.example.invalid
   ```

## What it detects

It asks `GET /health` every minute, give or take 10%, on a new connection each time.

| It says                             | When                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| It did not answer in time           | The server is off, frozen or too busy                                                                   |
| The connection failed               | Nothing listens there, or a firewall refuses it                                                         |
| Its name was not found              | DNS has no address for it                                                                               |
| Its TLS certificate is not valid    | It expired, is for another name, or nobody the machine trusts signed it                                 |
| The server in front of it failed    | The proxy answers with a 5xx because it cannot reach Pulso                                              |
| Its address redirects               | A sign-in page or another address. The probe never follows it                                           |
| Something that is not Pulso answers | A maintenance page or another site                                                                      |
| It cannot read its database         | Pulso answers, but `/health` fails                                                                      |
| Its alerts or monitors stopped      | Pulso answers, but has not finished a round of its alerts in 20 minutes, or looked at its monitors in 5 |

- **Down** needs 3 failures in a row, 20 seconds apart. That is about 2 minutes. The outage begins with the first one.
- **Back** needs 2 good answers in a row, and the outage ends with the first one.
- If it falls again within 30 minutes, you are told, and then "it is back" waits for 30 minutes without failures. A server that goes up and down does not flood you.
- While it is down you get a reminder 1, 6 and 24 hours after the start, and no more.

### When the probe is the one without network

After each failure, the probe looks at a **control**: another address that must answer at that moment. If none does, the failure does not count, and you are not told about an outage that may be yours.

Without `--control`, the controls are the servers that take your messages, such as `api.telegram.org`, without your secret. If those cannot be reached, no message would arrive either. You can choose others, on any server but the one of Pulso. One that answers is enough, with any status:

```sh
npx @vdymirlabs/pulso-cli probe --endpoint https://pulso.example.invalid --control https://example.com,https://example.org
```

It only proves that the probe reaches something. If the problem is on the way between the probe and Pulso, the probe says that Pulso is down although others can reach it.

## Keep it running

### As a service

With `npm install -g @vdymirlabs/pulso-cli`, for systemd in `/etc/systemd/system/pulso-probe.service`:

```ini
[Unit]
Description=Pulso probe
Wants=network-online.target
After=network-online.target

[Service]
DynamicUser=yes
StateDirectory=pulso-probe
LoadCredential=destinations:/etc/pulso-probe/destinations.json
Environment=PULSO_PROBE_DESTINATIONS_FILE=%d/destinations
ExecStart=/usr/bin/env pulso probe --endpoint https://pulso.example.invalid --state /var/lib/pulso-probe/state.json
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

### In a container

The image of Pulso does not include the CLI. Use the one of Bun or Node:

```sh
docker run -d --name pulso-probe --restart unless-stopped \
  -v pulso-probe:/state -v "$PWD/destinations.json:/run/destinations.json:ro" \
  -e PULSO_PROBE_DESTINATIONS_FILE=/run/destinations.json \
  oven/bun:1.5-slim bunx --bun @vdymirlabs/pulso-cli probe \
  --endpoint https://pulso.example.invalid --state /state/probe.json
```

### With cron

`--once` looks until it is sure, tells you if something changed, and ends. The state file joins one run with the next. Cron has a short `PATH` of its own, so say where Node.js and `pulso` are:

```cron
PATH=/usr/local/bin:/usr/bin:/bin
*/5 * * * * PULSO_PROBE_DESTINATIONS_FILE=$HOME/destinations.json pulso probe --once --every 5m --endpoint https://pulso.example.invalid >/dev/null
```

| Exit code | Meaning                                                            |
| --------- | ------------------------------------------------------------------ |
| `0`       | Pulso is up                                                        |
| `2`       | Pulso is down or its alerts stopped                                |
| `3`       | It cannot tell: no network, or it failed only some of the times    |
| `1`       | Wrong settings, another probe has the state, or a message was lost |

### In scheduled CI

Without another machine, a scheduled job can do it. With `--once` you may leave the destinations out: the job fails when Pulso is down, and your CI tells you as with any other failure. That needs a `--control`.

```yaml
name: Pulso probe
on:
  schedule:
    - cron: "*/15 * * * *"
permissions: {}
jobs:
  probe:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: >-
          npx @vdymirlabs/pulso-cli probe --once
          --endpoint https://pulso.example.invalid --control https://example.com
```

It is the weakest option. GitHub starts scheduled jobs late when it is busy, sometimes skips them, and turns them off in public repositories without activity for 60 days. Each job starts without a state, so every run fails until Pulso is back, and nobody says that it is.

## Settings

| Flag             | Default          | Meaning                                                                       |
| ---------------- | ---------------- | ----------------------------------------------------------------------------- |
| `--endpoint URL` | Required         | Address of Pulso. HTTPS, except on the same machine                           |
| `--interval N`   | `60`             | Seconds between looks, 5 to 3600. While it confirms, 20 at most               |
| `--timeout N`    | `10`             | Seconds to wait for an answer, 1 to 60                                        |
| `--failures N`   | `3`              | Failures in a row to say that it is down, 2 to 10                             |
| `--recoveries N` | `2`              | Good answers in a row to say that it is back, 1 to 10                         |
| `--control LIST` | The destinations | HTTPS addresses, separated by commas                                          |
| `--name NAME`    | None             | Goes in the messages, to know which probe it was                              |
| `--state FILE`   | In `~/.pulso`    | What it remembers. Each probe needs its own                                   |
| `--once`         | Off              | Look once and end                                                             |
| `--every TIME`   | `1h`             | With `--once`, how often you run it, such as `15m`. Only Pulso uses it        |
| `--lang en\|es`  | `en`             | Language of what it prints. Each message uses the `locale` of its destination |

| Variable                   | Meaning                                                                        |
| -------------------------- | ------------------------------------------------------------------------------ |
| `PULSO_PROBE_DESTINATIONS` | The JSON with the destinations. Required, except with `--once`                 |
| `PULSO_PROBE_TOKEN`        | The credential to [report to Pulso](#let-pulso-know-about-the-probe). Optional |

Both can come from a file instead: `PULSO_PROBE_DESTINATIONS_FILE` and `PULSO_PROBE_TOKEN_FILE`.

## Pause the messages

Before you update or move Pulso, on the machine of the probe:

```sh
npx @vdymirlabs/pulso-cli probe pause --endpoint https://pulso.example.invalid --for 2h
```

It always has an end, 14 days at most. The probe goes on looking. When the pause ends, it only tells you what is still wrong. `probe resume` ends it sooner, and `probe status` shows it. Pass the same `--state` as the probe, if it has one.

## Let Pulso know about the probe

A probe that dies says nothing either. If it reports to Pulso, Pulso notices, and also shows the outages that the probe saw.

1. As an admin, open **Security**, then **External probes**, and choose **Add probe**. Choose who is told if it stops reporting: they are the alert destinations of the server, except issue trackers.
2. Copy its credential, which is shown once, to a file that only the probe can read. Set `PULSO_PROBE_TOKEN_FILE` to it and restart the probe.

- The probe reports every 5 minutes, or in each run with `--once`.
- It stops reporting for Pulso after missing 3 reports, and never before 15 minutes. You are told once, and again when it is back.
- The time that Pulso was down does not count as silence of the probe.
- When Pulso comes back, the probe sends the outages that it saw. They are shown as what that probe says. They change neither the [history](service-history.md) nor the [incidents](service-incidents.md) of your services, which belong to each app.
- Pulso keeps the last 200 outages of each probe, for as long as `PULSO_MONITOR_HISTORY_DAYS` says.

**Clocks.** The clocks of two machines differ, so the probe sends "so long ago" and Pulso counts back with its own clock. If the clock of the probe is more than 2 minutes off, Pulso says it. The times in the messages of the probe are the ones of its own clock.

## Security

- The credential of a probe (`prb_…`) only sends its own reports. It reads nothing, opens no other route and cannot choose what Pulso requests. Replace it or delete it in **External probes**, and it stops working at that moment. Never give a probe an API token or the admin token: it refuses them.
- Pulso takes one report every 5 seconds from each probe, of 8 KB at most, and only values from closed lists. A stolen credential can make up outages of that probe, or make it look alive.
- The secrets of the destinations stay on the machine of the probe. It does not send them to Pulso, print them, write them in its state or take them as flags, which other users of the machine could read.
- It only uses HTTPS outside its own machine, always checks certificates and never follows redirects.
- `/health` is public. With `?background=1` it adds one word, `ok` or `stalled`, and nothing about what stopped, and [another about the disk](storage.md#see-how-much-it-takes): `ok`, `low` or `full`.

## Limits

- One probe sees from one place. Two probes tell you twice, and Pulso does not compare what they say.
- It only looks at Pulso. Your services are checked by [Pulso itself](service-monitors.md).
- It does not see outages shorter than its interval, nor what happens while its own machine is off.
- It connects directly, and ignores proxy variables such as `HTTPS_PROXY`.
- A message can arrive twice if the probe stops right after sending it. It keeps trying the ones that fail while they are still true.

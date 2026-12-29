# Monitor your backend services

English · [Español](service-monitors.es.md) · [Alerts](alerts.md) · [Deployment context](deployment-context.md) · [Protocol](../protocol/monitors.md)

Tell Pulso which backend services your app uses in each environment, and let it check their URLs. You see in one place whether each one is up, down or unknown, next to the errors of the app, and its [availability, latency and certificate](service-history.md) over time.

When one is down, Pulso writes down an [incident, and can notify you](service-incidents.md).

To see the requests that a service answers, send its [traces with OpenTelemetry](backend-traces.md). **Traces** next to a service opens them.

**What it cannot see.** It checks from the machine where Pulso runs, so it cannot tell when that machine, or its network, is down. For that, run a [probe](external-probes.md) on another machine.

Without monitors, Pulso sends no requests.

## 1. Add a service

Open the app, then **Setup › Services › New service**. You need permission to manage the app: the owner, an admin or a token with the `manage` scope.

- **Name**: the `service.name` that the service has in OpenTelemetry, such as `checkout-api`, so that its telemetry can be matched to it later.
- **Environment**: the same value that your apps send in [`environment`](deployment-context.md), such as `production`.

If two apps use the same backend, add it to both. Each app has its own members and data.

## 2. Add a monitor

Choose **Add monitor** in the service. A URL made for this, such as `/health`, is best: it should be cheap, and fail when what it depends on fails.

| Field                | Default   | Values                                                                                          |
| -------------------- | --------- | ----------------------------------------------------------------------------------------------- |
| URL                  |           | `http` or `https`, without user, query or fragment. Everyone who can see the app can read it    |
| Method               | `GET`     | `GET` or `HEAD`                                                                                 |
| Check                | 60 s      | From 1 minute to 1 day                                                                          |
| Timeout              | 10 s      | From 1 to 30 seconds, for everything: DNS, redirects and body                                   |
| Expected status      | `200-299` | Up to 10 statuses or ranges                                                                     |
| Text it must contain | None      | Up to 200 characters, as written, in the first 64 KiB of an uncompressed UTF-8 body. `GET` only |
| Redirects to follow  | 0         | Up to 3. With 0, the redirect is the answer                                                     |
| Failures to be down  | 3         | Results in a row, from 2 to 10                                                                  |
| Successes to be up   | 2         | Results in a row, from 2 to 10                                                                  |

With the API:

```sh
curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{ "name": "checkout-api", "environment": "production" }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/services"

curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{ "name": "Health", "url": "https://api.example.invalid/health", "expectedText": "\"status\":\"ok\"" }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/services/$SERVICE_ID/monitors"
```

`PUT /api/apps/:appId/monitors/:id` replaces the settings with the ones you send, and the ones you leave out go back to their defaults. Send `"paused": true` to stop the checks and keep the monitor.

## Read the state

| State       | Meaning                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| **Up**      | Enough checks in a row went well                                                                                   |
| **Down**    | Enough checks in a row failed                                                                                      |
| **Unknown** | Pulso cannot say: it was never checked, waits for more results, has no recent ones, or Pulso itself could not look |
| **Paused**  | Nobody checks it                                                                                                   |

**Unknown is not down.** If Pulso has no network or cannot ask DNS, it does not blame your service. This is not perfect: when only part of the network fails, a timeout looks the same from both sides.

**Check now** checks at once. The result counts like any other. You can ask every 15 seconds for one monitor, and 10 times per minute for an app.

AI agents can read all this with the `pulso_list_services`, `pulso_monitor_details` and `pulso_monitor_history` [MCP tools](mcp-service-tools.md). They cannot create or change monitors.

## Private services

By default Pulso only connects to public addresses, on ports 80, 443, 8080 and 8443. Otherwise, anyone who manages an app could use your server to look inside your network.

To monitor an internal service, or another port, whoever runs the server lists it in `PULSO_MONITOR_ALLOW`, separated by commas, and restarts Pulso:

```sh
PULSO_MONITOR_ALLOW=api.internal,db-proxy.internal:9000,10.20.0.0/16
```

| Entry               | Opens                                                |
| ------------------- | ---------------------------------------------------- |
| `api.internal`      | That exact name, at any address and port             |
| `api.internal:9000` | That name, only on that port                         |
| `10.20.0.5`         | That address, with any name and port                 |
| `10.20.0.0/16`      | Every address of the network, with any name and port |

- List as little as you can. Everyone who manages any app of this server can then monitor it, and learn its status codes and whether its body has some text.
- Link-local addresses and the ones where clouds give credentials, such as `169.254.169.254`, stay closed whatever you write.
- Certificates of a private authority work if the process trusts it: set `NODE_EXTRA_CA_CERTS` to its file.
- It cannot be read or changed from the dashboard or the API.

`PULSO_MONITORS=off` turns monitoring off in the whole server. Use it when you open a copy of your database, such as a restored backup, on another machine: otherwise the copy would check your services too.

## Security

A monitor is a request that somebody else chooses and your server sends, so Pulso treats every URL as hostile:

- It checks every address that the name has, and connects to one it checked. A name that changes in between gains nothing.
- It verifies the certificate for the name in the URL, and there is no way to turn that off.
- Each redirect passes the same checks.
- It limits the time, headers and body, and does not decompress.
- It never keeps the body, the headers, the addresses or the text of an error. A failure is one of a short list of reasons.
- Changes and manual checks are in the [audit log](audit-log.md), with the host.

What is left: someone who manages an app can still learn whether a public site answers, and whether a name exists in your internal DNS. Requests carry `User-Agent: Pulso-Monitor` and nothing that says who you are, but they do come from your server's address.

## Limits

- **No custom headers.** A URL that needs a token cannot be monitored. Do not put the token in the path either: the URL is visible.
- 50 services and 50 monitors per app. The server makes at most 300 requests per minute, 20 at once and 5 at once per app. If many services hang at the same time, checks take longer to come, and the state says so.
- One Pulso process per database, as in the rest of Pulso. Two processes would not repeat a check, but each has its own limits.
- Deleting a monitor, a service or the app deletes its results and its history. Its [incidents](service-incidents.md) stay until the app is deleted. [Backups](https://pulso.vdymirlabs.com/docs/deploy/#backups) include all of it.

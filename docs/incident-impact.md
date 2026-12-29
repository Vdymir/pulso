# What happened in your app while a service was down

English · [Español](incident-impact.es.md) · [Incidents](service-incidents.md) · [Service monitors](service-monitors.md) · [Performance](performance.md) · [Protocol](../protocol/incident-impact.md)

A [monitor](service-monitors.md) says that your backend was down. It does not say whether anybody noticed. Open an incident in **Setup › Services** and read **What happened in the app meanwhile**: Pulso compares the people who used the app during the outage with the same hours of the days before.

**It never says that the service caused something.** It says what got worse, what makes that doubtful and what nobody can know from this data.

## Say which requests go to the service

Pulso only knows that a request goes to a service when something says so. It never guesses it from similar names.

1. **Record requests in the app.** In JavaScript, turn on `performance: { instrumentFetch: true }`. On other platforms, use `startRequest`. See [Performance](performance.md). People must also allow performance data.
2. **Send the environment**, such as `production`, the same one that the service has in Pulso.
3. **Do nothing else if the app calls the same host as the monitor.** Its host is used from the start. If it is another one, or several services share it, choose **Link to the app** in the service, and write the hosts, with a path if needed. Pulso shows the hosts that your app called in the last 7 days.
4. **Add up to 3 flows**, such as `checkout_started` to `purchase_completed` within 60 minutes. They show whether fewer people finished what they began.

Changing this needs permission to manage the app (`manage`), and stays in the [audit log](audit-log.md). It also changes the answer of past incidents, because nothing of it is stored.

`api.example.com` with the path `/checkout` matches `/checkout` and `/checkout/:id`, and not `/checkout-old`. Leave the host empty for a web page that calls its own origin, and write a path.

### What can be joined today

| Data                 | Joined to the service by                                                 |
| -------------------- | ------------------------------------------------------------------------ |
| Requests of the app  | Their host and path                                                      |
| Errors and crashes   | Only by time and environment                                             |
| Conversion           | Only by time, environment and the flows that you chose                   |
| Platform and version | They split all of the above                                              |
| Traces               | They are samples of failed requests, seen from the app                   |
| Purchases            | Only by time. They arrive late, and decide nothing                       |
| Country and logs     | Not joined                                                               |
| What the backend did | Only for failed requests that [carried the trace](distributed-traces.md) |

## What each level means

| Level                                                     | What it means                                                                                                                     |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Not known**                                             | There is not enough data. **It does not mean that nobody was affected**                                                           |
| **No rise seen**                                          | There was enough to see a rise of 5 points in failed requests or errors, and there was none. A smaller one may have gone unseen   |
| **Only at the same time**                                 | Errors, crashes or a flow got worse, and nothing ties them to the service                                                         |
| **Seen in its requests**                                  | Requests to the service failed more or were slower, but something else may explain it                                             |
| **Seen in its requests, and clearly more than in others** | The same, and requests to other places did not get as bad, and nothing else known explains it. The strongest one, and not a proof |

Below, **What makes it doubtful** lists the other explanations: it was already high before, it went on after the recovery, every request got worse, there was a release or an external incident, or another service has the same requests. Any of these keeps it from the strongest level.

### Things that look like an impact and are not

- **Errors rise every Saturday night, and the service fell on one.** Pulso compares it with the Saturdays before, and sees nothing unusual.
- **People had a bad network.** Requests to every place fail, not only the ones to your service. The answer says so.
- **You released a version at that hour.** The errors may be from the version. That is why the release is shown and the level stays lower.
- **Errors began ten minutes before the outage.** Something else may have broken both.
- **Nothing arrived from the app.** It looks calm, and it may be that nobody could open it. Silence is never "no rise".

## How it compares

- **When.** From the first failure to the first success, without the time that it was up or that Pulso was not looking. Only the first 24 hours. If the incident is open, up to the last of these moments: 5, 15 and 30 minutes, and 1, 2, 4, 8, 16 and 24 hours. Between them the answer does not change, so looking all the time does not find false alarms.
- **With what.** The same hours of up to 14 days of the last 28: first the same day of the week, and then the newest. Days with another incident, maintenance, an external incident, no data or very different versions are left out, and the page says how many and why.
- **Who.** People, never the number of errors: one person with 500 errors is one person. Each one counts once a day.
- **How sure.** Many things are compared at once, so the ranges are wider than usual. A change counts from 2 points, with 5 people or more behind it, 30 people in the outage and 5 days before. No platform or version with fewer than 30 people is shown.

A slow request is one of a person whose requests took longer, on average, than those of 95 % of people on usual days. A failed one got no answer or a 5xx status.

**How often it is wrong.** In 2,750 simulated outages without any impact, each one looked at ten times, the strongest level never came up. **Seen in its requests** came up in 0.4 to 8 % of them, and **Only at the same time** in 0 to 7 %: the most when days are very different from each other. A platform or version was marked as worse by mistake in up to 10 %, so do not trust one alone. In an outage that made 30 of every 100 people fail, the strongest level came up in 97 % with 300 people, and in 1 % with 60, where it was nearly always **Seen in its requests**. When 5 of every 100 failed, with 300 people, two of every three outages went unseen.

## What is missing

**What cannot be said** lists what is missing. The most common:

| Message                                           | What to do                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Nothing says which requests go to this service    | Choose them with **Link to the app**, or add a monitor                                                 |
| The app sent no request to this service           | Record requests, and check the host. People may also not allow performance data                        |
| Too few people, or too few days                   | Nothing. A small app needs a long outage to show something                                             |
| Usual days are too different from each other      | Nothing. A rise of 5 points cannot be left out                                                         |
| Nothing arrived, or fewer than half of the people | Look at **Sessions**. The people missing may be the ones affected                                      |
| Data may still arrive                             | Come back after 24 hours. People who were offline send their data late, and it counts when it happened |
| The app does not say its environment              | Send it. Until then, all the data without environment is used                                          |
| Some days before were not monitored               | Nothing. The service may have been down on them, and then the comparison is less clear                 |
| Only the first part is measured                   | Nothing. There are more than 40,000 rows of a kind in one day, and the same part of each day is used   |

The [traces of your backend](backend-traces.md) do not change the level either: they are often a sample, and a backend that is down sends none. The incident links to those of that time.

If your requests [carry the trace](distributed-traces.md), **Failed requests in your backends** says how many of them reached a backend. "Not received" does not prove that a request did not arrive, so read it next to how many carried the trace. It looks at 2,000 failed requests at most, and is not shown once the spans of that time have expired.

## From an issue

An [issue](issue-diagnostics.md) shows **Services down at the same time** when it happened during an incident of the last 30 days, with the part of the time that those incidents took. If they took 10 % of the time and had 10 % of the occurrences, that is what chance gives.

None of this changes the status of an issue, the verdict of a [release](release-recommendations.md) or a [fix](issue-verification.md), or notifies anybody. If you decide that the outage explains it, write down an external incident.

## With the API and AI agents

| Route, under `/api/apps/:appId`          | Permission | What it does                                                         |
| ---------------------------------------- | ---------- | -------------------------------------------------------------------- |
| `GET /service-incidents/:id/impact`      | `read`     | The level, what is against it, what is missing and all the numbers   |
| `GET /issues/:issueId/service-incidents` | `read`     | The incidents in which an issue happened                             |
| `GET /services/:id/telemetry`            | `read`     | The requests and flows of a service, and the hosts that the app used |
| `PUT /services/:id/telemetry`            | `manage`   | Changes them. `revision` is the one that you read, 0 the first time  |

```sh
curl -X PUT -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{
    "requests": [{ "host": "api.example.com", "path": "/checkout" }],
    "flows": [{ "from": { "name": "checkout_started" }, "to": { "name": "purchase_completed" }, "withinMinutes": 60 }],
    "revision": 0
  }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/services/$SERVICE_ID/telemetry"
```

Agents read it with `pulso_incident_impact` and `pulso_issue_service_incidents`. See the [MCP tools of services](mcp-service-tools.md).

## Privacy and limits

- It uses only data that people allowed. When you [erase a person](privacy.md) or their data expires, they also leave the answers about the past.
- It shows no person, URL or identifier: hosts and paths are the ones that you chose, and traces are the ones that you already see in **Performance**, and open only with permission to read the app.
- An incident older than the data of the app cannot be measured. By then the answer is **Not known**.
- It says nothing about people who could not open the app, or whose data never arrived.
- One question reads 15 days of data, so it runs apart from the data that your apps send, and the page only asks when you open it or choose **Work it out again**.

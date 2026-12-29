# Incidents, maintenance and notices of your backend

English · [Español](service-incidents.es.md) · [Service monitors](service-monitors.md) · [Alerts](alerts.md) · [Protocol](../protocol/service-incidents.md)

When a [monitor](service-monitors.md) is down, Pulso writes down an **incident**: when it began, what the checks saw, who takes care of it and when it recovered. It can tell you through the same [destinations](alert-destinations.md) as other alerts. See them in **Setup › Services**.

**Nobody is notified until you create a rule.** See [Get notified](#get-notified).

## What an incident is

An incident is one outage of one monitor. Two monitors of a service check different things, and one may recover before the other, so each has its own incident. What falls together is told in one message.

| Moment       | Which one                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| Start        | The first failure in a row, not the check that confirmed it                                             |
| End          | The first success in a row, not the check that confirmed it                                             |
| Seen down    | The time between them, without the time that it was up in between, nor the time that nobody was looking |
| Not observed | Pulso was stopped, asleep, or could not look. It is neither up nor down, and is shown apart             |

The times are the ones of the checks. With one every minute, an outage may have begun up to a minute earlier.

It also keeps the last check that went well, the first and last answers, and how many checks failed for each reason. As in the monitors, it never keeps bodies, headers or addresses.

**If it falls again soon.** When the first new failure comes less than 30 minutes after the recovery, the same incident goes on, and says how many times it did. After that, it is a new one.

**Without a recovery.** Sometimes nobody sees it recover. Then the incident ends at the last failure, and says why:

| What happens                                          | The incident                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| The monitor is paused                                 | Ends                                                              |
| You change what the monitor asks for, such as the URL | Ends. The new target begins from nothing                          |
| The monitor or its service is deleted                 | Ends, and stays in the list with the names it had                 |
| You change a name, the interval or the failures       | Goes on                                                           |
| Pulso restarts, sleeps or loses its network           | Goes on as **unknown** until a check says more                    |
| There are no results for 24 hours                     | Ends. With an interval over 8 hours, it waits for three intervals |
| `PULSO_MONITORS=off`                                  | Stays as unknown                                                  |

**You cannot close one by hand.** That would hide an outage that goes on. To stop its reminders, acknowledge it. If nobody should watch the monitor any more, pause it.

An incident says what the Pulso server saw, not whether your users noticed. That is why it never becomes an [external incident](release-recommendations.md), the kind that people write down and that holds back the verdicts about releases and fixes. If an outage explains the errors of a release, write one down. Its page also shows [what happened in the app meanwhile](incident-impact.md), and how much that says.

## Take care of it

- **Acknowledge** says that you are on it, and stops the reminders. The first person stays, and anybody can withdraw it. An incident that ended cannot be acknowledged.
- **Notes** tell what you found: up to 20 for each incident, of 500 characters. They cannot be edited, only deleted. They are not sent in alerts, but everyone who can see the app can read them, so write no secrets or personal data.

Both need permission to edit the app (`write`), and are in the [audit log](audit-log.md), without the text of the notes.

**Backend traces of that time** opens the [traces](backend-traces.md) that the service sent meanwhile, and **Logs of that time** its [logs](backend-logs.md), if it sends them. They happened at the same time, which does not prove that they are the cause.

## Plan maintenance

A maintenance window keeps Pulso from notifying while you work. Choose **New maintenance**, a whole service or one monitor, and when it ends. It can start now or up to a year ahead, and last up to 14 days. **Times are in UTC**, and the page says so. It needs permission to manage the app (`manage`).

During a window:

- **Checks go on**, and incidents are written down, marked as begun in maintenance.
- **Nobody is notified** of an outage or a certificate. The recovery of an outage that was told before is still told.
- **Availability does not change.** The [history](service-history.md) says what the checks saw, with maintenance or without it.

**If something still fails when the window ends, you are notified** with the first check that fails after it. A failure from before the end is not enough, because the work may have fixed it.

You can change a window until it ends, but not what already passed. **End now** ends one that goes on, and **Cancel** deletes one that did not begin. If two people change the same one, the second is asked to open it again.

## Get notified

In **Setup › Alerts**, create a rule and choose **Backend services** in **Notify on**. It takes any destination except GitHub Issues and Jira, which would leave tickets that nobody closes.

| Setting      | Default           | What it does                                          |
| ------------ | ----------------- | ----------------------------------------------------- |
| Environment  | Every environment | Only the services of that one, such as `production`   |
| Reminders    | On                | While nobody acknowledges it: after 1, 6 and 24 hours |
| Certificates | On                | Warns about [TLS certificates](#certificates)         |

```sh
curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d '{ "name": "Backend", "kind": "service", "destinations": ["slack-alerts"], "environment": "production" }' \
  "https://pulso.example.invalid/api/apps/$APP_ID/alerts"
```

- **One message when it falls, and one when it recovers.** If it ends without a recovery, the message says that nobody knows.
- **At most one message of each kind every 3 minutes**, for each rule and destination. It lists up to 5 monitors and says how many there are.
- **Never a recovery alone.** If a destination refused the message of the outage, it does not get the recovery. If the message was still waiting for a retry and the service recovered, only the recovery is sent, with both times.
- **While it goes up and down**, you hear that it fell, recovered and fell again. After that, the recovery is told once it lasts 30 minutes.
- A short outage that ends before its message is ready is not told. It is in the list.
- A new rule tells at once what is down now.

Messages go out every 30 seconds and are retried [like the others](alerts.md#delivery-deduplication-and-retries). A restart repeats nothing and forgets nothing.

### Certificates

A rule warns 14, 7, 3 and 1 days before a certificate expires, when it expires, and when it is [not valid](service-history.md). Each is told once for each certificate, and a new certificate begins again. A certificate that is made to last little is only told in the last third of its life. Nothing is said of monitors that are paused, in maintenance or without recent checks.

## What Pulso cannot tell

**Pulso cannot tell you that its own machine or network is down**, because it is the one that sends the messages. An [external probe](external-probes.md), on another machine, can. When it comes back:

- Every monitor is checked within a minute, and what is down is told then.
- An incident that was open goes on, or ends with the first success. The time in between shows as not observed.
- Messages that were waiting are sent, unless they are no longer true.

## With the API and AI agents

| Route, under `/api/apps/:appId`                          | Permission | What it does                                                                                    |
| -------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| `GET /service-incidents`                                 | `read`     | The open ones first. `state`, `monitor`, `limit` (1–50), `before`, `from` and `to` are optional |
| `GET /service-incidents/:id`                             | `read`     | One, with its timeline, maintenance and notices                                                 |
| `GET /service-incidents/:id/impact`                      | `read`     | [What happened in the app meanwhile](incident-impact.md)                                        |
| `PUT` or `DELETE /service-incidents/:id/acknowledgement` | `write`    | Acknowledges it, or withdraws that                                                              |
| `POST /service-incidents/:id/notes`                      | `write`    | `{ "text": "…" }`                                                                               |
| `DELETE /service-incidents/:id/notes/:noteId`            | `write`    | Deletes a note                                                                                  |
| `GET /maintenance`                                       | `read`     | What goes on, what is planned and the last 50 that ended                                        |
| `POST /maintenance`, `PUT` or `DELETE /maintenance/:id`  | `manage`   | Creates, changes, or ends and cancels a window                                                  |

This starts an hour of maintenance now, such as before a deployment:

```sh
curl -X POST -H "authorization: Bearer $PULSO_API_TOKEN" -H "content-type: application/json" \
  -d "{ \"serviceId\": \"$SERVICE_ID\", \"endsAt\": $(( ($(date +%s) + 3600) * 1000 )), \"note\": \"Deployment\" }" \
  "https://pulso.example.invalid/api/apps/$APP_ID/maintenance"
```

Agents can read all of it with the `pulso_list_service_incidents`, `pulso_service_incident` and `pulso_list_maintenance` [MCP tools](mcp-service-tools.md). They cannot acknowledge, write notes or plan maintenance: the first says that a person is on it, and the last one silences messages.

## How long it is kept

Incidents and windows that ended are kept as long as the history of the monitors, `PULSO_MONITOR_HISTORY_DAYS`, a year by default. An app keeps its newest 2,000 incidents that ended, and 500 windows. Open incidents are never deleted. An incident keeps the 60 newest changes of its timeline, besides the notes.

Deleting the app deletes them all, and [backups](https://pulso.vdymirlabs.com/docs/deploy/#backups) include them. If you restore a copy on another machine, set `PULSO_MONITORS=off`, or it will also send messages.

**When you update from a version without incidents**, Pulso opens one for each monitor that is already down. If it no longer has the first failure, it says that it began then **or before**. No message is sent, because there is no rule for services yet.

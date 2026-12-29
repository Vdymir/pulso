# Logs of your backends

English · [Español](backend-logs.es.md) · [Traces of your backends](backend-traces.md) · [From the app to the backend](distributed-traces.md) · [Protocol](../protocol/backend-logs.md)

Search what your backend wrote when something failed, next to its traces, its incidents and the apps that use it. Your backend sends its logs with [OpenTelemetry](https://opentelemetry.io/), so there is no Pulso SDK to install in it.

It is made for finding out what happened in the last days. It is not an archive of everything that your servers write.

It is off until you allow a credential to write logs. **Logs often have personal data and secrets**, so read [what is kept](#what-is-kept-and-what-is-not) before you turn it on.

## 1. Allow a credential to write logs

Open the app, then **Setup › Services › Logs of your backends**. Create a credential, or choose **Change** in one that you have. You need permission to manage the app. Credentials from before this feature write only traces until you change them.

- **Store logs from this level**: `Warning and worse` by default. Most servers write many times more `info` than all the rest, and nobody looks for it later. What is left out is counted, so you see how much it is.
- **What stays of the text**: see [below](#what-stays-of-the-text).

## 2. Send logs

### From a Node.js backend

If you already [send traces](backend-traces.md#from-a-nodejs-backend), change one variable:

```sh
export OTEL_LOGS_EXPORTER=otlp
```

If not, install the instrumentation:

```sh
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
```

Then start your backend with these variables:

```sh
export OTEL_SERVICE_NAME=checkout
export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=production,service.version=1.2.3"
export OTEL_EXPORTER_OTLP_ENDPOINT=https://pulso.example.invalid
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_COMPRESSION=gzip
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20otlp_REPLACE_WITH_YOUR_CREDENTIAL"
export OTEL_LOGS_EXPORTER=otlp
export OTEL_METRICS_EXPORTER=none
node --require @opentelemetry/auto-instrumentations-node/register server.js
```

If the credential may only write logs, add `OTEL_TRACES_EXPORTER=none`.

What it sends depends on how your code writes logs:

| Your code uses                                  | What you need                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| [Pino](https://getpino.io/) or Bunyan           | Nothing else                                                           |
| [Winston](https://github.com/winstonjs/winston) | `npm install @opentelemetry/winston-transport`                         |
| `console.log`                                   | It is not sent. Use one of those, or a Collector that reads the output |

A log that is written while a request is answered carries the trace of that request by itself, and Pulso links both.

### From a Collector

The [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) receives the logs of all your backends and sends them together. With the [configuration for traces](backend-traces.md#from-a-collector), add a second pipeline that uses the same exporter:

```yaml
service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [otlp_http/pulso]
```

Keep the `sending_queue` of that example, with its `max_size`. If Pulso does not answer, the Collector keeps the logs and sends them later.

Filter in the Collector what must never leave your servers. What it does not send, Pulso cannot store by mistake:

```yaml
processors:
  filter/warnings-and-worse:
    error_mode: ignore
    logs:
      log_record:
        - severity_number != 0 and severity_number < SEVERITY_NUMBER_WARN
```

Add it to the pipeline with `processors: [filter/warnings-and-worse]`.

OpenTelemetry has [SDKs for other languages](https://opentelemetry.io/docs/languages/). `http/protobuf` is what matters: Pulso does not take JSON or gRPC.

## 3. Search

**Logs of your backends** has:

- **Most common messages**: similar logs together, with how many there were. Begin here. Select one to see its logs.
- **Logs**: the newest first, 50 at a time. Open one to see its logger, its version, the type of its error and its trace.
- **Reception**: when the last logs arrived, what was left out by its level, what was not stored and why, and the space that is left.

You can search by text, level, environment, service and time. **Text** finds the logs that have all the words, in any order, in the message, the logger, the event or the type of the error. Capital letters are the same as small ones, except in letters such as `Ñ`. There are no patterns: `%`, `*` or quotes are just that. It looks for what was stored, so with the default text you cannot search for an order number.

A search reads up to 500,000 logs, or for about a second and a half. When there are more, it says from when it looked, and **Go on looking further back** continues.

These places link to the logs that go with them:

- A **trace** has a link to its logs, and each log to its trace. The trace may not be there, if it was not in the [sample](backend-traces.md#send-only-a-part-sampling).
- A **service** links to its logs, and an [incident](service-incidents.md) to the ones of that time. Both need the same name and environment in Pulso and in OpenTelemetry. They happened at the same time, which does not prove that they are the cause.

Agents can search too, with the [MCP tools](mcp-service-tools.md).

## What is kept, and what is not

| Kept                                          | Never stored                                                       |
| --------------------------------------------- | ------------------------------------------------------------------ |
| A cleaned text, unless you choose none        | The original text                                                  |
| Level, time, service, environment and version | Stack traces, and anything after the first line                    |
| Name of the logger and of the event           | All the other attributes and fields, also yours, such as `user_id` |
| Type of the error, such as `TypeError`        | Structured bodies. Only their `message` or `msg` is read           |
| IDs of the trace and the span                 | Machine, process, container and other details of where it runs     |

### What stays of the text

A text is free: people write emails, tokens, addresses and SQL in it. Pulso takes its first line, cleans it and stores only the result. You choose how much stays:

| Choice                         | `Order 4512 of user ana failed: no answer from 10.0.0.7` stays as | Choose it when                                                         |
| ------------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Without its variable parts** | `Order [n] of user [redacted] failed: no answer from [ip]`        | Almost always. It is the default                                       |
| **The whole message, cleaned** | `Order 4512 of user ana failed: no answer from [ip]`              | You need the numbers and the names, and you have a reason to keep them |
| **Nothing**                    |                                                                   | The level, the logger, the type of the error and the trace are enough  |

All of them, also the whole message, lose what looks like an email, a card, a phone, an IP address, a token, a password, the user of a path such as `/home/ana`, the values of SQL and the parameters of a URL. That happens even if the app turned the [scrubbing](privacy.md#extra-keys-and-turning-scrubbing-off) off. The extra keys of the app apply too.

**It cannot recognize everything.** In `Ana Pérez cancelled the order`, the name is one more word, and it stays with any choice but **Nothing**. A secret with an unknown shape stays too. The real protection is not to write personal data in your logs: write `payment failed`, and leave the person to the trace.

The words that it knows before a name, such as `user` or `customer`, are in English.

A change of these settings applies to what comes from then on. What was stored stays as it was until it expires.

### Whose data it is

The consent that people give in your app says nothing about what your backend writes about them. You decide whether to send it and on what basis.

**Erasing a person.** Pulso finds the logs of the requests of a person by their [trace](distributed-traces.md), when your app and your backend are joined. Erasing the person removes the trace and the message of those logs, and leaves the text without its variable parts. Late logs of the same traces come in the same way. The [export](privacy.md#access-portability-and-erasure-requests) of a person has those logs too, in `backendLogs`.

**What it cannot find.** A log without a trace, or whose text has a name, does not say whose it is. Look for it with the search. Pulso cannot delete one single log: it expires in a few days, or you delete the whole app. Backups keep their copies until they rotate.

## Limits

| What                               | Limit                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- |
| Size of a request                  | 8 MiB, and 16 MiB once decompressed                                                                 |
| Logs in a request                  | 20,000. The rest is not stored                                                                      |
| Logs per minute                    | 300,000 in the server, also counting the ones left out. An app can use half, a credential a quarter |
| Requests at once                   | 8, and 4 for each credential. They are not the ones of the traces                                   |
| Services of an app, by environment | 50                                                                                                  |
| Different messages of a service    | 1,000, half of them for errors. The rest go together as `(other messages)`                          |
| Text of a log                      | 300 characters without its variable parts, 500 with them                                            |

Whoever runs the server can change these:

| Variable                       | Default  | Purpose                                                           |
| ------------------------------ | -------- | ----------------------------------------------------------------- |
| `PULSO_LOGS`                   | `on`     | `off` takes no logs, whatever the credential                      |
| `PULSO_LOG_RECORDS_PER_MINUTE` | `300000` | Logs per minute of the whole server, from 1,000 to 10,000,000     |
| `PULSO_LOG_DAYS`               | `3`      | Days that logs are kept, from 1 to 90                             |
| `PULSO_LOG_MAX_MB`             | `1024`   | Space that they may take, from 10 to 1,000,000. It is an estimate |

A log takes about 130 bytes, and about 210 with its whole message, so 1,024 MB hold about 8 million: 30 per second for 3 days. From 90% of the space on, only errors are stored, and when it is full nothing more is, until the oldest expire. The dashboard says so. While another app may also write logs, each one can use half. Traces have their own space, and neither takes the one of the other.

Logs are in [a file of their own](storage.md), which backups leave out unless you ask for it. They are deleted with the app. When the disk is almost full, only errors are stored, and then nothing, before the data of the apps is refused.

If a proxy in front of Pulso limits the size of requests, let it take 8 MiB in `/v1/logs`. See [Traces and logs of backends](https://pulso.vdymirlabs.com/docs/deploy/#traces-and-logs-of-backends) in the deployment guide.

## When a log comes twice

OpenTelemetry sends a batch again when it gets no answer, and a log has no ID that says that it is the same. Pulso remembers each request for an hour, and does not store the same one twice, not even when only a part of it was stored. The reception counts them as **Sent again**.

You may still see a log twice when a Collector groups the logs in another way before it tries again, when two Collectors send the same ones, or after more than an hour. Pulso prefers a log twice to a log lost. A log without any time is always stored, because two equal ones may be two.

## If nothing arrives

Look at **Reception of logs** first. If it says nothing at all, the requests do not get to Pulso with a valid credential. In Node.js, `OTEL_LOG_LEVEL=info` shows what the exporter does. The Collector writes the answer of Pulso in its own log.

| What you see                           | Solution                                                                                                                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401                                    | The credential is wrong, replaced or revoked. Check the `Bearer%20` in `OTEL_EXPORTER_OTLP_HEADERS`                                                                                                                                    |
| 403                                    | The credential may not write logs: choose **Change**. Or the server has `PULSO_LOGS=off`                                                                                                                                               |
| 404 or a web page                      | `OTEL_EXPORTER_OTLP_ENDPOINT` is the address of Pulso, without `/v1/logs`                                                                                                                                                              |
| 413                                    | A smaller batch, or a proxy with a lower limit than Pulso                                                                                                                                                                              |
| 415                                    | Set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, and gzip or no compression                                                                                                                                                            |
| 429                                    | Too many logs. Filter the lower levels in your logger or in the Collector                                                                                                                                                              |
| 503                                    | The reception says which: too many requests at once (lower `num_consumers`), a [full disk](storage.md#when-the-disk-fills-up) or a [file that cannot be used](storage.md#if-the-file-cannot-be-used). The sender tries again by itself |
| Logs are counted under their level     | It is what you chose. Store them from a lower level if you need them                                                                                                                                                                   |
| Logs **without a level**               | The logger does not send one, so they count as `info`. Set it in the logger, or store from `info`                                                                                                                                      |
| Logs of another environment or service | Make `deployment.environment.name` and `service.name` the same as in the credential                                                                                                                                                    |
| Logs without `service.name`            | Set `OTEL_SERVICE_NAME`, or choose the service in the credential                                                                                                                                                                       |
| A log says that it had no valid time   | The logger sends none, or its clock is over an hour ahead. Pulso uses when it was collected, or when it arrived                                                                                                                        |
| A log has no trace                     | It was written outside a request, or before the instrumentation was loaded                                                                                                                                                             |
| A log has no text                      | You chose to store none, or its body is structured and has no `message` or `msg`                                                                                                                                                       |

## What it does not do yet

- It sends no alerts about logs.
- It takes no metrics.
- It does not add the logs of a browser or a phone. For those, use the [SDK](sdk.md).

# Traces of your backends

English · [Español](backend-traces.es.md) · [Logs of your backends](backend-logs.md) · [Service monitors](service-monitors.md) · [Performance of your apps](performance.md) · [Protocol](../protocol/backend-traces.md)

See how long each request to your backend takes, which ones fail and where the time goes, next to the apps that use it. Your backend sends its traces with [OpenTelemetry](https://opentelemetry.io/), the open standard, so there is no Pulso SDK to install in it.

A **trace** is the path of one request. It is made of **spans**: the request that comes in, the query to the database, the call to another service.

It is off until you create a credential. Nothing changes in your apps or in their figures.

## 1. Create a credential

Open the app, then **Setup › Services › Traces of your backends › New credential**. You need permission to manage the app.

- **Environment**: spans that say another one are not stored, so a test server cannot write in production.
- **Service**: the `service.name` of the backend. Leave it empty for a Collector that sends several.

The secret starts with `otlp_` and is shown once. It only writes, for that app: traces, and [logs](backend-logs.md) if you allow it. Never put it in an app or a web page: the route does not accept browsers.

## 2. Send traces

### From a Node.js backend

Install the instrumentation, which knows HTTP, Express, PostgreSQL and many others:

```sh
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
```

Start your backend with these variables. You do not have to change its code:

```sh
export OTEL_SERVICE_NAME=checkout
export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=production,service.version=1.2.3"
export OTEL_EXPORTER_OTLP_ENDPOINT=https://pulso.example.invalid
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_COMPRESSION=gzip
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20otlp_REPLACE_WITH_YOUR_CREDENTIAL"
export OTEL_METRICS_EXPORTER=none
export OTEL_LOGS_EXPORTER=none
node --require @opentelemetry/auto-instrumentations-node/register server.js
```

The last two variables turn off metrics, which Pulso does not take, and logs, which need [your permission](backend-logs.md) first. The `%20` is a space.

OpenTelemetry has [SDKs for other languages](https://opentelemetry.io/docs/languages/), and most read the same variables. `http/protobuf` is what matters: Pulso does not take JSON or gRPC.

### From a Collector

The [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) receives the traces of all your backends, also with gRPC, and sends them together. It keeps them for a while if Pulso does not answer, and only the Collector needs the credential.

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:4318
exporters:
  otlp_http/pulso:
    endpoint: https://pulso.example.invalid
    headers:
      Authorization: Bearer ${env:PULSO_BACKEND_CREDENTIAL}
    sending_queue:
      num_consumers: 2
      batch:
        flush_timeout: 5s
        min_size: 2000
        max_size: 5000
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [otlp_http/pulso]
```

Keep `max_size`: without it a batch has no limit. Pulso takes up to 4 requests at once from each credential, so 2 consumers are enough. Older versions of the Collector call this exporter `otlphttp`.

Port 4318 is the usual one of OpenTelemetry and also the one of Pulso. On the same machine, use another one for the Collector.

## 3. Look at them

In **Traces of your backends** you find:

- **Operations**: how many there were, how many failed, and the time under which 50, 95 and 99% of them took. Select one to see its traces.
- **Traces**: up to 50, the newest or the slowest, by service, environment, time, duration and errors. Select one to see its spans.
- **Reception**: when the last spans arrived, what was not stored and why, and the space that is left.

Each service has a link to its traces, and each [incident](service-incidents.md) one to the traces of that time. Both work when the service in Pulso has the same name and environment as in OpenTelemetry. Pulso does not add services for you.

To see each request of your app together with what your backend did, [join both sides](distributed-traces.md).

Agents can read all this with the [MCP tools](mcp-service-tools.md).

## Send only a part: sampling

With much traffic, a part of the traces says almost the same and costs less. Decide it in the SDK or the Collector, where a trace is kept or dropped whole. Pulso keeps everything that it takes.

**In the Collector, the same share of everything.** Best if you want to know how many requests there were, because it writes its rate in each span and Pulso can estimate the total:

```yaml
processors:
  probabilistic_sampler:
    mode: proportional
    sampling_percentage: 10
```

**In the Collector, after seeing the trace.** Best to investigate, because it keeps all the errors and slow requests:

```yaml
processors:
  tail_sampling:
    decision_wait: 10s
    policies:
      - name: errors
        type: status_code
        status_code: { status_codes: [ERROR] }
      - name: slow
        type: latency
        latency: { threshold_ms: 1000 }
      - name: some-of-the-rest
        type: probabilistic
        probabilistic: { sampling_percentage: 10 }
```

Add the one that you choose to the pipeline, as `processors: [probabilistic_sampler]` or `processors: [tail_sampling]`. `tail_sampling` comes in the `contrib` version of the Collector. All the spans of a trace must go through the same Collector.

**In the SDK.** The simplest, without a Collector:

```sh
export OTEL_TRACES_SAMPLER=traceidratio
export OTEL_TRACES_SAMPLER_ARG=0.1
```

In a service that only your own backends call, use `parentbased_traceidratio`, so that it keeps the same traces as they do. Do not use it where your apps or other people call: it keeps every request that [asks for it](distributed-traces.md#sampling-check-this-before-you-publish), whatever the number says.

### What the figures mean then

| The table says             | Why                                                                                        | What you can trust                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `1,234`                    | Every span says that nothing was left out                                                  | The count and the times                                                    |
| `about 11,800, from 1,180` | Every span says its rate                                                                   | An estimate. The times count each span for the ones that it stands for     |
| `1,234 arrived`            | Some span does not say its rate. The SDK for Node.js never does, with or without a sampler | Only that they arrived. Errors and times are of those, not of your traffic |

With `tail_sampling`, errors and slow requests are more common in Pulso than in your backend. Do not read an error rate from it.

## What is kept, and what is not

OpenTelemetry collects more than you may expect: SQL, addresses, headers and sometimes users. Pulso reads a short list and drops everything else before storing it.

| Kept                                                         | Never stored                                                   |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| Name, kind, start, duration and whether it failed            | The message of an error, exceptions and their stack            |
| Service, environment and version                             | Machine, process, container and other details of where it runs |
| HTTP method, route and status                                | URLs, query strings, headers, cookies and bodies               |
| Type of the error, such as `TypeError`                       | Addresses and browsers of the clients                          |
| Database, operation and table                                | SQL and its values                                             |
| Host and port of what your backend calls                     | User IDs and any other attribute, also yours                   |
| Queue or RPC system, destination, service, method and status | Events and links between traces                                |

Names are cleaned too: `GET /users/42?token=x` becomes `GET /users/:id`, and a whole SQL statement only its verb and table. The [extra keys](privacy.md#extra-keys-and-turning-scrubbing-off) of the app drop the attributes that contain them. Cleaning cannot recognize everything, so do not put personal data in the name of a span or a route.

**Who is responsible.** The consent that people give in your app is about your app. It says nothing about what your backend records of their requests, and Pulso cannot know it. You decide whether to send it and on what basis.

**Erasing a person.** Pulso keeps no user in these spans. It only knows the ones that continued a request of your app, when you [join both sides](distributed-traces.md#privacy): those are in the export of the person, and erasing them breaks the link. It cannot find the rest. All of them expire in a few days.

## Limits

| What                                       | Limit                                                                  |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| Size of a request                          | 8 MiB, and 16 MiB once decompressed                                    |
| Spans in a request                         | 20,000. The rest is not stored                                         |
| Spans per minute                           | 600,000 in the server. An app can use half, and a credential a quarter |
| Requests at once                           | 8, and 4 for each credential                                           |
| Services of an app, by environment         | 50                                                                     |
| Different names of operations in a service | 1,000. The rest go together                                            |
| Credentials of an app                      | 20                                                                     |

Whoever runs the server can change these:

| Variable                       | Default  | Purpose                                                           |
| ------------------------------ | -------- | ----------------------------------------------------------------- |
| `PULSO_TRACES`                 | `on`     | `off` takes no traces, whatever the credential                    |
| `PULSO_TRACE_SPANS_PER_MINUTE` | `600000` | Spans per minute of the whole server, from 1,000 to 10,000,000    |
| `PULSO_TRACE_DAYS`             | `7`      | Days that spans are kept, from 1 to 90                            |
| `PULSO_TRACE_MAX_MB`           | `2048`   | Space that they may take, from 10 to 1,000,000. It is an estimate |

A span takes about 185 bytes, so 2,048 MB hold about 11 million: 18 per second for 7 days. When the space is full, nothing more is stored until the oldest expire, and the dashboard says so. While another app also has a credential, each one can use half.

Spans are in [a file of their own](storage.md), which backups leave out unless you ask for it. They are deleted with the app. When the disk is almost full, they are refused before the data of the apps.

If a proxy in front of Pulso limits the size of requests, let it take 8 MiB in `/v1/traces`. nginx takes 1 MB by default. See [Traces and logs of backends](https://pulso.vdymirlabs.com/docs/deploy/#traces-and-logs-of-backends) in the deployment guide.

## Replace or revoke a credential

**New secret** gives another one, and the current one works for 24 more hours. The table says whether somebody still uses it. If the secret leaked, choose **Revoke** and create another credential: it stops at once, and its spans stay.

## If nothing arrives

Look at **Reception of traces** first: it says what was not stored in the last 7 days. If it says nothing at all, the requests do not get to Pulso with a valid credential. In Node.js, `OTEL_LOG_LEVEL=info` shows what the exporter does. The Collector writes the answer of Pulso in its own log.

| What you see                            | Solution                                                                                                                                                                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401                                     | The credential is wrong, replaced or revoked. Check the `Bearer%20` in `OTEL_EXPORTER_OTLP_HEADERS`                                                                                                                                    |
| 403                                     | The server has `PULSO_TRACES=off`, or the credential may only write logs                                                                                                                                                               |
| 404 or a web page                       | `OTEL_EXPORTER_OTLP_ENDPOINT` is the address of Pulso, without `/v1/traces`                                                                                                                                                            |
| 413                                     | A smaller batch, or a proxy with a lower limit than Pulso                                                                                                                                                                              |
| 415                                     | Set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, and gzip or no compression                                                                                                                                                            |
| 429                                     | Too many spans. Send a sample                                                                                                                                                                                                          |
| 503                                     | The reception says which: too many requests at once (lower `num_consumers`), a [full disk](storage.md#when-the-disk-fills-up) or a [file that cannot be used](storage.md#if-the-file-cannot-be-used). The sender tries again by itself |
| Spans of another environment or service | Make `deployment.environment.name` and `service.name` the same as in the credential                                                                                                                                                    |
| Spans without `service.name`            | Set `OTEL_SERVICE_NAME`, or choose the service in the credential                                                                                                                                                                       |
| Spans from the future, or too old       | The clock of that machine is wrong, or a queue waited for days                                                                                                                                                                         |
| Every operation is called `GET`         | The instrumentation of your framework is missing, and it is the one that knows the route                                                                                                                                               |
| A span without the one that started it  | It may still arrive. Or the caller is an app without [consent or header](distributed-traces.md#when-one-side-is-missing), or a service that does not send its traces here                                                              |

## What it does not do yet

- The [impact of an incident](incident-impact.md) says how many failed requests have these spans, but does not use them to decide its level. They are often a sample, and a backend that is down sends none.
- It takes no metrics, and sends no alerts about traces or logs.

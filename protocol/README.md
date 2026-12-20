# Pulso Protocol v1

The OpenAPI 3.1 document uses JSON syntax, a subset of YAML. Generate the standalone JSON Schemas with Node 22.18+ using `node protocol/generate.mjs`. The schemas describe client requests. Existing clients may omit the SDK descriptor. Event variants cover tracking, screens, sessions, identity, aliases, errors and performance.

POST UTF-8 JSON over HTTPS with the public key in the key query parameter or x-pulso-key header. Use Unix milliseconds and stable, globally unique IDs across retries. Keep identity in the body. A batch contains up to 200 events and at most 1,000,000 bytes. Optional gzip uses gzip=1 and the same inflated limit. Invalid envelopes return 400. Inside a valid envelope the server validates each event independently. A 200 acknowledges the entire batch including rejected rows. Counts describe validation, not unique inserts. Retry network failures, 408, 429 and 5xx with backoff. Split oversized batches. Never retry accepted rows with fresh IDs.

Flags use a string context and optional etag in the body. Keep cached values scoped to that context. Feedback accepts a message that is nonempty after trimming. Screenshots have an 8,000,000 character limit. The feedback envelope limit is 10 MB. Use opaque IDs and clear cached identity on logout. RevenueCat amounts come from server webhooks only.

## Campaign attribution

Clients report where an app open came from with a `track` event named `campaign_open`. Its props may contain only `source`, `medium`, `campaign`, `term` and `content`, the `utm_*` query parameters without their prefix. Each value is a string, trimmed and cut to 100 characters. Drop values that contain `://`, `@`, `?`, `&` or `=`, and skip the event when source, medium and campaign are all missing. Never send the URL, referrer, click IDs or super properties with it. Send it only with analytics consent, in the current session, like any other `track` event. The server applies the same rules and stores nothing else from this event. Older servers store it as an ordinary event.

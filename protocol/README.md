# Pulso Protocol v1

The OpenAPI 3.1 document uses JSON syntax, a subset of YAML. Generate the standalone JSON Schemas with Node 22.18+ using `node protocol/generate.mjs`. The schemas describe client requests. Existing clients may omit the SDK descriptor. Event variants cover tracking, screens, sessions, identity, aliases, errors and performance. Performance events may carry W3C trace context (`traceId`, `spanId`, `parentSpanId`, `status`) so spans from one operation form a tree; see the changelog for reserved span names.

POST UTF-8 JSON over HTTPS with the public key in the key query parameter or x-pulso-key header. Use Unix milliseconds and stable, globally unique IDs across retries. Keep identity in the body. A batch contains up to 200 events and at most 1,000,000 bytes. Optional gzip uses gzip=1 and the same inflated limit. Invalid envelopes return 400. Inside a valid envelope the server validates each event independently. A 200 acknowledges the entire batch including rejected rows. Counts describe validation, not unique inserts. Retry network failures, 408, 429 and 5xx with backoff. Split oversized batches. Never retry accepted rows with fresh IDs.

Flags use a string context and optional etag in the body. Keep cached values scoped to that context. Feedback accepts a message that is nonempty after trimming. Screenshots have an 8,000,000 character limit. The feedback envelope limit is 10 MB. Use opaque IDs and clear cached identity on logout. RevenueCat amounts come from server webhooks only.

## Campaign attribution

Clients report where an app open came from with a `track` event named `campaign_open`. Its props may contain only `source`, `medium`, `campaign`, `term` and `content`, the `utm_*` query parameters without their prefix. Each value is a string, trimmed and cut to 100 characters. Drop values that contain `://`, `@`, `?`, `&` or `=`, and skip the event when source, medium and campaign are all missing. Never send the URL, referrer, click IDs or super properties with it. Send it only with analytics consent, in the current session, like any other `track` event. The server applies the same rules and stores nothing else from this event. Older servers store it as an ordinary event.

## Native stack frames

Error events keep `stack` as free text, so existing clients stay valid. Native SDKs format frames so the server can symbolicate them with the debug files of the exact build ([docs/symbolication.md](../docs/symbolication.md)):

- **Apple** (MetricKit crashes and hangs): one frame per line, innermost first, as `at <image> + 0x<offset> {<UUID>}`. `<image>` is the binary name, `<offset>` the hexadecimal distance from the start of the image's `__TEXT` segment (MetricKit's `offsetIntoBinaryTextSegment`) and `<UUID>` the image's Mach-O UUID in its usual 8-4-4-4-12 form. Every frame after the first of a block is read as a return address. Other lines, such as a heading, pass through unchanged.
- **Android** (JVM crashes and ANR traces): Java stack trace text, `at <class>.<method>(<file>:<line>)`. Send `ctx.appVersion` and `ctx.buildNumber`; R8 mappings are matched by both.
- **Android native libraries** (NDK): one frame per line, innermost first, as `at <library> + 0x<offset> {<build ID>}`, optionally followed by ` (<function>+<offset>)`. `<library>` is the file name without its path, `<offset>` the hexadecimal program counter relative to the library's load address (a tombstone's `rel_pc`, already adjusted for return addresses, so it is looked up as sent) and `<build ID>` the library's GNU build ID in lowercase hexadecimal. A frame whose mapping has no build ID, such as JIT code, omits ` {<build ID>}`. Android SDKs send the crashing thread of a native crash's tombstone (Android 12+) this way, as an `AndroidNativeCrash` error whose message holds the signal, its code, the cause and at most 300 characters of the abort message, and never registers, memory or other threads.
- **Flutter** (Dart): the `StackTrace` text as Dart prints it. Builds with `--split-debug-info` print a non-symbolic trace with a `build_id: '<build ID>'` line and frames as `#NN abs <address> virt <address> …`; the `virt` address is matched with the `.symbols` file of that build ID and read as a return address.

```text
MetricKitCrash: EXC_BAD_ACCESS (SIGSEGV)
  at MyApp + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}
  at libdyld.dylib + 0x1a2c {0B1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9}
```

```text
NativeCrash: SIGSEGV (SEGV_MAPERR)
  at libcheckout.so + 0x604 {dbfdf43ad8cb33430e9a822e9146121d2cce4a4f} (charge+12)
  at libc.so + 0x5c1e4 {a3c1f2e0d4b5968778695a4b3c2d1e0f}
```

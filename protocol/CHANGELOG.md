# Protocol changelog

## Unreleased

Documented two more native stack formats that the server symbolicates with uploaded ELF files: Android native library frames as `at <library> + 0x<offset> {<GNU build ID>}`, and Flutter's non-symbolic Dart traces (`build_id` line and `#NN abs … virt …` frames) from `--split-debug-info` builds. No schema change: `stack` stays free text.

Android SDKs now fill `stack` and `message` of `AndroidNativeCrash` errors from the tombstone of the crash (Android 12+): the crashing thread's frames in that format, and the signal, cause and abort message. Older SDKs keep sending these errors without a stack.

## 1.1.0

Added optional W3C trace context to `perf` events: `traceId` (32 lowercase hex), `spanId` and `parentSpanId` (16 lowercase hex, never all zeros) and `status` (`ok` or `error`). A span ends at `ts` and lasts `value` milliseconds. Reserved names: `app.start` (attribute `type`: `cold` or `warm`), `screen.load` (attribute `screen`) and `http.request` (attributes `method`, `host`, `path` without query, `status`). Servers older than 1.1.0 ignore the new fields, so clients can send them unconditionally.

Added the reserved `campaign_open` track event for campaign attribution. It uses existing `track` props, so the wire format and schemas do not change.

Documented the native stack frame format (Apple `at <image> + 0x<offset> {<UUID>}`, Android Java frames with `ctx.buildNumber`) that the server uses to symbolicate with R8 mappings and dSYMs. No schema change: `stack` stays free text.

## 1.0.0

Formalized the v1 event, flag and feedback contracts. Added optional client metadata.

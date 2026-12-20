# Protocol changelog

## 1.1.0

Added optional W3C trace context to `perf` events: `traceId` (32 lowercase hex), `spanId` and `parentSpanId` (16 lowercase hex, never all zeros) and `status` (`ok` or `error`). A span ends at `ts` and lasts `value` milliseconds. Reserved names: `app.start` (attribute `type`: `cold` or `warm`), `screen.load` (attribute `screen`) and `http.request` (attributes `method`, `host`, `path` without query, `status`). Servers older than 1.1.0 ignore the new fields, so clients can send them unconditionally.

## 1.0.0

Formalized the v1 event, flag and feedback contracts. Added optional client metadata.

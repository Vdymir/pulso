# Protocol changelog

## Unreleased

Documented the native stack frame format (Apple `at <image> + 0x<offset> {<UUID>}`, Android Java frames with `ctx.buildNumber`) that the server uses to symbolicate with R8 mappings and dSYMs. No schema change: `stack` stays free text.

## 1.0.0

Formalized the v1 event, flag and feedback contracts. Added optional client metadata.

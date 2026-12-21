# Android tombstones

Real tombstones captured on an Android 15 emulator (arm64) by [generate.sh](generate.sh). They are the protobuf that
`ApplicationExitInfo.getTraceInputStream()` returns for a native crash on Android 12 and later
([tombstone.proto](https://android.googlesource.com/platform/system/core/+/refs/heads/main/debuggerd/proto/tombstone.proto)).
The Android SDK tests read them to check that only the crashing thread's frames, the signal, the cause and the abort
message are kept, in the protocol's native frame format.

| File       | Program                                                               | Crash                                                                   |
| ---------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `segv.pb`  | [segv.c](segv.c), calling the server fixture library `libcheckout.so` | `SIGSEGV (SEGV_MAPERR)`, null pointer dereference, in `charge` at 0x604 |
| `abort.pb` | [abort.c](abort.c)                                                    | `SIGABRT (SI_QUEUE)` with the abort message `checkout: negative total`  |

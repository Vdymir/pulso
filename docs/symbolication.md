# Native symbolication

Pulso resolves obfuscated Android stacks, Apple and Android native frames, and Flutter Dart frames with the platforms' own tools, on the server, when someone opens an issue. It always keeps the stack the SDK sent: the dashboard shows the resolved stack and, under **Original stack trace**, the raw one. A debug file is only used for the exact build it came from.

[Versión en español](symbolication.es.md)

| Platform              | Debug file                                 | Matched by                                     | Tool                                   |
| --------------------- | ------------------------------------------ | ---------------------------------------------- | -------------------------------------- |
| Android (R8)          | `mapping.txt`                              | App version **and** build number of the report | R8 `retrace`                           |
| iOS, macOS            | DWARF file inside each `.dSYM`             | Mach-O UUID of each frame's image (per arch)   | `llvm-symbolizer` (or `atos` on macOS) |
| Android NDK libraries | Unstripped `.so` with debug info           | GNU build ID of each frame's library           | `llvm-symbolizer`                      |
| Flutter (Dart)        | `.symbols` files from `--split-debug-info` | GNU build ID in the trace's `build_id` line    | `llvm-symbolizer`                      |
| JavaScript            | Source map (`upload-map`)                  | Release and bundle file name                   | Built in                               |

## What the SDK must send

- **Android:** the Java or Kotlin stack (`at com.example.Foo.bar(SourceFile:12)`), `ctx.platform` = `android`, `ctx.appVersion` and `ctx.buildNumber` (the `versionCode`). Without a build number Pulso does not guess a mapping and the issue says **The report has no build number**.
- **Apple:** one line per frame in the protocol's native frame format, `at <image> + 0x<offset> {<Mach-O UUID>}`, where the offset counts from the start of the image's `__TEXT` segment (MetricKit's `offsetIntoBinaryTextSegment`). See [protocol/README.md](../protocol/README.md#native-stack-frames).
- **Android native libraries:** the Android SDKs send the crashing thread of a native crash's tombstone (Android 12+), one line per frame, `at <library> + 0x<offset> {<GNU build ID>}`, optionally followed by ` (<function>+<offset>)`. The offset is the tombstone's `rel_pc`, already adjusted for return addresses, so Pulso looks it up as sent.
- **Flutter:** the Dart `StackTrace` text, which the Flutter SDK sends as is. Builds made with `--split-debug-info` print a non-symbolic trace: a `build_id: '…'` line and one `#NN abs … virt …` line per frame. Pulso reads the `virt` address and matches the build ID to an uploaded `.symbols` file.

## Upload debug files from CI

Create an API token under **Access** with only the `sourcemaps` scope, limited to the app, and expose it to CI as `PULSO_API_TOKEN`. Never put it in the app.

```sh
# Android: after assembleRelease or bundleRelease
npx @vdymirlabs/pulso-cli upload-mapping --endpoint https://pulso.example.invalid --app APP_ID \
  --release 1.4.0 --build 42 --file app/build/outputs/mapping/release/mapping.txt

# Apple: a .dSYM, a folder of them (such as MyApp.xcarchive/dSYMs) or one DWARF file
npx @vdymirlabs/pulso-cli upload-dsym --endpoint https://pulso.example.invalid --app APP_ID \
  --file build/MyApp.xcarchive/dSYMs

# Android NDK and Flutter: one ELF file or a folder searched recursively for ELF files
flutter build apk --release --obfuscate --split-debug-info=build/symbols
npx @vdymirlabs/pulso-cli upload-symbols --endpoint https://pulso.example.invalid --app APP_ID \
  --file build/symbols
```

Uploading the same build again replaces its mapping, and the same UUID replaces its dSYM slice. For ELF files the GNU build ID is the key: re-uploading a library with the same build ID replaces it, so upload the unstripped copy (for example from `app/build/intermediates/merged_native_libs/release/out/lib`), not the stripped one in the APK. A file without debug info is accepted and reported as `no debug info`, but resolves no lines. Universal dSYMs are split by architecture. **Settings → Native debug files** lists what is stored, and members with the `sourcemaps` permission can delete files. Uploads and deletions appear in the Security Center's audit log.

The HTTP API behind the CLI:

| Method and path                                         | Body                                                 |
| ------------------------------------------------------- | ---------------------------------------------------- |
| `PUT /api/apps/:appId/debug-files/r8?release=…&build=…` | `mapping.txt` as text, up to 200 MB                  |
| `PUT /api/apps/:appId/debug-files/dsym?name=…`          | DWARF file as bytes, up to 500 MB                    |
| `PUT /api/apps/:appId/debug-files/elf?name=…`           | ELF file with a GNU build ID, as bytes, up to 500 MB |
| `GET /api/apps/:appId/debug-files`                      | Lists files and the server's toolchain               |
| `DELETE /api/apps/:appId/debug-files/:id`               | Removes one file                                     |

## Server toolchain

The default Docker image is small and does not include the tools, so native stacks stay as sent and issues say **The server cannot run the toolchain**. The `native` image adds `llvm-symbolizer` and the official R8 release jar checked against its SHA-256:

```sh
PULSO_IMAGE=ghcr.io/vdymir/pulso:latest-native docker compose up -d
# or, from a checkout: PULSO_IMAGE_TARGET=native docker compose up -d --build
```

Outside Docker, the server looks for the tools at startup and logs what it found:

| Variable                 | Use                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `PULSO_RETRACE`          | Path to a `retrace` executable, such as Android SDK `cmdline-tools/latest/bin/retrace`   |
| `PULSO_R8_JAR`           | Path to an `r8.jar`, run with `PULSO_JAVA` or `java` from the `PATH`                     |
| `PULSO_SYMBOLIZER`       | Path to `llvm-symbolizer` or `atos`. Defaults to `llvm-symbolizer`, then `atos` on macOS |
| `PULSO_SWIFT_DEMANGLE`   | Optional `swift-demangle` for Swift names after `llvm-symbolizer`                        |
| `PULSO_SYMBOL_CACHE_DIR` | Private directory for the files the tools read. Defaults to a per-process temporary one  |

Tools run without a shell, at most two at a time, with a 20 second timeout. Stack text goes through standard input. Results are cached per error and recomputed after an upload or deletion; failures are retried on the next view.

## Limitations

- Issues group by the frames as sent. Obfuscated names and native offsets differ between builds, so the same bug in two builds can open two issues. For Apple and Android native stacks the first frame outside system libraries is used. Dart traces from `--split-debug-info` builds have no readable frame, so they group by exception type and message.
- Only the latest event of an issue is symbolicated, when the issue is opened. Alerts, MCP and exports carry the raw stack.
- System libraries have no dSYM or symbols and stay as `image + offset`; the issue lists those images or libraries.
- `llvm-symbolizer` does not demangle Swift names unless `swift-demangle` is available. `atos` demangles them.
- With `--obfuscate`, Dart frames are resolved but exception type names and messages stay obfuscated.
- Android native crash frames come from the tombstone that Android 12 and later keep. On Android 11 those crashes arrive without a stack.

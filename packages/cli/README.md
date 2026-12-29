# @vdymirlabs/pulso-cli

Command-line tool for [Pulso](https://github.com/Vdymir/pulso), self-hosted app analytics. `pulso init` adds the Pulso JavaScript SDK to a web, React, React Native or Expo Router project and writes a ready-to-import client file. The upload commands send debug files from CI to symbolicate error stacks: JavaScript source maps (`upload-map`), Android R8/ProGuard mappings (`upload-mapping`), Apple dSYMs (`upload-dsym`) and ELF symbols for Android NDK libraries and Flutter (`upload-symbols`).

## Prerequisites

- **Node.js 22.13 or newer** (see `engines`). Bun 1.5+ also runs it.
- **A running Pulso server** reachable over HTTPS, or over plain HTTP on `localhost`, `127.0.0.1` or `[::1]`. See [Run locally](https://github.com/Vdymir/pulso/blob/main/README.md#run-locally) or [Deploy](https://github.com/Vdymir/pulso/blob/main/README.md#deploy).
- **Credentials**, depending on the command:

  | Command                                                         | Credential                                                                                        |
  | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
  | `plan check`, `checkout prepare`                                | An API token in `PULSO_API_TOKEN` with the `read` scope for the app.                              |
  | `fix report`, `fix list`                                        | The same with the `write` scope.                                                                  |
  | `probe`                                                         | None. To report to Pulso, its own (`prb_…`) in `PULSO_PROBE_TOKEN`.                               |
  | `init`                                                          | The app's **public key** (`pk_…`) from **Settings** in the dashboard. Safe to ship in an app.     |
  | `upload-map`, `upload-mapping`, `upload-dsym`, `upload-symbols` | An **API token** in `PULSO_API_TOKEN`, created under **Access** with only the `sourcemaps` scope. |

  No command needs the server's admin token.

- **For native symbolication**, a server with the symbolication toolchain (`llvm-symbolizer`, R8 `retrace`). The default Docker image does not include it: build the `native` target as described in [Native symbolication](https://github.com/Vdymir/pulso/blob/main/docs/symbolication.md#server-toolchain). Without it, uploads are stored but native stacks stay as sent.

## Installation

Run it without installing:

```sh
npx @vdymirlabs/pulso-cli init
```

Or install it, which provides the `pulso` binary:

```sh
npm install --save-dev @vdymirlabs/pulso-cli
```

## Step-by-step setup

1. **Start a Pulso server** and open the dashboard. Select **New app** and copy its public key from **Settings**.
2. **Initialize your app.** In the directory that contains your app's `package.json`:

   ```sh
   npx @vdymirlabs/pulso-cli init --endpoint https://pulso.example.invalid --key pk_demo --test
   ```

   Without `--endpoint` or `--key`, the CLI prompts for them. Add `--dry-run` first to preview what it would install and write. If the app only needs some modules, name them, for example `--only errors`.

3. **Import the client** when your app starts. The CLI writes `pulso.ts` (if `tsconfig.json` exists) or `pulso.mjs`:

   ```ts
   import { createPulso } from "@vdymirlabs/pulso";
   export const pulso = createPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
   });
   ```

   In Expo Router projects it uses `createExpoPulso` from `@vdymirlabs/pulso-expo`. Mount `PulsoProvider` from `@vdymirlabs/pulso-expo` with `client={pulso}` in your root layout.

4. **Check the Live tab.** With `--test`, a `pulso_test` event appears there right away.
5. **Upload debug files from CI** for each release (optional). Create an API token under **Access** with only the `sourcemaps` scope, limited to the app, store it as a CI secret named `PULSO_API_TOKEN`, then run the command for each build output:

   ```sh
   # JavaScript bundle (React Native, Expo, web)
   npx @vdymirlabs/pulso-cli upload-map --endpoint https://pulso.example.invalid \
     --app APP_ID --release 1.4.0 --platform ios --file main.jsbundle --map ./main.jsbundle.map

   # Android: after assembleRelease or bundleRelease
   npx @vdymirlabs/pulso-cli upload-mapping --endpoint https://pulso.example.invalid \
     --app APP_ID --release 1.4.0 --build 42 --file app/build/outputs/mapping/release/mapping.txt

   # iOS / macOS: a .dSYM, a folder of them or one DWARF file
   npx @vdymirlabs/pulso-cli upload-dsym --endpoint https://pulso.example.invalid \
     --app APP_ID --file build/MyApp.xcarchive/dSYMs

   # Flutter (--split-debug-info) and Android NDK libraries: one ELF file or a folder
   npx @vdymirlabs/pulso-cli upload-symbols --endpoint https://pulso.example.invalid \
     --app APP_ID --file build/symbols
   ```

## Commands

Run `pulso`, `pulso --help` or `pulso -h` to print the usage of every command, or `pulso <command> --help` for one command. Each exits with code 0. An unknown command prints the usage and exits with code 1. An unknown flag, a missing value or a value given to a switch (`--test=yes`) prints an error naming the flag and the usage to stderr, and exits with code 1.

### Global flags

| Flag             | Description                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `--endpoint URL` | Pulso server base URL. Prompted for when omitted. Must be HTTPS (HTTP only for localhost) without credentials, query or fragment. |
| `--lang en\|es`  | Language of prompts and messages. Default `en`.                                                                                   |
| `--help`, `-h`   | Print the usage and exit.                                                                                                         |
| `--dry-run`      | Validate input and show what would happen without installing, writing or sending anything.                                        |

### `pulso init`

Sets up the JavaScript SDK in the current directory.

| Flag             | Description                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--key pk_…`     | App public key. Prompted for when omitted. Must match `pk_` followed by letters, digits, `_` or `-`.                                                                                                         |
| `--only LIST`    | Install only these modules, separated by commas: `errors`, `analytics`, `performance`, `flags`, `feedback`. Without it, the whole SDK.                                                                       |
| `--test`         | After setup, send one `pulso_test` event with the public key and fail unless the server accepts it. With `--only`, it sends what those modules allow: an error, or a flag request. Ignored with `--dry-run`. |
| `--skip-install` | Write the client file without installing packages.                                                                                                                                                           |
| `--local DIR`    | Install packed tarballs from `DIR` (`vdymirlabs-pulso-<version>.tgz`, matching the CLI version) instead of the npm registry. For unreleased builds.                                                          |

What it does:

1. Reads `package.json` in the current directory (required) and detects the project type: Expo Router (`expo` and `expo-router` dependencies), React Native, React or plain JavaScript.
2. Detects the package manager from the `packageManager` field, then from `pnpm-lock.yaml`, `yarn.lock` or `bun.lock`, and falls back to npm.
3. Prints the project type, the file it will write and the packages it will install. With `--dry-run` it stops here.
4. Installs `@vdymirlabs/pulso`, plus `@vdymirlabs/pulso-expo` for Expo Router. For Expo Router it also runs `npx expo install expo-application expo-device expo-updates @react-native-async-storage/async-storage @react-native-community/netinfo`.
   With `--only errors` it installs `@vdymirlabs/pulso-errors` instead. With other modules it installs `@vdymirlabs/pulso` and creates the client with `createClient`. Neither uses `@vdymirlabs/pulso-expo`, which brings the whole SDK: in React Native the file passes `AppState`, and AsyncStorage and `expo-application` when your app already has them.
5. Writes `pulso.ts` or `pulso.mjs` with the endpoint and public key. It never overwrites an existing file and fails if one is present.

### `pulso upload-map`

Uploads one flat v3 JavaScript source map to `PUT /api/apps/:appId/maps`, so error stacks from that bundle are symbolicated in the dashboard. Use `upload-mapping` and `upload-dsym` for native code.

| Flag                  | Required | Description                                                                                          |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `--app ID`            | Yes      | App ID from the dashboard.                                                                           |
| `--release VERSION`   | Yes      | App version, or the `updateId` for OTA bundles.                                                      |
| `--platform PLATFORM` | Yes      | Platform the SDK reports for the errors, for example `ios` or `android`.                             |
| `--file NAME`         | Yes      | Bundle file name exactly as it appears in stack traces, without a path, for example `main.jsbundle`. |
| `--map PATH`          | Yes      | Local path to the source map JSON. Compose Hermes maps before uploading.                             |

The server keeps one map per app, release, platform and file name, and replaces it on re-upload. It strips `sourcesContent`. Requests are limited to 25 MB. On success it prints `Source map saved`.

### `pulso upload-mapping`

Uploads an Android R8 or ProGuard `mapping.txt` to `PUT /api/apps/:appId/debug-files/r8`, so obfuscated Java and Kotlin stacks are resolved with R8 `retrace`. A mapping only matches reports with the same app version **and** build number, so the SDK must send both (`version` and `buildNumber` in the Kotlin SDK).

| Flag                | Required | Description                                                                         |
| ------------------- | -------- | ----------------------------------------------------------------------------------- |
| `--app ID`          | Yes      | App ID from the dashboard.                                                          |
| `--release VERSION` | Yes      | App version the SDK reports, usually `versionName`.                                 |
| `--build NUMBER`    | Yes      | Build number the SDK reports, usually `versionCode`.                                |
| `--file PATH`       | Yes      | Path to `mapping.txt`, for example `app/build/outputs/mapping/release/mapping.txt`. |

The file is sent as text, up to 200 MB. Uploading the same version and build again replaces the mapping. On success it prints `R8 mapping saved for <release> (<build>)`.

### `pulso upload-dsym`

Uploads Apple debug symbols to `PUT /api/apps/:appId/debug-files/dsym`, so iOS and macOS native frames (`image + offset {UUID}`) are resolved with `llvm-symbolizer` or `atos`. Files are matched by Mach-O UUID, so no release flag is needed.

| Flag          | Required | Description                                                                                                             |
| ------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `--app ID`    | Yes      | App ID from the dashboard.                                                                                              |
| `--file PATH` | Yes      | A `.dSYM` bundle, a folder that directly contains `.dSYM` bundles (such as `MyApp.xcarchive/dSYMs`), or one DWARF file. |

It uploads every file under each bundle's `Contents/Resources/DWARF`, up to 500 MB each. It fails with `No dSYM found in <path>` when a folder contains no bundles. Uploading the same UUID again replaces it. On success it prints `dSYM saved: <name> (<arch> <uuid>, …)` per file.

### `pulso upload-symbols`

Uploads ELF symbol files to `PUT /api/apps/:appId/debug-files/elf`: the `.symbols` files of a Flutter build made with `--split-debug-info`, and unstripped Android NDK libraries (`.so`). Dart frames (`#NN abs … virt …` under a `build_id` line) and native frames (`at <library> + 0x<offset> {<build ID>}`) are resolved with `llvm-symbolizer`. Files are matched by GNU build ID, so no release flag is needed.

| Flag          | Required | Description                                                                                        |
| ------------- | -------- | -------------------------------------------------------------------------------------------------- |
| `--app ID`    | Yes      | App ID from the dashboard.                                                                         |
| `--file PATH` | Yes      | One ELF file, or a folder searched recursively, such as the `--split-debug-info` output directory. |

Files are recognized by the ELF magic number and others are skipped. Each one can weigh up to 500 MB. It fails with `No ELF symbol file found in <path>` when there is none. The server rejects ELF files without a GNU build ID, and re-uploading the same build ID replaces the file. On success it prints `Symbols saved: <name> (<arch> <build ID>)` per file, with `, no debug info` when the file is stripped and cannot resolve lines.

Stored files are listed under **Settings → Native debug files** in the dashboard, where members with the `sourcemaps` permission can delete them.

### `pulso ota`

Signed Expo OTA updates: `enable`, `publish`, `rollout`, `list`, `rollback` and `disable`. It needs a token with the `ota` scope, or `manage` for `enable` and `disable`. See the [guide](https://github.com/Vdymir/pulso/blob/main/docs/ota.md).

`validate` checks an export, `artifact` prints its ID and [`promote`](https://github.com/Vdymir/pulso/blob/main/docs/ota-promote.md) takes a validated one to another channel.

### Fix an issue

Four commands, each with its guide. `checkout`, `reproduce` and `regression` keep their files on your machine.

- [`pulso checkout`](https://github.com/Vdymir/pulso/blob/main/docs/issue-checkout.md): `prepare` copies the exact commit of an issue to a disposable folder, `verify` compares it and `remove` deletes it.
- [`pulso reproduce`](https://github.com/Vdymir/pulso/blob/main/docs/issue-reproduction.md): `plan` says how to run it in Expo, and `record` keeps whether the error happened again.
- [`pulso regression`](https://github.com/Vdymir/pulso/blob/main/docs/issue-regression.md): `create` turns that into an E2E test, and `record` checks that it fails without the fix and passes with it.
- [`pulso fix`](https://github.com/Vdymir/pulso/blob/main/docs/issue-fixes.md): `report` links those results, the pull request, the commit, CI and releases to the issue, and `list` reads them. `--dry-run` shows [all that is sent](https://github.com/Vdymir/pulso/blob/main/docs/issue-fixes.md#what-is-sent). It never resolves the issue.

### `pulso plan check`

Compares a [tracking plan](https://github.com/Vdymir/pulso/blob/main/docs/tracking-plan.md#from-the-cli) with the events that the server stored.

### `pulso probe`

Runs on another machine and tells you when Pulso itself is down. `--once` looks once, for cron or CI, and `test`, `pause`, `resume` and `status` go with it. See the [guide](https://github.com/Vdymir/pulso/blob/main/docs/external-probes.md).

### Environment variables

| Variable            | Description                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `PULSO_API_TOKEN`   | API token (`pat_…`) with the scope of the command. Sent only as an `Authorization: Bearer` header.                                       |
| `PULSO_ADMIN_TOKEN` | Deprecated fallback used when `PULSO_API_TOKEN` is unset. Prints a warning because it grants full access.                                |
| `PULSO_PROBE_*`     | What `probe` uses, and no other command. See [its settings](https://github.com/Vdymir/pulso/blob/main/docs/external-probes.md#settings). |

### Exit codes and errors

The CLI exits with `0` on success and `1` on any error, printing the reason to stderr. `ota validate` adds `2` (a check failed) and `3` (evidence is missing), `checkout` adds `2` (refused or changed), `fix` adds `2` (refused), `probe --once` adds `2` (Pulso is down) and `3` (it cannot tell), and `reproduce` and `regression` add `2` (refused) and `3` (not confirmed or proven). A rejected upload prints the status (for example `Mapping rejected: 403`) with a hint:

| Status | Meaning                                                                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | The server's reason, for example a file that is not a flat v3 source map, an R8 mapping, a DWARF file or an ELF file with a build ID. |
| 401    | The token is wrong, expired or revoked.                                                                                               |
| 403    | The token lacks the scope of the command.                                                                                             |
| 404    | Unknown app ID, or the token is limited to other apps.                                                                                |
| 413    | The file is too large.                                                                                                                |

## Security

- **Apps only get the public key.** `init` writes the `pk_…` key into your source; never put an API token or the admin token there.
- **Never use the admin token in the CLI.** It grants full access, and `PULSO_ADMIN_TOKEN` is deprecated. Create an API token with only the scope you need, limited to the app, and revoke it under **Access** if it leaks. Tokens expire (90 days by default).
- **Keep the token out of source control.** Pass it through the environment from your CI secret store, never as a flag. In GitHub Actions, after the release build:

  ```yaml
  - name: Upload R8 mapping
    run: >-
      npx @vdymirlabs/pulso-cli upload-mapping --endpoint https://pulso.example.invalid --app APP_ID
      --release "$VERSION_NAME" --build "$VERSION_CODE" --file app/build/outputs/mapping/release/mapping.txt
    env:
      PULSO_API_TOKEN: ${{ secrets.PULSO_API_TOKEN }}
  ```

- **Transport.** The CLI refuses non-HTTPS endpoints (except localhost), URLs with credentials, and redirects.

## Documentation

- [Pulso repository and quick start](https://github.com/Vdymir/pulso#readme)
- [JavaScript integrations, Expo and source maps](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md)
- [ANRs, hangs and native stacks](https://github.com/Vdymir/pulso/blob/main/docs/native-diagnostics.md)
- [JavaScript SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Team access and API tokens](https://github.com/Vdymir/pulso/blob/main/apps/website/src/content/docs/docs/deploy.md#team-access)
- [Security policy](https://github.com/Vdymir/pulso/blob/main/SECURITY.md)

## License

[MIT](https://github.com/Vdymir/pulso/blob/main/packages/cli/LICENSE)

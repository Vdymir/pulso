# Security policy

English · [Español](SECURITY.es.md)

## Report a vulnerability

Report vulnerabilities privately through [GitHub's private vulnerability reporting](https://github.com/Vdymir/pulso/security/advisories/new). Don't open a public issue, pull request or discussion about a vulnerability.

Include:

- The affected component: server, dashboard, an SDK, the MCP server or the CLI.
- The version or commit you tested.
- Steps to reproduce the problem, or a proof of concept.
- The impact: what an attacker can read, change or run.

The maintainer replies in the private advisory, shares progress there and publishes the advisory once a fix is available. Reporters are credited in the advisory unless they ask not to be.

## Supported versions

Pulso is in early development. Security fixes go to the latest commit on `main`. Older commits and forks don't receive fixes.

## Scope

Examples of issues to report:

- Access to `/api` or the dashboard without a valid credential: the admin token, a member session or an API token (`pat_...`).
- A member or API token that reaches an app outside its list, or does more than its role or scopes allow, such as a `viewer` member or a `read` token changing data, or any API token managing members or tokens.
- A way around sign-in throttling, session expiry or invite expiry.
- A public key (`pk_...`) that can do more than send data and read flags, or that reaches another app's data.
- A RevenueCat webhook accepted without a valid authorization header or signature.
- A password, token, session cookie, invite link or webhook secret written to the audit log, or a change made through `/api` that the audit log doesn't record.
- Injection through event data, feedback or source maps, such as SQL injection or script injection in the dashboard.
- A service monitor that connects to an address the operator did not allow, such as a private or cloud metadata one, or that reveals an answer, a header or a resolved address.
- A probe credential (`prb_...`) that does anything except send the reports of its own probe, or a probe that shows or sends its secrets to anyone else.
- An SDK that sends data after the user withdraws consent, or that sends the admin token or an API token.

Out of scope:

- Public keys appearing in app binaries. They're designed to be public.
- Problems in a deployment's own configuration, such as a weak `ADMIN_TOKEN`, an API token with more scopes than it needs or a server exposed without TLS.
- Reports from automated scanners without a demonstrated impact.

## Secure deployment

- Generate a long random `ADMIN_TOKEN`, for example with `openssl rand -hex 32`, and never embed it in an app. Use it only to set Pulso up and as break-glass access. Rotate it if it leaks: every dashboard session opened with it ends.
- Invite your team as members under **Access** with the smallest role and the fewest apps they need, instead of sharing `ADMIN_TOKEN`.
- Give the MCP server, the CLI and CI their own API tokens with only the scopes they need, such as `read` for the MCP server, `sourcemaps` for source map uploads, `ota` to publish Expo updates and `releases` to register releases, limited to the apps they use. Revoke tokens you no longer use. Never put an API token in an app.
- Serve Pulso over HTTPS and set `PUBLIC_URL=https://…`, or forward `X-Forwarded-Proto: https` from your proxy, so session cookies are marked `Secure`.
- Enable RevenueCat webhook signing and save the signing secret in Pulso.
- Rotate an app's public key in **Settings** if it is abused.
- Leave `PULSO_MONITOR_ALLOW` empty unless you monitor private services, and then list exact hosts: everyone who manages an app can make the server request them. If you can, also limit where the server may connect with a firewall. See [Monitor your backend services](docs/service-monitors.md#security).
- If you run an [external probe](docs/external-probes.md), keep its destinations and its credential in files that only it can read, on a machine other than the one of Pulso.
- Give each backend or Collector that sends [traces](docs/backend-traces.md) or [logs](docs/backend-logs.md) its own credential, limited to its environment and, if you can, its service. Never put one in an app. Allow logs only to the ones that need them, and do not write secrets in a log: Pulso cleans them, and cannot recognize every one.
- Keep server-side scrubbing on and choose retention periods in each app's **Privacy** section. Give your backups a retention period too: they keep data deleted after they were made. Protect the [file of the traces and logs](docs/storage.md) of your backends, and its copies, like the database. See [Privacy and data protection](docs/privacy.md).
- Open **Security** in the dashboard regularly. Fix the recommendations it shows and review the activity log for failed sign-ins and denied requests. See [Audit log and Security Center](#audit-log-and-security-center).
- Install Pulso from a release you have verified. See [Verify Pulso releases](#verify-pulso-releases).

## Keys in apps

An app needs only its public key (`pk_...`) from **Settings**. Users can extract anything bundled into an app, so never put `ADMIN_TOKEN`, an API token (`pat_...`), the RevenueCat webhook authorization (`rcw_...`) or an `sk_...` key in client code or in configuration shipped with the app. The clients check the key before they send anything:

| Client                   | When the key isn't a public key                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JavaScript SDK           | `createPulso` refuses keys starting with `sk_`, `pat_`, `rcw_` or `Bearer `. It returns a disabled client that makes no requests and logs `[pulso] disabled:` with only the key's prefix |
| Swift SDK                | `Pulso(publicKey:endpoint:)` throws for any key without the `pk_` prefix                                                                                                                 |
| Kotlin SDK               | The `Pulso` constructor throws `IllegalArgumentException` for any key without the `pk_` prefix                                                                                           |
| Flutter SDK              | `Pulso.create` throws `ArgumentError` for any key without the `pk_` prefix                                                                                                               |
| Kotlin Multiplatform SDK | The `Pulso` constructor throws `IllegalArgumentException` for any key without the `pk_` prefix                                                                                           |
| CLI (`pulso init`)       | Refuses any key without the `pk_` prefix                                                                                                                                                 |

The Swift, Kotlin, Flutter and Kotlin Multiplatform SDKs also refuse endpoints that don't use HTTPS, except `http://localhost` and `http://127.0.0.1`. Kotlin, Flutter and Kotlin Multiplatform also accept `http://10.0.2.2`, the Android emulator's address for your computer. The CLI and the MCP server refuse server URLs that don't use HTTPS, except on `localhost`.

## Verify Pulso releases

Each release is published on the [GitHub releases page](https://github.com/Vdymir/pulso/releases) with these files:

| File                                        | Contents                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `vdymirlabs-pulso*.tgz`                     | The eleven npm packages, such as `vdymirlabs-pulso-1.2.3.tgz`                                          |
| `platform-sources.zip`                      | The sources of the Swift, Kotlin, Flutter and Kotlin Multiplatform SDKs, the protocol and the examples |
| `docker-compose.yml`, `compose.secrets.yml` | The files to [install with Docker](apps/website/src/content/docs/docs/deploy.md)                       |
| `source.spdx.json`                          | The software bill of materials (SBOM)                                                                  |
| `SHA256SUMS`                                | The SHA-256 checksum of every other file                                                               |

GitHub signs a build provenance attestation for every file, including `SHA256SUMS`. The attestation proves that the file was built by Pulso's release workflow in `Vdymir/pulso`, from the tagged commit.

1. Download every file of the release into one folder, replacing `v1.2.3` with the release you want:

   ```sh
   gh release download v1.2.3 --repo Vdymir/pulso --dir pulso-v1.2.3
   cd pulso-v1.2.3
   ```

2. Check that the files weren't changed after the build. On macOS, use `shasum -a 256 --check SHA256SUMS`:

   ```sh
   sha256sum --check SHA256SUMS
   ```

3. Check where each file came from with the [GitHub CLI](https://cli.github.com). The command fails unless GitHub holds an attestation for that exact file from a workflow in `Vdymir/pulso`:

   ```sh
   gh attestation verify SHA256SUMS --repo Vdymir/pulso
   gh attestation verify vdymirlabs-pulso-1.2.3.tgz --repo Vdymir/pulso
   ```

Once `SHA256SUMS` is verified, a passing checksum check covers the other files too, but you can verify each one the same way.

The SBOM lists the dependencies found in Pulso's source tree, with their versions and licenses, in the SPDX format. Load it into a scanner such as Grype or Dependency-Track to check the release against known vulnerabilities.

The container images on `ghcr.io/vdymir/pulso` have the same kind of attestation. It covers the image index, and through it both architectures:

```sh
gh attestation verify oci://ghcr.io/vdymir/pulso:1.2.3 --repo Vdymir/pulso
```

A tag can move, so deploy the digest this command prints, `ghcr.io/vdymir/pulso@sha256:…`, if you need to run exactly what you verified.

The `@vdymirlabs/pulso*` packages are published on npm. From 0.1.1 on, GitHub Actions publishes them from the release workflow through npm trusted publishing, with provenance:

- Run `npm audit signatures` in your project after installing. It checks the registry signatures and provenance attestations of the installed packages.
- Open the package on npmjs.com. The **Provenance** section links to the source commit and to the workflow run that published it.

Version 0.1.0 was published by hand from the files of the verified GitHub release, so it has registry signatures but no npm provenance. To check it, download the packages from npm and compare them with the release's `SHA256SUMS`, verified as shown above:

```sh
npm pack @vdymirlabs/pulso@0.1.0 @vdymirlabs/pulso-react@0.1.0
shasum -a 256 --check --ignore-missing SHA256SUMS
```

## Supply chain

These protections tie what Pulso distributes to the code on `main`:

- **Releases come from `main`.** Every change reaches `main` through a pull request with green CI. The release workflow runs only for `v*` tags, refuses tags whose commit isn't on `main` and waits until every platform check passes.
- **Versions match.** CI checks on every run that all packages and SDKs declare the same version. A release also checks that this version matches the tag.
- **Every package is audited before release.** The release workflow packs all eleven npm packages and fails if a package contains files outside its `files` list, tests, local configuration, credentials or private keys, install scripts, unreviewed runtime dependencies, unresolved `workspace:` ranges, or is larger than 2 MB. Each package must declare the MIT license, ship a `LICENSE` file, point to this repository and publish with provenance.
- **Least privilege.** The job that builds the release can read the repository and sign attestations, but can't write anything. A separate job that runs no repository code creates a draft GitHub release in the protected `release` environment, and a maintainer reviews it before publishing it. npm publishing runs in the protected `npm` environment through npm trusted publishing, so no npm token is stored.
- **No shared caches** where release files are built, so a release can't reuse files from another run.
- **Pinned and delayed dependencies.** GitHub Actions are pinned to full commit SHAs. CI installs with `bun install --frozen-lockfile`. Dependabot watches Bun, Gradle, Swift, pub, GitHub Actions and Docker dependencies and waits 7 days before proposing a new version. `bun add` and `bun update` only pick versions published at least 3 days ago. These delays give time for a hijacked release to be reported and pulled before it reaches Pulso.

## Audit log and Security Center

The [audit log](docs/audit-log.md) records who changed what, sign-ins and denied requests, and the [Security Center](docs/security-center.md) checks this server and its apps. Admins open both under **Security** in the dashboard, next to **Access**, or read them with the API.

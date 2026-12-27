# Contributing to Pulso

English · [Español](CONTRIBUTING.es.md)

Thanks for helping improve Pulso. This guide explains how to propose a change and what a pull request needs before it can be merged. [AGENTS.md](AGENTS.md) holds the full conventions for code patterns, examples and tooling, and applies to people as well as AI agents.

## Before you start

- **Small fixes** such as typos, broken links or a failing test can go straight to a pull request.
- **Features and behavior changes** need an issue first. Describe the problem and the platforms it affects, so the design can be agreed on before you write code for five SDKs.
- **Security problems** must not be reported in a public issue, a pull request or a discussion. Follow the [security policy](SECURITY.md).

## Set up

Use Bun 1.5 or later.

```sh
bun install
bun run --filter @vdymirlabs/pulso-server seed   # optional simulated demo data; add `--scale 0.1` for a small demo in a second
bun run dev                            # API and built dashboard on http://localhost:4318
bun run dev:dashboard                  # dashboard with hot reload
```

Native SDKs need their own toolchains: Xcode for Swift, JDK 17 and Gradle for Kotlin and Kotlin Multiplatform, and Flutter for Dart.

## Rules for every change

1. **Protocol first.** A server feature must work for every SDK. Change `protocol/` before the clients, then keep the JavaScript, Swift, Kotlin, Flutter and Kotlin Multiplatform SDKs at parity.
2. **Public contracts stay stable.** Route paths, status codes, JSON shapes and SDK signatures are public. A refactor must pass the existing tests unchanged. Call out any intended contract change in the pull request.
3. **Privacy by default.** Gate collection on consent in every client. Analytics, crashes and performance are separate switches. Clients only use public keys (`pk_...`) and never send the admin token.
4. **Examples are code.** Snippets in `docs/`, `README*`, `skills/` and `packages/mcp` must match the current API. When you change a public API, update the matching sample in `examples/` in the same commit and build it.
5. **Generated files are never edited by hand.** Regenerate them with their generator, for example `bun protocol/events.mjs` for `examples/generated/`.
6. **Placeholders only.** Use `pk_demo` and `https://example.invalid` in docs, tests and examples. Never commit real keys, tokens or personal data.
7. **Two languages.** Code, comments, commit messages and primary docs are in English. When you change a doc that has a Spanish version (`*.es.md`), update both. Dashboard text goes through `tr("English", "Español")`.

## Commits

- `main` is protected. Every change lands through a pull request that passes CI, and pull requests are squash-merged into one commit.
- One pull request per feature or fix. Don't mix unrelated changes, and send formatting-only changes in their own pull request.
- Write the subject in English in the imperative mood, for example `Count trial conversions as new paid subscriptions`.
- Use the body to explain why the change is needed, not only what changed.
- Add a test that fails without the fix and passes with it.
- `bun install` turns on a pre-commit hook that rejects text files over 20 KB. Files that were already larger can be edited but not grow. See [AGENTS.md](AGENTS.md#file-size-limit).

## Verify

Run the checks that match what you touched:

| Area                            | Command                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Server, dashboard, JS SDK, MCP  | `bun fmt && bun run typecheck && bun run lint && bun run test`                                                              |
| Protocol validators and schemas | `bun protocol/generate.mjs --check`                                                                                         |
| Typed event helpers             | `bun protocol/events.mjs --check`                                                                                           |
| Swift SDK                       | `swift test --package-path sdks/swift`                                                                                      |
| Kotlin SDK                      | `sdks/kotlin/gradlew -p sdks/kotlin test`                                                                                   |
| Kotlin Multiplatform SDK        | `sdks/kotlin/gradlew -p sdks/kotlin-multiplatform jvmTest compileKotlinIosSimulatorArm64`                                   |
| Flutter SDK                     | `(cd sdks/flutter && flutter analyze && flutter test)`                                                                      |
| Wire format                     | `PULSO_CAPTURE=/tmp/swift.json swift test --package-path sdks/swift`, then `bun protocol/conformance/check.mjs /tmp/*.json` |

CI runs the same checks on every pull request. After a merge, `main` runs them again only if its files differ from the ones the pull request tested. Release tags always run every check. Lint allows zero warnings. Fix findings in the code. If a rule is wrong for one line, disable it on that line with a reason.

## Pull requests

A pull request should include:

- What changed and why, with a link to the issue it resolves.
- The verification commands you ran, and any you couldn't run.
- Screenshots in English and Spanish for visible dashboard changes.
- A note on any change to the protocol, a public route or an SDK signature.

Keep each pull request focused on one change. Large changes are easier to review as a series of smaller pull requests.

## Dependencies and workflows

Every runtime dependency ships to users, so the release audit only accepts the dependencies listed for each package in `ALLOWED_DEPENDENCIES` in `.github/ci/release.mjs`. Pulso's own packages (`@vdymirlabs/pulso*`) are always allowed. To add a runtime dependency (`dependencies` or `optionalDependencies`) to a published package:

1. Prefer the platform or a small amount of code over a new dependency.
2. Review the package: who maintains it, how recently and how often it is released, its own dependencies, its install scripts and its size.
3. Add it with `bun add` in the package folder. `bunfig.toml` only lets Bun pick versions published at least three days ago.
4. Add its name to the package's entry in `ALLOWED_DEPENDENCIES`, in the same pull request, and explain in the pull request why it is needed.
5. Run `bun run --filter @vdymirlabs/pulso build`, then `bun .github/ci/release.mjs pack "$(mktemp -d)"` to audit the packages as a release would.

Development dependencies don't ship and don't need an entry.

When you change a file in `.github/workflows`, run [zizmor](https://docs.zizmor.sh) and fix what it finds. Pin every action to a full commit SHA with its version in a comment, keep the default `contents: read` permission and grant more only to the job that needs it. If a finding is wrong for one line, ignore it on that line with a reason, as the Gradle and Flutter cache lines in `platforms.yml` do.

```sh
uvx zizmor .github/workflows
```

## Releasing

Maintainers release Pulso by tagging a commit on `main`. The `release` job in `.github/workflows/platforms.yml` builds, audits and attests the files, then drafts a GitHub release. See [Verify Pulso releases](SECURITY.md#verify-pulso-releases) for what a release contains.

1. **Bump the version everywhere.** Set the new version, for example `1.2.3`, in every `packages/*/package.json` and in each file listed in `VERSION_SOURCES` in `.github/ci/release.mjs`. These include the JavaScript, Swift, Kotlin, Flutter and Kotlin Multiplatform clients, their build files, the podspec and the MCP server. The check lists every file that still differs:

   ```sh
   bun .github/ci/release.mjs check --tag v1.2.3
   bun run --filter @vdymirlabs/pulso build
   bun .github/ci/release.mjs pack "$(mktemp -d)"
   ```

2. **Merge the version bump through a pull request**, like any other change.
3. **Tag the merged commit on `main` and push the tag.** Signed tags are recommended. The workflow refuses tags whose commit isn't on `main` or whose version differs from the packages:

   ```sh
   git fetch origin main
   git tag -s v1.2.3 origin/main -m "Pulso v1.2.3"
   git push origin v1.2.3
   ```

4. **Approve the `release` environment** once every platform check passes. The `github-release` job creates a draft release with generated notes and all the files.
5. **Review the draft and publish it.** Check that it has eleven `.tgz` files, `platform-sources.zip`, the two Compose files, `source.spdx.json` and `SHA256SUMS`, verify them as users would, edit the notes and publish the release on GitHub or with `gh release edit v1.2.3 --repo Vdymir/pulso --draft=false`.
6. **Approve the `npm` environment**, only if npm publishing is enabled. This job starts at the same time as the draft release, so approve it after you have reviewed the draft: a version published on npm can't be replaced.
7. **Approve the `image` environment**, only if image publishing is enabled, also after reviewing the draft. The `publish-image` job starts once both architectures are built and tested. It publishes `1.2.3`, `1.2` and `latest`, each also with `-native`, and moves `latest` right away, so publish the release first. The job summary lists the digests.

If the workflow fails before anything is published, delete the tag (`git push origin :refs/tags/v1.2.3` and `git tag -d v1.2.3`), fix the problem through a pull request and tag the new commit. Once a release or an npm version is published, never move its tag. Release a new version instead.

### One-time setup

- **Restrict who can create release tags.** In **Settings → Rules → Rulesets**, add a tag ruleset that targets `v*` and enables **Restrict creations**, **Restrict updates** and **Restrict deletions**, with only the maintainers in the bypass list.
- **Protect the `release`, `npm` and `image` environments.** In **Settings → Environments**, give each one **Required reviewers** and limit its deployment branches and tags to the tag pattern `v*`.
- **npm trusted publishing.** Each of the eleven `@vdymirlabs/pulso*` packages trusts GitHub Actions to run `npm publish` from the repository `Vdymir/pulso`, the workflow `platforms.yml` and the environment `npm`. Each one also requires two-factor authentication and disallows tokens. npm only adds a trusted publisher to a package that exists, so a new package needs its first version published by hand, before you approve the `npm` environment, which skips a version that npm already has. Do it from an npm account with two-factor authentication:

  ```sh
  # the .tgz from the verified draft release; npm generates provenance only in CI
  npm publish vdymirlabs-pulso-new-1.2.3.tgz --access public --provenance=false
  npm trust github @vdymirlabs/pulso-new --file platforms.yml --repo Vdymir/pulso --env npm --allow-publish
  npm access set mfa=publish @vdymirlabs/pulso-new
  ```

  Never store an npm token in the repository.

- **npm publishing is on** while the repository variable `NPM_PUBLISH` is `true`. Set it to `false` to pause it and back to `true` to resume it:

  ```sh
  gh variable set NPM_PUBLISH --body true --repo Vdymir/pulso
  ```

- **Image publishing is on** while the repository variable `IMAGE_PUBLISH` is `true`. Set it to `false` to pause it. In a new repository, protect the `image` environment before you turn it on: GitHub creates a missing one without reviewers.

  ```sh
  gh variable set IMAGE_PUBLISH --body true --repo Vdymir/pulso
  ```

  The first publish of a new package can fail with `permission_denied: write_package`, because GitHub is still creating it when the second architecture arrives. Rerun the failed job and approve `image` again. Then check under **Packages → pulso → Package settings** that the package is public.

## Report a bug

Include the SDK and its version, the platform and OS version, the Pulso server version and the steps to reproduce the problem. Redact keys, tokens and user identifiers from logs and screenshots before posting them.

## License

By contributing, you agree that your contributions are licensed under the [MIT license](LICENSE).

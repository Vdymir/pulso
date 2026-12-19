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
bun run --filter @pulso/server seed   # optional simulated demo data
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

CI runs the same checks on every push and pull request. Lint allows zero warnings. Fix findings in the code. If a rule is wrong for one line, disable it on that line with a reason.

## Pull requests

A pull request should include:

- What changed and why, with a link to the issue it resolves.
- The verification commands you ran, and any you couldn't run.
- Screenshots in English and Spanish for visible dashboard changes.
- A note on any change to the protocol, a public route or an SDK signature.

Keep each pull request focused on one change. Large changes are easier to review as a series of smaller pull requests.

## Report a bug

Include the SDK and its version, the platform and OS version, the Pulso server version and the steps to reproduce the problem. Redact keys, tokens and user identifiers from logs and screenshots before posting them.

## License

By contributing, you agree that your contributions are licensed under the [MIT license](LICENSE).

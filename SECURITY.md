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
- Injection through event data, feedback or source maps, such as SQL injection or script injection in the dashboard.
- An SDK that sends data after the user withdraws consent, or that sends the admin token or an API token.

Out of scope:

- Public keys appearing in app binaries. They're designed to be public.
- Problems in a deployment's own configuration, such as a weak `ADMIN_TOKEN`, an API token with more scopes than it needs or a server exposed without TLS.
- Reports from automated scanners without a demonstrated impact.

## Secure deployment

- Generate a long random `ADMIN_TOKEN`, for example with `openssl rand -hex 32`, and never embed it in an app. Use it only to set Pulso up and as break-glass access. Rotate it if it leaks: every dashboard session opened with it ends.
- Invite your team as members under **Access** with the smallest role and the fewest apps they need, instead of sharing `ADMIN_TOKEN`.
- Give the MCP server, the CLI and CI their own API tokens with only the scopes they need, such as `read` for the MCP server and `sourcemaps` for source map uploads, limited to the apps they use. Revoke tokens you no longer use. Never put an API token in an app.
- Serve Pulso over HTTPS and set `PUBLIC_URL=https://…`, or forward `X-Forwarded-Proto: https` from your proxy, so session cookies are marked `Secure`.
- Enable RevenueCat webhook signing and save the signing secret in Pulso.
- Rotate an app's public key in **Settings** if it is abused.
- Keep server-side scrubbing on and choose retention periods in each app's **Privacy** section. Give your backups a retention period too: they keep data deleted after they were made. See [Privacy and data protection](docs/privacy.md).

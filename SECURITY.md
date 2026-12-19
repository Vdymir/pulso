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

- Access to `/api` or the dashboard without a valid admin token.
- A public key (`pk_...`) that can do more than send data and read flags, or that reaches another app's data.
- A RevenueCat webhook accepted without a valid authorization header or signature.
- Injection through event data, feedback or source maps, such as SQL injection or script injection in the dashboard.
- An SDK that sends data after the user withdraws consent, or that sends the admin token.

Out of scope:

- Public keys appearing in app binaries. They're designed to be public.
- Problems in a deployment's own configuration, such as a weak `ADMIN_TOKEN` or a server exposed without TLS.
- Reports from automated scanners without a demonstrated impact.

## Secure deployment

- Generate a long random `ADMIN_TOKEN`, for example with `openssl rand -hex 32`, and never embed it in an app.
- Serve Pulso over HTTPS.
- Enable RevenueCat webhook signing and save the signing secret in Pulso.
- Rotate an app's public key in **Settings** if it is abused.

# Fix attempts of an issue

What was done to fix an issue: its reproduction, regression test, pull request, commit and CI result, and the releases and deployments that have the fix. CI, a person or an agent reports it, and Pulso compares it with the [release registry](release-registry.md). SDKs never call these routes. See the [guide](../docs/issue-fixes.md) and the schemas of the [request](schemas/issueFix.json) and the [answer](schemas/issueFixes.json).

Whether the fix worked in production is in its [verification](issue-verification.md).

**An attempt never changes the issue.** No route here resolves, reopens or ignores it, whatever the attempt says. Pulso runs no code, asks nothing to GitHub or to CI, and never opens the URLs it is given.

## Routes

| Route                                                  | Access                         | Answer                                                 |
| ------------------------------------------------------ | ------------------------------ | ------------------------------------------------------ |
| `GET /api/apps/:appId/issues/:issueId/fixes`           | `read` or `write`              | `{ issueId, fixes }`, the newest first                 |
| `PATCH /api/apps/:appId/issues/:issueId/fixes/:fixId`  | `write`: editors and admins    | The attempt: 201 when it is new, 200 when it was there |
| `DELETE /api/apps/:appId/issues/:issueId/fixes/:fixId` | `manage`: admins and the owner | 204                                                    |

`fixId` is chosen by whoever reports first, such as `pr-412`: 1 to 80 letters, digits, dots, `_` or `-`, starting with a letter or digit. An issue has up to 20 attempts.

| Status | When                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------- |
| 400    | A `fixId`, commit, hash, URL or field that is not valid, or a body without any fact                             |
| 401    | No token, or one that is wrong, expired or revoked                                                              |
| 403    | The token or the member cannot write. The public key of an app is never accepted                                |
| 404    | No such app, issue or attempt, or an app outside the token                                                      |
| 409    | It would replace something without saying so, see [Concurrent edits](#concurrent-edits), or a limit was reached |
| 413    | A body over 20,000 bytes                                                                                        |

The audit log keeps `issue.fix.report` and `issue.fix.delete` with who made it, the issue, the attempt, its revision and the names of the facts, not their values.

## Facts

The body has at least one. There is no free text, so an attempt has no place for logs, screens, steps or paths. Unknown fields are an error.

| Field                 | Value                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `affectedCommit`      | The commit where the issue happens                                                                                                   |
| `repository`          | Its https URL                                                                                                                        |
| `reproduction`        | `outcome` (`reproduced`, `not-reproduced` or `blocked`), `confirmed`, `commitSha`, `platform`, `diagnosticSha256` and `recordSha256` |
| `regression`          | `proven`, `affectedCommit`, `fixedCommit`, `platform`, `testSha256` and `recordSha256`                                               |
| `pullRequestUrl`      | Its https URL                                                                                                                        |
| `fixCommit`           | The commit with the fix that is released. After a squash merge, the merged one                                                       |
| `ci`                  | `status` (`passed` or `failed`), `commitSha`, the one it ran on, and optionally `url`                                                |
| `declaredReleases`    | Up to 20 `releaseId` that somebody says have the fix                                                                                 |
| `declaredDeployments` | Up to 20 `deploymentId` that somebody says have the fix                                                                              |

Commits are full SHAs and hashes are SHA-256, in lowercase hex. URLs are the exact https address that a browser would show, of 300 characters at most, without user, query or fragment. `recordSha256` and `testSha256` identify files that stay with whoever has them.

## Who says each thing

| Part       | Origin                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| `reported` | What clients said, each fact with its `reportedAt`, or `null`. **Pulso did not verify it**, also when it is `proven: true` |
| `checked`  | What Pulso compared when it answered                                                                                       |
| `contains` | The releases and deployments with the fix, each with its `basis`                                                           |

`checked.affectedCommit` and `checked.fixCommit` are `registered` when a release of the app has that exact commit, `unregistered` when none has it, and `unknown` when nobody reported the commit. `checked.reproduction`, `checked.regression` and `checked.ci` compare the commits of each fact with those two: `same_commit`, `other_commit` or `unknown`. After a squash merge, `other_commit` is normal: the test ran on the branch.

| `basis`    | Meaning                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `commit`   | The registry has it at exactly `fixCommit`                                                                       |
| `declared` | Somebody said so in `declaredReleases` or `declaredDeployments`. `registered` says whether the registry knows it |

The deployments of a declared release are declared too. Pulso does not know the history of the code, so it never deduces that a release has the fix because it is later or has a higher version. **What is missing in `contains` is unknown, not "without the fix".** At most the 20 newest registered ones are listed, and `more` says whether there are others.

`checked` and `contains` are computed on each read. A deployment that CI registers after the attempt appears without writing anything again.

## Concurrent edits

- **Without `revision`**, a request only adds. New facts are saved and lists are joined. A fact that already has another value is a 409 with `conflicts` and the current `revision`, and nothing is saved.
- **With the current `revision`**, each fact in the request replaces the stored one, lists too. The others stay. If somebody changed the attempt meanwhile, it is a 409 with the new `revision`.
- **Repeating is safe.** A request that changes nothing answers 200, with the same revision and without a new audit entry.

`fixCommit` cannot be equal to `affectedCommit`.

## How long it is kept

As long as the issue: it goes away with the issue, when retention removes it, or with the app. An attempt is about code, so the export and the erasure of a user do not include it.

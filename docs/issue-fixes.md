# Link an issue to its fix

English · [Español](issue-fixes.es.md) · [Regression test](issue-regression.md) · [Release registry](release-registry.md) · [Protocol](../protocol/issue-fix.md)

Keep what was done to fix an issue next to it: the reproduction, the regression test, the pull request, the commit, the CI result and the deployments that have the fix. Your team sees it at the end of the page of the issue, under **Fix attempts**.

**It is only information.** Nothing here resolves or reopens the issue, merges or deploys. Pulso does not open your links, call GitHub or run code. You still decide when to mark the issue as resolved.

## Before you start

- An [API token](https://pulso.vdymirlabs.com/docs/deploy/#team-access) with the `write` scope, limited to the app, in `PULSO_API_TOKEN`. That scope also changes flags and the status of issues, so keep it in the secrets of CI, never in an app. A `read` token can only see the attempts.
- Your releases and deployments in the [release registry](release-registry.md), if you want to see where the fix is.

## 1. Send what you have

Choose an ID for the attempt, such as the number of the pull request. An issue can have several attempts, and you can complete one in several times:

```sh
export PULSO_API_TOKEN="pat_…"
npx @vdymirlabs/pulso-cli fix report --endpoint https://pulso.example.invalid --app APP_ID --issue ISSUE_ID \
  --id pr-412 --reproduction reproduction.json --regression regression.json \
  --pr https://github.com/example/shop/pull/412
```

The files are the ones of [`pulso reproduce record`](issue-reproduction.md) and [`pulso regression record`](issue-regression.md). Both are optional, like every other flag:

| Flag                                             | What it says                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `--reproduction FILE`, `--regression FILE`       | The result of each record. They also give the affected commit and the repository                     |
| `--pr URL`                                       | The pull request                                                                                     |
| `--commit FULL_SHA`                              | The commit with the fix that you release. See [squash merges](#which-commit-is-the-fix)              |
| `--ci passed\|failed`                            | The result of CI, with `--ci-commit FULL_SHA` (by default, `--commit`) and optionally `--ci-url URL` |
| `--release ID`, `--deployment ID`                | One that has the fix but was built from another commit                                               |
| `--affected-commit FULL_SHA`, `--repository URL` | Only if there are no records                                                                         |

Repeating a command is safe. If a value was already there and is different, nothing is saved and the command exits with 2. Pass `--replace` to change it on purpose: it reads the attempt first, and fails if somebody else changes it meanwhile.

`pulso fix list` prints the attempts of an issue as JSON.

## 2. See where the fix is

Pulso looks for `--commit` in the release registry each time that you open the issue. The deployments of a release with **exactly** that commit appear by themselves, also when CI registers them later.

| On the page                      | What it means                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------- |
| **Reported, not verified**       | What CI, a person or an agent sent, even a regression test that says it is proven |
| **Checked by Pulso**             | Whether the registry has those commits, and whether they match each other         |
| **Registered at the fix commit** | The deployment has exactly that commit                                            |
| **Declared, not verified**       | Somebody said so with `--release` or `--deployment`                               |

**A deployment that is not there is unknown**, not free of the fix. Pulso does not have the history of your code, so it never guesses from a date or a higher version. If you released the fix inside a later commit, declare it:

```sh
npx @vdymirlabs/pulso-cli fix report --endpoint https://pulso.example.invalid --app APP_ID --issue ISSUE_ID \
  --id pr-412 --release checkout-2.4.1
```

And having the fix deployed does not prove that the error stopped. [See whether it worked](issue-verification.md) before you resolve the issue.

### Which commit is the fix

Use the one that you build and register. With a **squash merge**, that is the new commit of `main`, not the last one of the branch. The regression test keeps the commit that it ran on, so the page says **On another commit**, which is normal.

## What is sent

Only these values. Add `--dry-run` to see the exact body without a server, a token or a request:

```sh
npx @vdymirlabs/pulso-cli fix report --app APP_ID --issue ISSUE_ID --id pr-412 \
  --regression regression.json --dry-run
```

| From             | Values                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| Reproduction     | `outcome`, `confirmed`, commit, repository, platform, and the SHA-256 of the diagnostic and of the record |
| Regression       | `proven`, both commits, repository, platform, and the SHA-256 of the test and of the record               |
| The flags        | The URLs, commits, result and IDs that you write                                                          |
| With `--replace` | Also the revision that it read, and the releases or deployments that were already declared                |

Never the logs, screens, steps, texts, device names or paths of the records. The server refuses any other field. URLs must be https, without user, query or fragment, so that no token travels in them.

| Exit code | Meaning                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------- |
| 0         | Saved, or it was already there                                                                      |
| 1         | Wrong flags, a file that cannot be read, or an error of the server                                  |
| 2         | Refused: a damaged record, one of another issue, values that do not agree, or a value already there |

## In GitHub Actions

[`issue-fix.yml`](../examples/issue-fix/.github/workflows/issue-fix.yml) reports the pull requests of the branches named `pulso/ISSUE_ID`: the result of the tests on each push and, when you merge, the commit. The job that runs your code never has the token of Pulso.

## With an agent

The [MCP server](mcp-tools.md) reads the attempts with `pulso_issue_fixes`. With the write tools on, `pulso_link_issue_fix` saves the pull request, the commits and the CI result, and `pulso_declare_fix_release` declares a release. Both need `confirm: true`, and none changes the status of the issue. The files of the records go through the CLI.

## Who can do it, and for how long

Editors, admins and tokens with `write` send attempts. Only an admin or a token with `manage` can delete one, for example if it was sent to the wrong issue:

```sh
curl -fsS -X DELETE "$PULSO_URL/api/apps/$APP_ID/issues/$ISSUE_ID/fixes/pr-412" -H "Authorization: Bearer $PULSO_TOKEN"
```

Each change is in the [audit log](audit-log.md) with who made it, the attempt and which facts changed. An issue has up to 20 attempts, and they are deleted with it: when [retention](privacy.md) removes its last occurrence, or with the app.

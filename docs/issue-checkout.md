# Check out the code of an issue

English · [Español](issue-checkout.es.md) · [Issue diagnostics](issue-diagnostics.md) · [Reproduce an issue](issue-reproduction.md) · [Release registry](release-registry.md)

`pulso checkout` gives you the exact code that an error ran on, in a separate folder that you can delete afterwards. Use it to investigate an issue or to prepare a reproduction, on your machine or in CI, without touching the branch you are working on.

It copies files and stops there: it **installs, builds and runs nothing** of the project, and downloads no code. The Pulso server never sees your repository.

## What you need

- A release [registered from CI](release-registry.md) with its `commitSha` and its `repository`, and an app that [declares it](deployment-context.md).
- A local clone of that repository that you trust, with the commit already in it. It can be a normal clone, a bare one or another worktree.
- Git 2.32 or newer, and an API token with only the `read` scope for the app.

## Prepare it

```sh
export PULSO_API_TOKEN=pat_...
npx @vdymirlabs/pulso-cli checkout prepare --endpoint https://pulso.example.invalid --app APP_ID \
  --file diagnostic.json --repository ~/code/shop
```

`--file` is a [diagnostic](issue-diagnostics.md) that you downloaded, or the whole answer of `pulso_issue_diagnostic` saved by an agent. With `--issue ISSUE_ID` instead, the command asks the server for it, and `--occurrence ID` chooses the case.

```text
Commit 8f464ccac3c332167104310e84ac399df933edea
Tree 2b1f0c6f6f7d1f3b5a7f0d8f3f8e0f5f0b6f2a11
Repository https://example.invalid/shop (remote origin)
Confirmed by releaseId: checkout-2.4.0
Source /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB/source
214 files, the same as in the commit. Nothing was installed or run.
It is not a sandbox: code that you run there can reach your machine.
Delete it with: pulso checkout remove --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB
```

By default it makes the folder in the temporary directory of the system. Choose another one with `--dir`: it must not exist yet, and cannot be inside a repository. `--json` prints the evidence with `directory` and `source`.

## How it decides which code it is

Whoever can send an error or hand you a file can write anything in a diagnostic, so it only says what to look up:

1. The diagnostic must have a single commit (`resolved`). A commit that Pulso only infers from the build is never used.
2. The [registry](release-registry.md) is asked again about each `deploymentId`, `releaseId` and `updateId` of the occurrence. All the registered ones must lead to that commit and that repository.
3. A remote of `--repository` must be that repository, over HTTPS or SSH. The address in the diagnostic is only compared, never opened.
4. The commit must be in your clone, with its full SHA. The command does not fetch it for you.
5. Every file that it writes is compared with the commit.

If a step fails, it says why, leaves nothing behind and exits with 2. It never takes the closest commit, a branch or a tag.

| Message                                  | What to do                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The commit is not known                  | Register the release and declare it in the app. Errors of earlier versions stay without a commit unless you register those too |
| Registered without a single repository   | Send `repository` when you register. To fix an earlier release, [delete it and register it again](release-registry.md)         |
| The registry does not confirm the commit | The release was registered again, or the file was edited. Download the diagnostic again                                        |
| No remote of --repository is …           | Use a clone of that repository. If yours is a mirror that you trust, add the address as a remote with `git remote add`         |
| It does not have the commit              | Run `git fetch` in your clone. In CI, use `fetch-depth: 0`                                                                     |

## Evidence

Next to `source`, `pulso-checkout.json` says which code it is. It has no local paths, so you can keep it with the results of a [reproduction](issue-reproduction.md):

```json
{
  "format": "pulso.source-checkout",
  "version": 1,
  "status": "ready",
  "createdAt": 1798495700000,
  "app": "APP_ID",
  "issueId": "ISSUE_ID",
  "occurrenceId": "OCCURRENCE_ID",
  "repository": "https://example.invalid/shop",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "treeSha": "2b1f0c6f6f7d1f3b5a7f0d8f3f8e0f5f0b6f2a11",
  "releaseIds": ["checkout-2.4.0"],
  "matchedBy": ["releaseId"],
  "files": 214,
  "notIncluded": { "submodules": 0, "lfsFiles": 0 }
}
```

`treeSha` identifies the contents of all the files. Check later that nobody changed them:

```sh
npx @vdymirlabs/pulso-cli checkout verify --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB
```

It exits with 0 if they are the same and with 2 if they are not. It does not look inside what `.gitignore` leaves out, such as `node_modules`, and only says how many of those there are.

## Delete it

```sh
npx @vdymirlabs/pulso-cli checkout remove --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB
```

It only deletes folders that `prepare` made. If you changed something in the checkout, it asks for `--force`, and if you left other files next to `source`, it does not delete them.

## In CI

[`issue-checkout.yml`](../examples/issue-checkout/.github/workflows/issue-checkout.yml) prepares the checkout of an issue in GitHub Actions, keeps the evidence and deletes the code. Add your steps where it says so, without the Pulso token.

## What it isolates and what it does not

- **Your clone does not change.** Git only reads it. The checkout has its own repository, without remotes, history or credentials, and only your user can open its folder.
- **No code runs while it is prepared.** Git ignores your settings and those of the clone: hooks, filters, file monitors and credential helpers. It keeps only `safe.directory`, and downloads nothing.
- **It is not a sandbox.** Installing dependencies or running the project there executes code with your permissions: it can read your files, use the network and change the checkout. For code that you do not trust, do it in a container, a virtual machine or a CI job without secrets.
- **`verify` finds accidents, not attacks.** Code that ran in the checkout could also change the evidence. If that matters, prepare another one.
- **Some things are missing.** Submodules are empty folders, and Git LFS files are pointers. `notIncluded` counts them. There are no dependencies, `.env` files or anything else outside the commit.
- **Files are byte for byte the ones in the commit.** The line ending, encoding and filter rules of `.gitattributes` are not applied.
- **Links cannot lead out.** A commit with a symbolic link to somewhere outside the checkout is refused.
- **It proves the commit, not the build.** The registry says what CI declared. Pulso does not check that the app was really built from that commit.

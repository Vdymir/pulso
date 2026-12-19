<!--
Pull requests are squash-merged. The commit keeps the pull request title (or the subject of its only commit)
and your commit messages, so write them in English in the imperative mood and explain why in the body.
-->

## Why

<!-- The problem this solves. Link the issue, for example "Closes #12". -->

## What changed

## Verification

<!-- List the commands you ran and the ones you couldn't run. See CONTRIBUTING.md#verify. -->

- [ ] `bun fmt && bun run typecheck && bun run lint && bun run test`
- [ ] Native SDK tests for the SDKs I changed
- [ ] `bun protocol/generate.mjs --check` and `bun protocol/events.mjs --check` if I changed the protocol

## Checklist

- [ ] One focused change, with a test that fails without it
- [ ] Protocol, routes and SDK signatures are unchanged, or the change is described above
- [ ] Every SDK stays at parity, or the reason is explained above
- [ ] Docs, `*.es.md` translations and `examples/` match the change
- [ ] Screenshots in English and Spanish for visible dashboard changes
- [ ] No real keys, tokens or personal data

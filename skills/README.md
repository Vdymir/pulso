# Pulso agent skills

English · [Español](README.es.md)

This folder contains [Agent Skills](https://agentskills.io) that teach AI coding agents how to work with Pulso.

| Skill                                             | What it does                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`pulso-integration`](pulso-integration/SKILL.md) | Adds the Pulso SDK to an app: detects the platform (web, Node.js, React Native, Expo, Swift, Android, Flutter, Kotlin Multiplatform), installs and initializes the SDK, wires consent, screens, identity, typed events, crash and native crash reporting, RevenueCat linking and flushing, then verifies data in the dashboard. |

A skill is a folder with a `SKILL.md` file (YAML frontmatter plus instructions), `references/`
that the agent reads only when needed, and optional `scripts/`. The agent loads the skill when
your request matches its description, for example "add Pulso analytics to this app" or "set up
crash reporting with Pulso".

## Requirements

- A Pulso server and an app created in the dashboard, so you have an endpoint and a public key (`pk_…`).
- A local checkout of this repository, to install the skill. The JavaScript SDK comes from npm
  and the Swift SDK from this repository's URL. The Kotlin, Flutter and Kotlin Multiplatform SDKs are
  source integrations, and the agent adds them from that checkout.
- Node.js 18 or newer for `scripts/detect_platform.mjs` and the typed event generator.

Never give the agent's target app your admin token or an API token. The skill only puts the public key in app code.

## Install in Claude Code

Claude Code loads personal skills from `~/.claude/skills/` and project skills from
`<project>/.claude/skills/`. A symlink keeps the skill current when you pull this repository.

```sh
# Personal, available in every project
mkdir -p ~/.claude/skills
ln -s "$PULSO_REPO/skills/pulso-integration" ~/.claude/skills/pulso-integration

# Or only in one app, shared with the team through version control
mkdir -p .claude/skills
cp -R "$PULSO_REPO/skills/pulso-integration" .claude/skills/
```

Start a new session. Claude uses the skill automatically when the request fits, or you can invoke
it with `/pulso-integration`.

## Install in Codex and other agents

Agents that read skill folders in the same format (for example Codex) look in directories such as
`~/.codex/skills/` or `~/.agents/skills/`. Check your agent's documentation for the exact path.

```sh
mkdir -p ~/.codex/skills
ln -s "$PULSO_REPO/skills/pulso-integration" ~/.codex/skills/pulso-integration

# or
mkdir -p ~/.agents/skills
ln -s "$PULSO_REPO/skills/pulso-integration" ~/.agents/skills/pulso-integration
```

If your agent has no skill support, point it at `skills/pulso-integration/SKILL.md` from your
`AGENTS.md` file and ask it to follow that file.

## Upload to Claude.ai

Create a zip file whose root contains the `pulso-integration` folder.

```sh
cd "$PULSO_REPO/skills"
zip -r pulso-integration.zip pulso-integration
```

In Claude.ai, open **Settings → Capabilities**, make sure code execution is enabled, and upload
the zip under **Skills**. In Claude.ai the skill can guide code changes and generate snippets, but it
cannot reach your local Pulso checkout or your app files unless you provide them.

## Use with the Pulso MCP server

When the Pulso MCP tools are available (`pulso_send_test_event`, `pulso_live_events`,
`pulso_sdk_health` and others), the skill tells the agent to use them to generate typed events and
verify the integration. Without them it falls back to curl and the dashboard. See
[docs/mcp.md](../docs/mcp.md) for setup.

## Update or remove

Symlinked installs update with `git pull`. Copied installs need to be copied again. To remove the
skill, delete its folder or symlink from the skills directory.

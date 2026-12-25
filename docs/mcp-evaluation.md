# Why Pulso has an MCP server

English · [Español](mcp-evaluation.es.md) · [MCP server](mcp.md)

## Why MCP is worth it for Pulso

Agents that integrate an analytics SDK fail in predictable ways: they guess API names from other products, invent event names that drift between platforms, never check that events reach the server and cannot see whether a release made things worse. Pulso supports seven client targets with different initialization, consent and crash APIs, so a generic answer is usually wrong for at least one of them.

An MCP server fixes this with tools that agents discover automatically and call with validated arguments:

- **Accurate integration code.** Guides are maintained next to the SDKs and cover installation, initialization, tracking, consent, crash collection and lifecycle for each platform.
- **One source of truth for event names.** Validation and code generation reuse `protocol/generate-events.mjs`, so agent output matches what CI checks.
- **A closed feedback loop.** The agent sends a real test event with the public key and, with a read-only API token, confirms it in Live and SDK Health.
- **Grounded questions about production.** Read-only tools answer questions such as "which issues regressed in the last 7 days?", "what is the NPS of the checkout survey?" or "which campaign converts best?" from real data instead of guesses.

## Alternatives considered

| Option                     | Strengths                                                                                                                                                                                                 | Limits for Pulso                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill or instructions only | No process to run. Good for workflow and conventions.                                                                                                                                                     | Static text. Cannot validate a plan, generate code deterministically, send a test event or read live data. Content can go stale per client.                                                          |
| OpenAPI document only      | `protocol/openapi.yaml` already describes the SDK API.                                                                                                                                                    | Covers the wire protocol, not SDK usage. Agents would call HTTP directly with no guardrails, and the admin API would need the token in the agent's context with write and delete endpoints in reach. |
| CLI (`packages/cli`)       | Works in any terminal and CI. Already handles project setup and source maps.                                                                                                                              | Agents must know it exists and parse human-oriented output. No discovery, typed inputs or resource browsing.                                                                                         |
| **MCP server**             | Discoverable typed tools, structured results, docs as resources, one configuration for every MCP client. Admin access is narrowed to an allowlist that is read-only unless writes are explicitly enabled. | One more local process to configure.                                                                                                                                                                 |

## Decision

Build the MCP server and keep the other pieces as complements. The MCP server is the agent-facing surface for integration and verification. Skills describe when and why to call its tools. The CLI stays the human and CI tool for setup and source map uploads. OpenAPI stays the protocol contract. The server reuses repository code (`protocol/generate-events.mjs`, the docs) instead of duplicating it, and it calls only existing HTTP routes, so it needs no server changes.

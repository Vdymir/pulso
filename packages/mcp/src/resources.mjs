import platformsText from "../../../docs/platforms.md" with { type: "text" };
import integrationsText from "../../../docs/integrations.md" with { type: "text" };
import sdkText from "../../../docs/sdk.md" with { type: "text" };
import readmeText from "../../../protocol/README.md" with { type: "text" };
import eventsText from "../../../protocol/events.json" with { type: "text" };
import mcpText from "../../../docs/mcp.md" with { type: "text" };
import mcpToolsText from "../../../docs/mcp-tools.md" with { type: "text" };
import mcpServiceToolsText from "../../../docs/mcp-service-tools.md" with { type: "text" };

// Bundle resource contents so installed servers never read from a checkout.
export const DOCS = /** @type {const} */ ({
  platforms: ["docs/platforms.md", platformsText, "Platform SDKs, crash reports and typed events"],
  integrations: ["docs/integrations.md", integrationsText, "JavaScript, Expo, privacy, RevenueCat and source maps"],
  sdk: ["docs/sdk.md", sdkText, "JavaScript SDK reference and network contract"],
  protocol: ["protocol/README.md", readmeText, "Protocol v1 rules"],
  "tracking-plan": ["protocol/events.json", eventsText, "Example tracking plan"],
  mcp: ["docs/mcp.md", mcpText, "This MCP server"],
  "mcp-tools": ["docs/mcp-tools.md", mcpToolsText, "Every tool with its arguments and API route"],
  "mcp-service-tools": ["docs/mcp-service-tools.md", mcpServiceToolsText, "Tools for backend services and their incidents"],
});

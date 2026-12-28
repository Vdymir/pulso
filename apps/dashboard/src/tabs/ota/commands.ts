// Commands of the Pulso CLI for OTA updates. Updates are signed where the private key is, never in the browser.
import type { OtaUpdate } from "../../api.ts";

const CLI = "npx @vdymirlabs/pulso-cli ota";
/** App IDs are random and may start with a hyphen, which a separate argument would turn into a flag. */
const target = (appId: string) => `--endpoint ${window.location.origin} --app${appId.startsWith("-") ? "=" : " "}${appId}`;

export const enableCommand = (appId: string) => `PULSO_API_TOKEN=pat_… ${CLI} enable ${target(appId)}`;

export const publishCommand = (appId: string) =>
  `npx expo export --platform ios --platform android
PULSO_API_TOKEN=pat_… ${CLI} publish ${target(appId)} \\
  --channel production --private-key ../keys/private-key.pem`;

/** `severalKeys`: the project may already use another key than the one that signed the update. */
export const rollbackCommand = (appId: string, update: OtaUpdate, severalKeys: boolean) =>
  `PULSO_API_TOKEN=pat_… ${CLI} rollback ${target(appId)} \\
  --to ${update.id} --private-key ../keys/private-key.pem${severalKeys ? ` --key-id ${update.keyId}` : ""}`;

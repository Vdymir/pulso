// Expo OTA updates (apps/server/src/ota.ts and ota-adoption.ts).

export type OtaPlatform = "ios" | "android";

export interface OtaSettings {
  enabled: boolean;
  /** The app's `updates.url`. */
  manifestUrl: string;
  certificates: { keyId: string; fingerprint: string; expiresAt: number }[];
  stored: { assets: number; bytes: number };
}

export interface OtaUpdate {
  id: string;
  channel: string;
  platform: OtaPlatform;
  runtimeVersion: string;
  createdAt: number;
  publishedAt: number;
  keyId: string;
  message: string | null;
  rollbackOf: string | null;
  /** The newest of its channel, platform and runtime version. */
  current: boolean;
}

export interface OtaUpdates {
  updates: OtaUpdate[];
  /** `before` of the next page, or null on the last one. */
  next: number | null;
}

export interface OtaAdoption {
  platforms: { platform: OtaPlatform; users: number; updates: { id: string; users: number; lastSeen: number }[] }[];
}

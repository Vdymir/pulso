// Expo OTA updates (apps/server/src/ota.ts and ota-adoption.ts).

export type OtaPlatform = "ios" | "android";

export interface OtaSettings {
  enabled: boolean;
  /** The app's `updates.url`. */
  manifestUrl: string;
  certificates: { keyId: string; fingerprint: string; expiresAt: number }[];
  stored: { assets: number; bytes: number };
}

export type OtaRolloutStatus = "active" | "paused" | "completed" | "cancelled" | "superseded";

export interface OtaRollout {
  status: OtaRolloutStatus;
  /** Share of installations that are offered the update, not how many have it. */
  percentage: number;
  /** Grows with every change. */
  revision: number;
  startedAt: number;
  updatedAt: number;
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
  /** The newest one for everyone in its channel, platform and runtime version. */
  current: boolean;
  /** Null when it was offered to everyone at once. */
  rollout: OtaRollout | null;
}

export interface OtaActive {
  /** What everyone receives. */
  updates: OtaUpdate[];
  /** Newer updates that only part of the installations were offered. */
  rollouts: OtaUpdate[];
}

export interface OtaUpdates {
  updates: OtaUpdate[];
  /** `before` of the next page, or null on the last one. */
  next: number | null;
}

export interface OtaAdoption {
  platforms: { platform: OtaPlatform; users: number; updates: { id: string; users: number; lastSeen: number }[] }[];
}

// Errors, their symbolication and the people who pay among those affected.

export interface Issue {
  id: string;
  type: string;
  message: string;
  culprit: string | null;
  status: string;
  first_seen: number;
  last_seen: number;
  total: number;
  fatal_count: number;
  first_release: string | null;
  last_release: string | null;
  events: number;
  users: number;
  fatal: number;
}
export interface Symbolication {
  kind: "r8" | "dsym" | "elf";
  status: "symbolicated" | "partial" | "missing_debug_files" | "missing_build" | "toolchain_unavailable" | "failed";
  missing?: string[];
  release?: string | null;
  build?: string | null;
}

export interface DebugFiles {
  files: {
    id: string;
    kind: "r8" | "dsym" | "elf";
    name: string;
    release: string | null;
    build: string | null;
    uuid: string | null;
    arch: string | null;
    mapId: string | null;
    size: number;
    uploadedAt: number;
  }[];
  toolchain: { retrace: boolean; symbolizer: "llvm-symbolizer" | "atos" | null };
}

export interface IssueDetail {
  releases: { version: string | null; ota: string | null; firstSeen: number; lastSeen: number; events: number; users: number }[];
  issue: {
    id: string;
    type: string;
    message: string;
    culprit: string | null;
    status: string;
    first_seen: number;
    last_seen: number;
    count: number;
    fatal_count: number;
    first_release: string | null;
    last_release: string | null;
  };
  latest: null | {
    id: string;
    ts: number;
    rawStack?: string | null;
    /** How a native stack was resolved. Null for JavaScript stacks, which use source maps. */
    symbolication?: Symbolication | null;
    stack: string | null;
    fatal: number;
    handled: number;
    user_key: string | null;
    platform: string | null;
    app_version: string | null;
    release_id?: string | null;
    deployment_id?: string | null;
    environment?: string | null;
    session_id: string | null;
    tags: Record<string, string> | null;
    extra: Record<string, unknown> | null;
    device: Record<string, unknown> | null;
    breadcrumbs: { ts: number; category: string; message: string; data?: unknown }[] | null;
  };
  daily: { day: string; events: number; users: number }[];
  versions: { value: string; events: number }[];
  platforms: { value: string; events: number }[];
  users: number;
  /** Affected users with a production purchase at any time (historical buyers). */
  payingUsers: number;
  /** Affected users whose paid subscription covered the error. */
  activeSubscribers?: number;
  /** Share of this issue's events that carry a user ID and can be matched to purchases. */
  identifiedShare?: number | null;
}

export interface PayerAlert {
  id: string;
  type: string;
  /** Same as `buyers`; kept for older clients. */
  users: number;
  buyers?: number;
  activeSubscribers?: number;
  affectedUsers?: number;
  events?: number;
  identifiedEvents?: number;
  identifiedShare?: number | null;
}

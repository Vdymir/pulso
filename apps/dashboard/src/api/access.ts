// Members, roles and API tokens (apps/server/src/access.ts).

export type Permission = "read" | "write" | "sourcemaps" | "ota" | "releases" | "manage" | "admin";
export type TokenScope = Exclude<Permission, "admin">;
export type Role = "admin" | "editor" | "viewer";

/** Who is signed in, as /api/auth/me returns it. */
export interface Principal {
  kind: "owner" | "member" | "token";
  id: string;
  name: string;
  email?: string;
  role: Role | "owner" | "token";
  permissions: Permission[];
  /** Apps this principal can open, or null for every app. */
  appIds: string[] | null;
}

export interface Member {
  id: string;
  email: string;
  name: string;
  role: Role;
  appIds: string[] | null;
  status: "active" | "invited";
  inviteExpiresAt: number | null;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  appIds: string[] | null;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
}

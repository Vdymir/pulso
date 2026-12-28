// Dashboard members, sessions and scoped API tokens.
//
// Three kinds of principal can call /api:
// - the owner, who holds ADMIN_TOKEN (bearer) or a session opened with it;
// - members, who sign in with email and password and get a session cookie;
// - API tokens (pat_…), long-lived bearer credentials for the MCP server, the CLI and CI.
// Secrets are stored only as SHA-256 hashes (tokens, sessions, invites) or argon2id hashes (passwords).
import { z } from "zod";
import { type DB, parse } from "./db.ts";
import { nowMillis, safeEqual, sha256, shortId, token } from "./util.ts";

/** What a principal may do. Routes declare the one they need. */
export const PERMISSIONS = ["read", "write", "sourcemaps", "ota", "releases", "manage", "admin"] as const;
export type Permission = (typeof PERMISSIONS)[number];
/** Scopes an API token may carry. Tokens can never manage members or other tokens. */
export const TOKEN_SCOPES = ["read", "write", "sourcemaps", "ota", "releases", "manage"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
/** Scopes for one job in CI. Their tokens must name the apps they reach, or they would also reach the ones created later. */
export const PUBLISHING_SCOPES = ["ota", "releases"] as const satisfies readonly TokenScope[];
/**
 * What the scopes of a token allow. Managing an app includes publishing its updates and registering its releases; each
 * of those includes nothing else, not even reading the app.
 */
const scopePermissions = (scopes: readonly Permission[]): ReadonlySet<Permission> =>
  new Set(scopes.includes("manage") ? [...scopes, ...PUBLISHING_SCOPES] : scopes);
export const ROLES = ["admin", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

const ROLE_PERMISSIONS: Record<Role | "owner", readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS,
  editor: ["read", "write", "sourcemaps"],
  viewer: ["read"],
};

export interface Principal {
  readonly kind: "owner" | "member" | "token";
  readonly id: string;
  readonly name: string;
  readonly email?: string;
  readonly role: Role | "owner" | "token";
  readonly permissions: ReadonlySet<Permission>;
  /** App IDs this principal can reach, or null for every app. */
  readonly appIds: readonly string[] | null;
  /** SHA-256 of the session cookie when the request used one. */
  readonly sessionHash?: string;
}

export const canAccessApp = (p: Principal, appId: string) => p.appIds === null || p.appIds.includes(appId);

export const describePrincipal = (p: Principal) => ({
  kind: p.kind,
  id: p.id,
  name: p.name,
  ...(p.email ? { email: p.email } : {}),
  role: p.role,
  permissions: PERMISSIONS.filter((x) => p.permissions.has(x)),
  appIds: p.appIds,
});

export const SESSION_COOKIE = "pulso_session";
/** Sessions end after this much inactivity… */
export const SESSION_IDLE_MS = 12 * 3_600_000;
/** …and at the latest this long after sign-in. */
export const SESSION_MAX_MS = 7 * 86_400_000;
export const INVITE_TTL_MS = 7 * 86_400_000;
const TOUCH_EVERY_MS = 60_000;

export const passwordSchema = z
  .string()
  .min(12, "Use at least 12 characters")
  .max(256, "Use at most 256 characters")
  .refine((v) => v.trim().length >= 12, "Use at least 12 characters");

const appIdsOf = (raw: unknown): string[] | null => {
  const value = parse<unknown>(raw);
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : null;
};

type MemberRow = {
  id: string;
  email: string;
  name: string;
  role: Role;
  app_ids: string | null;
  password_hash: string | null;
  invite_hash: string | null;
  invite_expires_at: number | null;
  created_at: number;
  updated_at: number;
  last_login_at: number | null;
};

type TokenRow = {
  id: string;
  name: string;
  token_hash: string;
  prefix: string;
  scopes: string;
  app_ids: string | null;
  created_by: string | null;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  revoked_at: number | null;
};

type SessionRow = {
  id_hash: string;
  member_id: string | null;
  owner_hash: string | null;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
};

export const publicMember = (m: MemberRow) => ({
  id: m.id,
  email: m.email,
  name: m.name,
  role: m.role,
  appIds: appIdsOf(m.app_ids),
  status: m.password_hash ? ("active" as const) : ("invited" as const),
  inviteExpiresAt: m.invite_hash ? m.invite_expires_at : null,
  createdAt: m.created_at,
  lastLoginAt: m.last_login_at,
});

export const publicToken = (t: TokenRow) => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scopes: (parse<string[]>(t.scopes) ?? []) as TokenScope[],
  appIds: appIdsOf(t.app_ids),
  createdAt: t.created_at,
  expiresAt: t.expires_at,
  lastUsedAt: t.last_used_at,
});

/** A password hash to verify against when the email is unknown, so both paths cost the same. */
let decoy: Promise<string> | undefined;
const decoyHash = () => (decoy ??= Bun.password.hash(token("decoy_"), { algorithm: "argon2id" }));

export const createAccess = (db: DB, adminToken: string, now: () => number = nowMillis) => {
  const ownerHash = sha256(adminToken);
  const memberById = db.prepare("SELECT * FROM members WHERE id = ?");
  const memberByEmail = db.prepare("SELECT * FROM members WHERE email = ?");
  const tokenByHash = db.prepare("SELECT * FROM api_tokens WHERE token_hash = ?");
  const sessionByHash = db.prepare("SELECT * FROM auth_sessions WHERE id_hash = ?");

  const ownerPrincipal = (sessionHash?: string): Principal => ({
    kind: "owner",
    id: "owner",
    name: "Owner",
    role: "owner",
    permissions: new Set(ROLE_PERMISSIONS.owner),
    appIds: null,
    ...(sessionHash ? { sessionHash } : {}),
  });

  const memberPrincipal = (m: MemberRow, sessionHash: string): Principal => ({
    kind: "member",
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role,
    permissions: new Set(ROLE_PERMISSIONS[m.role]),
    appIds: m.role === "admin" ? null : appIdsOf(m.app_ids),
    sessionHash,
  });

  /**
   * Resolves a bearer credential: an API token or the owner's ADMIN_TOKEN. `track` records owner bearer use;
   * signing in to the dashboard with the token is not bearer use.
   */
  const fromBearer = (secret: string, track = true): Principal | null => {
    if (secret.startsWith("pat_")) {
      const t = tokenByHash.get(sha256(secret)) as TokenRow | undefined;
      const at = now();
      if (!t || t.revoked_at !== null || (t.expires_at !== null && t.expires_at <= at)) return null;
      if (t.last_used_at === null || at - t.last_used_at > TOUCH_EVERY_MS)
        db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(at, t.id);
      return {
        kind: "token",
        id: t.id,
        name: t.name,
        role: "token",
        permissions: scopePermissions(parse<Permission[]>(t.scopes) ?? []),
        appIds: appIdsOf(t.app_ids),
      };
    }
    if (!safeEqual(secret, adminToken)) return null;
    // Remembered for the Security Center, which recommends scoped tokens over sharing ADMIN_TOKEN.
    const at = now();
    const last = db.prepare("SELECT value FROM server_state WHERE key = 'owner_bearer_at'").get() as
      { value: string } | undefined;
    if (track && (!last || at - Number(last.value) > TOUCH_EVERY_MS))
      db.prepare("INSERT OR REPLACE INTO server_state (key, value) VALUES ('owner_bearer_at', ?)").run(String(at));
    return ownerPrincipal();
  };

  /** Resolves a session cookie, enforcing idle and absolute expiry and owner token rotation. */
  const fromSession = (cookie: string): Principal | null => {
    const hash = sha256(cookie);
    const s = sessionByHash.get(hash) as SessionRow | undefined;
    const at = now();
    if (!s) return null;
    const expired = s.expires_at <= at || s.last_seen_at + SESSION_IDLE_MS <= at;
    // A session opened with ADMIN_TOKEN dies when the token is rotated.
    const stale = s.member_id === null && s.owner_hash !== ownerHash;
    const member = s.member_id ? (memberById.get(s.member_id) as MemberRow | undefined) : undefined;
    if (expired || stale || (s.member_id && !member?.password_hash)) {
      db.prepare("DELETE FROM auth_sessions WHERE id_hash = ?").run(hash);
      return null;
    }
    if (at - s.last_seen_at > TOUCH_EVERY_MS)
      db.prepare("UPDATE auth_sessions SET last_seen_at = ? WHERE id_hash = ?").run(at, hash);
    return member ? memberPrincipal(member, hash) : ownerPrincipal(hash);
  };

  const openSession = (memberId: string | null) => {
    const secret = token("ses_", 32);
    const at = now();
    db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ? OR last_seen_at <= ?").run(at, at - SESSION_IDLE_MS);
    db.prepare(
      "INSERT INTO auth_sessions (id_hash, member_id, owner_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(sha256(secret), memberId, memberId ? null : ownerHash, at, at, at + SESSION_MAX_MS);
    return secret;
  };

  const closeSession = (hash: string) => db.prepare("DELETE FROM auth_sessions WHERE id_hash = ?").run(hash);
  const closeMemberSessions = (memberId: string) => db.prepare("DELETE FROM auth_sessions WHERE member_id = ?").run(memberId);

  /** The other sessions of the same person: a member, or everyone who signed in with the current ADMIN_TOKEN. */
  const OTHERS = "id_hash != ? AND member_id IS ? AND owner_hash IS ? AND expires_at > ? AND last_seen_at > ?";
  const othersOf = (p: Principal) => {
    const at = now();
    const [memberId, owner] = p.kind === "member" ? [p.id, null] : [null, ownerHash];
    return [p.sessionHash ?? "", memberId, owner, at, at - SESSION_IDLE_MS] as const;
  };
  const countOtherSessions = (p: Principal) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM auth_sessions WHERE ${OTHERS}`).get(...othersOf(p)) as { n: number }).n;
  const closeOtherSessions = (p: Principal) =>
    db.prepare(`DELETE FROM auth_sessions WHERE ${OTHERS}`).run(...othersOf(p)).changes;

  /** Replaces the password of a signed-in member and signs their other sessions out. False when `current` is wrong. */
  const changePassword = async (p: Principal, current: string, next: string): Promise<boolean> => {
    const m = memberById.get(p.id) as MemberRow | undefined;
    if (!m?.password_hash || !(await Bun.password.verify(current, m.password_hash))) return false;
    const hash = await Bun.password.hash(next, { algorithm: "argon2id" });
    // Not if an admin reset the access, or another request changed the password, while this one was hashing.
    const res = db
      .prepare("UPDATE members SET password_hash = ?, updated_at = ? WHERE id = ? AND password_hash = ?")
      .run(hash, now(), m.id, m.password_hash);
    if (!res.changes) return false;
    closeOtherSessions(p);
    return true;
  };

  /** Checks email and password. Unknown emails and pending invites cost one hash verification too. */
  const verifyPassword = async (email: string, password: string): Promise<MemberRow | null> => {
    const m = memberByEmail.get(email.trim().toLowerCase()) as MemberRow | undefined;
    const ok = await Bun.password.verify(password, m?.password_hash ?? (await decoyHash()));
    if (!m?.password_hash || !ok) return null;
    db.prepare("UPDATE members SET last_login_at = ? WHERE id = ?").run(now(), m.id);
    return m;
  };

  const issueInvite = (memberId: string) => {
    const secret = token("inv_", 24);
    const at = now();
    db.prepare("UPDATE members SET invite_hash = ?, invite_expires_at = ?, updated_at = ? WHERE id = ?").run(
      sha256(secret),
      at + INVITE_TTL_MS,
      at,
      memberId,
    );
    return secret;
  };

  const memberByInvite = (secret: string): MemberRow | null => {
    const m = db.prepare("SELECT * FROM members WHERE invite_hash = ?").get(sha256(secret)) as MemberRow | undefined;
    return m && m.invite_expires_at !== null && m.invite_expires_at > now() ? m : null;
  };

  /** Sets the password from a valid invite, consumes it and signs every other session out. */
  const acceptInvite = async (secret: string, password: string): Promise<MemberRow | null> => {
    const m = memberByInvite(secret);
    if (!m) return null;
    const hash = await Bun.password.hash(password, { algorithm: "argon2id" });
    // Accepting signs the member in, so it counts as their first login.
    const t = now();
    const res = db
      .prepare(
        "UPDATE members SET password_hash = ?, invite_hash = NULL, invite_expires_at = NULL, updated_at = ?, last_login_at = ? WHERE id = ? AND invite_hash = ?",
      )
      .run(hash, t, t, m.id, sha256(secret));
    if (!res.changes) return null;
    closeMemberSessions(m.id);
    return memberById.get(m.id) as MemberRow;
  };

  const listMembers = () => (db.prepare("SELECT * FROM members ORDER BY created_at").all() as MemberRow[]).map(publicMember);

  const createMember = (input: { email: string; name: string; role: Role; appIds: string[] | null }) => {
    const at = now();
    const id = shortId();
    db.prepare("INSERT INTO members (id, email, name, role, app_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id,
      input.email.trim().toLowerCase(),
      input.name,
      input.role,
      input.role === "admin" || input.appIds === null ? null : JSON.stringify(input.appIds),
      at,
      at,
    );
    const invite = issueInvite(id);
    return { member: publicMember(memberById.get(id) as MemberRow), invite };
  };

  const findMember = (id: string) => (memberById.get(id) as MemberRow | undefined) ?? null;

  /** Changes role, apps or name. Changing access signs the member out everywhere. */
  const updateMember = (
    id: string,
    input: { name?: string | undefined; role?: Role | undefined; appIds?: string[] | null | undefined },
  ) => {
    const m = findMember(id);
    if (!m) return null;
    const role = input.role ?? m.role;
    const apps = input.appIds === undefined ? appIdsOf(m.app_ids) : input.appIds;
    const appIds = role === "admin" || apps === null ? null : JSON.stringify(apps);
    db.prepare("UPDATE members SET name = ?, role = ?, app_ids = ?, updated_at = ? WHERE id = ?").run(
      input.name ?? m.name,
      role,
      appIds,
      now(),
      id,
    );
    if (role !== m.role || appIds !== m.app_ids) closeMemberSessions(id);
    return publicMember(memberById.get(id) as MemberRow);
  };

  /** Starts a new invite, which doubles as a password reset: the old password stops working. */
  const resetMember = (id: string) => {
    if (!findMember(id)) return null;
    db.prepare("UPDATE members SET password_hash = NULL WHERE id = ?").run(id);
    closeMemberSessions(id);
    const invite = issueInvite(id);
    return { member: publicMember(memberById.get(id) as MemberRow), invite };
  };

  const deleteMember = (id: string) => db.prepare("DELETE FROM members WHERE id = ?").run(id).changes > 0;

  const listTokens = () =>
    (db.prepare("SELECT * FROM api_tokens WHERE revoked_at IS NULL ORDER BY created_at").all() as TokenRow[]).map(publicToken);

  const createToken = (input: {
    name: string;
    scopes: TokenScope[];
    appIds: string[] | null;
    expiresInDays: number | null;
    createdBy: string;
  }) => {
    const secret = token("pat_", 32);
    const at = now();
    const id = shortId();
    db.prepare(
      `INSERT INTO api_tokens (id, name, token_hash, prefix, scopes, app_ids, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.name,
      sha256(secret),
      secret.slice(0, 12),
      JSON.stringify([...new Set(input.scopes)].sort((a, b) => TOKEN_SCOPES.indexOf(a) - TOKEN_SCOPES.indexOf(b))),
      input.appIds === null ? null : JSON.stringify(input.appIds),
      input.createdBy,
      at,
      input.expiresInDays === null ? null : at + input.expiresInDays * 86_400_000,
    );
    return { token: publicToken(db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(id) as TokenRow), secret };
  };

  const revokeToken = (id: string) =>
    db.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(now(), id).changes > 0;

  return {
    fromBearer,
    fromSession,
    openSession,
    closeSession,
    countOtherSessions,
    closeOtherSessions,
    changePassword,
    verifyPassword,
    memberByInvite,
    acceptInvite,
    ownerPrincipal,
    memberPrincipal,
    listMembers,
    createMember,
    findMember,
    updateMember,
    resetMember,
    deleteMember,
    listTokens,
    createToken,
    revokeToken,
  };
};

export type Access = ReturnType<typeof createAccess>;

/**
 * Counts failed sign-ins per key in memory. After `limit` failures inside `windowMs`,
 * the key is blocked until the oldest failure leaves the window.
 */
export const createLimiter = (limit: number, windowMs: number, now: () => number = nowMillis) => {
  const failures = new Map<string, number[]>();
  const recent = (key: string) => (failures.get(key) ?? []).filter((t) => t > now() - windowMs);
  return {
    /** Milliseconds until the key may try again, or 0. */
    blockedFor: (key: string) => {
      const list = recent(key);
      return list.length >= limit ? (list[0] as number) + windowMs - now() : 0;
    },
    fail: (key: string) => {
      const list = recent(key);
      list.push(now());
      failures.set(key, list);
      if (failures.size > 10_000) for (const k of [...failures.keys()].slice(0, 1_000)) failures.delete(k);
    },
    reset: (key: string) => void failures.delete(key),
  };
};

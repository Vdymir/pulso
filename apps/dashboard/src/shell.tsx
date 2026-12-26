import { ChevronsUpDown, LogOut, Search, UserRound, X } from "lucide-react";
import { createContext, Fragment, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AppInfo, Principal } from "./api.ts";
import { go, useApi } from "./hooks.ts";
import { locale, tr } from "./locale.ts";
import { Menu, PageContext, PageHead, type SectionCount } from "./section.tsx";
import { roleLabel } from "./session.tsx";

export interface Account {
  principal: Principal;
  isAdmin: boolean;
  signOut: () => void;
}

/** Who is signed in, from `App`. Without it the shell has no account menu and no server links. */
export const AccountContext = createContext<Account | null>(null);

/** A link of the navigation. Both names are kept so that find understands either language. */
export interface NavItem {
  id: string;
  en: string;
  es: string;
  href: string;
}
export interface NavGroup {
  /** The question this group answers, or null for the first one. */
  label: string | null;
  items: NavItem[];
  /** The items are apps: small screens list them in the app switcher instead of the section picker. */
  apps?: boolean;
}

const nameOf = (item: NavItem) => (locale === "es" ? item.es : item.en);

/** The mark: one pulse on the strip. */
const Mark = () => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
  </svg>
);

/**
 * The frame of every signed-in page: navigation, app switcher, find and account at the left, or in a bar at the top at
 * 900 px and below, and `<main>`. It is one element that the stylesheet rearranges, so nothing exists twice.
 */
export const Shell = ({
  app,
  nav,
  current,
  title,
  tools,
  children,
}: {
  /** The open app. Leave it out on portfolio-level pages. */
  app?: { id: string; name: string };
  nav: NavGroup[];
  /** ID of the open item. */
  current: string;
  /** Draws the page head. Leave it out when the page renders its own `PageHead`. */
  title?: string;
  /** The children of that page head: period, range and main button. */
  tools?: ReactNode;
  children: ReactNode;
}) => {
  const [counts, setCounts] = useState<Record<string, SectionCount>>({});
  const [compared, setCompared] = useState(false);
  const id = useId();
  const list = useRef<HTMLElement>(null);
  const inApp = !!app;
  const label = inApp ? tr("App sections", "Secciones de la app") : tr("Pulso sections", "Secciones de Pulso");

  // On a short window the rail scrolls: bring the open section into view without moving the page.
  useEffect(() => {
    const link = list.current?.querySelector<HTMLElement>("[aria-current]");
    if (!list.current || !link) return;
    const box = list.current.getBoundingClientRect();
    const at = link.getBoundingClientRect();
    if (at.top < box.top || at.bottom > box.bottom) list.current.scrollTop += at.top - box.top - box.height / 2;
  }, [current]);

  const page = useMemo(() => {
    const listed = nav.filter((group) => !group.apps);
    const options = (items: NavItem[]) =>
      items.map((item) => (
        <option key={item.id} value={item.id}>
          {nameOf(item)}
        </option>
      ));
    const all = listed.flatMap((group) => group.items);
    const open = all.find((item) => item.id === current);
    const picker =
      all.length > 1 && open ? (
        <select
          className="section-select"
          aria-label={label}
          value={open.id}
          onChange={(e) => go(all.find((item) => item.id === e.target.value)?.href.slice(1) ?? "/")}
        >
          {listed.map((group) =>
            group.label ? (
              <optgroup key={group.label} label={group.label}>
                {options(group.items)}
              </optgroup>
            ) : (
              <Fragment key="first">{options(group.items)}</Fragment>
            ),
          )}
        </select>
      ) : null;
    return { picker, level: inApp ? (2 as const) : (1 as const), setCounts, compared, setCompared };
  }, [nav, current, label, inApp, compared]);

  return (
    <div className="app">
      <header className="rail">
        <div className="rail-head">
          <a className="brand" href="#/">
            <Mark />
            <span>Pulso</span>
          </a>
          <Switcher app={app} nav={nav} current={current} />
          <Find app={app} nav={nav} />
        </div>
        <nav ref={list} aria-label={label}>
          {nav.map((group, at) => (
            <div
              key={group.label ?? "first"}
              role={group.label ? "group" : undefined}
              aria-labelledby={group.label ? `${id}-${at}` : undefined}
            >
              {group.label && (
                <div className="group" id={`${id}-${at}`}>
                  {group.label}
                </div>
              )}
              {group.items.map((item) => {
                const count = counts[item.id];
                const shown = count && count.n > 0 ? count : undefined;
                return (
                  <Fragment key={item.id}>
                    <a
                      href={item.href}
                      aria-current={item.id === current ? "page" : undefined}
                      data-count={shown?.n}
                      aria-describedby={shown ? `${id}-count-${item.id}` : undefined}
                    >
                      {nameOf(item)}
                    </a>
                    {shown && (
                      <span hidden id={`${id}-count-${item.id}`}>
                        {shown.label}
                      </span>
                    )}
                  </Fragment>
                );
              })}
            </div>
          ))}
        </nav>
        <AccountMenu inApp={inApp} />
      </header>
      <main id="main" tabIndex={-1}>
        <div className="page">
          <PageContext value={page}>
            {title !== undefined && <PageHead title={title}>{tools}</PageHead>}
            {children}
          </PageContext>
        </div>
      </main>
    </div>
  );
};

// ───────── App switcher ─────────

/** The app's name with a native select stretched over it. Without an app only small screens show it. */
const Switcher = ({ app, nav, current }: { app: { id: string; name: string } | undefined; nav: NavGroup[]; current: string }) => {
  // Inside an app the list comes from the server; at portfolio level the navigation already has it.
  const { data } = useApi<unknown>(app ? "/api/apps" : null);
  const known: { id: string; name: string }[] = app
    ? Array.isArray(data) && data.length > 0
      ? (data as AppInfo[])
      : [app]
    : nav.filter((group) => group.apps).flatMap((group) => group.items.map((item) => ({ id: item.id, name: item.en })));
  if (!app && known.length === 0) return null;
  const all = tr("All apps", "Todas las apps");
  return (
    <div className={`switch${app ? "" : " narrow-only"}`}>
      {app ? <h1>{app.name}</h1> : <span>{all}</span>}
      <ChevronsUpDown size={14} strokeWidth={2} aria-hidden="true" />
      <select
        aria-label={tr("Switch app", "Cambiar de app")}
        value={app?.id ?? ""}
        onChange={(e) => go(e.target.value ? `/apps/${e.target.value}/${app ? current : "overview"}` : "/")}
      >
        <option value="">{app ? tr("Portfolio", "Portafolio") : all}</option>
        {known.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </div>
  );
};

// ───────── Find ─────────

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Navigation items whose English or Spanish name contains the text, names that start with it first. */
export const findItems = (nav: NavGroup[], text: string, most = 8): NavItem[] => {
  const wanted = plain(text);
  if (!wanted) return [];
  const rank = (item: NavItem) => {
    const names = [plain(item.en), plain(item.es)];
    return names.some((n) => n.startsWith(wanted))
      ? 0
      : names.some((n) => n.includes(` ${wanted}`))
        ? 1
        : names.some((n) => n.includes(wanted))
          ? 2
          : 3;
  };
  return nav
    .flatMap((group) => group.items)
    .map((item) => ({ item, rank: rank(item) }))
    .filter((found) => found.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, most)
    .map((found) => found.item);
};

const isMac = /mac|iphone|ipad/i.test(navigator.userAgent);

/** Goes to a section or, inside an app, opens a user by ID. Enter always opens the user, as it always has. */
const Find = ({ app, nav }: { app: { id: string } | undefined; nav: NavGroup[] }) => {
  const [text, setText] = useState("");
  const [expanded, setExpanded] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = app ? tr("Go to or find user", "Ir a o buscar usuario") : tr("Go to app or section", "Ir a app o sección");
  const user = text.trim();
  const found = findItems(nav, text);
  const links = [
    ...found.map((item) => ({ href: item.href, name: nameOf(item) as ReactNode })),
    ...(app && user
      ? [
          {
            href: `#/apps/${app.id}/users/${encodeURIComponent(user)}`,
            name: (
              <>
                {tr("Open user", "Abrir usuario")} <em>{user}</em>
              </>
            ),
          },
        ]
      : []),
  ];

  const reset = () => {
    setText("");
    setExpanded(false);
  };

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.key?.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const busy = (document.activeElement as HTMLElement | null)?.closest(
        "input, textarea, select, [contenteditable], [role=dialog]",
      );
      if (busy) return;
      e.preventDefault();
      setExpanded(true);
      // On a small screen the field is not visible until the next render.
      requestAnimationFrame(() => input.current?.focus());
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);

  /** Moves through the field and the links under it. */
  const step = (by: 1 | -1) => {
    const stops = [input.current, ...(form.current?.querySelectorAll<HTMLElement>(".find-results a") ?? [])];
    const at = stops.indexOf(document.activeElement as HTMLInputElement);
    stops[Math.min(Math.max(at + by, 0), stops.length - 1)]?.focus();
  };

  return (
    <>
      <button
        ref={toggle}
        type="button"
        className="icon-button narrow-only"
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => {
          setExpanded(!expanded);
          if (!expanded) requestAnimationFrame(() => input.current?.focus());
        }}
      >
        {expanded ? <X size={20} aria-hidden="true" /> : <Search size={20} aria-hidden="true" />}
      </button>
      <form
        ref={form}
        id={id}
        role="search"
        className={`find${expanded ? " expanded" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          const target = app ? user && links.at(-1) : links[0];
          if (!target) return;
          go(target.href.slice(1));
          reset();
          input.current?.blur();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setText("");
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (links.length === 0) return;
            e.preventDefault();
            step(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Escape") {
            // First back to an empty field, then out of it.
            if (text) {
              setText("");
              input.current?.focus();
            } else {
              setExpanded(false);
              if (expanded && toggle.current?.checkVisibility?.()) toggle.current.focus();
              else input.current?.blur();
            }
          }
        }}
      >
        <Search size={16} aria-hidden="true" />
        <input
          ref={input}
          type="search"
          placeholder={label}
          aria-label={label}
          aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <kbd aria-hidden="true">{isMac ? "⌘K" : "Ctrl K"}</kbd>
        {links.length > 0 && (
          // Keeps the focus in the field: Safari does not focus a clicked link, and the list would close under the pointer.
          <div className="find-results" onMouseDown={(e) => e.preventDefault()}>
            {links.map((link) => (
              <a key={link.href} href={link.href} onClick={reset}>
                {link.name}
              </a>
            ))}
          </div>
        )}
        <span className="visually-hidden" aria-live="polite">
          {links.length > 0
            ? links.length === 1
              ? tr("1 result. Press the down arrow to reach it.", "1 resultado. Pulsa la flecha abajo para llegar a él.")
              : tr(
                  `${links.length} results. Press the down arrow to reach them.`,
                  `${links.length} resultados. Pulsa la flecha abajo para llegar a ellos.`,
                )
            : ""}
        </span>
      </form>
    </>
  );
};

// ───────── Account ─────────

const SERVER: NavItem[] = [
  { id: "access", en: "Access", es: "Acceso", href: "#/access" },
  { id: "security", en: "Security", es: "Seguridad", href: "#/security" },
  { id: "security/activity", en: "Activity log", es: "Registro de actividad", href: "#/security/activity" },
  { id: "security/system", en: "System", es: "Sistema", href: "#/security/system" },
];

const AccountMenu = ({ inApp }: { inApp: boolean }) => {
  const account = useContext(AccountContext);
  if (!account) return null;
  const { principal, isAdmin, signOut } = account;
  const who = principal.kind === "owner" ? tr("Admin token", "Token de administrador") : principal.name;
  const role = roleLabel(principal.role);
  return (
    <Menu
      className="account"
      button={
        <>
          <UserRound size={20} aria-hidden="true" />
          <span className="visually-hidden">{tr("Account:", "Cuenta:")}</span>
          <span className="who">
            <b>{who}</b> <span>{role}</span>
          </span>
          <ChevronsUpDown size={14} aria-hidden="true" />
        </>
      }
    >
      {/* The bar of small screens has no room for the name, so the stylesheet writes it here from the attribute. */}
      <p className="account-who" data-who={`${who}, ${role}`}>
        {principal.email}
      </p>
      {inApp && isAdmin && (
        <>
          {SERVER.map((item) => (
            <a key={item.id} href={item.href}>
              {nameOf(item)}
            </a>
          ))}
          <hr />
        </>
      )}
      <a href="#/preferences">{tr("Preferences", "Preferencias")}</a>
      <hr />
      <button type="button" onClick={signOut}>
        <LogOut size={16} aria-hidden="true" />
        {tr("Sign out", "Salir")}
      </button>
    </Menu>
  );
};

// ───────── Portfolio level ─────────

/**
 * The shell of the pages above a single app: Portfolio, Access, Security and Preferences. `apps` lists the apps in the navigation;
 * without it the shell asks the server. Pass null while they load.
 */
export const PortfolioShell = ({
  current,
  apps: given,
  children,
}: {
  /** "portfolio", "preferences" or the ID of a server page, such as "security/activity". */
  current: string;
  apps?: { id: string; name: string }[] | null;
  children: ReactNode;
}) => {
  const isAdmin = useContext(AccountContext)?.isAdmin ?? false;
  const { data } = useApi<unknown>(given === undefined ? "/api/apps" : null);
  const apps = given ?? (Array.isArray(data) ? (data as AppInfo[]) : null);
  const nav = useMemo(
    (): NavGroup[] => [
      { label: null, items: [{ id: "portfolio", en: "Portfolio", es: "Portafolio", href: "#/" }] },
      ...(apps?.length
        ? [
            {
              label: "Apps",
              apps: true,
              items: apps.map((a) => ({ id: a.id, en: a.name, es: a.name, href: `#/apps/${a.id}/overview` })),
            },
          ]
        : []),
      ...(isAdmin ? [{ label: tr("Server", "Servidor"), items: SERVER }] : []),
    ],
    [apps, isAdmin],
  );
  return (
    <Shell nav={nav} current={current}>
      {children}
    </Shell>
  );
};

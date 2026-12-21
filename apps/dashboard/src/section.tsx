import { ChevronDown } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { decimal, tr } from "./locale.ts";
import { periodText } from "./period.ts";

// ───────── Page head ─────────

/** What the shell tells the page inside it. Only `Shell` provides it. */
export interface PageContextValue {
  /** The section picker that takes the place of the title at 900 px and below. */
  picker: ReactNode;
  /** 1 on portfolio-level pages. Inside an app the first heading is the app's name. */
  level: 1 | 2;
  setCounts: (counts: Record<string, SectionCount>) => void;
  /** Whether the page shows changes from the previous period. See `useCompared`. */
  compared: boolean;
  setCompared: (compared: boolean) => void;
}
export const PageContext = createContext<PageContextValue | null>(null);

/** The title of the page, with its period, date range and main button as children, in that order. */
export const PageHead = ({ title, children }: { title: string; children?: ReactNode }) => {
  const page = useContext(PageContext);
  const Title = page?.level === 2 ? "h2" : "h1";
  return (
    <div className={`page-head${page?.picker ? " has-picker" : ""}`}>
      <Title className="page-title">{title}</Title>
      {page?.picker}
      <span className="spacer" />
      {children}
    </div>
  );
};

/**
 * The main button of a page inside an app, such as "New report". The shell draws the head of those pages, so this puts
 * the button at the end of it. Without a shell it stays where it is written.
 */
export const PageAction = ({ children }: { children: ReactNode }) => {
  const inShell = useContext(PageContext) !== null;
  const [head, setHead] = useState<Element | null>(null);
  useLayoutEffect(() => setHead(document.querySelector(".page-head")), []);
  if (!inShell) return children;
  return head && createPortal(children, head);
};

/** "Nov 22 to Dec 21": what the figures on the page cover, and what they are compared with after `useCompared(true)`. */
export const Period = ({ days }: { days: number }) => (
  <span className="period">{periodText(days, useContext(PageContext)?.compared)}</span>
);

/**
 * Tells `Period` whether the calling page shows changes. Pass true once there is a previous period to compare with, so
 * a new app never claims a comparison it does not show.
 */
export const useCompared = (compared: boolean) => {
  const setCompared = useContext(PageContext)?.setCompared;
  useEffect(() => {
    setCompared?.(compared);
    return () => setCompared?.(false);
  }, [setCompared, compared]);
};

export interface SectionCount {
  n: number;
  /** What it counts, for screen readers: "3 open issues". */
  label: string;
}

/**
 * Shows a count beside sections of the navigation, by section ID, while the calling page is open. Only pass figures
 * the page already loaded. Zero shows nothing.
 */
export const useSectionCounts = (counts: Record<string, SectionCount>) => {
  const setCounts = useContext(PageContext)?.setCounts;
  const key = JSON.stringify(counts);
  useEffect(() => {
    setCounts?.(JSON.parse(key) as Record<string, SectionCount>);
    return () => setCounts?.({});
  }, [setCounts, key]);
};

// ───────── Section ─────────

/**
 * A part of the page: an ink rule, a title and its content, never a box. `table` adds the "Show table" button, which
 * swaps the content for it. `id` makes it a target for `JumpLinks`.
 */
export const Section = ({
  title,
  note,
  tools,
  table,
  id,
  label,
  className,
  children,
}: {
  title: ReactNode;
  /** One line beside the title: how it is sorted, what it leaves out. */
  note?: ReactNode;
  /** Buttons at the right of the title, such as `<CsvButton>` or `<CsvMenu>`. */
  tools?: ReactNode;
  table?: ReactNode;
  id?: string;
  /** Makes it a landmark with this name. Leave it out unless people need to jump to it. */
  label?: string;
  className?: string;
  children?: ReactNode;
}) => {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={`sec${className ? ` ${className}` : ""}`} id={id} aria-label={label}>
      <div className="sec-head">
        <h2 tabIndex={id ? -1 : undefined}>{title}</h2>
        {note && <p>{note}</p>}
        <span className="spacer" />
        {(table || tools) && (
          <div className="tools">
            {table && (
              <button type="button" onClick={() => setAsTable(!asTable)}>
                {asTable ? tr("Show chart", "Ver gráfico") : tr("Show table", "Ver tabla")}
              </button>
            )}
            {tools}
          </div>
        )}
      </div>
      {asTable && table ? table : children}
    </section>
  );
};

/**
 * What a section shows the first time it loads: flat bars of the final height, after 200 ms. `rows` of 38 px by default.
 */
export const Loading = ({ rows = 3, height = 38 }: { rows?: number; height?: number }) => (
  <div className="loading-rows" aria-busy="true">
    <span className="visually-hidden">{tr("Loading…", "Cargando…")}</span>
    {Array.from({ length: rows }, (_, i) => (
      <i key={i} style={{ height }} />
    ))}
  </div>
);

// ───────── Figures ─────────

export interface Reading {
  label: string;
  value: ReactNode;
  /** Usually `<Change>`. */
  change?: ReactNode;
  /** One fact that explains the figure. */
  note?: ReactNode;
}

/** Up to four figures in a ruled row. With `lead`, the first is the one that matters most and is larger. */
export const Readings = ({ items, lead }: { items: Reading[]; lead?: boolean }) => (
  <dl className={`readings${lead ? " lead" : ""}`}>
    {items.map((item) => (
      <div key={item.label}>
        <dt>{item.label}</dt>
        <dd className="figure">{item.value}</dd>
        {(item.change || item.note) && (
          <dd className="sub">
            {item.change} {item.note}
          </dd>
        )}
      </div>
    ))}
  </dl>
);

/** Many small figures, as label and value in up to four columns. */
export const Facts = ({ items }: { items: { label: string; value: ReactNode }[] }) => (
  <dl className="facts">
    {items.map((item) => (
      <div key={item.label}>
        <dt>{item.label}</dt>
        <dd>{item.value}</dd>
      </div>
    ))}
  </dl>
);

/**
 * How a figure moved against the previous period: "↑ 91%", or "↓ 1.8 pts" for ratios. Renders nothing without two
 * values to compare, or when the earlier one is 0. `worse` says which direction is bad news and colors a clear move
 * that way (over 5%, or half a point). Leave it out when neither is: nothing is ever green.
 */
export const Change = ({
  now,
  before,
  days,
  unit = "percent",
  worse,
}: {
  now: number | null | undefined;
  before: number | null | undefined;
  /** Length of both periods, for "on the 30 days before". */
  days: number;
  unit?: "percent" | "points";
  worse?: "up" | "down";
}) => {
  if (typeof now !== "number" || typeof before !== "number" || before === 0) return null;
  const points = unit === "points";
  const delta = points ? (now - before) * 100 : ((now - before) / Math.abs(before)) * 100;
  const size = decimal(Math.abs(delta), points ? 1 : 0);
  const amount = points ? tr(`${size} pts`, `${size} p. p.`) : tr(`${size}%`, `${size} %`);
  const since = tr(`on the ${days} days before`, `respecto a los ${days} días anteriores`);
  if (Number(Math.abs(delta).toFixed(points ? 1 : 0)) === 0)
    return (
      <span className="delta">
        <span aria-hidden="true">= {amount}</span>
        <span className="visually-hidden">{`${tr("no change", "sin cambios")} ${since}`}</span>
      </span>
    );
  const up = delta > 0;
  const bad = worse === (up ? "up" : "down") && Math.abs(delta) > (points ? 0.5 : 5);
  return (
    <span className={`delta${bad ? " bad" : ""}`}>
      <span aria-hidden="true">
        {up ? "↑" : "↓"} {amount}
      </span>
      <span className="visually-hidden">{`${up ? tr("up", "sube") : tr("down", "baja")} ${amount} ${since}`}</span>
    </span>
  );
};

// ───────── Menu ─────────

/** True inside an open or closed `Menu`, so a control can show the short text that fits there. */
export const MenuContext = createContext(false);

/**
 * A button that opens a small panel of buttons, links or fields. The panel is always in the document and only the
 * stylesheet hides it. Escape closes it and returns to the button; a click outside, or on one of its buttons or links,
 * closes it too.
 */
export const Menu = ({ button, className, children }: { button: ReactNode; className?: string; children: ReactNode }) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className={`menu${open ? " open" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button ref={trigger} type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {button}
      </button>
      <div
        id={id}
        className="menu-panel"
        onClick={(e) => {
          if (!(e.target as Element).closest("a, button")) return;
          setOpen(false);
          // The panel disappears with the focused item in it. A link takes the reader elsewhere instead.
          if ((e.target as Element).closest("button")) trigger.current?.focus();
        }}
      >
        <MenuContext value={true}>{children}</MenuContext>
      </div>
    </div>
  );
};

/** The chevron of a button that opens a menu. */
export const MenuChevron = () => <ChevronDown size={14} strokeWidth={2.25} aria-hidden="true" />;

// ───────── Moving inside a page ─────────

/** Buttons that scroll to a `Section` of the same page, by `id`, and focus its title. Put them under the page head. */
export const JumpLinks = ({ items }: { items: { id: string; label: string }[] }) => (
  <div className="jump" role="group" aria-label={tr("On this page", "En esta página")}>
    {items.map((item) => (
      <button
        key={item.id}
        type="button"
        onClick={() => {
          const section = document.getElementById(item.id);
          section?.scrollIntoView({ block: "start" });
          section?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
        }}
      >
        {item.label}
      </button>
    ))}
  </div>
);

interface TabItem {
  id: string;
  label: string;
}

/**
 * Underlined tabs. With an `href` on every item they are links to views that have their own route. Without, they switch
 * `children`, the panel of the current tab, and move with the arrow keys.
 */
export const Tabs = (
  props: { label: string; current: string } & (
    { items: (TabItem & { href: string })[] } | { items: TabItem[]; onSelect: (id: string) => void; children: ReactNode }
  ),
) => {
  const { label, current } = props;
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  if (!("onSelect" in props))
    return (
      <nav className="tabs" aria-label={label}>
        {props.items.map((item) => (
          <a key={item.id} href={item.href} aria-current={item.id === current ? "page" : undefined}>
            {item.label}
          </a>
        ))}
      </nav>
    );
  const { items, onSelect, children } = props;
  const move = (e: React.KeyboardEvent) => {
    const at = items.findIndex((item) => item.id === current);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 }[e.key];
    const next = to === undefined ? undefined : items[(to + items.length) % items.length];
    if (!next) return;
    e.preventDefault();
    onSelect(next.id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next.id)}"]`)?.focus();
  };
  return (
    <>
      <div ref={list} className="tabs" role="tablist" aria-label={label} onKeyDown={move}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${id}-${item.id}`}
            data-tab={item.id}
            aria-selected={item.id === current}
            aria-controls={`${id}-panel`}
            tabIndex={item.id === current ? 0 : -1}
            onClick={() => onSelect(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${current}`}>
        {children}
      </div>
    </>
  );
};

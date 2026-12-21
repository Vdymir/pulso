import { reservedProps } from "./sanitize.js";
import { noop, runtimeGlobals } from "./util.js";

/** The element of a click, read only through these members. */
interface ClickElement {
  tagName?: string;
  id?: string;
  getAttribute?(name: string): string | null;
  closest?(selector: string): ClickElement | null;
  parentElement?: ClickElement | null;
}

/** Elements whose clicks are recorded. A click inside one of them counts for the closest. */
const CLICKABLE = 'a,button,input[type="button"],input[type="submit"],input[type="reset"],[role="button"],[data-pulso]';
const IGNORE = "[data-pulso-ignore]";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A path segment that identifies one record or person rather than a screen. */
const isIdSegment = (segment: string) =>
  /^\d+$/.test(segment) || UUID.test(segment) || /^[0-9a-f]{16,}$/i.test(segment) || /@|%40/i.test(segment);

/**
 * Default name of an automatic web screen: the path with each numeric, UUID, long hexadecimal or email-like segment
 * replaced by `:id`, so `/users/42/orders` becomes `/users/:id/orders`. `normalizeScreen` runs after this.
 */
export const normalizePath = (pathname: string): string =>
  pathname
    .split("/")
    .map((segment) => (segment && isIdSegment(segment) ? ":id" : segment))
    .join("/");

/**
 * Report the browser path on load, `history.pushState`, `history.replaceState` and `popstate`, only when the path
 * changes. Query and hash are ignored. Returns a function that removes the listener and the history patches.
 */
export const watchLocation = (onPath: (pathname: string) => void): (() => void) => {
  const g = runtimeGlobals();
  const win = g.window ?? g;
  const location = g.location;
  const history = g.history;
  if (typeof location?.pathname !== "string" || typeof history?.pushState !== "function" || !win.addEventListener) return noop;
  let last: string | undefined;
  let active = true;
  const check = () => {
    if (!active) return;
    try {
      const path: unknown = location.pathname;
      if (typeof path !== "string" || path === last) return;
      last = path;
      onPath(path);
    } catch {
      // Recording a screen must never break navigation.
    }
  };
  const patch = (method: "pushState" | "replaceState") => {
    const original = history[method];
    if (typeof original !== "function") return noop;
    const patched = function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args);
      check();
      return result;
    };
    history[method] = patched;
    // Another library may have wrapped the method since: then the patch stays but does nothing.
    return () => {
      if (history[method] === patched) history[method] = original;
    };
  };
  const restore = [patch("pushState"), patch("replaceState")];
  win.addEventListener("popstate", check);
  check();
  return () => {
    active = false;
    for (const undo of restore) undo();
    win.removeEventListener("popstate", check);
  };
};

/**
 * The props of a click: tag, `data-pulso` name, element ID and route. Never text, `href`, values, classes or other
 * attributes. Each value is trimmed and cut to 100 characters, and values with `@` or `://` are dropped.
 */
export const clickProps = (element: ClickElement, route: string | null): Record<string, string> =>
  reservedProps({
    tag: typeof element.tagName === "string" ? element.tagName.toLowerCase() : undefined,
    name: element.getAttribute?.("data-pulso"),
    id: element.id,
    route,
  });

/**
 * Report clicks on links, buttons, `[role=button]` and `[data-pulso]` elements through one capturing listener on the
 * document. Clicks inside `[data-pulso-ignore]` are skipped. Returns a function that removes the listener.
 */
export const watchClicks = (onClick: (element: ClickElement) => void): (() => void) => {
  const doc = runtimeGlobals().document;
  if (typeof doc?.addEventListener !== "function") return noop;
  const listener = (event: { target?: unknown }) => {
    try {
      let node = event.target as ClickElement | null | undefined;
      // A text node has no closest(): start from its element.
      if (node && typeof node.closest !== "function") node = node.parentElement;
      if (!node || typeof node.closest !== "function" || node.closest(IGNORE)) return;
      const element = node.closest(CLICKABLE);
      if (element) onClick(element);
    } catch {
      // Recording a click must never break the page.
    }
  };
  doc.addEventListener("click", listener, true);
  return () => doc.removeEventListener("click", listener, true);
};

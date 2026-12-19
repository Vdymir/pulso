import { type ReactNode, useLayoutEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const focusables = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];

/**
 * Modal dialog over the `.modal` backdrop. It keeps Tab inside the panel, closes on Escape or a click
 * on the backdrop, and gives focus back to the element that opened it once it unmounts.
 * Initial focus goes to `[data-autofocus]`, else to the first focusable element, else to the panel.
 */
export function Dialog({ labelledBy, onClose, children }: { labelledBy: string; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = panel.current;
    if (el && !el.contains(document.activeElement)) {
      (el.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el)[0] ?? el).focus();
    }
    // Focus that lands outside the panel (a click on the page behind, a screen reader jump) comes back.
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (el && target && !el.contains(target)) (focusables(el)[0] ?? el).focus();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => {
      // Detach the guard first, or it would pull the restored focus back into the closing panel.
      document.removeEventListener("focusin", onFocusIn);
      if (opener?.isConnected && typeof opener.focus === "function") opener.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key !== "Tab" || !panel.current) return;
    const items = focusables(panel.current);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      e.preventDefault();
      return;
    }
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && close.current()} onKeyDown={onKeyDown}>
      <div ref={panel} className="card stack" role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}

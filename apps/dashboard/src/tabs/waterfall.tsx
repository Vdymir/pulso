// The spans of a trace as a tree of bars, for the traces of the apps and of the backends.
import type { ReactNode } from "react";
import { ms } from "../format.ts";
import { LevelIcon } from "../level.tsx";
import { tr } from "../locale.ts";

interface AnySpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  offsetMs: number;
  durationMs: number;
}

/** Orders spans depth-first so every child follows its parent; spans whose parent is missing become roots. */
export const spanTree = <T extends AnySpan>(spans: T[]): { span: T; depth: number }[] => {
  const ids = new Set(spans.map((s) => s.spanId));
  const children = new Map<string | null, T[]>();
  for (const s of spans) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) && s.parentSpanId !== s.spanId ? s.parentSpanId : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(s);
    else children.set(parent, [s]);
  }
  const out: { span: T; depth: number }[] = [];
  const seen = new Set<string>();
  const visit = (parent: string | null, depth: number) => {
    for (const span of (children.get(parent) ?? []).sort((a, b) => a.offsetMs - b.offsetMs)) {
      if (seen.has(span.spanId)) continue;
      seen.add(span.spanId);
      out.push({ span, depth });
      visit(span.spanId, depth + 1);
    }
  };
  visit(null, 0);
  return out;
};

/** A deeper span is not moved further, or its name would leave the screen. */
const DEEPEST = 12;

export const Waterfall = <T extends AnySpan>({
  spans,
  durationMs,
  failed,
  label,
  detail,
}: {
  spans: T[];
  durationMs: number;
  failed: (span: T) => boolean;
  label: (span: T) => ReactNode;
  detail: (span: T) => ReactNode;
}) => {
  const total = Math.max(durationMs, 1);
  return (
    <ol className="waterfall">
      {spanTree(spans).map(({ span, depth }) => (
        <li key={span.spanId} className={failed(span) ? "failed" : undefined}>
          <span className="waterfall-name" style={{ paddingLeft: Math.min(depth, DEEPEST) * 16 }}>
            <strong>{label(span)}</strong>{" "}
            {failed(span) && (
              <span className="status act">
                <LevelIcon level="act" size={12} />
                {tr("Error", "Error")}
              </span>
            )}{" "}
            <span className="sub">{detail(span)}</span>
          </span>
          <span className="waterfall-track">
            <span
              className="waterfall-bar"
              style={{
                left: `${(span.offsetMs / total) * 100}%`,
                width: `max(2px, ${(span.durationMs / total) * 100}%)`,
              }}
            />
          </span>
          <span className="waterfall-ms">{ms(span.durationMs)}</span>
        </li>
      ))}
    </ol>
  );
};

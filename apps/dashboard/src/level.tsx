import type { ReactNode } from "react";
import type { CheckLevel, SecurityCheck } from "./api.ts";
import { tr } from "./locale.ts";

/** How much something needs a person: act now, keep an eye on it, nothing to do, or checked and fine. */
export type Urgency = "act" | "watch" | "quiet" | "ok";

const SHAPES: Record<Urgency, ReactNode> = {
  act: <path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" fill="currentColor" />,
  watch: <path d="M8 1.5 15.5 14.5H.5z" fill="currentColor" />,
  quiet: <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.75" />,
  ok: <path d="m2.5 8.5 3.5 3.5 7.5-8" fill="none" stroke="currentColor" strokeWidth="2" />,
};

/** The icon of a level. Decorative: always put a word beside it. */
export const LevelIcon = ({ level, size = 14 }: { level: Urgency; size?: number }) => (
  <svg className={`level-icon ${level}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    {SHAPES[level]}
  </svg>
);

/** An icon and a word in the color of the level: `<Level level="watch">Watch</Level>`. */
export const Level = ({ level, children }: { level: Urgency; children: ReactNode }) => (
  <span className={`level ${level}`}>
    <LevelIcon level={level} />
    {children}
  </span>
);

const LEVELS: Record<CheckLevel, { label: string; level: Urgency }> = {
  risk: { label: tr("Risk", "Riesgo"), level: "act" },
  warn: { label: tr("Warning", "Aviso"), level: "watch" },
  info: { label: tr("Note", "Nota"), level: "quiet" },
  ok: { label: tr("Passed", "Correcto"), level: "ok" },
};

/** A level a newer server invents is shown as a note. */
export const levelOf = (check: SecurityCheck): CheckLevel => (Object.hasOwn(LEVELS, check.level) ? check.level : "info");

/** The level of a Security check, with its own word. */
export const LevelBadge = ({ level }: { level: CheckLevel }) => <Level level={LEVELS[level].level}>{LEVELS[level].label}</Level>;

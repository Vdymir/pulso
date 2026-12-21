import { CircleCheck, Info, type LucideIcon, OctagonExclamationPoint, TriangleExclamationPoint } from "lucide-react";
import type { CheckLevel, SecurityCheck } from "./api.ts";
import { tr } from "./locale.ts";

const LEVELS: Record<CheckLevel, { label: string; icon: LucideIcon }> = {
  risk: { label: tr("Risk", "Riesgo"), icon: OctagonExclamationPoint },
  warn: { label: tr("Warning", "Aviso"), icon: TriangleExclamationPoint },
  info: { label: tr("Note", "Nota"), icon: Info },
  ok: { label: tr("Passed", "Correcto"), icon: CircleCheck },
};

/** A level a newer server invents is shown as a note. */
export const levelOf = (check: SecurityCheck): CheckLevel => (Object.hasOwn(LEVELS, check.level) ? check.level : "info");

export const LevelBadge = ({ level }: { level: CheckLevel }) => {
  const { label, icon: Icon } = LEVELS[level];
  return (
    <span className={`level level-${level}`}>
      <Icon size={14} aria-hidden="true" />
      {label}
    </span>
  );
};

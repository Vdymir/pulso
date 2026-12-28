// What a release comparison asks for, from the first choice to the body of the request.
import type {
  ComparisonOptions,
  ComparisonRequest,
  EventStep,
  PropertyFilter,
  ReleaseField,
  ReleaseOption,
  SegmentField,
  Sides,
} from "../../api.ts";
import { type DayRange, isoDay } from "../../csv.ts";
import { tr } from "../../locale.ts";
import { filterBody, filterReady } from "../PropertyFilters.tsx";

export const FIELDS: { id: ReleaseField; label: string }[] = [
  { id: "appVersion", label: tr("App version", "Versión de la app") },
  { id: "updateId", label: tr("OTA update", "Actualización OTA") },
  { id: "buildNumber", label: tr("Build number", "Número de build") },
  { id: "releaseId", label: tr("Release ID", "ID de versión") },
  { id: "deploymentId", label: tr("Deployment ID", "ID de despliegue") },
];
export const SEGMENTS: { id: SegmentField; label: string; any: string }[] = [
  { id: "environment", label: tr("Environment", "Entorno"), any: tr("Any environment", "Cualquier entorno") },
  { id: "channel", label: tr("Channel", "Canal"), any: tr("Any channel", "Cualquier canal") },
  { id: "runtimeVersion", label: "Runtime", any: tr("Any runtime", "Cualquier runtime") },
];

/** An event with its property filters. Without a name it is not asked for. */
export interface Step {
  event: string;
  where: PropertyFilter[];
}
export const NO_STEP: Step = { event: "", where: [] };

/** What is measured. It is remembered by app, because it is the same for every pair of releases. */
export interface Goals {
  followUpHours: number;
  conversion: Step;
  activation: Step;
  steps: Step[];
  windowHours: number;
}
export const NO_GOALS: Goals = { followUpHours: 24, conversion: NO_STEP, activation: NO_STEP, steps: [], windowHours: 24 };

/** Which releases, when and for whom. */
export interface Choice {
  platform: string;
  field: ReleaseField;
  baseline: string;
  candidate: string;
  mode: "concurrent" | "historical";
  dates: Sides<DayRange>;
  segment: Partial<Record<SegmentField, string>>;
  users: "all" | "new" | "returning";
}

export const optionsOf = (options: ComparisonOptions, platform: string, field: ReleaseField | SegmentField): ReleaseOption[] =>
  options.platforms.find((p) => p.platform === platform)?.[field] ?? [];

/** The newest release that was seen, against the one with the most people among the others. */
export const defaultPair = (list: ReleaseOption[]): Sides<string> => {
  const [candidate, ...others] = [...list].sort((a, b) => b.firstSeen - a.firstSeen || b.lastSeen - a.lastSeen);
  const [baseline] = others.sort((a, b) => b.users - a.users);
  return { baseline: baseline?.value ?? "", candidate: candidate?.value ?? "" };
};

const ownDays = (list: ReleaseOption[], value: string): DayRange => {
  const seen = list.find((x) => x.value === value);
  const [from, to] = seen ? [seen.firstSeen, seen.lastSeen] : [Date.now(), Date.now()];
  return { from: isoDay(from), to: isoDay(to) };
};
/** Two releases with the days on which each one was seen, to start from. */
export const pair = (list: ReleaseOption[], sides: Sides<string>): Pick<Choice, "baseline" | "candidate" | "dates"> => ({
  ...sides,
  dates: { baseline: ownDays(list, sides.baseline), candidate: ownDays(list, sides.candidate) },
});

/** The first field that tells two releases apart on a platform. */
export const fieldFor = (options: ComparisonOptions, platform: string): ReleaseField =>
  FIELDS.find(({ id }) => optionsOf(options, platform, id).length > 1)?.id ?? "appVersion";

/** What to compare before anyone chooses: the platform with the most people, among those with two releases. */
export const firstChoice = (options: ComparisonOptions): Choice | null => {
  const people = (platform: string) =>
    Math.max(0, ...optionsOf(options, platform, fieldFor(options, platform)).map((x) => x.users));
  const comparable = (platform: string) => (optionsOf(options, platform, fieldFor(options, platform)).length > 1 ? 1 : 0);
  const [platform] = options.platforms
    .map((p) => p.platform)
    .sort((a, b) => comparable(b) - comparable(a) || people(b) - people(a));
  if (platform === undefined) return null;
  const field = fieldFor(options, platform);
  const list = optionsOf(options, platform, field);
  return { platform, field, ...pair(list, defaultPair(list)), mode: "concurrent", segment: {}, users: "all" };
};

const same = (field: ReleaseField, a: string, b: string) =>
  field === "updateId" ? a.toLowerCase() === b.toLowerCase() : a === b;
const stepReady = (step: Step) => step.where.every(filterReady);

/** Why the comparison cannot be asked for yet, or null when it can. */
export const problem = (choice: Choice, goals: Goals): string | null => {
  if (!choice.baseline || !choice.candidate) return tr("Choose two releases.", "Elige dos versiones.");
  if (same(choice.field, choice.baseline, choice.candidate))
    return tr("Choose two different releases.", "Elige dos versiones distintas.");
  if (choice.mode === "historical" && Object.values(choice.dates).some(({ from, to }) => !from || !to || from > to))
    return tr("Each release needs a start date that is not after its end.", "Cada versión necesita un inicio anterior a su fin.");
  if (goals.steps.length > 0 && (goals.steps.length < 2 || goals.steps.some((s) => !s.event)))
    return tr("A funnel needs an event in each of at least two steps.", "Un embudo necesita un evento en al menos dos pasos.");
  return [goals.conversion, goals.activation, ...goals.steps].every(stepReady)
    ? null
    : tr("Complete or remove the unfinished filters.", "Completa o quita los filtros sin terminar.");
};

export const eventStep = ({ event, where }: Step): EventStep =>
  where.length > 0 ? { event, where: where.map(filterBody) } : event;

export const requestOf = (choice: Choice, goals: Goals, days: number): ComparisonRequest => ({
  platform: choice.platform,
  baseline: { [choice.field]: choice.baseline },
  candidate: { [choice.field]: choice.candidate },
  window: choice.mode === "concurrent" ? { mode: "concurrent", days } : { mode: "historical", ...choice.dates },
  segment: { ...choice.segment, users: choice.users },
  followUpHours: goals.followUpHours,
  ...(goals.conversion.event ? { conversion: eventStep(goals.conversion) } : {}),
  ...(goals.activation.event ? { activation: eventStep(goals.activation) } : {}),
  ...(goals.steps.length > 0 ? { funnel: { steps: goals.steps.map(eventStep), windowHours: goals.windowHours } } : {}),
});

// What a notification about an external probe says, in English and Spanish.
import { DateTime } from "effect";

export type ProbeKind = "probe_silent" | "probe_silent_recovered";

const utc = (at: number) => `${DateTime.formatIso(DateTime.makeUnsafe(at)).slice(0, 16).replace("T", " ")} UTC`;
const TEXT = {
  en: {
    probe_silent: "A probe stopped reporting",
    probe_silent_recovered: "The probe reports again",
    last: (name: string, at: string) => `“${name}” last reported on ${at}`,
    meaning: "Pulso works, but nobody may tell you if it goes down. Check the machine of the probe.",
    since: (name: string, at: string) => `“${name}” had not reported since ${at}`,
  },
  es: {
    probe_silent: "Una sonda dejó de informar",
    probe_silent_recovered: "La sonda vuelve a informar",
    last: (name: string, at: string) => `«${name}» informó por última vez el ${at}`,
    meaning: "Pulso funciona, pero puede que nadie te avise si se cae. Revisa la máquina de la sonda.",
    since: (name: string, at: string) => `«${name}» no informaba desde el ${at}`,
  },
};

export const describeProbe = (kind: ProbeKind, facts: Record<string, string | number | null>, locale: "en" | "es") => {
  const t = TEXT[locale];
  const name = String(facts.probe);
  const since = utc(Number(facts.since));
  return {
    title: `[Pulso] ${t[kind]}`,
    lines: kind === "probe_silent" ? [t.last(name, since), t.meaning] : [t.since(name, since)],
  };
};

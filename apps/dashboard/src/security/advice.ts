// What each check of the server means and how to fix it. The dashboard owns these words.
import type { SecurityCheck } from "../api.ts";
import { int } from "../format.ts";
import { tr } from "../locale.ts";
import { ACCESS_ADVICE, type Advice } from "./advice-access.ts";
import { DATA_ADVICE } from "./advice-data.ts";
import { storageAdvice } from "../storage/advice.ts";
import { quote } from "./text.ts";

const ADVICE: Record<string, (check: SecurityCheck, n: number) => Advice> = { ...ACCESS_ADVICE, ...DATA_ADVICE };

/** Words for a check this dashboard does not know, from a newer server. */
const genericAdvice = (check: SecurityCheck): Advice => ({
  title: tr(`Check ${quote(check.id)}`, `Comprobación ${quote(check.id)}`),
  passed: tr(`Check ${quote(check.id)}`, `Comprobación ${quote(check.id)}`),
  why:
    tr(
      "The server reported a check this version of the dashboard does not describe yet.",
      "El servidor informó de una comprobación que esta versión del dashboard aún no describe.",
    ) + (check.count !== undefined ? ` ${tr("Items found:", "Elementos encontrados:")} ${int(check.count)}.` : ""),
  fix: tr(
    "Update the dashboard to see what it means and how to fix it.",
    "Actualiza el dashboard para ver qué significa y cómo resolverlo.",
  ),
});

export const adviceFor = (check: SecurityCheck) =>
  Object.hasOwn(ADVICE, check.id) ? ADVICE[check.id]!(check, check.count ?? 0) : (storageAdvice(check) ?? genericAdvice(check));

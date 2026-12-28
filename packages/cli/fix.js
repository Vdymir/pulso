// pulso fix: links an issue to what was done to fix it. `report` sends what a machine or a CI job knows, and `list` reads
// it back. They never change the status of the issue, run anything or open the URLs.
import { factsOf, isLink } from "./fix-facts.js";
import { createApi } from "./ota-api.js";
import { COMMIT } from "./ota-evidence.js";
import { runCleanly } from "./ota-report.js";

const FACTS = ["reproduction", "regression", "pr", "commit", "affected-commit", "repository", "ci", "release", "deployment"];
const COMMANDS = {
  report: { needs: ["app", "issue", "id"], takes: ["endpoint", ...FACTS, "ci-commit", "ci-url", "replace", "dry-run", "json"] },
  list: { needs: ["endpoint", "app", "issue"], takes: [] },
};

export const fixUsage = (tr) =>
  [
    "pulso fix report --endpoint URL --app ID --issue ID --id ATTEMPT [--reproduction FILE --regression FILE --pr URL --commit FULL_SHA --affected-commit FULL_SHA --repository URL --ci passed|failed --ci-commit FULL_SHA --ci-url URL --release ID --deployment ID --replace --dry-run --json]",
    "pulso fix list --endpoint URL --app ID --issue ID",
    "  " +
      tr(
        "They read PULSO_API_TOKEN: a token with the write scope, limited to the app. --dry-run shows what report would send, without a server or a token.",
        "Leen PULSO_API_TOKEN: un token con el alcance write, limitado a la app. --dry-run muestra lo que report enviaría, sin servidor ni token.",
      ),
  ].join("\n");

export const isLocalFix = (positionals, values) => positionals[1] === "report" && values["dry-run"] === true;

/** Throws the usage unless the command and its flags are complete. */
export const checkFix = (positionals, values, tr) => {
  const command = Object.hasOwn(COMMANDS, positionals[1] ?? "") ? COMMANDS[positionals[1]] : null;
  if (!command || positionals.length !== 2 || command.needs.some((name) => !values[name])) throw Error(fixUsage(tr));
  const extra = Object.keys(values).find((name) => !["lang", ...command.needs, ...command.takes].includes(name));
  if (extra) throw Error(tr(`fix ${positionals[1]} does not take --${extra}`, `fix ${positionals[1]} no admite --${extra}`));
  // A URL resolves these, so they would lead to another route.
  if ([".", ".."].includes(values.issue)) throw Error(tr("Invalid issue ID", "ID de incidencia inválido"));
  if (positionals[1] === "list") return;
  if (!values.endpoint && !values["dry-run"]) throw Error(fixUsage(tr));
  // An empty one is usually a variable that is not set in the CI job.
  const empty = Object.keys(values).find((name) => values[name] === "");
  if (empty) throw Error(tr(`--${empty} is empty`, `--${empty} está vacío`));
  if (!FACTS.some((name) => values[name] !== undefined)) throw Error(tr("There is nothing to report", "No hay nada que enviar"));
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(values.id))
    throw Error(
      tr(
        "--id takes up to 80 letters, digits, dots, _ or -, such as pr-412",
        "--id recibe hasta 80 letras, dígitos, puntos, _ o -, como pr-412",
      ),
    );
  for (const name of ["commit", "affected-commit", "ci-commit"])
    if (values[name] !== undefined && !COMMIT.test(values[name]))
      throw Error(tr(`--${name} takes a full commit SHA`, `--${name} recibe el SHA completo de un commit`));
  for (const name of ["pr", "ci-url"])
    if (values[name] !== undefined && !isLink(values[name]))
      throw Error(
        tr(
          `--${name} takes a complete https URL without user, query or fragment`,
          `--${name} recibe una URL https completa, sin usuario, consulta ni fragmento`,
        ),
      );
  if (values.ci !== undefined && !["passed", "failed"].includes(values.ci))
    throw Error(tr("Expected --ci passed or failed", "Se espera --ci passed o failed"));
  if (values.ci !== undefined ? !(values["ci-commit"] ?? values.commit) : (values["ci-commit"] ?? values["ci-url"]) !== undefined)
    throw Error(tr("Pass --ci with --ci-commit or --commit", "Pasa --ci con --ci-commit o --commit"));
};

const LISTS = ["declaredReleases", "declaredDeployments"];
/** With the revision that is there now, the server replaces values, and refuses if somebody else changes them meanwhile. */
const replacing = async (api, id, facts) => {
  const { fixes } = await api("GET", "");
  const current = fixes.find((fix) => fix.fixId === id);
  if (!current) return facts;
  const body = { revision: current.revision, ...facts };
  // A flag adds one ID, so it must not take the others out.
  for (const name of LISTS) if (body[name]) body[name] = [...new Set([...(current.reported[name]?.value ?? []), ...body[name]])];
  return body;
};

const report = async ({ values, api, print, tr }) => {
  const facts = factsOf(values, tr);
  if (values["dry-run"]) {
    if (values.json) console.log(JSON.stringify(facts));
    else print([tr("Nothing was sent. It would send:", "No se envió nada. Enviaría:"), `  ${JSON.stringify(facts)}`]);
    return;
  }
  const body = values.replace ? await replacing(api, values.id, facts) : facts;
  const fix = await api("PATCH", `/${values.id}`, body).catch((error) => {
    if (error.status !== 409) throw error;
    const hint = values.replace
      ? tr("Somebody changed it meanwhile, or it is full", "Alguien lo cambió mientras tanto, o está completo")
      : tr("Pass --replace to overwrite it on purpose", "Pasa --replace para sustituirlo a propósito");
    throw Object.assign(Error(`${error.message}\n${hint}`), { exitCode: 2 });
  });
  if (values.json) {
    console.log(JSON.stringify(fix));
    return;
  }
  print([
    tr(`Saved in ${fix.fixId}, revision ${fix.revision}. Sent:`, `Guardado en ${fix.fixId}, revisión ${fix.revision}. Enviado:`),
    `  ${JSON.stringify(body)}`,
    tr(
      "Pulso shows it as reported, not verified, and the issue keeps its status.",
      "Pulso lo muestra como declarado, sin verificar, y la incidencia conserva su estado.",
    ),
  ]);
};

export const fix = ({ positionals, values, endpoint, tr }) =>
  runCleanly(async (print) => {
    const base = `/issues/${encodeURIComponent(values.issue)}/fixes`;
    const api = isLocalFix(positionals, values) ? null : createApi({ endpoint, app: values.app, base, scope: "write", tr });
    if (positionals[1] === "list") console.log(JSON.stringify(await api("GET", ""), null, 2));
    else await report({ values, api, print, tr });
  });

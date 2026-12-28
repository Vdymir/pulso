// Whether a fix worked, by platform: the verdict, its sample and what is missing to say more.
import { useId, useState } from "react";
import { api, type FixCode, type FixGroup, type FixReview, type FixVerification, type PlatformVerdict } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { counted, date, int, pct, platformName } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Facts, Loading } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { FlowForm } from "./FlowForm.tsx";
import { CODE_KINDS, expectedText, flowText, leadOf, MATCHES, reasonsOf, stateOf } from "./verification-text.ts";

type Group = FixGroup & { name: string };
const groupColumns = (isFlow: boolean): Column<Group>[] => [
  { key: "g", label: tr("Code", "Código"), render: (g) => <strong>{g.name}</strong> },
  { key: "p", label: tr("People", "Personas"), num: true, render: (g) => int(g.people) },
  {
    key: "d",
    label: isFlow
      ? tr("Days of use that reached the flow", "Días de uso que llegaron al flujo")
      : tr("Days of use", "Días de uso"),
    num: true,
    render: (g) => int(g.days),
  },
  { key: "e", label: tr("With the error", "Con el error"), num: true, render: (g) => int(g.errorDays) },
  {
    key: "r",
    label: tr("Rate and range", "Tasa y rango"),
    num: true,
    render: ({ rate }) => (rate ? `${pct(rate.value)} (${pct(rate.low)} – ${pct(rate.high)})` : "—"),
  },
];
const groupsOf = ({ before, withFix, meanwhile }: PlatformVerdict): Group[] =>
  [
    { name: tr("Before the fix", "Antes de la corrección"), group: before },
    { name: tr("With the fix", "Con la corrección"), group: withFix },
    { name: tr("Without it, in the same days", "Sin ella, en los mismos días"), group: meanwhile },
  ].flatMap(({ name, group }) => (group ? [{ ...group, name }] : []));

const nameOf = (c: FixCode) =>
  [
    [c.appVersion, c.buildNumber && `(${c.buildNumber})`].filter(Boolean).join(" "),
    c.updateId && `OTA ${c.updateId}`,
    c.releaseId,
    c.deploymentId,
  ]
    .filter(Boolean)
    .join(" · ") || tr("It does not say", "No lo dice");
const codeColumns: Column<FixCode>[] = [
  { key: "v", label: tr("Version", "Versión"), render: (c) => nameOf(c) },
  { key: "k", label: tr("The fix", "La corrección"), render: (c) => CODE_KINDS[c.kind] ?? c.kind },
  { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (c) => int(c.sessions) },
  { key: "e", label: tr("Errors since the fix", "Errores desde la corrección"), num: true, render: (c) => int(c.errors) },
  { key: "l", label: tr("Last error", "Último error"), num: true, render: (c) => date(c.lastError) },
];

interface Editing {
  review: FixReview;
  busy: boolean;
  save: (change: Partial<Pick<FixReview, "flows" | "dismissed">>) => Promise<boolean>;
}

const Platform = ({
  verdict: p,
  settings,
  edit,
}: {
  verdict: PlatformVerdict;
  settings: FixVerification["settings"];
  edit: Editing | null;
}) => {
  const [choosing, setChoosing] = useState(false);
  const heading = useId();
  const { label, level } = stateOf(p.state);
  const reasons = reasonsOf(p, settings);
  const isSeen = p.withFix !== null;
  const expected = expectedText(p);
  return (
    <section className="fix-platform" aria-labelledby={heading}>
      <h5 id={heading}>{platformName(p.platform)}</h5>
      <p>
        <Level level={level}>{label}</Level>
      </p>
      <p>
        {leadOf(p)} {expected}
      </p>
      {reasons.length > 0 && (
        <ul className="fix-reasons" aria-label={tr("What is missing", "Qué falta")}>
          {reasons.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {isSeen && (
        <>
          <DataTable rows={groupsOf(p)} columns={groupColumns(p.exposure === "flow")} />
          <Facts
            items={[
              { label: tr("What comes before the error", "Qué precede al error"), value: flowText(p) },
              {
                label: tr("Why this code counts", "Por qué cuenta este código"),
                value:
                  p.basis === "commit"
                    ? tr("Registered at the fix commit", "Registrado con el commit de la corrección")
                    : tr("Declared, not verified", "Declarado, sin verificar"),
              },
              { label: tr("First seen running", "Primera vez en uso"), value: date(p.firstSeen) },
              {
                label: tr("Checks", "Comprobaciones"),
                value: p.plan
                  ? tr(
                      `${int(p.plan.check)} of ${int(p.plan.checks)}. ${p.plan.nextAt ? `Next one: ${date(p.plan.nextAt)}` : "No more are left"}`,
                      `${int(p.plan.check)} de ${int(p.plan.checks)}. ${p.plan.nextAt ? `La próxima: ${date(p.plan.nextAt)}` : "No quedan más"}`,
                    )
                  : tr(
                      `They begin with ${int(settings.minUsers)} people`,
                      `Empiezan cuando haya ${int(settings.minUsers)} personas`,
                    ),
              },
            ]}
          />
          {edit && !choosing && (
            <button type="button" className="quiet" onClick={() => setChoosing(true)}>
              {tr("Change what comes before the error", "Cambiar qué precede al error")}
              <span className="visually-hidden"> ({platformName(p.platform)})</span>
            </button>
          )}
          {edit && choosing && (
            <FlowForm
              verdict={p}
              review={edit.review}
              busy={edit.busy}
              onCancel={() => setChoosing(false)}
              onSave={(flows) => void edit.save({ flows }).then((saved) => saved && setChoosing(false))}
            />
          )}
          <details className="nested">
            <summary>{tr("Versions and their errors", "Versiones y sus errores")}</summary>
            <DataTable rows={p.code} columns={codeColumns} limit={10} />
          </details>
        </>
      )}
    </section>
  );
};

const Successors = ({ appId, data, edit }: { appId: string; data: FixVerification; edit: Editing | null }) => {
  const { successors, review, pendingSuccessors } = data;
  if (successors.length === 0) return null;
  const listed = successors.filter((s) => !s.dismissed).length;
  return (
    <>
      <h5>{tr("New issues that may be the same one", "Incidencias nuevas que podrían ser la misma")}</h5>
      <p className="muted">
        {tr(
          "A fix changes the code, and an error can get another name with it. Pulso does not join them: check each one.",
          "Una corrección cambia el código y el error puede aparecer con otro nombre. Pulso no las une: revisa cada una.",
        )}
      </p>
      <ul className="fix-successors">
        {successors.map((s) => (
          <li key={s.issueId}>
            <div>
              <a href={`#/apps/${encodeURIComponent(appId)}/errors/${encodeURIComponent(s.issueId)}`}>{s.type}</a>
              <p>{s.message}</p>
              <p className="muted">
                {[
                  s.matches.map((m) => MATCHES[m] ?? m).join(", "),
                  counted(s.errors, "error", tr("errors", "errores")),
                  date(s.firstSeen),
                ].join(" · ")}
              </p>
            </div>
            {edit ? (
              <button
                type="button"
                disabled={edit.busy}
                aria-label={
                  s.dismissed
                    ? tr(`${s.type}: ${s.message}. It may be the same one`, `${s.type}: ${s.message}. Podría ser la misma`)
                    : tr(`${s.type}: ${s.message}. It is another problem`, `${s.type}: ${s.message}. Es otro problema`)
                }
                onClick={() =>
                  void edit.save({
                    dismissed: s.dismissed ? review.dismissed.filter((id) => id !== s.issueId) : [...review.dismissed, s.issueId],
                  })
                }
              >
                {s.dismissed
                  ? tr("It may be the same one", "Podría ser la misma")
                  : tr("It is another problem", "Es otro problema")}
              </button>
            ) : (
              s.dismissed && <span className="muted">{tr("Checked: another problem", "Revisada: otro problema")}</span>
            )}
          </li>
        ))}
      </ul>
      {pendingSuccessors > listed && (
        <p className="performance-note">
          {tr(`There are ${int(pendingSuccessors - listed)} more.`, `Hay ${int(pendingSuccessors - listed)} más.`)}
        </p>
      )}
    </>
  );
};

const Loaded = ({ appId, issueId, fixId }: { appId: string; issueId: string; fixId: string }) => {
  const path = `/api/apps/${encodeURIComponent(appId)}/issues/${encodeURIComponent(issueId)}/fixes/${encodeURIComponent(fixId)}/verification`;
  const { data, error, reload } = useApi<FixVerification>(path);
  const canWrite = useAccess().can("write");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (error && !data)
    return (
      <p className="empty">
        {tr("The verdict could not be loaded. ", "No se ha podido cargar el veredicto. ")}
        <button type="button" onClick={reload}>
          {tr("Retry the verdict", "Reintentar el veredicto")}
        </button>
      </p>
    );
  if (!data) return <Loading rows={2} />;
  const save: Editing["save"] = async (change) => {
    setBusy(true);
    setFailure(null);
    try {
      await api(path, { method: "PATCH", body: { revision: data.review.revision, ...change } });
      return true;
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      // Also when it failed: somebody else may have changed it meanwhile.
      reload();
      setBusy(false);
    }
  };
  const edit = canWrite ? { review: data.review, busy, save } : null;
  return (
    <>
      {failure && (
        <div className="error-box" role="alert">
          {tr("The change was not saved: ", "El cambio no se ha guardado: ")}
          {failure}
        </div>
      )}
      {data.platforms.length === 0 && (
        <p className="empty">
          {tr("No platform is known for this issue.", "No se conoce ninguna plataforma de esta incidencia.")}
        </p>
      )}
      {data.platforms.map((p) => (
        <Platform key={p.platform} verdict={p} settings={data.settings} edit={edit} />
      ))}
      <Successors appId={appId} data={data} edit={edit} />
      {data.errorsWithoutPlatform > 0 && (
        <p className="performance-note">
          {tr(
            `${int(data.errorsWithoutPlatform)} errors do not say their platform and are in no verdict.`,
            `${int(data.errorsWithoutPlatform)} errores no dicen su plataforma y no están en ningún veredicto.`,
          )}
        </p>
      )}
      <p className="muted">
        {tr(
          "It describes what was seen and not its cause: the same release has other changes. It does not change the status of the issue.",
          "Describe lo que se ha visto y no su causa: la misma versión tiene otros cambios. No cambia el estado de la incidencia.",
        )}
      </p>
    </>
  );
};

/** The newest attempt is checked at once. The others wait, because each one reads weeks of events. */
export const Verification = (props: { appId: string; issueId: string; fixId: string; isNewest: boolean }) => {
  const [open, setOpen] = useState(props.isNewest);
  return (
    <>
      <h4>{tr("Did it work?", "¿Ha funcionado?")}</h4>
      {open ? (
        <Loaded {...props} />
      ) : (
        <button type="button" onClick={() => setOpen(true)}>
          {tr("Check it with later telemetry", "Comprobarlo con la telemetría posterior")}
          <span className="visually-hidden"> ({props.fixId})</span>
        </button>
      )}
    </>
  );
};

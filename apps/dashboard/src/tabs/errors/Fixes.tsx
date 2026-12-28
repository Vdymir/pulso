// What was tried to fix an issue: what people, CI and agents reported, apart from what Pulso checked.
import type { ReactNode } from "react";
import type { FixDeployment, IssueFix, IssueFixes } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { date, platformName } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Facts, Loading, Section } from "../../section.tsx";
import { Verification } from "./Verification.tsx";
import "./fixes.css";

const NONE = tr("Not reported", "Sin declarar");
const UNKNOWN = tr("Unknown", "Se desconoce");

/** Only https opens, whatever the answer says, and the whole address is on screen because Pulso did not visit it. */
const External = ({ url }: { url: string }) =>
  url.startsWith("https://") ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {url}
      <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en otra pestaña)")}</span>
    </a>
  ) : (
    url
  );
const Commit = ({ sha }: { sha: string }) => (
  <code title={sha} aria-label={sha}>
    {sha.slice(0, 12)}
  </code>
);

const OUTCOMES = {
  reproduced: tr("Reproduced, not confirmed", "Reproducida, sin confirmar"),
  "not-reproduced": tr("Not reproduced", "No se reprodujo"),
  blocked: tr("Blocked", "Bloqueada"),
};
const on = (text: string, platform: string) => `${text} (${platformName(platform)})`;

const reportedOf = ({ reported: r }: IssueFix) => {
  const [reproduction, regression, ci] = [r.reproduction?.value, r.regression?.value, r.ci?.value];
  const commit = (sha: string | undefined): ReactNode => (sha ? <Commit sha={sha} /> : NONE);
  return [
    { label: tr("Pull request", "Pull request"), value: r.pullRequestUrl ? <External url={r.pullRequestUrl.value} /> : NONE },
    { label: tr("Affected commit", "Commit afectado"), value: commit(r.affectedCommit?.value) },
    { label: tr("Fix commit", "Commit de la corrección"), value: commit(r.fixCommit?.value) },
    { label: tr("Repository", "Repositorio"), value: r.repository?.value ?? NONE },
    {
      label: tr("Reproduction", "Reproducción"),
      value: reproduction
        ? on(
            reproduction.confirmed ? tr("Reproduced and confirmed", "Reproducida y confirmada") : OUTCOMES[reproduction.outcome],
            reproduction.platform,
          )
        : NONE,
    },
    {
      label: tr("Regression test", "Prueba de regresión"),
      value: regression
        ? on(
            regression.proven
              ? tr("Fails without the fix, passes with it", "Falla sin la corrección y pasa con ella")
              : tr("Does not prove the fix", "No demuestra la corrección"),
            regression.platform,
          )
        : NONE,
    },
    {
      label: "CI",
      value: ci ? (
        <>
          {ci.status === "passed" ? tr("Passed", "Pasó") : tr("Failed", "Falló")}
          {ci.url && (
            <>
              {" · "}
              <External url={ci.url} />
            </>
          )}
        </>
      ) : (
        NONE
      ),
    },
  ];
};

const STATES = {
  registered: tr("In the release registry", "En el registro de versiones"),
  unregistered: tr("Not in the release registry", "No está en el registro de versiones"),
  unknown: UNKNOWN,
};
const checkedOf = ({ checked, contains }: IssueFix) => {
  const matches = {
    same_commit: tr("On the commits of this attempt", "Con los commits de este intento"),
    other_commit: tr("On another commit", "Con otro commit"),
    unknown: UNKNOWN,
  };
  const exact = contains.releases.filter((r) => r.basis === "commit").map((r) => r.releaseId);
  const declared = contains.releases.filter((r) => r.basis === "declared").map((r) => r.releaseId);
  return [
    { label: tr("Affected commit", "Commit afectado"), value: STATES[checked.affectedCommit] },
    { label: tr("Fix commit", "Commit de la corrección"), value: STATES[checked.fixCommit] },
    { label: tr("Reproduction", "Reproducción"), value: matches[checked.reproduction] },
    { label: tr("Regression test", "Prueba de regresión"), value: matches[checked.regression] },
    { label: "CI", value: matches[checked.ci] },
    { label: tr("Releases of the fix commit", "Versiones del commit de la corrección"), value: exact.join(", ") || UNKNOWN },
    ...(declared.length > 0
      ? [{ label: tr("Declared releases, not verified", "Versiones declaradas, sin verificar"), value: declared.join(", ") }]
      : []),
  ];
};

const Attempt = ({ appId, issueId, fix, isNewest }: { appId: string; issueId: string; fix: IssueFix; isNewest: boolean }) => {
  const { deployments, more } = fix.contains;
  const columns: Column<FixDeployment>[] = [
    {
      key: "d",
      label: tr("Deployment", "Despliegue"),
      render: (d) =>
        d.registered ? (
          <a href={`/api/apps/${encodeURIComponent(appId)}/deployments/${encodeURIComponent(d.deploymentId)}`}>
            {d.deploymentId}
          </a>
        ) : (
          d.deploymentId
        ),
    },
    { key: "e", label: tr("Environment", "Entorno"), render: (d) => d.environment ?? UNKNOWN },
    { key: "p", label: tr("Platforms", "Plataformas"), render: (d) => d.platforms.map(platformName).join(", ") || UNKNOWN },
    {
      key: "b",
      label: tr("Why it is here", "Por qué aparece"),
      render: (d) =>
        d.basis === "commit"
          ? tr("Registered at the fix commit", "Registrado con el commit de la corrección")
          : d.registered
            ? tr("Declared, not verified", "Declarado, sin verificar")
            : tr("Declared, not in the registry", "Declarado, no está en el registro"),
    },
    { key: "r", label: tr("Registered", "Registrado"), num: true, render: (d) => date(d.registeredAt) },
  ];
  return (
    <article className="fix" aria-label={tr(`Attempt ${fix.fixId}`, `Intento ${fix.fixId}`)}>
      <h3>{fix.fixId}</h3>
      <p className="muted">{tr(`Updated ${date(fix.updatedAt)}`, `Actualizado: ${date(fix.updatedAt)}`)}</p>
      <Verification appId={appId} issueId={issueId} fixId={fix.fixId} isNewest={isNewest} />
      <h4>{tr("Reported, not verified by Pulso", "Declarado, sin verificar por Pulso")}</h4>
      <Facts items={reportedOf(fix)} />
      <h4>{tr("Checked by Pulso", "Comprobado por Pulso")}</h4>
      <Facts items={checkedOf(fix)} />
      <h4>{tr("Deployments with the fix", "Despliegues con la corrección")}</h4>
      {deployments.length > 0 ? (
        <DataTable rows={deployments} columns={columns} limit={10} />
      ) : (
        <p className="empty">
          {tr(
            "None is known. Pulso links a deployment only by its exact commit or because somebody declares it, so a later one may have the fix.",
            "No se conoce ninguno. Pulso solo vincula un despliegue por su commit exacto o porque alguien lo declara, así que uno posterior podría tener la corrección.",
          )}
        </p>
      )}
      {more && <p className="performance-note">{tr("There are more in the registry.", "Hay más en el registro.")}</p>}
    </article>
  );
};

export const Fixes = ({ appId, issueId }: { appId: string; issueId: string }) => {
  const { data, error, reload } = useApi<IssueFixes>(`/api/apps/${appId}/issues/${encodeURIComponent(issueId)}/fixes`);
  const content = () => {
    if (error)
      return (
        <p className="empty">
          {tr("The fix attempts could not be loaded. ", "No se han podido cargar los intentos de corrección. ")}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </p>
      );
    if (!data) return <Loading />;
    if (data.fixes.length === 0)
      return (
        <p className="empty">
          {tr(
            "Nobody linked a fix yet. Send one with pulso fix report from your computer or CI, or with the MCP server.",
            "Nadie ha vinculado todavía una corrección. Envía una con pulso fix report desde tu equipo o CI, o con el servidor MCP.",
          )}
        </p>
      );
    return data.fixes.map((fix, i) => <Attempt key={fix.fixId} appId={appId} issueId={issueId} fix={fix} isNewest={i === 0} />);
  };
  return (
    <Section
      title={tr("Fix attempts", "Intentos de corrección")}
      note={tr("They do not change the status of the issue", "No cambian el estado de la incidencia")}
    >
      {content()}
    </Section>
  );
};

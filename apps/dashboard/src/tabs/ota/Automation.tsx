// Automatic pauses: who lets Pulso pause the rollouts of each channel, and what it decided. Off until somebody approves it.
import { useId, useState } from "react";
import { api, type OtaPolicies, type OtaPolicy, type OtaPolicyDecision } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { Dialog } from "../../Dialog.tsx";
import { ago, date, platformName } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { metricName } from "../releases/advice-text.ts";
import { automationText, decisionText, policyState } from "./automation-text.ts";

const isPolicies = (x: unknown): x is OtaPolicies => Array.isArray((x as OtaPolicies | null)?.policies);
/** What is authorized and what was decided. `reload` asks for both again. */
export const useAutomation = (appId: string) => {
  const base = `/api/apps/${appId}/ota/policies`;
  const { data, error, reload } = useApi<unknown>(base);
  const history = useApi<{ decisions?: OtaPolicyDecision[] }>(`${base}/decisions`);
  const { reload: reloadHistory } = history;
  return {
    data: isPolicies(data) ? data : null,
    error,
    decisions: history.data?.decisions ?? [],
    historyError: history.error,
    reload: () => {
      reload();
      reloadHistory();
    },
  };
};
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const pathOf = (appId: string, channel: string) => `/api/apps/${appId}/ota/policies/${encodeURIComponent(channel)}`;

const ErrorBox = ({ children }: { children: string }) => (
  <div className="error-box" role="alert">
    {children}
  </div>
);

const Approval = ({
  appId,
  channel,
  policy,
  data,
  onClose,
  onChanged,
}: {
  appId: string;
  channel: string;
  policy: OtaPolicy | undefined;
  data: OtaPolicies;
  onClose: () => void;
  onChanged: () => void;
}) => {
  const titleId = useId();
  // What is approved is what this dialog said when it opened, also if the page behind it reloads.
  const [seen] = useState({ settingsId: data.settingsId, revision: policy?.revision ?? 0, metrics: data.metrics });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approve = async () => {
    setSaving(true);
    setError(null);
    try {
      const { settingsId, revision } = seen;
      await api(pathOf(appId, channel), { method: "PUT", body: { mode: "auto_pause", revision, settingsId } });
      onChanged();
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
      setSaving(false);
      onChanged();
    }
  };
  return (
    <Dialog labelledBy={titleId} onClose={onClose}>
      <h2 id={titleId}>{tr(`Allow automatic pauses in ${channel}`, `Permitir pausas automáticas en ${channel}`)}</h2>
      <p>
        {tr(
          "You let Pulso pause the gradual rollouts of this channel, the open ones and the next ones, without asking you first.",
          "Permites que Pulso pause las distribuciones graduales de este canal, las abiertas y las próximas, sin preguntarte antes.",
        )}
      </p>
      <ul className="set-list">
        <li>
          {tr(
            "It pauses only when one of these is proven to be worse by more than its margin:",
            "Solo pausa si se demuestra que algo de esto empeoró más que su margen:",
          )}{" "}
          <strong>{seen.metrics.map(metricName).join(", ")}</strong>.{" "}
          <a href={`#/apps/${appId}/releases/recommendations`}>{tr("See the thresholds", "Ver los umbrales")}</a>
        </li>
        <li>
          {tr(
            "It pauses each update once at most. If you resume it, the decision is yours from then on.",
            "Pausa cada actualización una vez como mucho. Si la reanudas, desde entonces decides tú.",
          )}
        </li>
        <li>
          {tr(
            "It never publishes, raises a percentage, cancels or rolls back. Apps that already have the update keep it.",
            "Nunca publica, sube un porcentaje, cancela ni vuelve atrás. Las apps que ya tienen la actualización la conservan.",
          )}
        </li>
        <li>
          {tr(
            "You can revoke it at any time. If the thresholds change, it stops until somebody approves it again.",
            "Puedes revocarlo cuando quieras. Si cambian los umbrales, se detiene hasta que alguien lo apruebe otra vez.",
          )}
        </li>
      </ul>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="set-acts">
        <button type="button" className="primary" disabled={saving} onClick={() => void approve()}>
          {tr("Approve automatic pauses", "Aprobar pausas automáticas")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
    </Dialog>
  );
};

type Rollout = OtaPolicies["rollouts"][number];
const buildColumns: Column<Rollout | OtaPolicyDecision>[] = [
  { key: "u", label: tr("Update", "Actualización"), render: (x) => <code>{x.updateId}</code> },
  {
    key: "b",
    label: tr("Builds", "Builds"),
    render: (x) => `${platformName(x.platform)} · ${x.channel} · ${x.runtimeVersion}`,
  },
];

export const Automation = ({
  appId,
  channels,
  automation,
}: {
  appId: string;
  /** The channels with updates. Those with a policy are always listed. */
  channels: string[];
  automation: ReturnType<typeof useAutomation>;
}) => {
  const { can } = useAccess();
  const { data, error, decisions, historyError, reload } = automation;
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (!data) return error ? <ErrorBox>{error}</ErrorBox> : null;

  const policyOf = (channel: string) => data.policies.find((x) => x.channel === channel);
  const rows = [...new Set([...channels, ...data.policies.map((x) => x.channel)])]
    .sort((a, b) => a.localeCompare(b, "en"))
    .map((channel) => ({ channel, policy: policyOf(channel) }));
  const revoke = async (channel: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await api(pathOf(appId, channel), { method: "DELETE" });
    } catch (cause) {
      setFailure(messageOf(cause));
    }
    reload();
    setBusy(false);
  };
  return (
    <Section
      title={tr("Automatic pauses", "Pausas automáticas")}
      note={tr("Off unless you approve them for a channel", "Desactivadas salvo que las apruebes para un canal")}
    >
      <DataTable
        rows={rows}
        columns={[
          { key: "c", label: tr("Channel", "Canal"), render: (x) => <strong>{x.channel}</strong> },
          {
            key: "s",
            label: tr("State", "Estado"),
            render: ({ policy }) => {
              const { label, level, text } = policyState(policy);
              return (
                <>
                  <Level level={level}>{label}</Level>
                  <div className="sub">{text}</div>
                </>
              );
            },
          },
          {
            key: "x",
            label: "",
            render: ({ channel, policy }) => (
              <span className="set-row-acts">
                {policy?.mode === "auto_pause" && (can("ota") || can("manage")) && (
                  <button type="button" className="quiet danger" disabled={busy} onClick={() => void revoke(channel)}>
                    {tr("Revoke", "Revocar")}
                    <span className="visually-hidden">: {channel}</span>
                  </button>
                )}
                {!policy?.inEffect && can("manage") && (
                  <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => setTarget(channel)}>
                    {tr("Allow automatic pauses", "Permitir pausas automáticas")}
                    <span className="visually-hidden">: {channel}</span>
                  </button>
                )}
              </span>
            ),
          },
        ]}
      />
      {failure && <ErrorBox>{failure}</ErrorBox>}
      {data.rollouts.length > 0 && (
        <>
          <h3>{tr("Open rollouts", "Distribuciones abiertas")}</h3>
          <DataTable
            rows={data.rollouts}
            columns={[
              ...buildColumns,
              {
                key: "a",
                label: tr("Automatic pause", "Pausa automática"),
                render: (x) => (
                  <>
                    {automationText(x.automation)}
                    {x.automation === "armed" && x.nextCheckAt !== null && (
                      <div className="sub">
                        {tr(`Next check: ${date(x.nextCheckAt)}`, `Próxima revisión: ${date(x.nextCheckAt)}`)}
                      </div>
                    )}
                  </>
                ),
              },
            ]}
          />
        </>
      )}
      {historyError && <ErrorBox>{historyError}</ErrorBox>}
      {decisions.length > 0 && (
        <>
          <h3>{tr("What Pulso decided", "Qué decidió Pulso")}</h3>
          <DataTable
            rows={decisions}
            limit={5}
            columns={[
              { key: "d", label: tr("When", "Cuándo"), render: (x) => <span title={date(x.decidedAt)}>{ago(x.decidedAt)}</span> },
              ...buildColumns,
              { key: "o", label: tr("Decision", "Decisión"), render: decisionText },
            ]}
          />
        </>
      )}
      <p className="sub set-after">
        {tr(
          "It is a difference between two groups of people, not proof of its cause. Going back is always signed and published by you.",
          "Es una diferencia entre dos grupos de personas, no la prueba de su causa. Volver atrás siempre lo firmas y publicas tú.",
        )}
      </p>
      {target !== null && (
        <Approval
          key={target}
          appId={appId}
          channel={target}
          policy={policyOf(target)}
          data={data}
          onClose={() => setTarget(null)}
          onChanged={reload}
        />
      )}
    </Section>
  );
};

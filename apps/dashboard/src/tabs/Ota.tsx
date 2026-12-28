// Expo OTA updates: what installed apps receive, the history and how to go back.
import "../styles/decide.css";
import "../styles/setup.css";
import { useState } from "react";
import type { OtaActive, OtaAdoption, OtaSettings, OtaUpdate } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { type Column, CopyField, DataTable } from "../charts.tsx";
import { ago, counted, date, int, pct, platformName } from "../format.ts";
import { useApi, useExtra } from "../hooks.ts";
import { Level } from "../level.tsx";
import { decimal, tr } from "../locale.ts";
import { modulesOf } from "../modules.ts";
import { Facts, Loading, Section } from "../section.tsx";
import { Automation, useAutomation } from "./ota/Automation.tsx";
import { enableCommand, publishCommand } from "./ota/commands.ts";
import { Rollback } from "./ota/Rollback.tsx";
import { Rollouts, rolloutStatus, sameBuilds } from "./ota/Rollouts.tsx";
import { type Filters, matches, NO_FILTERS, useUpdates } from "./ota/use-updates.ts";

const GUIDE = tr("https://pulso.vdymirlabs.com/docs/reference/ota/", "https://pulso.vdymirlabs.com/es/docs/reference/ota/");
/** Builds with a new certificate take a store review to reach people, so the warning comes early. */
const EXPIRES_SOON = 90 * 86_400_000;

const isAdoption = (x: unknown): x is OtaAdoption => Array.isArray((x as OtaAdoption | null)?.platforms);
const megabytes = (bytes: number) => `${decimal(bytes / 1_000_000, 1)} MB`;

const Failure = ({ error, onRetry }: { error: string; onRetry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={onRetry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

const updateColumn: Column<OtaUpdate> = {
  key: "u",
  label: tr("Update", "Actualización"),
  render: (u) => (
    <>
      <strong>{u.message ?? tr("No message", "Sin mensaje")}</strong>
      <div className="sub">
        <code>{u.id}</code>
        {u.rollbackOf && (
          <div>
            {tr("Goes back to", "Vuelve a")} <code>{u.rollbackOf}</code>
          </div>
        )}
      </div>
    </>
  ),
};
const audienceColumns: Column<OtaUpdate>[] = [
  { key: "p", label: tr("Platform", "Plataforma"), render: (u) => platformName(u.platform) },
  { key: "c", label: tr("Channel", "Canal"), render: (u) => u.channel },
  { key: "r", label: "Runtime", render: (u) => u.runtimeVersion },
];
const publishedColumn: Column<OtaUpdate> = {
  key: "d",
  label: tr("Published", "Publicada"),
  render: (u) => <span title={date(u.publishedAt)}>{ago(u.publishedAt)}</span>,
};

/** People seen running an update. Without measurements of its platform the answer is unknown, never zero. */
const seenColumn = (adoption: OtaAdoption | null): Column<OtaUpdate> => ({
  key: "a",
  label: tr("Seen running it", "Vistas usándola"),
  render: (u) => {
    const platform = adoption?.platforms.find((p) => p.platform === u.platform);
    if (!platform?.users) return <span className="muted">{tr("Not measured", "Sin medir")}</span>;
    const users = platform.updates.find((x) => x.id === u.id)?.users ?? 0;
    const share = users / platform.users;
    return (
      <span className="two">
        <span className="share">
          <i aria-hidden="true">
            <b style={{ width: `${share * 100}%` }} />
          </i>
          {pct(share)}
        </span>
        <span className="sub">{counted(users, tr("person", "persona"), tr("people", "personas"))}</span>
      </span>
    );
  },
});

const Setup = ({ appId }: { appId: string }) => (
  <Section title={tr("Update your Expo app without a store review", "Actualiza tu app de Expo sin pasar por las tiendas")}>
    <div className="set-empty">
      <p>
        {tr(
          "Pulso can deliver JavaScript and asset changes to installed Expo apps, signed with your own key. The app needs expo-updates, your certificate and a new native build before its first update. Turn it on from the project:",
          "Pulso puede entregar cambios de JavaScript y recursos a las apps de Expo instaladas, firmados con tu propia clave. La app necesita expo-updates, tu certificado y una build nativa nueva antes de su primera actualización. Actívalo desde el proyecto:",
        )}
      </p>
    </div>
    <pre>{enableCommand(appId)}</pre>
    <p className="sub set-after">
      <a href={GUIDE}>{tr("Read the guide first", "Lee antes la guía")}</a>
    </p>
  </Section>
);

const Delivery = ({ settings }: { settings: OtaSettings }) => (
  <Section title={tr("Delivery", "Entrega")}>
    <Facts
      items={[
        ...settings.certificates.map(({ keyId, expiresAt }) => ({
          label: tr(`Certificate “${keyId}”`, `Certificado «${keyId}»`),
          value:
            expiresAt - Date.now() < EXPIRES_SOON ? (
              <Level level="watch">
                {expiresAt < Date.now() ? tr("Expired", "Caducó") : tr("Expires", "Caduca")} {date(expiresAt)}
              </Level>
            ) : (
              tr(`Expires ${date(expiresAt)}`, `Caduca ${date(expiresAt)}`)
            ),
        })),
        {
          label: tr("Stored files", "Archivos guardados"),
          value: `${int(settings.stored.assets)} · ${megabytes(settings.stored.bytes)}`,
        },
      ]}
    />
    <CopyField label={tr("updates.url of the app", "updates.url de la app")} value={settings.manifestUrl} />
  </Section>
);

const FilterBar = ({
  known,
  filters,
  onChange,
}: {
  /** The newest update of every channel, platform and runtime, so it names all of them. */
  known: OtaUpdate[];
  filters: Filters;
  onChange: (filters: Filters) => void;
}) => {
  const select = (name: keyof Filters, label: string, all: string, text = (value: string) => value) => (
    <select value={filters[name]} aria-label={label} onChange={(e) => onChange({ ...filters, [name]: e.target.value })}>
      <option value="">{all}</option>
      {[...new Set(known.map((u) => u[name]))]
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
        .map((value) => (
          <option key={value} value={value}>
            {text(value)}
          </option>
        ))}
    </select>
  );
  return (
    <div className="set-filters" role="group" aria-label={tr("Filter updates", "Filtrar actualizaciones")}>
      {select("platform", tr("Platform", "Plataforma"), tr("All platforms", "Todas las plataformas"), platformName)}
      {select("channel", tr("Channel", "Canal"), tr("All channels", "Todos los canales"))}
      {select("runtimeVersion", "Runtime", tr("All runtimes", "Todos los runtimes"))}
    </div>
  );
};

export const OtaTab = ({ app, days }: TabProps) => {
  const base = `/api/apps/${app.id}/ota`;
  const settings = useApi<OtaSettings>(base);
  const active = useApi<OtaActive>(`${base}/active`);
  const adoption = useExtra(`${base}/adoption?days=${days}`, isAdoption);
  const [filters, setFilters] = useState(NO_FILTERS);
  const history = useUpdates(app.id, filters);
  const [target, setTarget] = useState<OtaUpdate | null>(null);
  const automation = useAutomation(app.id);

  const error = settings.error ?? active.error;
  if (error)
    return (
      <Failure
        error={error}
        onRetry={() => {
          settings.reload();
          active.reload();
        }}
      />
    );
  if (!settings.data || !active.data) return <Loading height={56} />;
  const { enabled, certificates } = settings.data;
  const { updates, rollouts } = active.data;
  const known = [...updates, ...rollouts];
  if (!enabled && known.length === 0) return <Setup appId={app.id} />;

  const severalKeys = certificates.length > 1;
  const inUse = new Set(updates.map((u) => u.id));
  const partial = rollouts.filter((u) => matches(u, filters));
  const receiving = updates.filter((u) => matches(u, filters));
  const seen = seenColumn(adoption.data);
  const keyColumn = severalKeys ? [{ key: "k", label: tr("Key", "Clave"), render: (u: OtaUpdate) => u.keyId }] : [];
  /** What stands in place of the button for updates that make no sense to go back to. */
  const stateOf = (u: OtaUpdate) => {
    if (u.rollout && ["active", "paused", "cancelled"].includes(u.rollout.status))
      return `${rolloutStatus(u.rollout.status)} · ${u.rollout.percentage}%`;
    // With a newer one on part of the apps, publishing this one again is how they come back.
    if (!inUse.has(u.id) || rollouts.some((other) => sameBuilds(other, u))) return null;
    return enabled ? tr("Active", "Activa") : tr("Newest", "Más reciente");
  };
  const measured = (adoption.data?.platforms ?? []).filter((p) => p.users > 0);
  const refresh = () => {
    settings.reload();
    active.reload();
    history.reload();
    automation.reload();
  };
  return (
    <div className="stack">
      {!enabled && (
        <div className="notice" role="status">
          {tr(
            "OTA updates are off: apps receive nothing and keep the update they already have.",
            "Las actualizaciones OTA están desactivadas: las apps no reciben nada y conservan la que ya tienen.",
          )}
        </div>
      )}
      {known.length > 0 && <FilterBar known={known} filters={filters} onChange={setFilters} />}
      <Section
        title={enabled ? tr("What apps receive now", "Qué reciben ahora las apps") : tr("Newest updates", "Las más recientes")}
        note={tr("The newest update for each kind of build", "La más reciente para cada tipo de build")}
        tools={
          <button type="button" onClick={refresh}>
            {tr("Refresh", "Actualizar")}
          </button>
        }
      >
        {known.length === 0 ? (
          <>
            <div className="set-empty">
              <h3>{tr("No updates yet", "Todavía no hay actualizaciones")}</h3>
              <p>{tr("Publish the first one from the project:", "Publica la primera desde el proyecto:")}</p>
            </div>
            <pre>{publishCommand(app.id)}</pre>
          </>
        ) : receiving.length === 0 && partial.length > 0 ? (
          <p className="empty">
            {tr(
              "Nothing for everyone yet: builds outside the rollout keep the bundle they have.",
              "Todavía nada para todos: las builds fuera de la distribución conservan el bundle que tienen.",
            )}
          </p>
        ) : receiving.length === 0 ? (
          <p className="empty">{tr("No updates match these filters.", "Ninguna actualización coincide con estos filtros.")}</p>
        ) : (
          <>
            <DataTable
              rows={receiving}
              limit={10}
              columns={[
                updateColumn,
                ...audienceColumns,
                ...keyColumn,
                publishedColumn,
                ...(adoption.settled && !adoption.failed ? [seen] : []),
              ]}
            />
            <p className="sub set-after">
              {adoption.failed
                ? tr("Could not load who runs each update.", "No se pudo cargar quién usa cada actualización.")
                : measured.length > 0
                  ? tr(
                      `“Seen running it” is a sample, not installs or downloads, which Pulso does not count. It is the share of the people whose app sent performance data in the last ${days} days (${measured.map((p) => `${platformName(p.platform)}: ${int(p.users)}`).join(", ")}), by the update they ran last. People without consent or without the Pulso SDK are missing.`,
                      `«Vistas usándola» es una muestra, no instalaciones ni descargas, que Pulso no cuenta. Es la parte de las personas cuya app envió datos de rendimiento en los últimos ${days} días (${measured.map((p) => `${platformName(p.platform)}: ${int(p.users)}`).join(", ")}), según la última actualización que usaron. Faltan quienes no dieron su consentimiento y las apps sin el SDK de Pulso.`,
                    )
                  : modulesOf(app).includes("performance")
                    ? tr(
                        "Nobody's app sent performance data in this period, so Pulso cannot tell who runs each update. It does not count requests or downloads.",
                        "Ninguna app envió datos de rendimiento en este periodo, así que Pulso no puede saber quién usa cada actualización. No cuenta peticiones ni descargas.",
                      )
                    : tr(
                        "To see who runs each update, turn on the Performance module and send its data from the app. Pulso does not count requests or downloads.",
                        "Para ver quién usa cada actualización, activa el módulo Rendimiento y envía sus datos desde la app. Pulso no cuenta peticiones ni descargas.",
                      )}
            </p>
          </>
        )}
      </Section>
      {partial.length > 0 && (
        <Rollouts
          appId={app.id}
          rollouts={partial}
          columns={{
            before: [updateColumn, ...audienceColumns, ...keyColumn],
            after: adoption.settled && !adoption.failed ? [seen] : [],
          }}
          onChanged={refresh}
        />
      )}
      {known.length > 0 && <Automation appId={app.id} channels={known.map((u) => u.channel)} automation={automation} />}
      {known.length > 0 && (
        <Section title={tr("History", "Historial")} note={tr("Newest first", "Primero las más recientes")}>
          {history.error && <Failure error={history.error} onRetry={history.retry} />}
          {!history.updates ? (
            history.loading && <Loading height={56} />
          ) : history.updates.length === 0 ? (
            <p className="empty">{tr("No updates match these filters.", "Ninguna actualización coincide con estos filtros.")}</p>
          ) : (
            <div className={history.loading ? "loading" : undefined}>
              <DataTable
                rows={history.updates}
                columns={[
                  updateColumn,
                  ...audienceColumns,
                  publishedColumn,
                  {
                    key: "x",
                    label: "",
                    render: (u) =>
                      stateOf(u) ? (
                        <span className="muted">{stateOf(u)}</span>
                      ) : (
                        enabled && (
                          <span className="set-row-acts">
                            <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => setTarget(u)}>
                              {tr("Go back to this", "Volver a esta")}
                              <span className="visually-hidden">: {u.message ?? u.id}</span>
                            </button>
                          </span>
                        )
                      ),
                  },
                ]}
              />
              {history.next !== null && !history.error && (
                <button
                  type="button"
                  className="more"
                  aria-disabled={history.loading || undefined}
                  onClick={() => !history.loading && history.more()}
                >
                  {tr("Load more", "Cargar más")}
                </button>
              )}
            </div>
          )}
        </Section>
      )}
      <Delivery settings={settings.data} />
      {target && <Rollback appId={app.id} update={target} severalKeys={severalKeys} onClose={() => setTarget(null)} />}
    </div>
  );
};

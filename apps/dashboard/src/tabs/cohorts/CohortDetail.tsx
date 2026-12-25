// One cohort and its members.
import { useId, useState } from "react";
import { Dialog } from "../../Dialog.tsx";
import { api, type Cohort, type CohortMembership } from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { ago, date, int } from "../../format.ts";
import { go, useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Readings, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { userPath } from "../Sessions.tsx";
import { BackLink, base, cohortPath, errorText, shareOf } from "./common.tsx";
import { describeCondition, describeDefinition } from "./conditions.ts";

/** Member table of a membership page. */
const MembersTable = ({ appId, members }: { appId: string; members: CohortMembership["members"] }) => (
  <DataTable
    rows={members}
    columns={[
      {
        key: "u",
        label: tr("User", "Usuario"),
        render: (m) => (
          <a className="go" href={`#${userPath(appId, m.userKey)}`}>
            <code>{m.userKey}</code>
          </a>
        ),
      },
      { key: "l", label: tr("Last seen", "Última vez"), num: true, render: (m) => ago(m.lastSeen) },
      { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (m) => int(m.sessions) },
      { key: "f", label: tr("First seen", "Primera vez"), num: true, render: (m) => ago(m.firstSeen) },
    ]}
  />
);

export const CohortDetail = ({ appId, cohort }: { appId: string; cohort: Cohort }) => {
  const canWrite = useAccess().can("write");
  const [pages, setPages] = useState<CohortMembership[]>([]);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteTitle = useId();
  const first = useApi<CohortMembership>(`${base(appId)}/${encodeURIComponent(cohort.id)}/members?limit=50`);
  const all = first.data ? [first.data, ...pages] : [];
  const last = all.at(-1);

  const loadMore = async () => {
    if (!last?.nextCursor || more.busy) return;
    setMore({ busy: true, error: null });
    try {
      const next = await api<CohortMembership>(
        `${base(appId)}/${encodeURIComponent(cohort.id)}/members?limit=50&cursor=${encodeURIComponent(last.nextCursor)}`,
      );
      setPages((p) => [...p, next]);
      setMore({ busy: false, error: null });
    } catch (err) {
      setMore({ busy: false, error: errorText(err) });
    }
  };

  const remove = async () => {
    setMore((m) => ({ ...m, busy: true }));
    try {
      await api(`${base(appId)}/${encodeURIComponent(cohort.id)}`, { method: "DELETE" });
      go(`/apps/${appId}/users`);
    } catch (err) {
      setDeleteError(errorText(err));
      setMore((m) => ({ ...m, busy: false }));
    }
  };

  return (
    <div className="stack">
      <div className="explore-intro">
        <BackLink appId={appId} />
        <div className="explore-head">
          <h2 className="explore-title">{cohort.name}</h2>
          {canWrite && (
            <span className="explore-actions">
              <button type="button" onClick={() => go(`${cohortPath(appId, cohort.id)}/edit`)}>
                {tr("Edit", "Editar")}
              </button>
              <button type="button" className="quiet explore-danger" onClick={() => setDeleting(true)}>
                {tr("Delete", "Borrar")}
              </button>
            </span>
          )}
        </div>
        {cohort.description && <p className="explore-lead">{cohort.description}</p>}
      </div>
      <Section
        className={first.loading && first.data ? "loading" : undefined}
        title={tr("Members", "Miembros")}
        note={
          first.data &&
          tr(
            `Counted ${date(first.data.computedAt)}, and again every time you open this page`,
            `Contados el ${date(first.data.computedAt)}, y otra vez cada vez que abres esta página`,
          )
        }
      >
        {first.error && (
          <div className="error-box" role="alert">
            {first.error}{" "}
            <button type="button" onClick={first.reload}>
              {tr("Retry", "Reintentar")}
            </button>
          </div>
        )}
        {!first.data && !first.error && <Loading rows={8} />}
        {first.data && (
          <Readings
            lead
            items={[
              {
                label: tr("Users now", "Usuarios ahora"),
                value: int(first.data.size),
                note: tr(
                  `${shareOf(first.data)} of ${int(first.data.population)} active users`,
                  `${shareOf(first.data)} de ${int(first.data.population)} usuarios activos`,
                ),
              },
            ]}
          />
        )}
        <div className="cohort-definition">
          <p className="sub">{describeDefinition(cohort.definition)}</p>
          <ul>
            {cohort.definition.conditions.map((c, i) => (
              <li key={i}>{describeCondition(c)}</li>
            ))}
          </ul>
        </div>
        {first.data &&
          (first.data.members.length > 0 ? (
            <MembersTable appId={appId} members={all.flatMap((p) => p.members)} />
          ) : (
            <p className="empty">{tr("Nobody matches right now.", "Ahora mismo nadie las cumple.")}</p>
          ))}
        {more.error && (
          <div className="error-box" role="alert">
            {more.error}
          </div>
        )}
        {last?.nextCursor && (
          <button type="button" className="feed-more" aria-disabled={more.busy} onClick={() => void loadMore()}>
            {more.busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
          </button>
        )}
      </Section>
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!more.busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${cohort.name}"?`, `¿Borrar «${cohort.name}»?`)}</h2>
          <p>
            {tr(
              "Only the cohort definition is deleted. Users and their data stay as they are.",
              "Solo se borra la definición de la cohorte. Los usuarios y sus datos no cambian.",
            )}
          </p>
          {deleteError && (
            <div className="error-box" role="alert">
              {deleteError}
            </div>
          )}
          <div className="row">
            <button type="button" className="danger" disabled={more.busy} onClick={() => void remove()}>
              {more.busy ? tr("Deleting…", "Borrando…") : tr("Delete cohort", "Borrar cohorte")}
            </button>
            <button type="button" data-autofocus disabled={more.busy} onClick={() => setDeleting(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

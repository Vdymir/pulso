// One report, to read or to edit.
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  type Report,
  type ReportDefinition,
  type ReportInput,
  type ReportSuggestions,
  type ReportWidget,
} from "../../api.ts";
import { CsvMenu } from "../../CsvButton.tsx";
import { isoDay } from "../../csv.ts";
import { Dialog } from "../../Dialog.tsx";
import { date, platformName } from "../../format.ts";
import { go, useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { useAccess } from "../../session.tsx";
import {
  blankReport,
  errorText,
  inputOf,
  MAX_PLATFORMS,
  MAX_VERSIONS,
  MAX_WIDGETS,
  move,
  reportPeriod,
  reportProblem,
  visibilityName,
  widgetTitle,
} from "./model.ts";
import { byId, useReportRun, useTrendExtras } from "./use-report-run.ts";
import { WidgetCsv } from "./WidgetCsv.tsx";
import { isList, Kpi, ListBody, ReportBlocks, Trends } from "./blocks.tsx";
import { WidgetForm } from "./WidgetForm.tsx";
import { FilterChoices, RangeControl } from "./filters.tsx";

export const ReportEditor = ({
  appId,
  report,
  start,
  notice = "",
  onReload,
}: {
  appId: string;
  report: Report | null;
  /** What a new report starts from, instead of the blank one. */
  start?: ReportInput | null;
  /** Status to announce on mount, such as "Report saved." after the saved revision reloads. */
  notice?: string;
  onReload: (notice?: string) => void;
}) => {
  const access = useAccess();
  const canWrite = access.can("write");
  const editable = report ? report.canEdit : canWrite;
  const [draft, setDraft] = useState<ReportInput>(() => (report ? inputOf(report) : (start ?? blankReport())));
  const [layout, setLayout] = useState(report === null);
  const [filtering, setFiltering] = useState(false);
  const [widgetEdit, setWidgetEdit] = useState<ReportWidget | "new" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean; name?: boolean } | null>(null);
  const [status, setStatus] = useState(notice);
  const suggestions = useApi<ReportSuggestions>(`/api/apps/${encodeURIComponent(appId)}/reports/options`).data;
  const { run, error: runError, loading, retry } = useReportRun(appId, draft.definition);
  const extras = useTrendExtras(appId, draft.definition, run);
  const deleteTitle = useId();
  const filterPanel = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const base = `/api/apps/${encodeURIComponent(appId)}/reports`;
  const dirty = report === null || JSON.stringify(draft) !== JSON.stringify(inputOf(report));
  const widgets = draft.definition.widgets;
  const filters = draft.definition.filters;
  const filterCount = filters.platforms.length + filters.appVersions.length;
  const results = byId(run);

  // Saving loads the new revision into a fresh page, so the reader starts again at its title.
  useEffect(() => {
    if (notice) title.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (error?.name) name.current?.focus();
  }, [error]);
  // Moving, removing or closing something takes the focused button with it.
  useLayoutEffect(() => {
    if (!focus) return;
    (root.current?.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focus)}"]`) ?? title.current)?.focus();
    setFocus(null);
  }, [focus]);

  const setDefinition = (next: Partial<ReportDefinition>) => {
    setDraft((d) => ({ ...d, definition: { ...d.definition, ...next } }));
    setStatus("");
  };
  const setWidgets = (next: ReportWidget[], message: string, focused: string) => {
    setDefinition({ widgets: next });
    setStatus(message);
    setFocus(focused);
  };
  const setFilters = (next: Partial<ReportDefinition["filters"]>) => setDefinition({ filters: { ...filters, ...next } });

  const save = async () => {
    const problem = reportProblem(draft);
    if (problem) {
      const nameless = !draft.name.trim() || draft.name.trim().length > 80;
      if (nameless) setLayout(true);
      return setError({ message: problem, stale: false, name: nameless });
    }
    setBusy(true);
    setError(null);
    try {
      if (report) {
        await api<Report>(`${base}/${encodeURIComponent(report.id)}`, {
          method: "PUT",
          body: { ...draft, revision: report.revision },
        });
        onReload(tr("Report saved.", "Informe guardado."));
      } else {
        const created = await api<Report>(base, { method: "POST", body: draft });
        go(`/apps/${appId}/reports/${created.id}`);
      }
    } catch (err) {
      setError({ message: errorText(err), stale: err instanceof ApiError && err.status === 409 });
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    if (!report) return go(`/apps/${appId}/reports`);
    setDraft(inputOf(report));
    setWidgetEdit(null);
    setError(null);
    setStatus(tr("Changes discarded.", "Cambios descartados."));
    title.current?.focus();
  };

  const remove = async () => {
    if (!report) return;
    setBusy(true);
    try {
      await api(`${base}/${encodeURIComponent(report.id)}`, { method: "DELETE" });
      go(`/apps/${appId}/reports`);
    } catch (err) {
      setError({ message: errorText(err), stale: false });
      setDeleting(false);
    } finally {
      setBusy(false);
    }
  };

  const errorBox = error && (
    <div className="error-box" role="alert">
      {error.message}
      {error.stale && (
        <>
          {" "}
          <button type="button" onClick={() => onReload()}>
            {tr("Reload report", "Recargar informe")}
          </button>
        </>
      )}
    </div>
  );
  const unsaved = editable && dirty;
  const range = run ? { from: isoDay(run.range.from), to: isoDay(run.range.to) } : undefined;
  const files = widgets.map((w) => (
    <WidgetCsv
      key={w.id}
      widget={w}
      result={results.get(w.id)}
      report={`${draft.name || "report"}-${widgetTitle(w)}`}
      range={range}
      disabled={loading || !!runError}
    />
  ));

  const block = (w: ReportWidget, i: number) => {
    const name = widgetTitle(w);
    if (widgetEdit !== "new" && widgetEdit?.id === w.id) return widgetForm(w);
    const place = (delta: number, action: string) => () => {
      const to = i + delta;
      if (to < 0 || to >= widgets.length) return;
      setWidgets(
        move(widgets, i, delta),
        tr(`${name} is now ${to + 1} of ${widgets.length}.`, `${name} es ahora ${to + 1} de ${widgets.length}.`),
        `${action}-${w.id}`,
      );
    };
    const next = widgets[i + 1] ?? widgets[i - 1];
    return (
      <section key={w.id} className={`report-block${w.type === "trend" ? " wide" : ""}`} aria-label={name}>
        <div className="report-block-head">
          <h3>{name}</h3>
          <span className="row-actions">
            <button
              type="button"
              className="quiet"
              data-focus={`up-${w.id}`}
              aria-disabled={i === 0}
              aria-label={tr(`Move ${name} up`, `Subir ${name}`)}
              onClick={place(-1, "up")}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="quiet"
              data-focus={`down-${w.id}`}
              aria-disabled={i === widgets.length - 1}
              aria-label={tr(`Move ${name} down`, `Bajar ${name}`)}
              onClick={place(1, "down")}
            >
              <ArrowDown size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="quiet"
              data-focus={`edit-${w.id}`}
              aria-label={tr(`Edit ${name}`, `Editar ${name}`)}
              onClick={() => setWidgetEdit(w)}
            >
              {tr("Edit", "Editar")}
            </button>
            <button
              type="button"
              className="quiet"
              data-focus={`remove-${w.id}`}
              aria-label={tr(`Remove ${name}`, `Quitar ${name}`)}
              onClick={() =>
                setWidgets(
                  widgets.filter((x) => x.id !== w.id),
                  tr(`${name} removed.`, `${name}: quitado.`),
                  next ? `remove-${next.id}` : "add",
                )
              }
            >
              {tr("Remove", "Quitar")}
            </button>
          </span>
        </div>
        {isList(w) ? (
          <ListBody appId={appId} widget={w} results={results} />
        ) : w.type === "trend" ? (
          <Trends widgets={[w]} results={results} extras={extras} />
        ) : (
          <Kpi widget={w} results={results} />
        )}
      </section>
    );
  };

  const widgetForm = (widget: ReportWidget | null) => {
    const back = widget ? `edit-${widget.id}` : "add";
    return (
      <WidgetForm
        key={widget?.id ?? "new"}
        widget={widget}
        events={suggestions?.events ?? []}
        onCancel={() => {
          setWidgetEdit(null);
          setFocus(back);
        }}
        onSave={(w) => {
          setWidgetEdit(null);
          setWidgets(
            widget ? widgets.map((x) => (x.id === w.id ? w : x)) : [...widgets, w],
            widget
              ? tr(`${widgetTitle(w)} updated.`, `${widgetTitle(w)}: actualizado.`)
              : tr(`${widgetTitle(w)} added.`, `${widgetTitle(w)}: añadido.`),
            back,
          );
        }}
      />
    );
  };

  return (
    <div className="stack" ref={root}>
      <div className="explore-intro">
        <a href={`#/apps/${appId}/reports`} className="explore-back">
          {tr("← All reports", "← Todos los informes")}
        </a>
        <div className="explore-head">
          <h2 className="explore-title" ref={title} tabIndex={-1}>
            {draft.name.trim() || tr("New report", "Nuevo informe")}
          </h2>
          <span className="explore-actions">
            {editable && report && (
              <button type="button" onClick={() => setLayout(!layout)}>
                {layout ? tr("Done editing", "Terminar edición") : tr("Edit report", "Editar informe")}
              </button>
            )}
            {editable && report?.canDelete && (
              <button type="button" className="quiet explore-danger" disabled={busy} onClick={() => setDeleting(true)}>
                {tr("Delete report", "Borrar informe")}
              </button>
            )}
          </span>
        </div>
        {draft.description && !layout && <p className="explore-lead">{draft.description}</p>}
        <p className="sub">
          {report && (
            <>
              <span>{visibilityName(draft.visibility)}</span>
              {". "}
              {tr(
                `Created by ${report.owner.name ?? report.owner.id}, updated ${date(report.updatedAt)}.`,
                `Creado por ${report.owner.name ?? report.owner.id}, actualizado ${date(report.updatedAt)}.`,
              )}
            </>
          )}
        </p>
        <p role="status" className="sub">
          {status}
        </p>
      </div>

      {layout && (
        <fieldset className="card explore-panel" disabled={busy}>
          <legend className="visually-hidden">{tr("Name and access", "Nombre y acceso")}</legend>
          <div className="explore-fields">
            <label className="field">
              <span>{tr("Name", "Nombre")}</span>
              <input
                ref={name}
                value={draft.name}
                maxLength={80}
                required
                aria-invalid={error?.name || undefined}
                onChange={(e) => {
                  setDraft((d) => ({ ...d, name: e.target.value }));
                  setError(null);
                }}
              />
            </label>
            <label className="field">
              <span>{tr("Who can see it", "Quién puede verlo")}</span>
              <select
                value={draft.visibility}
                disabled={report !== null && !report.mine}
                onChange={(e) => setDraft((d) => ({ ...d, visibility: e.target.value as ReportInput["visibility"] }))}
              >
                <option value="private">{tr("Only me", "Solo yo")}</option>
                <option value="shared">{tr("Everyone with access to this app", "Todos los que acceden a esta app")}</option>
              </select>
            </label>
            <label className="field wide">
              <span>{tr("Description (optional)", "Descripción (opcional)")}</span>
              <textarea
                value={draft.description}
                maxLength={500}
                rows={2}
                onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              />
            </label>
          </div>
        </fieldset>
      )}

      <div className="report-controls">
        <div className="explore-toolbar">
          <RangeControl range={draft.definition.range} onChange={(range) => setDefinition({ range })} />
          <button type="button" aria-expanded={filtering} aria-controls={filterPanel} onClick={() => setFiltering(!filtering)}>
            {tr("Filters", "Filtros")}
            {filterCount > 0 && ` (${filterCount})`}
          </button>
          {run && <span className="period">{reportPeriod(run)}</span>}
          <span className="spacer" />
          <div className="tools">
            <CsvMenu>{files}</CsvMenu>
          </div>
        </div>
        {filterCount > 0 && (
          <p className="report-tags">
            {tr("Only", "Solo")}
            {filters.platforms.map((p) => (
              <span key={`p-${p}`} className="tag">
                {platformName(p)}
              </span>
            ))}
            {filters.appVersions.map((v) => (
              <span key={`v-${v}`} className="tag">
                {v}
              </span>
            ))}
            <button
              type="button"
              className="link-button"
              onClick={() => setDefinition({ filters: { platforms: [], appVersions: [] } })}
            >
              {tr("Clear filters", "Quitar filtros")}
            </button>
          </p>
        )}
        <div id={filterPanel} className="report-filters" hidden={!filtering}>
          <FilterChoices
            legend={tr("Platforms", "Plataformas")}
            options={suggestions?.platforms ?? []}
            selected={filters.platforms}
            max={MAX_PLATFORMS}
            onChange={(platforms) => setFilters({ platforms })}
          />
          <FilterChoices
            legend={tr("App versions", "Versiones de la app")}
            options={suggestions?.appVersions ?? []}
            selected={filters.appVersions}
            max={MAX_VERSIONS}
            onChange={(appVersions) => setFilters({ appVersions })}
          />
        </div>
        {!editable && dirty && (
          <p className="notice">
            {tr(
              "You can explore other dates and filters here, but you cannot save this report.",
              "Puedes explorar otras fechas y filtros aquí, pero no puedes guardar este informe.",
            )}
          </p>
        )}
      </div>

      {!unsaved && errorBox}
      {runError && (
        <div className="error-box" role="alert">
          {runError}{" "}
          <button type="button" onClick={retry}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {run?.truncated && (
        <p className="notice">
          {tr(
            "Some widgets were not computed because the report took too long.",
            "Algunos widgets no se calcularon porque el informe tardó demasiado.",
          )}
        </p>
      )}

      {widgets.length === 0 && (
        <p className="empty">
          {tr("This report has no widgets yet.", "Este informe todavía no tiene widgets.")}
          {editable && !layout && ` ${tr("Choose Edit report to add some.", "Elige Editar informe para añadir alguno.")}`}
        </p>
      )}
      {layout ? (
        <div className="report-edit">
          {widgets.map(block)}
          {widgetEdit === "new" ? (
            widgetForm(null)
          ) : (
            <div className="row wide">
              <button
                type="button"
                data-focus="add"
                disabled={widgets.length >= MAX_WIDGETS}
                onClick={() => {
                  setWidgetEdit("new");
                  setStatus("");
                }}
              >
                {tr("Add widget", "Añadir widget")}
              </button>
              {widgets.length >= MAX_WIDGETS && (
                <span className="muted small">
                  {tr(`Reports hold up to ${MAX_WIDGETS} widgets.`, `Los informes admiten hasta ${MAX_WIDGETS} widgets.`)}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className={`stack report-body${loading && run ? " loading" : ""}`} aria-busy={loading}>
          <ReportBlocks appId={appId} widgets={widgets} results={results} extras={extras} />
        </div>
      )}

      {unsaved && (
        <div className="explore-bar">
          {errorBox}
          <div className="explore-bar-row">
            {report && <span className="explore-unsaved">{tr("Unsaved changes", "Cambios sin guardar")}</span>}
            <button type="button" className="primary" aria-disabled={busy} onClick={() => !busy && void save()}>
              {busy
                ? tr("Saving…", "Guardando…")
                : report
                  ? tr("Save report", "Guardar informe")
                  : tr("Create report", "Crear informe")}
            </button>
            <button type="button" disabled={busy} onClick={discard}>
              {report ? tr("Discard changes", "Descartar cambios") : tr("Cancel", "Cancelar")}
            </button>
          </div>
        </div>
      )}

      {deleting && report && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${report.name}"?`, `¿Borrar «${report.name}»?`)}</h2>
          <p>
            {report.visibility === "shared"
              ? tr(
                  "Everyone who uses this report loses it. The data it shows is not deleted.",
                  "Todos los que usan este informe lo pierden. Los datos que muestra no se borran.",
                )
              : tr("The data it shows is not deleted.", "Los datos que muestra no se borran.")}
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete report", "Borrar informe")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};

// CSV download of one block.
import type { ReportWidget, WidgetResult } from "../../api.ts";
import type { Column } from "../../charts.tsx";
import { CsvButton, ratioHeader } from "../../CsvButton.tsx";
import type { DayRange } from "../../csv.ts";
import { tr } from "../../locale.ts";
import { DIMENSION_LABEL, isRate, METRIC_LABEL, widgetTitle } from "./model.ts";

export const WidgetCsv = ({
  widget,
  result,
  ...button
}: {
  widget: ReportWidget;
  result: WidgetResult | undefined;
  report: string;
  range?: DayRange;
  disabled: boolean;
}) => {
  if (!result || result.type !== widget.type || "skipped" in result) return null;
  const title = widgetTitle(widget);
  const metric = "metric" in widget ? widget.metric : "sessions";
  const header = (label: string) => (isRate(metric) ? ratioHeader(label) : label);
  const download = <T,>(columns: Column<T>[], rows: T[]) => <CsvButton {...button} title={title} columns={columns} rows={rows} />;
  const plain = <T,>(label: string, value: (row: T) => string | number | null): Column<T> => ({
    key: label,
    label,
    render: value,
    value,
  });
  switch (result.type) {
    case "kpi":
      return download(
        [
          plain<typeof result>(tr("Metric", "Métrica"), () => title),
          plain<typeof result>(header(tr("Value", "Valor")), (r) => r.value),
          plain<typeof result>(header(tr("Previous period", "Periodo anterior")), (r) => r.previous),
        ],
        [result],
      );
    case "trend":
      return download<(typeof result.points)[number]>(
        [plain(tr("Day", "Día"), (r) => r.day), plain(header(METRIC_LABEL[metric]), (r) => r.value)],
        result.points,
      );
    case "top_events":
      return download<(typeof result.rows)[number]>(
        [
          plain(tr("Name", "Nombre"), (r) => r.name),
          plain(tr("Count", "Veces"), (r) => r.count),
          plain(tr("Users", "Usuarios"), (r) => r.users),
        ],
        result.rows,
      );
    case "breakdown":
      return download<(typeof result.rows)[number]>(
        [
          plain(widget.type === "breakdown" ? DIMENSION_LABEL[widget.dimension] : "", (r) => r.value),
          plain(header(METRIC_LABEL[metric]), (r) => r.metric),
        ],
        result.rows,
      );
    case "top_issues":
      // Error messages are free text from devices and can name people, so the file identifies issues without them.
      return download<(typeof result.rows)[number]>(
        [
          plain(tr("Issue ID", "ID de incidencia"), (r) => r.id),
          plain(tr("Type", "Tipo"), (r) => r.type),
          plain(tr("Events", "Eventos"), (r) => r.count),
          plain(tr("Fatal", "Fatales"), (r) => r.fatal),
          plain(tr("Users", "Usuarios"), (r) => r.users),
        ],
        result.rows,
      );
  }
};

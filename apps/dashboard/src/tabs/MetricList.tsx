import type { ReactNode } from "react";

interface Metric {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}

/** Secondary indicators: label and context on the left, figure aligned right. */
export const MetricList = ({ items }: { items: Metric[] }) => (
  <dl className="metric-list">
    {items.map((m) => (
      <div key={m.label}>
        <dt>{m.label}</dt>
        <dd>{m.value}</dd>
        {m.hint && <dd className="metric-hint">{m.hint}</dd>}
      </div>
    ))}
  </dl>
);

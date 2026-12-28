import type { TabProps } from "../../AppView.tsx";
import { tr } from "../../locale.ts";
import { Tabs } from "../../section.tsx";
import { ReleasesTab } from "../Releases.tsx";
import { Compare } from "./Compare.tsx";

/** The health of every release, or two of them side by side. Each view has its own address. */
export const ReleaseViews = (props: TabProps) => {
  const base = `#/apps/${props.app.id}/releases`;
  const current = props.sub[0] === "compare" ? "compare" : "health";
  return (
    <div className="stack">
      <Tabs
        label={tr("Views of releases", "Vistas de versiones")}
        current={current}
        items={[
          { id: "health", label: tr("Health", "Salud"), href: base },
          { id: "compare", label: tr("Compare two", "Comparar dos"), href: `${base}/compare` },
        ]}
      />
      {current === "compare" ? <Compare app={props.app} days={props.days} /> : <ReleasesTab {...props} />}
    </div>
  );
};

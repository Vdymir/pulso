import type { TabProps } from "../../AppView.tsx";
import { tr } from "../../locale.ts";
import { Tabs } from "../../section.tsx";
import { ReleasesTab } from "../Releases.tsx";
import { Compare } from "./Compare.tsx";
import { Recommendations } from "./Recommendations.tsx";

/** The health of every release, two of them side by side, or what to do with the ones reaching people. Each view has its own address. */
export const ReleaseViews = (props: TabProps) => {
  const base = `#/apps/${props.app.id}/releases`;
  const [view] = props.sub;
  const current = view === "compare" || view === "recommendations" ? view : "health";
  return (
    <div className="stack">
      <Tabs
        label={tr("Views of releases", "Vistas de versiones")}
        current={current}
        items={[
          { id: "health", label: tr("Health", "Salud"), href: base },
          { id: "compare", label: tr("Compare two", "Comparar dos"), href: `${base}/compare` },
          { id: "recommendations", label: tr("Recommendations", "Recomendaciones"), href: `${base}/recommendations` },
        ]}
      />
      {current === "compare" ? (
        <Compare app={props.app} days={props.days} />
      ) : current === "recommendations" ? (
        <Recommendations app={props.app} />
      ) : (
        <ReleasesTab {...props} />
      )}
    </div>
  );
};

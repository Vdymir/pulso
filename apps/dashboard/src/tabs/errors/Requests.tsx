// The requests just before the latest event of an issue that a backend may have continued, with their traces.
import type { IssueDetail } from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { useExtra } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { traceLink } from "../services/backend-text.ts";
import { type SessionTimelineData, Sent } from "../Sessions.tsx";

const BEFORE_MS = 5 * 60_000;
const SHOWN = 5;
const isTimeline = (data: unknown): data is SessionTimelineData =>
  typeof data === "object" && data !== null && Array.isArray((data as SessionTimelineData).items);

export const Requests = ({ appId, latest }: { appId: string; latest: NonNullable<IssueDetail["latest"]> }) => {
  const { user_key: user, session_id: session, ts } = latest;
  const path =
    user && session
      ? `/api/apps/${appId}/users/${encodeURIComponent(user)}/sessions/${encodeURIComponent(session)}?limit=1000&afterTs=${ts - BEFORE_MS}&afterKey=0`
      : null;
  const { data } = useExtra(path, isTimeline);
  const requests = (data?.items ?? []).filter((i) => i.traceId && i.ts <= ts + 1_000).slice(-SHOWN);
  // Apps whose requests carry no trace see nothing new.
  if (requests.length === 0) return null;
  return (
    <Section
      title={tr("Traces before the error", "Trazas antes del error")}
      note={tr("Of the same session. It does not say that they caused it", "De la misma sesión. No dice que lo causaran")}
    >
      <DataTable
        rows={requests.toReversed()}
        columns={[
          {
            key: "t",
            label: tr("Trace", "Traza"),
            render: (i) => (
              <a className="go" href={traceLink(appId, i.traceId!)}>
                <code>{i.traceId!.slice(0, 8)}</code> {i.title}
              </a>
            ),
          },
          { key: "d", label: tr("Duration", "Duración"), num: true, render: (i) => <Sent props={i.detail} /> },
          {
            key: "b",
            label: tr("Before the error", "Antes del error"),
            num: true,
            render: (i) =>
              tr(`${Math.max(0, Math.round((ts - i.ts) / 1000))} s`, `${Math.max(0, Math.round((ts - i.ts) / 1000))} s`),
          },
        ]}
      />
    </Section>
  );
};

import "../styles/decide.css";
import type { TabProps } from "../AppView.tsx";
import { Detail } from "./errors/Detail.tsx";
import { List } from "./errors/Issues.tsx";

export { stackLines, stackBlocks } from "./errors/StackTrace.tsx";
export { issueVerdict } from "./errors/Detail.tsx";

export const ErrorsTab = ({ app, days, sub }: TabProps) =>
  sub[0] ? <Detail app={app} issueId={sub[0]} days={days} /> : <List app={app} days={days} />;

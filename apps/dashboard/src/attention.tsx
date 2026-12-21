import type { ReactNode } from "react";
import type { AttentionItem } from "./attention.ts";
import { Level } from "./level.tsx";
import { tr } from "./locale.ts";
import { Loading, Section } from "./section.tsx";

const WORDS = {
  act: tr("Act now", "Actúa ya"),
  watch: tr("Watch", "Vigila"),
  quiet: tr("Quiet", "En calma"),
};
const MOST = 5;

/**
 * The "Needs attention" section: at most five items from `attention()`, worst first. While `pending`, it adds rows as
 * they come and keeps the height of three, so the page below stays put.
 */
export const Attention = ({
  items,
  pending = false,
  incomplete = false,
  note,
  tools,
}: {
  items: AttentionItem[];
  pending?: boolean;
  /** Something could not be checked, so an empty list must not promise that all is well. */
  incomplete?: boolean;
  note?: ReactNode;
  /** Usually the link to the full list. */
  tools?: ReactNode;
}) => (
  <Section title={tr("Needs attention", "Requiere atención")} note={note} tools={tools}>
    <div className={`attention${pending ? " pending" : ""}`} aria-busy={pending || undefined}>
      {items.length > 0 ? (
        <ul>
          {items.slice(0, MOST).map((item) => (
            <li key={item.id}>
              <Level level={item.level}>{WORDS[item.level]}</Level>
              <div>
                <strong>{item.title}</strong>
                {item.facts && <p>{item.facts}</p>}
              </div>
              {/* The visible words repeat in every row, so the name says which one it opens. */}
              <a className="btn" href={item.href} aria-label={`${item.action}: ${item.title}`}>
                {item.action}
              </a>
            </li>
          ))}
        </ul>
      ) : pending ? (
        <Loading rows={3} height={62} />
      ) : (
        <p className="attention-none">
          {incomplete
            ? tr("Nothing stands out in what could be checked.", "Nada destaca en lo que se ha podido comprobar.")
            : tr("Nothing needs you right now. Checked just now.", "No hay nada pendiente. Comprobado ahora mismo.")}
        </p>
      )}
    </div>
  </Section>
);

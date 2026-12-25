// The answers to each question of a survey.
import { useState } from "react";
import { api, type SurveyQuestionResult, type SurveyResults, type SurveyTextPage } from "../../api.ts";
import { BarList } from "../../charts.tsx";
import { CsvButton, ratioHeader } from "../../CsvButton.tsx";
import { date, int, pct } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";
import { Readings, Section } from "../../section.tsx";
import { base, errorText, TYPE_LABEL } from "./draft.ts";

const share = (count: number, of: number) => (of ? ` (${pct(count / of)})` : "");

const TextAnswers = ({
  appId,
  surveyId,
  questionId,
  first,
}: {
  appId: string;
  surveyId: string;
  questionId: string;
  first: SurveyTextPage;
}) => {
  const [pages, setPages] = useState<SurveyTextPage[]>([]);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const all = [first, ...pages];
  const cursor = all.at(-1)?.nextCursor;
  const loadMore = async () => {
    if (!cursor || more.busy) return;
    setMore({ busy: true, error: null });
    try {
      const next = await api<SurveyTextPage>(
        `${base(appId)}/${encodeURIComponent(surveyId)}/answers/${encodeURIComponent(questionId)}?cursor=${encodeURIComponent(cursor)}`,
      );
      setPages((p) => [...p, next]);
      setMore({ busy: false, error: null });
    } catch (err) {
      setMore({ busy: false, error: errorText(err) });
    }
  };
  const items = all.flatMap((p) => p.items);
  if (items.length === 0) return <p className="empty">{tr("No answers yet.", "Todavía no hay respuestas.")}</p>;
  return (
    <>
      <ul className="set-answers">
        {items.map((a) => (
          <li key={a.id}>
            <div className="set-quote">{a.text}</div>
            <div className="sub">{[date(a.ts), a.platform, a.appVersion].filter(Boolean).join(" · ")}</div>
          </li>
        ))}
      </ul>
      {more.error && (
        <div className="error-box" role="alert">
          {more.error}
        </div>
      )}
      {cursor && (
        <div>
          <button type="button" className="more" aria-disabled={more.busy} onClick={() => void loadMore()}>
            {more.busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
          </button>
        </div>
      )}
    </>
  );
};

/** The counts behind a question's bars. Text answers are what people wrote, so they are never offered. */
const DistributionCsv = <T extends { count: number }>({
  q,
  label,
  rows,
  name,
}: {
  q: { id: string; prompt: string; answered: number };
  label: string;
  rows: T[];
  name: (row: T) => string | number;
}) => (
  <CsvButton
    report={`survey-${q.id}`}
    title={q.prompt}
    rows={rows}
    columns={[
      { key: "v", label, render: name, value: name },
      {
        key: "c",
        label: tr("Answers", "Respuestas"),
        render: (r) => int(r.count),
        value: (r) => r.count,
        extra: [{ label: ratioHeader(tr("Share", "Porcentaje")), value: (r) => (q.answered ? r.count / q.answered : null) }],
      },
    ]}
  />
);

/** Promoters, passives and detractors as parts of one bar. The figures above it say the same. */
const NpsBar = ({ q }: { q: Extract<SurveyQuestionResult, { type: "nps" }> }) => (
  <div className="set-nps" aria-hidden="true">
    {(["promoters", "passives", "detractors"] as const).map(
      (part) => q[part] > 0 && <span key={part} className={part} style={{ flexGrow: q[part] }} />,
    )}
  </div>
);

const QuestionResult = ({ appId, surveyId, q }: { appId: string; surveyId: string; q: SurveyQuestionResult }) => (
  <div data-testid={`question-${q.id}`}>
    <Section
      title={q.prompt}
      note={`${TYPE_LABEL[q.type]} · ${tr(`${int(q.answered)} answered`, `${int(q.answered)} respuestas`)}`}
      tools={
        q.type === "rating" || q.type === "nps" ? (
          <DistributionCsv q={q} label={tr("Rating", "Valoración")} rows={q.distribution} name={(d) => d.value} />
        ) : (
          (q.type === "single" || q.type === "multiple") && (
            <DistributionCsv q={q} label={tr("Choice", "Opción")} rows={q.choices} name={(c) => c.choice} />
          )
        )
      }
    >
      <div className="set-result">
        {q.type === "rating" && (
          <>
            <p>
              {q.average === null
                ? tr("No ratings yet.", "Todavía no hay valoraciones.")
                : tr(`Average ${decimal(q.average, 2)} of 5`, `Media de ${decimal(q.average, 2)} sobre 5`)}
            </p>
            <BarList
              rows={q.distribution}
              label={(d) => String(d.value)}
              value={(d) => d.count}
              format={(v) => `${int(v)}${share(v, q.answered)}`}
              hideZeroBars
            />
          </>
        )}
        {q.type === "nps" && (
          <>
            <Readings
              items={[
                { label: "NPS", value: q.score === null ? "—" : String(q.score), note: tr("−100 to 100", "de −100 a 100") },
                {
                  label: tr("Promoters (9–10)", "Promotores (9–10)"),
                  value: `${int(q.promoters)}${share(q.promoters, q.answered)}`,
                },
                { label: tr("Passives (7–8)", "Pasivos (7–8)"), value: `${int(q.passives)}${share(q.passives, q.answered)}` },
                {
                  label: tr("Detractors (0–6)", "Detractores (0–6)"),
                  value: `${int(q.detractors)}${share(q.detractors, q.answered)}`,
                },
              ]}
            />
            {q.answered > 0 && <NpsBar q={q} />}
            <BarList
              rows={q.distribution}
              label={(d) => String(d.value)}
              value={(d) => d.count}
              format={(v) => `${int(v)}${share(v, q.answered)}`}
              hideZeroBars
            />
          </>
        )}
        {(q.type === "single" || q.type === "multiple") && (
          <BarList
            rows={q.choices}
            label={(c) => c.choice}
            value={(c) => c.count}
            format={(v) => `${int(v)}${share(v, q.answered)}`}
            hideZeroBars
          />
        )}
        {q.type === "text" && <TextAnswers appId={appId} surveyId={surveyId} questionId={q.id} first={q.answers} />}
      </div>
    </Section>
  </div>
);

export const ResultsView = ({ appId, r }: { appId: string; r: SurveyResults }) => (
  <>
    <div data-testid="survey-outcomes">
      <Readings
        items={[
          { label: tr("Shown", "Mostrada"), value: int(r.shown) },
          { label: tr("Completed", "Completada"), value: int(r.completed) },
          { label: tr("Dismissed", "Descartada"), value: int(r.dismissed) },
          {
            label: tr("Completion rate", "Tasa de finalización"),
            value: pct(r.completionRate),
            note: tr("Completed ÷ shown", "Completadas ÷ mostradas"),
          },
        ]}
      />
    </div>
    {r.questions.map((q) => (
      <QuestionResult key={q.id} appId={appId} surveyId={r.survey.id} q={q} />
    ))}
  </>
);

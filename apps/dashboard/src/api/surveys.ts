// Surveys (apps/server/src/surveys.ts).

export type SurveyStatus = "draft" | "active" | "stopped";
export type SurveyQuestionType = "rating" | "nps" | "single" | "multiple" | "text";
export type SurveyQuestion = { id: string; prompt: string; required: boolean } & (
  | { type: "rating" | "nps"; lowLabel?: string; highLabel?: string }
  | { type: "single" | "multiple"; choices: string[] }
  | { type: "text" }
);
export interface SurveyTargeting {
  event: string | null;
  platforms: string[] | null;
  minAppVersion: string | null;
  sample: number;
}
/** What POST and PUT /api/apps/:appId/surveys take. */
export interface SurveyInput {
  name: string;
  questions: SurveyQuestion[];
  targeting: SurveyTargeting;
}
export interface Survey extends SurveyInput {
  id: string;
  status: SurveyStatus;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  stoppedAt: number | null;
}
export type SurveyCounts = Record<"shown" | "dismissed" | "completed", number>;
/** One entry of GET /api/apps/:appId/surveys. */
export interface SurveySummary extends Survey {
  counts: SurveyCounts;
}
/** GET /api/apps/:appId/surveys/:id/answers/:questionId, and the first page inside the results. */
export interface SurveyTextPage {
  items: { id: string; text: string; ts: number; platform: string | null; appVersion: string | null }[];
  nextCursor: string | null;
}
export type SurveyQuestionResult = { id: string; prompt: string; answered: number } & (
  | { type: "rating"; distribution: { value: number; count: number }[]; average: number | null }
  | {
      type: "nps";
      distribution: { value: number; count: number }[];
      promoters: number;
      passives: number;
      detractors: number;
      score: number | null;
    }
  | { type: "single" | "multiple"; choices: { choice: string; count: number }[] }
  | { type: "text"; answers: SurveyTextPage }
);
/** What GET /api/apps/:appId/surveys/:id/results returns. */
export interface SurveyResults extends SurveyCounts {
  survey: Survey;
  completionRate: number | null;
  questions: SurveyQuestionResult[];
  computedAt: number;
}

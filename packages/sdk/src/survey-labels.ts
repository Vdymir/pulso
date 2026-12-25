// Texts of the optional survey UI, in English and Spanish.

/** Every text the survey UI shows or announces. Pass some of them in `labels` to override the locale's defaults. */
export interface SurveyLabels {
  /** Accessible name of the close button. */
  close: string;
  submit: string;
  /** Submit button text while the answers are being saved. */
  sending: string;
  /** Marker next to the prompt of a required question. */
  required: string;
  /** Shown under a required question left unanswered. */
  requiredError: string;
  /** Hint under a multiple choice question. */
  selectAll: string;
  textPlaceholder: string;
  /** Ends of a `rating` scale when the survey gives no `lowLabel` or `highLabel`. */
  ratingLow: string;
  ratingHigh: string;
  /** Ends of an `nps` scale when the survey gives no `lowLabel` or `highLabel`. */
  npsLow: string;
  npsHigh: string;
  /** Accessible name of each point of a scale, such as "4 of 5". */
  scaleValue: (value: number, max: number) => string;
  /** Shown after the person submits the survey. */
  thanks: string;
}

export type SurveyLocale = "en" | "es";

export const surveyLabels: Record<SurveyLocale, SurveyLabels> = {
  en: {
    close: "Close survey",
    submit: "Submit",
    sending: "Sending…",
    required: "Required",
    requiredError: "Please answer this question.",
    selectAll: "Select all that apply.",
    textPlaceholder: "Type your answer",
    ratingLow: "Poor",
    ratingHigh: "Excellent",
    npsLow: "Not at all likely",
    npsHigh: "Extremely likely",
    scaleValue: (value, max) => `${value} of ${max}`,
    thanks: "Thanks for your feedback!",
  },
  es: {
    close: "Cerrar encuesta",
    submit: "Enviar",
    sending: "Enviando…",
    required: "Obligatoria",
    requiredError: "Responde esta pregunta.",
    selectAll: "Selecciona todas las que correspondan.",
    textPlaceholder: "Escribe tu respuesta",
    ratingLow: "Mala",
    ratingHigh: "Excelente",
    npsLow: "Nada probable",
    npsHigh: "Muy probable",
    scaleValue: (value, max) => `${value} de ${max}`,
    thanks: "¡Gracias por tu opinión!",
  },
};

/** Spanish for any `es` locale (`es`, `es-MX`…), English otherwise. */
export const labelsFor = (locale: string | undefined, overrides: Partial<SurveyLabels> | undefined): SurveyLabels => ({
  ...surveyLabels[locale?.toLowerCase().startsWith("es") ? "es" : "en"],
  ...overrides,
});

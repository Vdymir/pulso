# Survey UI for React on the web

English · [Español](survey-ui-react.es.md) · [Surveys](surveys.md) · [Sample](../examples/react-web)

[Surveys](surveys.md) are headless: your app draws them. For React apps on the web, `@vdymirlabs/pulso-react` also ships an optional, ready-to-use survey card. It draws the five question types, checks required questions, is accessible from the keyboard and screen readers, speaks English and Spanish, and records every outcome through the same client calls as the headless API.

It is opt-in: it lives in the `@vdymirlabs/pulso-react/surveys` subpath, so apps that don't import it never load it. React Native apps and apps with their own survey design keep using [`useSurvey()`](surveys.md#sdks), because this card renders DOM elements.

## Prerequisites

- React 18 or later with `react-dom`, in a browser.
- `@vdymirlabs/pulso` and `@vdymirlabs/pulso-react` on the same version, with the client inside `PulsoProvider` (see the [package README](../packages/react/README.md)).
- An active survey in the dashboard. A survey with a **trigger event** opens by itself; one without a trigger is shown when your app chooses.
- Analytics consent. Without it the card shows nothing and nothing is sent.

## Show surveys when their trigger is tracked

Render `PulsoSurvey` once, inside `PulsoProvider`. After `track("checkout_completed")`, a survey whose trigger is `checkout_completed` opens as a card in the bottom corner of the window. Surveys triggered at the same time open one after another.

```tsx
import { PulsoProvider } from "@vdymirlabs/pulso-react";
import { PulsoSurvey } from "@vdymirlabs/pulso-react/surveys";
import { pulso } from "./pulso";

export function Root() {
  return (
    <PulsoProvider client={pulso}>
      <App />
      <PulsoSurvey locale="es" onComplete={(survey, status) => console.info(survey.id, status)} />
    </PulsoProvider>
  );
}
```

## Show a survey without a trigger

Pass a survey from `pulso.surveys()`. `null` shows nothing. Once dismissed or submitted, it stays closed.

```tsx
import { useEffect, useState } from "react";
import { usePulso, type Survey } from "@vdymirlabs/pulso-react";
import { PulsoSurvey } from "@vdymirlabs/pulso-react/surveys";

function SettingsSurvey() {
  const pulso = usePulso();
  const [survey, setSurvey] = useState<Survey | null>(null);
  useEffect(() => {
    void pulso.surveys().then((list) => setSurvey(list.find((s) => s.trigger === null) ?? null));
  }, [pulso]);
  return <PulsoSurvey survey={survey} floating={false} onClose={() => setSurvey(null)} />;
}
```

## What it records

| The person…              | Client call                        | Effect                                                             |
| ------------------------ | ---------------------------------- | ------------------------------------------------------------------ |
| sees the card            | `surveyShown(id)`, once per survey | The survey may be offered again if the app closes before an answer |
| closes it (×, or Escape) | `dismissSurvey(id)`                | Never offered again to this person                                 |
| submits it               | `completeSurvey(id, answers)`      | Never offered again; a thank-you message shows for `thanksMs`      |

Outcomes go through the SDK, so they are saved on the device, retried and sent in order like any other survey outcome. `onComplete` receives the status that `completeSurvey` returned: `"sent"`, `"queued"`, `"dropped"` or `"ignored"`.

**Consent.** The card follows analytics consent. It shows nothing without it, and when consent is withdrawn while a survey is open, the card closes and records nothing more; the SDK also drops the outcomes it hadn't sent. `onClose` still fires so the app can update its state.

## Questions and validation

| Type       | Drawn as                                                 | Answer sent                             |
| ---------- | -------------------------------------------------------- | --------------------------------------- |
| `rating`   | Five buttons, 1 to 5, with `lowLabel` and `highLabel`    | A whole number                          |
| `nps`      | Eleven buttons, 0 to 10, with `lowLabel` and `highLabel` | A whole number                          |
| `single`   | Radio buttons                                            | The chosen text                         |
| `multiple` | Checkboxes                                               | The chosen texts, in the survey's order |
| `text`     | A text area, up to 2000 characters                       | The text, trimmed                       |

Required questions are marked. Submitting with one unanswered shows an error under it and moves focus to it. Optional questions left blank are left out of the answers, as the server expects.

## Accessibility

- The card is a non-modal `dialog` named by its heading. When it opens, focus moves to the heading so screen readers announce it, and goes back to where it was when it closes. Turn this off with `autoFocus={false}`.
- Each question is a `fieldset` with its prompt as `legend`, or a labelled text area. Scale points have names such as "4 of 5", and the end labels describe the group.
- Errors are linked to their question with `aria-describedby` and mark its inputs with `aria-invalid`.
- Escape dismisses the survey. The thank-you message is a `status` region.
- Everything uses native inputs, so arrow keys move within radio groups and focus is visible.

## Labels and languages

`locale` is `"en"` (default) or `"es"`; any `es-*` locale, such as `es-MX`, uses Spanish. Override any text with `labels`, for example to add another language:

```tsx
import { PulsoSurvey, surveyLabels } from "@vdymirlabs/pulso-react/surveys";

<PulsoSurvey
  labels={{
    ...surveyLabels.en,
    submit: "Envoyer",
    close: "Fermer le questionnaire",
    scaleValue: (value, max) => `${value} sur ${max}`,
  }}
/>;
```

Questions, choices and end labels come from the survey as written in the dashboard. The defaults only fill in what the survey leaves out, such as the ends of a scale without `lowLabel` and `highLabel`.

## Options

| Prop         | Default          | Meaning                                                                 |
| ------------ | ---------------- | ----------------------------------------------------------------------- |
| `survey`     | (triggered ones) | A survey to show instead of the triggered ones, or `null`               |
| `locale`     | `"en"`           | `"en"`, `"es"` or any `es-*` locale                                     |
| `labels`     |                  | Texts to override                                                       |
| `title`      | Survey name      | Heading of the card                                                     |
| `floating`   | `true`           | Fixed to the bottom corner; `false` lays it out where it is rendered    |
| `unstyled`   | `false`          | Leave out the built-in stylesheet                                       |
| `className`  |                  | Extra class on the card                                                 |
| `autoFocus`  | `true`           | Move focus to the survey when it opens                                  |
| `thanksMs`   | `2500`           | How long the thank-you message stays; `0` closes right after submitting |
| `onComplete` |                  | `(survey, status)` after `completeSurvey`                               |
| `onDismiss`  |                  | `(survey)` after the person closed it                                   |
| `onClose`    |                  | `(survey)` when the card leaves the screen, for any reason              |

## Styling

The card brings a small stylesheet with light and dark colors. Theme it with CSS variables on any ancestor:

```css
:root {
  --pulso-survey-accent: #0f766e;
  --pulso-survey-accent-text: #fff;
  --pulso-survey-background: #fff;
  --pulso-survey-text: #111827;
  --pulso-survey-muted: #6b7280;
  --pulso-survey-border: #d1d5db;
  --pulso-survey-error: #b91c1c;
  --pulso-survey-radius: 12px;
  --pulso-survey-z-index: 1000;
}
```

With `unstyled`, style the `pulso-survey`, `pulso-survey__question`, `pulso-survey__point`, `pulso-survey__choice`, `pulso-survey__text`, `pulso-survey__error` and `pulso-survey__submit` classes yourself.

## Your own flow

`SurveyForm` is the same card without any Pulso calls, for apps that decide when to show and record a survey, for example with `useSurvey()`:

```tsx
import { useEffect } from "react";
import { useSurvey } from "@vdymirlabs/pulso-react";
import { SurveyForm } from "@vdymirlabs/pulso-react/surveys";

function SurveySheet() {
  const { survey, shown, dismiss, complete } = useSurvey();
  useEffect(() => {
    if (survey) shown();
  }, [survey, shown]);
  if (!survey) return null;
  return <SurveyForm survey={survey} thanksMs={0} onDismiss={dismiss} onSubmit={(answers) => complete(answers)} />;
}
```

`collectSurveyAnswers(survey, draft)` applies the same rules to answers collected in your own components: it returns `{ ok: true, answers }` or `{ ok: false, missing }` with the IDs of required questions left unanswered.

## Other platforms

Every SDK, React Native included, has the same headless calls: draw surveys with your own components and record outcomes with `surveyShown`, `dismissSurvey` and `completeSurvey`, as shown in [Surveys](surveys.md#sdks). Where a platform also has a ready-made survey UI, like this card, it is optional and built on those calls.

## Sample

[`examples/react-web`](../examples/react-web) is a runnable page with a consent switch, a language switch, a trigger button and a survey without a trigger. From the repository root:

```sh
bun install
bun run --filter @vdymirlabs/pulso build
bun run --filter @vdymirlabs/pulso-example-react-web dev
```

Replace `pk_demo` and `https://example.invalid` in `examples/react-web/src/pulso.ts` with a test app's public key and your server.

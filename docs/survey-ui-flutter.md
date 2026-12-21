# Survey UI for Flutter

English · [Español](survey-ui-flutter.es.md) · [Surveys](surveys.md) · [Privacy](privacy.md)

[Surveys](surveys.md) are headless: the Flutter SDK delivers them and records their outcomes, and your app draws them. When you don't need your own design, the `pulso_sdk` package also ships an optional, ready-to-use form, `PulsoSurveyForm`. It uses the same headless calls, so you can start with it and replace it later without changing anything on the server.

## Requirements

- The `pulso_sdk` package and a `MaterialApp`, because the form uses Material widgets and your app's theme.
- An active survey in the dashboard (see [Surveys](surveys.md#dashboard)).
- Analytics consent. Without it the form still opens and closes, but nothing is recorded or sent.

The form lives in its own library, `package:pulso_sdk/survey_ui.dart`, so apps that only import `package:pulso_sdk/pulso_sdk.dart` are unchanged.

## Open surveys when their trigger is tracked

Wrap a widget below your app's navigator, such as the home screen, in `PulsoSurveys`. It registers an `onSurvey` listener while it is mounted, opens each survey in a bottom sheet when `track` records its trigger, and removes the listener when it goes away:

```dart
import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:pulso_sdk/survey_ui.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final client = await Pulso.create(publicKey: 'pk_demo', endpoint: 'https://example.invalid');
  runApp(MaterialApp(home: PulsoSurveys(client: client, child: const HomeScreen())));
}

// Later, anywhere: the survey whose trigger is checkout_completed opens.
client.track('checkout_completed');
```

To cover every route, wrap the navigator in `MaterialApp.builder` and pass the app's navigator key, because the builder sits above the navigator:

```dart
final navigatorKey = GlobalKey<NavigatorState>();
MaterialApp(
  navigatorKey: navigatorKey,
  builder: (context, child) => PulsoSurveys(client: client, navigatorKey: navigatorKey, child: child!),
  home: const HomeScreen(),
);
```

One survey is open at a time. A survey that fires while another is open isn't shown, and stays available from `surveys()`. Closing the sheet without submitting, by dragging it down, tapping outside it or going back, records the survey as dismissed. `onFinish: (survey, outcome) { … }` tells you how each one ended.

## Show a survey yourself

Surveys without a trigger never open by themselves. Get them from `surveys()` and open one with `showPulsoSurvey`, which returns `PulsoSurveyCompleted(answers)` or `PulsoSurveyDismissed()`:

```dart
ElevatedButton(
  onPressed: () async {
    final survey = (await client.surveys()).where((s) => s.trigger == null).firstOrNull;
    if (survey == null || !context.mounted) return;
    final outcome = await showPulsoSurvey(context, client: client, survey: survey);
    if (outcome is PulsoSurveyCompleted) showThanks();
  },
  child: const Text('Give feedback'),
)
```

To place the form somewhere else, such as a page or a dialog, use the widget and close it in `onFinish`:

```dart
PulsoSurveyForm(
  client: client,
  survey: survey,
  onFinish: (outcome) => Navigator.of(context).pop(),
)
```

## What the form does

| Question type | Control                                                              | Answer sent       |
| ------------- | -------------------------------------------------------------------- | ----------------- |
| `rating`      | Buttons from 1 to 5, with `lowLabel` and `highLabel` under the ends  | `4`               |
| `nps`         | Buttons from 0 to 10, with `lowLabel` and `highLabel` under the ends | `9`               |
| `single`      | One selectable row per choice                                        | `'Pro'`           |
| `multiple`    | One checkbox row per choice, sent in the question's order            | `['Charts']`      |
| `text`        | A text field, trimmed and limited to 2000 characters                 | `'Faster charts'` |

- **Shown once.** `surveyShown` is recorded once when the form is first built, however often Flutter rebuilds it.
- **Required questions.** Required questions show "Required". **Submit** checks them first: when one has no answer, nothing is sent, every unanswered required question shows an error and the form scrolls to the first one. Blank text and an empty multiple choice count as no answer.
- **One outcome.** **Submit** records `completeSurvey` with the answered questions and leaves out the skipped optional ones. **Not now** records `dismissSurvey`. After either, the controls are disabled and later taps do nothing, so a survey is never both completed and dismissed.
- **Consent and lifecycle.** Outcomes go through the client, so they follow analytics consent and `close()` exactly like the headless calls: without consent they are ignored, and the form still calls `onFinish` so your app can close it. The form doesn't wait for the network: outcomes are stored on the device and retried like the headless ones.

## Accessibility

- The survey name and each prompt are headers, and the "Required" mark is read with its prompt.
- Each scale value is a button read as "4 of 5", and the ends add their labels, such as "10 of 10, Very likely". The selected value is marked as selected.
- Single choice rows are read as a group where only one can be checked. Multiple choice rows are checkboxes with the hint "Select all that apply."
- The text field is labeled with its prompt, and errors are visible text under the question that screen readers announce.
- Controls use your app's `Theme` and text scale, so they follow dark mode, font size settings and your colors.

## Labels and localization

The form ships with English and Spanish texts. By default it uses `PulsoSurveyLabels.of(context)`: Spanish when the app's locale is Spanish, English otherwise. The app's locale is the one `MaterialApp` resolved from its `supportedLocales`, so add `Locale('es')` there (with `flutter_localizations`) to get Spanish. Pass `PulsoSurveyLabels.english` or `PulsoSurveyLabels.spanish` to force one, or replace any text with your app's localized strings:

```dart
final labels = PulsoSurveyLabels.english.copyWith(
  submit: AppLocalizations.of(context).surveySubmit,
  scaleValue: (value, max) => '$value out of $max',
);
PulsoSurveys(client: client, labels: labels, child: const HomeScreen());
```

| Field             | English                      | Spanish                       |
| ----------------- | ---------------------------- | ----------------------------- |
| `submit`          | Submit                       | Enviar                        |
| `dismiss`         | Not now                      | Ahora no                      |
| `required`        | Required                     | Obligatoria                   |
| `requiredError`   | Please answer this question. | Responde esta pregunta.       |
| `textPlaceholder` | Your answer                  | Tu respuesta                  |
| `scaleValue`      | 4 of 5                       | 4 de 5                        |
| `multipleHint`    | Select all that apply.       | Elige todas las que apliquen. |

Survey names, prompts, choices and scale labels come from the dashboard as you wrote them.

## Other platforms

Every SDK has the same headless calls, shown in [Surveys](surveys.md#sdks). Where a platform also has a ready-made survey UI, like this form, it is optional and built on those calls. To keep your own design in Flutter, draw the survey with your own widgets and record the same outcomes. The runnable Flutter sample in [`examples/flutter`](../examples/flutter) shows both ways of opening the form.

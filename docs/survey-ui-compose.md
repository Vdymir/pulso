# Survey UI for Jetpack Compose

English · [Español](survey-ui-compose.es.md) · [Surveys](surveys.md) · [Sample](../examples/android-compose)

`pulso-compose` is an optional Android library with a ready-to-use survey UI for Jetpack Compose. It draws all five question types, checks required questions, and records `shown`, `completed` and `dismissed` through the Pulso Kotlin SDK. The core SDK (`pulso-kotlin`) stays a plain JVM library without Android or Compose, so apps that draw their own surveys with the [headless API](surveys.md#sdks) don't need this library.

## Prerequisites

- Android `minSdk` 26 or later, Jetpack Compose and Material 3.
- Kotlin 2.2 or later. The library is compiled for Kotlin 2.2, like `pulso-kotlin`.
- A `Pulso` client set up as in the [SDK guide](sdk.md). Surveys follow analytics consent: without it nothing opens and nothing is sent.

## Install

Like the Kotlin SDK, the library is a source integration. Include both builds from a checkout of the Pulso repository in your `settings.gradle.kts`:

```kotlin
includeBuild("../pulso/sdks/kotlin")
includeBuild("../pulso/sdks/kotlin-compose")
```

Then depend on both in your app module:

```kotlin
dependencies {
    implementation("dev.pulso:pulso-kotlin:0.10.0")
    implementation("dev.pulso:pulso-compose:0.10.0")
}
```

The library uses the Android Gradle plugin 9.5 and Material 3 1.3. In one composite build every Android build must use the same Android Gradle plugin version.

## Show surveys when their trigger is tracked

Add `PulsoSurveyHost` once near the root of a screen. It registers a [`onSurvey`](surveys.md#sdks) listener, moves each survey to the main thread and shows it in a dialog, one at a time. It stops listening when it leaves the composition.

```kotlin
setContent {
    MaterialTheme {
        Surface(Modifier.fillMaxSize()) {
            AppContent(Modifier.safeDrawingPadding())
            PulsoSurveyHost(client) // opens surveys whose trigger event the app tracks
        }
    }
}

client.track("checkout_completed") // opens the survey whose trigger is checkout_completed
```

## Show a survey yourself

Surveys without a trigger never open by themselves. Read them with `surveys()` off the main thread, because `get()` blocks, and show one with `PulsoSurveyDialog`:

```kotlin
var survey by remember { mutableStateOf<PulsoSurvey?>(null) }
Button(onClick = {
    thread { client.surveys().get().firstOrNull { it.trigger == null }?.let { runOnUiThread { survey = it } } }
}) { Text("Give feedback") }
survey?.let { PulsoSurveyDialog(it, client, onClose = { survey = null }) }
```

`onClose` runs after the survey was completed or dismissed. Remove the dialog from the composition there.

## Components

| Component                                                        | Use it for                                                                                                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `PulsoSurveyHost(client, labels)`                                | Surveys opened by their trigger event, shown one at a time                                                                             |
| `PulsoSurveyDialog(survey, client, onClose, labels)`             | One survey in a dialog inside the safe drawing area. Back and **Not now** dismiss it; tapping outside does nothing                     |
| `PulsoSurveyView(survey, client, onClose, modifier, labels)`     | One survey inline, in your own sheet or screen. Keep it inside the safe drawing area, for example with `Modifier.safeDrawingPadding()` |
| `PulsoSurveyForm(survey, onSubmit, onDismiss, modifier, labels)` | Only the questions and buttons, without the SDK. `onSubmit` receives the answers, ready for `completeSurvey`                           |

Host, dialog and view record the outcomes through the real SDK calls:

- `surveyShown(id)` once when the survey appears. It isn't recorded again after a rotation or recomposition, because the component saves that it already did.
- `completeSurvey(id, answers)` on **Submit**, once every required question has an answer.
- `dismissSurvey(id)` on **Not now** or Back.

A survey is completed or dismissed at most once, never both. After either, the SDK never offers it again on this device. A survey that was only shown is offered again later, for example when the app closed before the person answered.

## Questions and answers

| Type       | Control                                                     | Answer sent                          |
| ---------- | ----------------------------------------------------------- | ------------------------------------ |
| `rating`   | Buttons 1 to 5, with `lowLabel` and `highLabel` under them  | `Int` from 1 to 5                    |
| `nps`      | Buttons 0 to 10, with `lowLabel` and `highLabel` under them | `Int` from 0 to 10                   |
| `single`   | Radio buttons                                               | The chosen `String`                  |
| `multiple` | Checkboxes                                                  | `List<String>` in the survey's order |
| `text`     | A text field of up to 2000 characters                       | The trimmed `String`                 |

**Submit** checks the required questions. Each one left empty shows an error under it, which screen readers announce, and nothing is sent until they are answered. Optional questions the person skipped are left out of the answers, as the server expects. Answers in progress survive rotation.

## Edge to edge

Apps that target Android 15 (API 35) or later, such as the sample with target SDK 36, always draw edge to edge: content goes behind the status bar, the navigation bar and display cutouts. `PulsoSurveyDialog` and `PulsoSurveyHost` apply `safeDrawingPadding()` inside the dialog, so the questions and buttons stay reachable above the system bars and the keyboard, and the form scrolls when it is taller than the screen. Apply `Modifier.safeDrawingPadding()` yourself around `PulsoSurveyView`, `PulsoSurveyForm` and the rest of your content, as the [sample](../examples/android-compose/src/main/java/dev/pulso/demo/MainActivity.kt) does.

## Accessibility

- Prompts are headings, so screen readers can jump from question to question.
- Scale and single choice options are radio buttons in a selectable group, and multiple choice options are checkboxes. Each whole row is the touch target, at least 48 dp high.
- Scale values are read with their position, such as "9 of 10".
- Required questions say so under the prompt, and an unanswered one is marked as an error with an announced message.
- The dialog has a pane title ("Survey") that is announced when it opens.

## Labels and languages

The texts come from Android string resources in English and Spanish, so the device language picks them:

| Resource                        | English                           | Spanish                                |
| ------------------------------- | --------------------------------- | -------------------------------------- |
| `pulso_survey_title`            | Survey                            | Encuesta                               |
| `pulso_survey_submit`           | Submit                            | Enviar                                 |
| `pulso_survey_dismiss`          | Not now                           | Ahora no                               |
| `pulso_survey_required`         | Required                          | Obligatoria                            |
| `pulso_survey_required_error`   | Answer this question to continue. | Responde esta pregunta para continuar. |
| `pulso_survey_text_placeholder` | Your answer                       | Tu respuesta                           |
| `pulso_survey_scale_value`      | %1$d of %2$d                      | %1$d de %2$d                           |

Add a string with the same name to your app's resources, such as `values-fr/strings.xml`, to translate or reword it. To choose the texts in code, pass `PulsoSurveyLabels`:

```kotlin
val labels = PulsoSurveyLabels.default().copy(submit = "Send", dismiss = "Later") // in a composable
PulsoSurveyHost(client, labels)
```

Prompts, choices and scale labels come from the survey itself, so write them in your users' language in the dashboard.

## Styling

The components use `MaterialTheme` colors, shapes and typography, so wrap them in your app's theme. For a different layout, draw your own UI with `PulsoSurveyForm` or the [headless API](surveys.md#sdks).

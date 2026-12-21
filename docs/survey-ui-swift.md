# Survey UI for SwiftUI

English · [Español](survey-ui-swift.es.md) · [Surveys](surveys.md) · [Privacy](privacy.md)

[Surveys](surveys.md) are headless: the Swift SDK delivers them and records their outcomes, and your app draws them. When you don't need your own design, the Swift package also ships an optional, ready-to-use SwiftUI form, `PulsoSurveyView`. It uses the same headless calls, so you can start with it and replace it later without changing anything on the server.

## Requirements

- The `Pulso` Swift package, on iOS 15, macOS 12, tvOS 15 or watchOS 8 and later.
- An active survey in the dashboard (see [Surveys](surveys.md#dashboard)).
- Analytics consent. Without it the form still opens and closes, but nothing is recorded or sent.

The form lives in the `Pulso` module and is only compiled where SwiftUI exists, so apps that only use the headless API are unchanged.

## Open surveys when their trigger is tracked

Add `pulsoSurveys(_:)` once, near the root of your app. It registers an `onSurvey` listener while the view is on screen, opens each survey in a sheet when `track` records its trigger, and removes the listener when the view goes away:

```swift
import Pulso
import SwiftUI

@main struct ShopApp: App {
  let client = try! Pulso(publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!)
  var body: some Scene {
    WindowGroup {
      ContentView(client: client).pulsoSurveys(client)
    }
  }
}

// Later, anywhere: the survey whose trigger is checkout_completed opens.
await client.track("checkout_completed")
```

One survey is open at a time. A survey that fires while another is open isn't shown, and stays available from `surveys()`. Swiping the sheet away records the survey as dismissed.

## Show a survey yourself

Surveys without a trigger never open by themselves. Get them from `surveys()` and show them with `pulsoSurvey(item:client:)`, which opens `PulsoSurveyView` in a sheet and sets the item back to `nil` when the survey ends:

```swift
struct FeedbackButton: View {
  let client: Pulso
  @State private var survey: PulsoSurvey?

  var body: some View {
    Button("Give feedback") {
      Task { survey = await client.surveys().first { $0.trigger == nil } }
    }
    .pulsoSurvey(item: $survey, client: client) { outcome in
      print(outcome)  // .completed(answers) or .dismissed, once the sheet is closed
    }
  }
}
```

Swiping the sheet away, or setting the item to `nil` yourself before an outcome, records the survey as dismissed. If you place `PulsoSurveyView` in your own container instead, remove it in `onFinish`, and call `dismissSurvey` when the person closes the container before `onFinish` runs, or the survey is only recorded as shown and is offered again.

## What the form does

| Question type | Control                                                              | Answer sent              |
| ------------- | -------------------------------------------------------------------- | ------------------------ |
| `rating`      | Buttons from 1 to 5, with `lowLabel` and `highLabel` under the ends  | `.number(4)`             |
| `nps`         | Buttons from 0 to 10, with `lowLabel` and `highLabel` under the ends | `.number(9)`             |
| `single`      | One selectable row per choice                                        | `.text("Pro")`           |
| `multiple`    | One checkbox row per choice, sent in the question's order            | `.choices(["Charts"])`   |
| `text`        | A text field, trimmed and limited to 2000 UTF-16 code units          | `.text("Faster charts")` |

- **Shown once.** `surveyShown` is recorded once when the form appears, however often SwiftUI redraws it.
- **Required questions.** Required questions show "Required". **Submit** checks them first: when one has no answer, nothing is sent, the question shows an error and the form scrolls to it. Blank text and an empty multiple choice count as no answer.
- **One outcome.** **Submit** records `completeSurvey` with the answered questions and leaves out the skipped optional ones. **Not now** records `dismissSurvey`. Either one decides the outcome at once and calls `onFinish` right away, while the client stores the outcome and sends it in the background, so the form never waits for the network. After either, the buttons are disabled, later taps do nothing and swiping the sheet away records nothing more, so a survey is never both completed and dismissed.
- **Consent and lifecycle.** Outcomes go through the client, so they follow analytics consent and `close()` exactly like the headless calls: without consent they are ignored, and the form still calls `onFinish` so your app can close it. Outcomes are stored on the device and retried like the headless ones.

## Accessibility

- The survey name and each prompt are headers, and the "Required" mark is read with its prompt.
- Each scale value is a button read as "4 of 5", and the ends add their labels, such as "10 of 10, Very likely". The selected value, choice or checkbox has the **Selected** trait.
- Multiple choice rows add the hint "Select all that apply."
- The text field is labeled with its prompt, and errors are visible text under the question.
- Controls use system fonts and colors, so they follow Dynamic Type, dark mode and the app's accent color.

## Labels and localization

The form ships with English and Spanish texts. By default it uses `.automatic`: Spanish when the first preferred language is Spanish, English otherwise. Pass `.english` or `.spanish` to force one, or start from either and replace any text with your app's localized strings:

```swift
var labels = PulsoSurveyLabels.english
labels.submit = String(localized: "survey.submit")
labels.scaleValue = { value, max in String(localized: "\(value) out of \(max)") }
PulsoSurveyView(client: client, survey: survey, labels: labels)
```

| Property          | English                      | Spanish                       |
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

A ready-made survey UI is optional on every platform: with any SDK you can draw the survey with your own components and call the same outcomes, as shown in [Surveys](surveys.md#sdks). The runnable SwiftUI sample in [`examples/swiftui`](../examples/swiftui) shows both ways of opening the form.

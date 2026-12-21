# Interfaz de encuestas para SwiftUI

[English](survey-ui-swift.md) · Español · [Encuestas](surveys.es.md) · [Privacidad](privacy.es.md)

Las [encuestas](surveys.es.md) son headless: el SDK de Swift las entrega y registra sus resultados, y tu app las dibuja. Cuando no necesitas un diseño propio, el paquete de Swift incluye además un formulario SwiftUI opcional y listo para usar, `PulsoSurveyView`. Usa las mismas llamadas headless, así que puedes empezar con él y reemplazarlo más adelante sin cambiar nada en el servidor.

## Requisitos

- El paquete Swift `Pulso`, en iOS 15, macOS 12, tvOS 15 o watchOS 8 y posteriores.
- Una encuesta activa en el panel (consulta [Encuestas](surveys.es.md#panel)).
- Consentimiento de analítica. Sin él, el formulario se abre y se cierra igual, pero no se registra ni se envía nada.

El formulario vive en el módulo `Pulso` y solo se compila donde existe SwiftUI, así que las apps que solo usan la API headless no cambian.

## Abrir encuestas cuando se registra su disparador

Añade `pulsoSurveys(_:)` una vez, cerca de la raíz de tu app. Registra un listener `onSurvey` mientras la vista está en pantalla, abre cada encuesta en una hoja cuando `track` registra su disparador y quita el listener cuando la vista desaparece:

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

// Más tarde, en cualquier sitio: se abre la encuesta cuyo disparador es checkout_completed.
await client.track("checkout_completed")
```

Se abre una encuesta a la vez. Una encuesta que se dispara mientras otra está abierta no se muestra y sigue disponible en `surveys()`. Deslizar la hoja para cerrarla registra la encuesta como descartada.

## Mostrar una encuesta tú mismo

Las encuestas sin disparador nunca se abren solas. Obtenlas con `surveys()` y muéstralas con `pulsoSurvey(item:client:)`, que abre `PulsoSurveyView` en una hoja y vuelve a poner el elemento en `nil` cuando termina la encuesta:

```swift
struct FeedbackButton: View {
  let client: Pulso
  @State private var survey: PulsoSurvey?

  var body: some View {
    Button("Danos tu opinión") {
      Task { survey = await client.surveys().first { $0.trigger == nil } }
    }
    .pulsoSurvey(item: $survey, client: client) { outcome in
      print(outcome)  // .completed(answers) o .dismissed, cuando la hoja ya se cerró
    }
  }
}
```

Deslizar la hoja para cerrarla, o poner tú el elemento en `nil` antes de un resultado, registra la encuesta como descartada. Si en cambio colocas `PulsoSurveyView` en tu propio contenedor, quítala en `onFinish` y llama a `dismissSurvey` cuando la persona cierre el contenedor antes de que se ejecute `onFinish`; si no, la encuesta solo queda registrada como mostrada y se vuelve a ofrecer.

## Qué hace el formulario

| Tipo de pregunta | Control                                                             | Respuesta enviada        |
| ---------------- | ------------------------------------------------------------------- | ------------------------ |
| `rating`         | Botones del 1 al 5, con `lowLabel` y `highLabel` bajo los extremos  | `.number(4)`             |
| `nps`            | Botones del 0 al 10, con `lowLabel` y `highLabel` bajo los extremos | `.number(9)`             |
| `single`         | Una fila seleccionable por opción                                   | `.text("Pro")`           |
| `multiple`       | Una casilla por opción, enviadas en el orden de la pregunta         | `.choices(["Charts"])`   |
| `text`           | Un campo de texto, recortado y limitado a 2000 unidades UTF-16      | `.text("Faster charts")` |

- **Mostrada una vez.** `surveyShown` se registra una sola vez cuando aparece el formulario, aunque SwiftUI lo redibuje.
- **Preguntas obligatorias.** Las preguntas obligatorias muestran «Obligatoria». **Enviar** las comprueba primero: si alguna no tiene respuesta, no se envía nada, la pregunta muestra un error y el formulario se desplaza hasta ella. Un texto en blanco y una opción múltiple vacía cuentan como sin respuesta.
- **Un solo resultado.** **Enviar** registra `completeSurvey` con las preguntas respondidas y omite las opcionales sin responder. **Ahora no** registra `dismissSurvey`. Cualquiera de los dos decide el resultado al instante y llama a `onFinish` enseguida, mientras el cliente guarda el resultado y lo envía en segundo plano, así que el formulario nunca espera a la red. Después de cualquiera de los dos, los botones se desactivan, los toques posteriores no hacen nada y deslizar la hoja ya no registra nada más, así que una encuesta nunca queda completada y descartada a la vez.
- **Consentimiento y ciclo de vida.** Los resultados pasan por el cliente, así que siguen el consentimiento de analítica y `close()` igual que las llamadas headless: sin consentimiento se ignoran, y el formulario llama igualmente a `onFinish` para que tu app lo cierre. Los resultados se guardan en el dispositivo y se reintentan como los headless.

## Accesibilidad

- El nombre de la encuesta y cada pregunta son encabezados, y la marca «Obligatoria» se lee junto con su pregunta.
- Cada valor de la escala es un botón que se lee como «4 de 5», y los extremos añaden su etiqueta, como «10 de 10, Muy probable». El valor, la opción o la casilla elegidos tienen el rasgo **Seleccionado**.
- Las filas de opción múltiple añaden la pista «Elige todas las que apliquen.»
- El campo de texto lleva como etiqueta su pregunta, y los errores son texto visible bajo la pregunta.
- Los controles usan fuentes y colores del sistema, así que respetan Dynamic Type, el modo oscuro y el color de acento de la app.

## Textos y localización

El formulario incluye textos en inglés y español. Por defecto usa `.automatic`: español cuando el primer idioma preferido es español, inglés en otro caso. Pasa `.english` o `.spanish` para forzar uno, o parte de cualquiera y reemplaza el texto que quieras con las cadenas localizadas de tu app:

```swift
var labels = PulsoSurveyLabels.spanish
labels.submit = String(localized: "survey.submit")
labels.scaleValue = { value, max in String(localized: "\(value) de \(max)") }
PulsoSurveyView(client: client, survey: survey, labels: labels)
```

| Propiedad         | Inglés                       | Español                       |
| ----------------- | ---------------------------- | ----------------------------- |
| `submit`          | Submit                       | Enviar                        |
| `dismiss`         | Not now                      | Ahora no                      |
| `required`        | Required                     | Obligatoria                   |
| `requiredError`   | Please answer this question. | Responde esta pregunta.       |
| `textPlaceholder` | Your answer                  | Tu respuesta                  |
| `scaleValue`      | 4 of 5                       | 4 de 5                        |
| `multipleHint`    | Select all that apply.       | Elige todas las que apliquen. |

Los nombres de encuesta, preguntas, opciones y etiquetas de escala vienen del panel tal como los escribiste.

## Otras plataformas

Una interfaz de encuesta lista para usar es opcional en todas las plataformas: con cualquier SDK puedes dibujar la encuesta con tus propios componentes y registrar los mismos resultados, como se muestra en [Encuestas](surveys.es.md#sdk). El ejemplo ejecutable de SwiftUI en [`examples/swiftui`](../examples/swiftui) muestra las dos formas de abrir el formulario.

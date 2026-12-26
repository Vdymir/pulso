# Interfaz de encuestas para Jetpack Compose

[English](survey-ui-compose.md) · Español · [Encuestas](surveys.es.md) · [Ejemplo](../examples/android-compose)

`pulso-compose` es una biblioteca Android opcional con una interfaz de encuestas lista para usar en Jetpack Compose. Dibuja los cinco tipos de pregunta, comprueba las preguntas obligatorias y registra `shown`, `completed` y `dismissed` con el SDK de Kotlin de Pulso. El SDK principal (`pulso-kotlin`) sigue siendo una biblioteca JVM sin Android ni Compose, así que las apps que dibujan sus propias encuestas con la [API headless](surveys.es.md#sdk) no necesitan esta biblioteca.

## Requisitos

- Android `minSdk` 26 o posterior, Jetpack Compose y Material 3.
- Kotlin 2.2 o posterior. La biblioteca se compila para Kotlin 2.2, igual que `pulso-kotlin`.
- Un cliente `Pulso` configurado como indica la [guía del SDK](sdk.es.md). Las encuestas siguen el consentimiento de analítica: sin él no se abre nada ni se envía nada.

## Instalación

Igual que el SDK de Kotlin, la biblioteca es una integración de código fuente. Incluye ambos builds desde una copia del repositorio de Pulso en tu `settings.gradle.kts`:

```kotlin
includeBuild("../pulso/sdks/kotlin")
includeBuild("../pulso/sdks/kotlin-compose")
```

Después añade las dos dependencias al módulo de tu app:

```kotlin
dependencies {
    implementation("dev.pulso:pulso-kotlin:0.11.0")
    implementation("dev.pulso:pulso-compose:0.11.0")
}
```

La biblioteca usa el plugin de Android para Gradle 9.5 y Material 3 1.3. En un build compuesto todos los builds de Android deben usar la misma versión del plugin de Android para Gradle.

## Mostrar encuestas cuando se registra su evento

Añade `PulsoSurveyHost` una vez cerca de la raíz de una pantalla. Registra un listener [`onSurvey`](surveys.es.md#sdk), pasa cada encuesta al hilo principal y la muestra en un diálogo, de una en una. Deja de escuchar cuando sale de la composición.

```kotlin
setContent {
    MaterialTheme {
        Surface(Modifier.fillMaxSize()) {
            AppContent(Modifier.safeDrawingPadding())
            PulsoSurveyHost(client) // abre las encuestas cuyo evento registra la app
        }
    }
}

client.track("checkout_completed") // abre la encuesta cuyo evento es checkout_completed
```

## Mostrar una encuesta tú mismo

Las encuestas sin evento nunca se abren solas. Léelas con `surveys()` fuera del hilo principal, porque `get()` bloquea, y muestra una con `PulsoSurveyDialog`:

```kotlin
var survey by remember { mutableStateOf<PulsoSurvey?>(null) }
Button(onClick = {
    thread { client.surveys().get().firstOrNull { it.trigger == null }?.let { runOnUiThread { survey = it } } }
}) { Text("Dar opinión") }
survey?.let { PulsoSurveyDialog(it, client, onClose = { survey = null }) }
```

`onClose` se ejecuta cuando la encuesta se completó o se descartó. Quita ahí el diálogo de la composición.

## Componentes

| Componente                                                       | Para qué sirve                                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `PulsoSurveyHost(client, labels)`                                | Encuestas que abre su evento, mostradas de una en una                                                                                 |
| `PulsoSurveyDialog(survey, client, onClose, labels)`             | Una encuesta en un diálogo dentro del área segura. Atrás y **Ahora no** la descartan; tocar fuera no hace nada                        |
| `PulsoSurveyView(survey, client, onClose, modifier, labels)`     | Una encuesta integrada en tu propia hoja o pantalla. Mantenla dentro del área segura, por ejemplo con `Modifier.safeDrawingPadding()` |
| `PulsoSurveyForm(survey, onSubmit, onDismiss, modifier, labels)` | Solo las preguntas y los botones, sin el SDK. `onSubmit` recibe las respuestas, listas para `completeSurvey`                          |

El host, el diálogo y la vista registran los resultados con las llamadas reales del SDK:

- `surveyShown(id)` una vez cuando aparece la encuesta. No se vuelve a registrar al rotar ni al recomponer, porque el componente guarda que ya lo hizo.
- `completeSurvey(id, answers)` al pulsar **Enviar**, cuando todas las preguntas obligatorias tienen respuesta.
- `dismissSurvey(id)` al pulsar **Ahora no** o Atrás.

Una encuesta se completa o se descarta como mucho una vez, nunca las dos cosas. Después de cualquiera de ellas, el SDK no vuelve a ofrecerla en este dispositivo. Una encuesta que solo se mostró se ofrece de nuevo más tarde, por ejemplo si la app se cerró antes de que la persona respondiera.

## Preguntas y respuestas

| Tipo       | Control                                                  | Respuesta enviada                         |
| ---------- | -------------------------------------------------------- | ----------------------------------------- |
| `rating`   | Botones del 1 al 5, con `lowLabel` y `highLabel` debajo  | `Int` del 1 al 5                          |
| `nps`      | Botones del 0 al 10, con `lowLabel` y `highLabel` debajo | `Int` del 0 al 10                         |
| `single`   | Botones de opción                                        | El `String` elegido                       |
| `multiple` | Casillas                                                 | `List<String>` en el orden de la encuesta |
| `text`     | Un campo de texto de hasta 2000 caracteres               | El `String` sin espacios en los extremos  |

**Enviar** comprueba las preguntas obligatorias. Cada una que queda vacía muestra un error debajo, que anuncian los lectores de pantalla, y no se envía nada hasta que se responden. Las preguntas opcionales que la persona saltó no se incluyen en las respuestas, como espera el servidor. Las respuestas a medias sobreviven a la rotación.

## De borde a borde

Las apps que apuntan a Android 15 (API 35) o posterior, como el ejemplo con target SDK 36, siempre dibujan de borde a borde: el contenido queda detrás de la barra de estado, la barra de navegación y los recortes de pantalla. `PulsoSurveyDialog` y `PulsoSurveyHost` aplican `safeDrawingPadding()` dentro del diálogo, así que las preguntas y los botones siguen accesibles por encima de las barras del sistema y del teclado, y el formulario se desplaza cuando es más alto que la pantalla. Aplica tú mismo `Modifier.safeDrawingPadding()` alrededor de `PulsoSurveyView`, `PulsoSurveyForm` y el resto de tu contenido, como hace el [ejemplo](../examples/android-compose/src/main/java/dev/pulso/demo/MainActivity.kt).

## Accesibilidad

- Los enunciados son encabezados, así que los lectores de pantalla pueden saltar de una pregunta a otra.
- Las opciones de escala y de opción única son botones de opción en un grupo seleccionable, y las de opción múltiple son casillas. Toda la fila es el área táctil, de al menos 48 dp de alto.
- Los valores de escala se leen con su posición, como «9 de 10».
- Las preguntas obligatorias lo indican debajo del enunciado, y una sin responder se marca como error con un mensaje que se anuncia.
- El diálogo tiene un título de panel («Encuesta») que se anuncia al abrirse.

## Textos e idiomas

Los textos vienen de recursos de cadenas de Android en inglés y español, así que los elige el idioma del dispositivo:

| Recurso                         | Inglés                            | Español                                |
| ------------------------------- | --------------------------------- | -------------------------------------- |
| `pulso_survey_title`            | Survey                            | Encuesta                               |
| `pulso_survey_submit`           | Submit                            | Enviar                                 |
| `pulso_survey_dismiss`          | Not now                           | Ahora no                               |
| `pulso_survey_required`         | Required                          | Obligatoria                            |
| `pulso_survey_required_error`   | Answer this question to continue. | Responde esta pregunta para continuar. |
| `pulso_survey_text_placeholder` | Your answer                       | Tu respuesta                           |
| `pulso_survey_scale_value`      | %1$d of %2$d                      | %1$d de %2$d                           |

Añade una cadena con el mismo nombre a los recursos de tu app, como `values-fr/strings.xml`, para traducirla o cambiarla. Para elegir los textos en código, pasa `PulsoSurveyLabels`:

```kotlin
val labels = PulsoSurveyLabels.default().copy(submit = "Mandar", dismiss = "Luego") // dentro de un composable
PulsoSurveyHost(client, labels)
```

Los enunciados, las opciones y las etiquetas de escala vienen de la propia encuesta, así que escríbelos en el idioma de tus usuarios en el dashboard.

## Estilo

Los componentes usan los colores, formas y tipografía de `MaterialTheme`, así que envuélvelos en el tema de tu app. Para otro diseño, dibuja tu propia interfaz con `PulsoSurveyForm` o con la [API headless](surveys.es.md#sdk).

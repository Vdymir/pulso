# Encuestas

[English](surveys.md) · Español · [Privacidad](privacy.es.md) · [Protocolo](../protocol/README.md#surveys)

Las encuestas hacen a tus usuarios unas pocas preguntas breves dentro de tu app, como «¿Qué probabilidad hay de que nos recomiendes?» después de una compra. Son **headless**: Pulso guarda la encuesta, decide quién la recibe y registra las respuestas, y tu app la dibuja con sus propios componentes, así que siempre encaja con tu diseño. Las apps React en la web también pueden usar la [interfaz de encuestas lista para usar](survey-ui-react.es.md), que es opcional.

## Conceptos

Una encuesta tiene un nombre, de 1 a 10 preguntas, una segmentación y un estado.

| Tipo de pregunta | Respuesta                           | Opciones                                |
| ---------------- | ----------------------------------- | --------------------------------------- |
| `rating`         | Un número entero del 1 al 5         | `lowLabel` y `highLabel` para la escala |
| `nps`            | Un número entero del 0 al 10        | `lowLabel` y `highLabel` para la escala |
| `single`         | Una de las opciones                 | `choices`: de 2 a 10 textos sin repetir |
| `multiple`       | Una o varias de las opciones        | `choices`: de 2 a 10 textos sin repetir |
| `text`           | Texto libre, de 1 a 2000 caracteres |                                         |

Cada pregunta tiene un ID estable (`[a-z0-9_-]`, hasta 40 caracteres), un enunciado de hasta 300 caracteres y un interruptor `required` (obligatoria). Las respuestas se guardan por ID de pregunta.

La **segmentación** decide quién recibe una encuesta:

- **Evento que la abre**: la app muestra la encuesta justo después de registrar este evento, como `checkout_completed`. Sin evento, la app puede mostrarla en cualquier momento.
- **Plataformas**: solo estas plataformas, como `ios` y `android`. Vacío significa todas.
- **Versión mínima de la app**: solo esta versión o posteriores, como `2.1.0`. Los clientes que no envían su versión no la reciben.
- **Muestra**: el porcentaje de usuarios que la reciben, del 1 al 100 %. El grupo de cada usuario es estable para cada encuesta, así que las mismas personas siguen en la muestra cuando vuelven a abrir la app.

**Estado**: una encuesta empieza como **borrador**, que ninguna app recibe. **Empezar** la vuelve **activa**, y las apps la reciben. **Detener** termina el envío pero sigue aceptando las respuestas que aún esperan en dispositivos que estuvieron sin conexión. Puedes volver a empezar una encuesta detenida. Las preguntas solo pueden cambiar mientras la encuesta es un borrador, porque las apps pueden tenerla ya. El nombre y la segmentación pueden cambiar en cualquier momento.

Cada persona ve una encuesta como mucho una vez. El SDK recuerda en el dispositivo qué encuestas se completaron o descartaron, y el servidor deja fuera las encuestas que el mismo ID de usuario o ID anónimo ya completó o descartó. Una encuesta que solo se mostró se vuelve a ofrecer, por ejemplo si la app se cerró antes de que la persona respondiera.

## Panel

Abre **Encuestas** en una app, dentro de **Personas**.

1. Pulsa **Nueva encuesta**, ponle un nombre y añade preguntas. Elige el tipo, el ID y el texto de cada pregunta, escribe las opciones una por línea y marca las que hay que responder. **Subir** y **Bajar** cambian el orden.
2. En **Quién la ve**, indica el evento que la abre, las plataformas, la versión mínima y la muestra.
3. Guarda. La encuesta es un borrador hasta que pulsas **Empezar**.
4. La página de la encuesta muestra cuántas veces se mostró, se completó y se descartó, y la tasa de finalización (completadas ÷ mostradas). Cada pregunta muestra sus resultados:
   - **Valoración**: cuántas personas eligieron cada valor y la media.
   - **NPS**: la puntuación (% de promotores menos % de detractores, de −100 a 100), promotores (9–10), pasivos (7–8), detractores (0–6) y la distribución.
   - **Opción única y múltiple**: cuántas personas eligieron cada opción. Con opción múltiple, una persona puede elegir varias.
   - **Texto**: las respuestas más recientes con su fecha, plataforma y versión. **Cargar más** muestra las anteriores.
5. **Detener** cuando tengas suficientes respuestas. **Borrar** elimina la encuesta y todas sus respuestas.

Los lectores pueden ver las encuestas y sus resultados. Los editores y administradores también pueden crearlas, cambiarlas, empezarlas, detenerlas y borrarlas.

## API

Todas las rutas de administración pertenecen a una app y siguen las reglas de acceso del panel: leer requiere el permiso `read`, y los cambios requieren `write` (editores, administradores y tokens de API con el permiso `write`). Una app fuera del alcance de quien llama responde 404.

| Método y ruta                                                | Permiso | Devuelve                                                                                              |
| ------------------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /api/apps/:appId/surveys`                               | read    | `{ "surveys": [...] }`, de la más reciente a la más antigua, cada una con `counts` de sus resultados  |
| `GET /api/apps/:appId/surveys/:surveyId`                     | read    | Una encuesta                                                                                          |
| `GET /api/apps/:appId/surveys/:surveyId/results`             | read    | Recuentos, tasa de finalización y resultados por pregunta                                             |
| `GET /api/apps/:appId/surveys/:surveyId/answers/:questionId` | read    | Una página de respuestas de una pregunta de texto, la más reciente primero. Admite `limit` y `cursor` |
| `POST /api/apps/:appId/surveys`                              | write   | El borrador nuevo (201). 409 si la app ya tiene 100 encuestas                                         |
| `PUT /api/apps/:appId/surveys/:surveyId`                     | write   | La encuesta actualizada. 409 si cambian las preguntas cuando ya no es un borrador                     |
| `POST /api/apps/:appId/surveys/:surveyId/start`              | write   | La encuesta activa. 409 si ya estaba activa                                                           |
| `POST /api/apps/:appId/surveys/:surveyId/stop`               | write   | La encuesta detenida. 409 si no estaba activa                                                         |
| `DELETE /api/apps/:appId/surveys/:surveyId`                  | write   | 204. Borra la encuesta y sus respuestas                                                               |

`POST` y `PUT` reciben la definición completa. Los campos de segmentación que omitas toman su valor por defecto (`null` y una muestra de 100), igual que `required` (`false`):

```sh
curl -X POST "https://pulso.example.invalid/api/apps/$APP_ID/surveys" \
  -H "Authorization: Bearer $PULSO_TOKEN" -H "content-type: application/json" \
  -d '{
    "name": "Opinión del pago",
    "questions": [
      { "id": "nps", "type": "nps", "prompt": "¿Qué probabilidad hay de que nos recomiendes?", "required": true },
      { "id": "uses", "type": "multiple", "prompt": "¿Qué usas?", "choices": ["Gráficas", "Alertas", "Flags"] },
      { "id": "why", "type": "text", "prompt": "¿Algo más?" }
    ],
    "targeting": { "event": "checkout_completed", "platforms": ["ios", "android"], "minAppVersion": "2.1.0", "sample": 50 }
  }'
```

Una definición no válida responde 400 con `error: "Invalid survey"` y un `detail` que indica el primer campo erróneo, como `questions.1.choices: choices must be unique`. Un campo que no corresponde al tipo de pregunta, como `choices` en una valoración, es un error.

Los resultados (`…/results`) incluyen `shown`, `dismissed`, `completed`, `completionRate` y una entrada por pregunta con `answered`. Las valoraciones añaden `distribution` (de 1 a 5) y `average` (dos decimales); el NPS añade `distribution` (de 0 a 10), `promoters`, `passives`, `detractors` y `score`; las preguntas de opciones añaden `choices` con un `count` cada una; y las de texto añaden `answers`, la primera página de respuestas. Pasa su `nextCursor` como `cursor` a `…/answers/:questionId` para pedir la siguiente; es `null` en la última. [La versión en inglés](surveys.md#api) muestra una respuesta completa.

Las apps usan dos endpoints públicos con la clave pública de la app: `POST /v1/surveys` para recibir las encuestas que pueden mostrar y `POST /v1/surveys/responses` para registrar cada resultado `shown` (mostrada), `dismissed` (descartada) o `completed` (completada). El [protocolo v1](../protocol/README.md#surveys) describe ambos, con sus códigos de estado, las reglas de reintento y el muestreo.

## SDK

Todos los SDK tienen las mismas llamadas, y tu app dibuja la encuesta con sus propios componentes:

En Android con Jetpack Compose también puedes usar la interfaz opcional lista para usar de [`pulso-compose`](survey-ui-compose.es.md).

| Paso                                       | JavaScript y React                                               | Swift                                                                              | Kotlin (Android)                                                    | Kotlin Multiplatform                                               | Flutter                                                           |
| ------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Encuestas que esta persona puede ver ahora | `await pulso.surveys()`                                          | `await client.surveys()`                                                           | `client.surveys().get()`                                            | `pulso.surveys()`                                                  | `await client.surveys()`                                          |
| Abrir una encuesta al registrar su evento  | `pulso.onSurvey(fn)` devuelve una función para dejar de escuchar | `await client.onSurvey { … }` devuelve un token para `removeSurveyListener(token)` | `client.onSurvey { … }` devuelve una función para dejar de escuchar | `pulso.onSurvey { … }` devuelve una función para dejar de escuchar | `client.onSurvey(fn)` devuelve una función para dejar de escuchar |
| La encuesta está en pantalla               | `surveyShown(id)`                                                | `surveyShown(id)`                                                                  | `surveyShown(id)`                                                   | `surveyShown(id)`                                                  | `surveyShown(id)`                                                 |
| La persona la cerró                        | `dismissSurvey(id)`                                              | `dismissSurvey(id)`                                                                | `dismissSurvey(id)`                                                 | `dismissSurvey(id)`                                                | `dismissSurvey(id)`                                               |
| La persona la envió                        | `completeSurvey(id, answers)`                                    | `completeSurvey(id, answers:)`                                                     | `completeSurvey(id, answers)`                                       | `completeSurvey(id, answers)`                                      | `completeSurvey(id, answers)`                                     |
| Resultados aún sin enviar                  | `pendingSurveyResponses()`                                       | `pendingSurveyResponses`                                                           | `pendingSurveyResponses().get()`                                    | `pendingSurveyResponses`                                           | `pendingSurveyResponses`                                          |

Una encuesta tiene `id`, `name`, `trigger` (el evento que la abre, o null) y `questions`. Cada pregunta tiene `id`, `type` (`rating`, `nps`, `single`, `multiple` o `text`), `prompt`, `required`, `choices` en `single` y `multiple`, y `lowLabel` y `highLabel` opcionales para la escala. Las respuestas van por ID de pregunta:

| Tipo de pregunta | JavaScript y Flutter | Swift (`PulsoSurveyAnswer`) | Kotlin y KMP   |
| ---------------- | -------------------- | --------------------------- | -------------- |
| `rating`, `nps`  | número entero        | `.number(9)`                | `Int`          |
| `single`, `text` | texto                | `.text("Fast")`             | `String`       |
| `multiple`       | lista de opciones    | `.choices(["Charts"])`      | `List<String>` |

Deja fuera las preguntas opcionales que la persona no respondió. El servidor comprueba las respuestas y rechaza el resultado si no encajan con las preguntas.

```ts
// JavaScript (web, React Native, Node)
const stop = pulso.onSurvey((survey) => openSurveySheet(survey)); // tras track("checkout_completed")
pulso.surveyShown(survey.id);
await pulso.completeSurvey(survey.id, { nps: 9, uses: ["Charts"], why: "Faster charts" }); // "sent" | "queued" | "dropped" | "ignored"
pulso.dismissSurvey(survey.id);
const surveys = await pulso.surveys(); // también las encuestas sin evento
```

```tsx
// React: un solo useSurvey() en el componente que dibuja las encuestas
import { useSurvey } from "@vdymirlabs/pulso/react";

function SurveySheet() {
  const { survey, shown, dismiss, complete } = useSurvey();
  useEffect(() => {
    if (survey) shown();
  }, [survey, shown]);
  if (!survey) return null;
  return <MySurveyForm survey={survey} onClose={dismiss} onSubmit={(answers) => complete(answers)} />;
}
```

```swift
// Swift: los listeners corren en el actor del cliente; pasa al actor principal para tocar la interfaz
let token = await client.onSurvey { survey in Task { @MainActor in model.survey = survey } }
await client.surveyShown(survey.id)
await client.completeSurvey(survey.id, answers: ["nps": .number(9), "uses": .choices(["Charts"]), "why": .text("Faster charts")])
await client.dismissSurvey(survey.id)
let surveys = await client.surveys()
await client.removeSurveyListener(token)
```

```kotlin
// Android: el listener corre en el hilo del SDK y get() bloquea, así que llámalo fuera del hilo principal
val stop = client.onSurvey { survey -> mainHandler.post { showSurvey(survey) } }
client.surveyShown(survey.id)
client.completeSurvey(survey.id, mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Faster charts"))
client.dismissSurvey(survey.id)
val surveys = client.surveys().get()
```

```kotlin
// Kotlin Multiplatform: llamadas bloqueantes, como flush(); ejecútalas en un worker en segundo plano
val stop = pulso.onSurvey { survey -> showSurvey(survey) }
pulso.surveyShown(survey.id)
pulso.completeSurvey(survey.id, mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Faster charts"))
pulso.dismissSurvey(survey.id)
val surveys = pulso.surveys()
```

En Flutter puedes usar el [formulario opcional de encuestas](survey-ui-flutter.es.md) o crear el tuyo con estas llamadas.

```dart
// Flutter
final stop = client.onSurvey((survey) => showSurvey(survey));
await client.surveyShown(survey.id);
await client.completeSurvey(survey.id, {'nps': 9, 'uses': ['Charts'], 'why': 'Faster charts'});
await client.dismissSurvey(survey.id);
final surveys = await client.surveys();
```

En SwiftUI también puedes usar el formulario opcional listo para usar en lugar de dibujar el tuyo: consulta [Interfaz de encuestas para SwiftUI](survey-ui-swift.es.md).

Cómo se comportan los SDK:

- **Consentimiento.** Las encuestas siguen el consentimiento de analítica. Sin él, o con un cliente desactivado o cerrado, `surveys()` está vacío, los listeners no se llaman, los resultados se ignoran y no se envía nada.
- **Descarga.** La lista se guarda en memoria y se vuelve a pedir cuando es más antigua que el intervalo de refresco de los flags (cinco minutos por defecto), con una sola petición a la vez. Un error de red conserva la lista anterior. `identify` y `reset` la descartan, así que la siguiente lectura pide la de la nueva persona.
- **Eventos que las abren.** Cuando `track` registra un evento, también los que un SDK registra solo como `app_open`, la primera encuesta que coincide y no se completó ni se descartó se abre con `onSurvey`, como mucho una vez por encuesta mientras la app sigue abierta. `track` nunca la espera: si falta la lista o es antigua, el SDK la pide primero y después llama a los listeners. Las descargas por eventos empiezan cuando hay al menos un listener. Las encuestas sin evento nunca se abren solas: muéstralas desde `surveys()` cuando convenga a tu app. Kotlin Multiplatform no tiene planificador propio: con la lista al día, el listener se llama al final de `track()`; si no, en la siguiente llamada a `flush()` o `surveys()`.
- **Resultados.** Cada resultado se guarda primero en el dispositivo, como el feedback, así que sobrevive a los reinicios y se envía en orden. Los errores de red, 408, 429 y 5xx se reintentan con el mismo ID; cualquier otro 4xx descarta el resultado. JavaScript devuelve `"sent"`, `"queued"`, `"dropped"` o `"ignored"`; Kotlin y KMP devuelven `true` cuando todo lo pendiente se envió, como el feedback; Swift y Flutter esperan a un intento de envío.
- **Una vez por persona.** `completeSurvey` y `dismissSurvey` recuerdan la encuesta en el dispositivo al momento, así que no se vuelve a ofrecer, ni siquiera sin conexión. `surveyShown` no. `reset()` las olvida para la siguiente persona y conserva los resultados que aún esperan envío.
- **Servidores más nuevos.** Una pregunta de un tipo que el SDK no conoce se deja fuera, y la encuesta entera si esa pregunta es obligatoria o no queda ninguna.

## Privacidad

- Las encuestas siguen el **consentimiento de analítica**. Sin él, una app no pide encuestas, no las muestra ni envía respuestas.
- Las respuestas se guardan con el ID de usuario o ID anónimo, la sesión, la plataforma y la versión que envió la app. Las respuestas de texto se guardan tal como se escribieron, igual que los mensajes de feedback, así que pide a las personas que no incluyan datos personales.
- Las respuestas forman parte de la [exportación y el borrado](privacy.es.md#solicitudes-de-acceso-portabilidad-y-supresión) de cada usuario, y el plazo de conservación de analítica de la app (`analyticsDays`) las borra igual que los eventos.
- Las respuestas nunca se adjuntan a los informes de errores.
- Los resultados muestran las respuestas de texto con su fecha, plataforma y versión, nunca el ID de usuario.
- Crear, cambiar, empezar, detener y borrar encuestas queda en el [registro de actividad](../SECURITY.es.md#registro-de-actividad-y-centro-de-seguridad) como `survey.create`, `survey.update`, `survey.start`, `survey.stop` y `survey.delete`, con el nombre, el estado y el número de preguntas, pero nunca las preguntas ni las respuestas.

## Límites

- Hasta 100 encuestas por app, 10 preguntas por encuesta y 10 opciones por pregunta.
- El envío ocurre cada vez que se abre la app con tres consultas indexadas (las encuestas activas de la app, el usuario vinculado a la identidad y las encuestas que esa identidad ya respondió o descartó), así que su coste no crece con el número de respuestas. Los resultados leen una vez las respuestas completadas de la encuesta.

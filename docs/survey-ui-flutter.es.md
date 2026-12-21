# Interfaz de encuestas para Flutter

[English](survey-ui-flutter.md) · Español · [Encuestas](surveys.es.md) · [Privacidad](privacy.es.md)

Las [encuestas](surveys.es.md) son headless: el SDK de Flutter las entrega y registra sus resultados, y tu app las dibuja. Si no necesitas un diseño propio, el paquete `pulso_sdk` también incluye un formulario opcional listo para usar, `PulsoSurveyForm`. Usa las mismas llamadas headless, así que puedes empezar con él y reemplazarlo más adelante sin cambiar nada en el servidor.

## Requisitos

- El paquete `pulso_sdk` y una `MaterialApp`, porque el formulario usa widgets de Material y el tema de tu app.
- Una encuesta activa en el panel (consulta [Encuestas](surveys.es.md#panel)).
- Consentimiento de analítica. Sin él el formulario se abre y se cierra igual, pero no se registra ni se envía nada.

El formulario vive en su propia librería, `package:pulso_sdk/survey_ui.dart`, así que las apps que solo importan `package:pulso_sdk/pulso_sdk.dart` no cambian.

## Abrir encuestas cuando se registra su evento

Envuelve en `PulsoSurveys` un widget que esté debajo del navegador de tu app, como la pantalla de inicio. Registra un listener `onSurvey` mientras está montado, abre cada encuesta en una hoja inferior cuando `track` registra su evento y quita el listener cuando desaparece:

```dart
import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:pulso_sdk/survey_ui.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final client = await Pulso.create(publicKey: 'pk_demo', endpoint: 'https://example.invalid');
  runApp(MaterialApp(home: PulsoSurveys(client: client, child: const HomeScreen())));
}

// Más tarde, en cualquier parte: se abre la encuesta cuyo evento es checkout_completed.
client.track('checkout_completed');
```

Para cubrir todas las rutas, envuelve el navegador en `MaterialApp.builder` y pasa la clave del navegador de la app, porque el builder queda por encima del navegador:

```dart
final navigatorKey = GlobalKey<NavigatorState>();
MaterialApp(
  navigatorKey: navigatorKey,
  builder: (context, child) => PulsoSurveys(client: client, navigatorKey: navigatorKey, child: child!),
  home: const HomeScreen(),
);
```

Se abre una encuesta a la vez. Una encuesta que se dispara mientras otra está abierta no se muestra y sigue disponible en `surveys()`. Cerrar la hoja sin enviar, deslizándola hacia abajo, tocando fuera o volviendo atrás, registra la encuesta como descartada. `onFinish: (survey, outcome) { … }` te dice cómo terminó cada una.

## Mostrar una encuesta tú mismo

Las encuestas sin evento nunca se abren solas. Obtenlas con `surveys()` y abre una con `showPulsoSurvey`, que devuelve `PulsoSurveyCompleted(answers)` o `PulsoSurveyDismissed()`:

```dart
ElevatedButton(
  onPressed: () async {
    final survey = (await client.surveys()).where((s) => s.trigger == null).firstOrNull;
    if (survey == null || !context.mounted) return;
    final outcome = await showPulsoSurvey(context, client: client, survey: survey);
    if (outcome is PulsoSurveyCompleted) showThanks();
  },
  child: const Text('Dar mi opinión'),
)
```

Para poner el formulario en otro lugar, como una página o un diálogo, usa el widget y ciérralo en `onFinish`:

```dart
PulsoSurveyForm(
  client: client,
  survey: survey,
  onFinish: (outcome) => Navigator.of(context).pop(),
)
```

## Qué hace el formulario

| Tipo de pregunta | Control                                                                          | Respuesta enviada |
| ---------------- | -------------------------------------------------------------------------------- | ----------------- |
| `rating`         | Botones del 1 al 5, con `lowLabel` y `highLabel` bajo los extremos               | `4`               |
| `nps`            | Botones del 0 al 10, con `lowLabel` y `highLabel` bajo los extremos              | `9`               |
| `single`         | Una fila seleccionable por opción                                                | `'Pro'`           |
| `multiple`       | Una fila con casilla por opción, enviadas en el orden de la pregunta             | `['Charts']`      |
| `text`           | Un campo de texto, sin espacios al inicio ni al final y de hasta 2000 caracteres | `'Más rápido'`    |

- **Se registra una vez.** `surveyShown` se registra una sola vez, cuando el formulario se construye por primera vez, aunque Flutter lo reconstruya muchas veces.
- **Preguntas obligatorias.** Las preguntas obligatorias muestran «Obligatoria». **Enviar** las comprueba primero: si alguna no tiene respuesta, no se envía nada, cada pregunta obligatoria sin responder muestra un error y el formulario se desplaza a la primera. Un texto en blanco y una opción múltiple vacía cuentan como sin respuesta.
- **Un solo resultado.** **Enviar** registra `completeSurvey` con las preguntas respondidas y omite las opcionales que se saltaron. **Ahora no** registra `dismissSurvey`. Después de cualquiera de los dos, los controles se desactivan y los toques siguientes no hacen nada, así que una encuesta nunca queda completada y descartada a la vez.
- **Consentimiento y ciclo de vida.** Los resultados pasan por el cliente, así que siguen el consentimiento de analítica y `close()` igual que las llamadas headless: sin consentimiento se ignoran, y el formulario llama igualmente a `onFinish` para que tu app pueda cerrarlo. El formulario no espera a la red: los resultados se guardan en el dispositivo y se reintentan como los headless.

## Accesibilidad

- El nombre de la encuesta y cada pregunta son encabezados, y la marca «Obligatoria» se lee junto con la pregunta.
- Cada valor de la escala es un botón que se lee como «4 de 5», y los extremos añaden su etiqueta, como «10 de 10, Muy probable». El valor elegido se marca como seleccionado.
- Las filas de opción única se leen como un grupo en el que solo una puede estar marcada. Las de opción múltiple son casillas con la pista «Elige todas las que apliquen.».
- El campo de texto lleva la pregunta como etiqueta, y los errores son texto visible bajo la pregunta que los lectores de pantalla anuncian.
- Los controles usan el `Theme` y la escala de texto de tu app, así que siguen el modo oscuro, el tamaño de letra y tus colores.

## Textos e idioma

El formulario incluye textos en inglés y español. Por defecto usa `PulsoSurveyLabels.of(context)`: español cuando el idioma de la app es español e inglés en otro caso. El idioma de la app es el que `MaterialApp` resolvió a partir de sus `supportedLocales`, así que añade ahí `Locale('es')` (con `flutter_localizations`) para obtener español. Pasa `PulsoSurveyLabels.english` o `PulsoSurveyLabels.spanish` para forzar uno, o reemplaza cualquier texto con los textos traducidos de tu app:

```dart
final labels = PulsoSurveyLabels.spanish.copyWith(
  submit: AppLocalizations.of(context).surveySubmit,
  scaleValue: (value, max) => '$value sobre $max',
);
PulsoSurveys(client: client, labels: labels, child: const HomeScreen());
```

| Campo             | Inglés                       | Español                       |
| ----------------- | ---------------------------- | ----------------------------- |
| `submit`          | Submit                       | Enviar                        |
| `dismiss`         | Not now                      | Ahora no                      |
| `required`        | Required                     | Obligatoria                   |
| `requiredError`   | Please answer this question. | Responde esta pregunta.       |
| `textPlaceholder` | Your answer                  | Tu respuesta                  |
| `scaleValue`      | 4 of 5                       | 4 de 5                        |
| `multipleHint`    | Select all that apply.       | Elige todas las que apliquen. |

El nombre de la encuesta, las preguntas, las opciones y las etiquetas de la escala llegan del panel tal como las escribiste.

## Otras plataformas

Todos los SDK tienen las mismas llamadas headless, que se muestran en [Encuestas](surveys.es.md#sdk). Cuando una plataforma también tiene una interfaz de encuestas lista para usar, como este formulario, es opcional y usa esas mismas llamadas. Para mantener tu propio diseño en Flutter, dibuja la encuesta con tus propios widgets y registra los mismos resultados. El ejemplo ejecutable de Flutter en [`examples/flutter`](../examples/flutter) muestra las dos formas de abrir el formulario.

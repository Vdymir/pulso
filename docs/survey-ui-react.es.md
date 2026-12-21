# Interfaz de encuestas para React en la web

[English](survey-ui-react.md) · Español · [Encuestas](surveys.es.md) · [Ejemplo](../examples/react-web)

Las [encuestas](surveys.es.md) son headless: tu app las dibuja. Para apps React en la web, `@vdymirlabs/pulso-react` también incluye una tarjeta de encuesta opcional y lista para usar. Dibuja los cinco tipos de pregunta, comprueba las preguntas obligatorias, se puede usar con teclado y lector de pantalla, habla inglés y español, y registra cada resultado con las mismas llamadas del cliente que la API headless.

Es opcional: vive en el subpath `@vdymirlabs/pulso-react/surveys`, así que las apps que no lo importan nunca lo cargan. Las apps React Native y las que tienen su propio diseño de encuestas siguen usando [`useSurvey()`](surveys.es.md#sdk), porque esta tarjeta dibuja elementos del DOM.

## Requisitos

- React 18 o posterior con `react-dom`, en un navegador.
- `@vdymirlabs/pulso` y `@vdymirlabs/pulso-react` en la misma versión, con el cliente dentro de `PulsoProvider` (consulta el [README del paquete](../packages/react/README.md)).
- Una encuesta activa en el panel. Una encuesta con **evento disparador** se abre sola; una sin evento se muestra cuando tu app lo decide.
- Consentimiento de analítica. Sin él la tarjeta no muestra nada y no se envía nada.

## Mostrar encuestas cuando se registra su evento

Renderiza `PulsoSurvey` una sola vez, dentro de `PulsoProvider`. Después de `track("checkout_completed")`, una encuesta cuyo evento es `checkout_completed` se abre como una tarjeta en la esquina inferior de la ventana. Las encuestas disparadas a la vez se abren una tras otra.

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

## Mostrar una encuesta sin evento

Pasa una encuesta de `pulso.surveys()`. `null` no muestra nada. Una vez descartada o enviada, queda cerrada.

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

## Qué registra

| La persona…            | Llamada del cliente                     | Efecto                                                                 |
| ---------------------- | --------------------------------------- | ---------------------------------------------------------------------- |
| ve la tarjeta          | `surveyShown(id)`, una vez por encuesta | La encuesta puede ofrecerse otra vez si la app se cierra sin respuesta |
| la cierra (× o Escape) | `dismissSurvey(id)`                     | No se le vuelve a ofrecer                                              |
| la envía               | `completeSurvey(id, answers)`           | No se le vuelve a ofrecer; se muestra un agradecimiento `thanksMs`     |

Los resultados pasan por el SDK, así que se guardan en el dispositivo, se reintentan y se envían en orden como cualquier otro resultado de encuesta. `onComplete` recibe el estado que devolvió `completeSurvey`: `"sent"`, `"queued"`, `"dropped"` o `"ignored"`.

**Consentimiento.** La tarjeta sigue el consentimiento de analítica. Sin él no muestra nada, y si se retira mientras una encuesta está abierta, la tarjeta se cierra y no registra nada más; el SDK también descarta los resultados que no había enviado. `onClose` se llama igualmente para que la app actualice su estado.

## Preguntas y validación

| Tipo       | Se dibuja como                                          | Respuesta enviada                               |
| ---------- | ------------------------------------------------------- | ----------------------------------------------- |
| `rating`   | Cinco botones, del 1 al 5, con `lowLabel` y `highLabel` | Un número entero                                |
| `nps`      | Once botones, del 0 al 10, con `lowLabel` y `highLabel` | Un número entero                                |
| `single`   | Botones de opción                                       | El texto elegido                                |
| `multiple` | Casillas                                                | Los textos elegidos, en el orden de la encuesta |
| `text`     | Un área de texto, hasta 2000 caracteres                 | El texto, sin espacios al principio ni al final |

Las preguntas obligatorias están marcadas. Si se envía con una sin responder, aparece un error debajo y el foco pasa a ella. Las preguntas opcionales en blanco se omiten de las respuestas, como espera el servidor.

## Accesibilidad

- La tarjeta es un `dialog` no modal con el nombre de su título. Al abrirse, el foco pasa al título para que el lector de pantalla la anuncie, y vuelve a donde estaba al cerrarse. Desactívalo con `autoFocus={false}`.
- Cada pregunta es un `fieldset` con el enunciado como `legend`, o un área de texto con etiqueta. Los puntos de la escala tienen nombres como «4 de 5», y las etiquetas de los extremos describen el grupo.
- Los errores se enlazan a su pregunta con `aria-describedby` y marcan sus campos con `aria-invalid`.
- Escape descarta la encuesta. El agradecimiento es una región `status`.
- Todo usa campos nativos, así que las flechas se mueven dentro de los grupos de opciones y el foco es visible.

## Textos e idiomas

`locale` es `"en"` (por defecto) o `"es"`; cualquier variante `es-*`, como `es-MX`, usa español. Cambia cualquier texto con `labels`, por ejemplo para añadir otro idioma:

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

Las preguntas, opciones y etiquetas de los extremos vienen de la encuesta tal como se escribieron en el panel. Los textos por defecto solo completan lo que la encuesta no trae, como los extremos de una escala sin `lowLabel` ni `highLabel`.

## Opciones

| Prop         | Por defecto           | Significado                                                            |
| ------------ | --------------------- | ---------------------------------------------------------------------- |
| `survey`     | (las disparadas)      | Una encuesta para mostrar en lugar de las disparadas, o `null`         |
| `locale`     | `"en"`                | `"en"`, `"es"` o cualquier variante `es-*`                             |
| `labels`     |                       | Textos que reemplazar                                                  |
| `title`      | Nombre de la encuesta | Título de la tarjeta                                                   |
| `floating`   | `true`                | Fija en la esquina inferior; `false` la coloca donde se renderiza      |
| `unstyled`   | `false`               | Omite la hoja de estilos incluida                                      |
| `className`  |                       | Clase extra en la tarjeta                                              |
| `autoFocus`  | `true`                | Pasa el foco a la encuesta al abrirse                                  |
| `thanksMs`   | `2500`                | Cuánto dura el agradecimiento; `0` cierra justo después de enviar      |
| `onComplete` |                       | `(survey, status)` después de `completeSurvey`                         |
| `onDismiss`  |                       | `(survey)` cuando la persona la cerró                                  |
| `onClose`    |                       | `(survey)` cuando la tarjeta sale de la pantalla, por cualquier motivo |

## Estilos

La tarjeta trae una pequeña hoja de estilos con colores claros y oscuros. Cambia el tema con variables CSS en cualquier ancestro:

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

Con `unstyled`, da estilo tú mismo a las clases `pulso-survey`, `pulso-survey__question`, `pulso-survey__point`, `pulso-survey__choice`, `pulso-survey__text`, `pulso-survey__error` y `pulso-survey__submit`.

## Tu propio flujo

`SurveyForm` es la misma tarjeta sin ninguna llamada a Pulso, para apps que deciden cuándo mostrar y registrar una encuesta, por ejemplo con `useSurvey()`:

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

`collectSurveyAnswers(survey, draft)` aplica las mismas reglas a respuestas recogidas con tus propios componentes: devuelve `{ ok: true, answers }` o `{ ok: false, missing }` con los ID de las preguntas obligatorias sin responder.

## Otras plataformas

Todos los SDK, incluido React Native, tienen las mismas llamadas headless: dibuja las encuestas con tus propios componentes y registra los resultados con `surveyShown`, `dismissSurvey` y `completeSurvey`, como se muestra en [Encuestas](surveys.es.md#sdk). Cuando una plataforma también tiene una interfaz de encuestas lista para usar, como esta tarjeta, es opcional y usa esas mismas llamadas.

## Ejemplo

[`examples/react-web`](../examples/react-web) es una página ejecutable con un interruptor de consentimiento, otro de idioma, un botón que dispara la encuesta y una encuesta sin evento. Desde la raíz del repositorio:

```sh
bun install
bun run --filter @vdymirlabs/pulso build
bun run --filter @vdymirlabs/pulso-example-react-web dev
```

Cambia `pk_demo` y `https://example.invalid` en `examples/react-web/src/pulso.ts` por la clave pública de una app de prueba y tu servidor.

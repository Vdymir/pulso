# Experimentos

[English](experiments.md) · Español · [Integraciones](integraciones.md)

Un experimento en Pulso es un feature flag cuyos valores son variantes, un evento de **exposición** cada vez que un usuario ve de verdad una variante y un evento objetivo que cuenta como conversión. Abre **Experimentos** en una app para guardar un experimento, seguir cómo se reparten los usuarios expuestos entre las variantes y leer un veredicto que espera a que los datos sean suficientes.

Pulso guarda solo la definición del experimento. Los resultados se calculan a partir de los eventos cada vez que abres el experimento, así que siguen los datos nuevos, los ajustes de retención y el borrado de usuarios.

## Exposiciones

Una exposición es un evento `track` llamado `experiment_exposure` con dos propiedades:

```json
{ "kind": "track", "name": "experiment_exposure", "props": { "experiment": "paywall_v2", "variant": "v2" } }
```

`experiment` es la clave del flag y `variant` el valor que recibió el usuario, como texto. Todos los SDK lo registran por ti cuando pides la variante del experimento. Un usuario entra en un experimento con su **primera exposición** dentro de la ejecución y se queda en esa variante durante todo el análisis, aunque después vea otra (cuenta como cruce, `crossovers`). Se ignoran las exposiciones sin usuario (sin ID de usuario ni ID anónimo).

Si envías las exposiciones tú mismo por HTTP, un `variant` numérico o booleano se lee como texto, igual que lo envía el SDK de JavaScript: `2` y `"2"` son la misma variante. Una exposición cuyo `variant` falta, es `null`, un objeto o un array no tiene variante y se ignora: no mete al usuario en el experimento ni cuenta como cruce, así que el usuario entra con su primera exposición que sí tenga variante.

Pide la variante donde el usuario ve de verdad la diferencia, no al abrir la app: quien nunca llega al paywall no debe estar en un experimento del paywall.

## Configura el flag

1. En **Flags**, crea un flag de **texto**, por ejemplo `paywall_v2`, con el valor de control como valor por defecto (`control`) y un reparto gradual para la alternativa (`v2` al 50 %). Usa una clave nueva para cada experimento, o un inicio de ejecución si reutilizas una.
2. Evita las reglas en un flag de experimento. Las reglas deciden el valor antes que el reparto, así que cambian el reparto que espera el experimento.
3. No pongas el flag del experimento en los valores locales por defecto ni lo simules en el inspector: solo cuentan como exposiciones los valores asignados por el servidor.

## Registra exposiciones en cada plataforma

Cada llamada devuelve la variante, o nada mientras no se han cargado los flags, y registra `experiment_exposure` la primera vez que devuelve una variante. Los SDK nativos solo tratan como experimentos los flags de **texto**.

React y React Native (`@vdymirlabs/pulso-experiments`, también exportado como `@vdymirlabs/pulso/experiments`):

```tsx
import { useExperiment } from "@vdymirlabs/pulso-experiments";

function Paywall() {
  const variant = useExperiment("paywall_v2"); // undefined until flags load; records the exposure once per session
  if (variant === undefined) return null;
  return variant === "v2" ? <NewPaywall /> : <ClassicPaywall />;
}
```

Swift:

```swift
try await client.refreshFlags()
let variant = await client.experiment("paywall_v2") // String?
```

Android (Kotlin):

```kotlin
client.refreshFlags().get()
val variant = client.experiment("paywall_v2").get() // String?, call off the main thread
```

Flutter:

```dart
await client.refreshFlags();
final variant = client.experiment('paywall_v2'); // String?
```

Kotlin Multiplatform:

```kotlin
pulso.refreshFlags()
val variant = pulso.experiment("paywall_v2") // String?
```

Después registra el evento objetivo (por ejemplo `purchase_completed`) donde ocurra, con `track` en cualquier plataforma.

## Guarda el experimento

En **Experimentos**, elige **Nuevo experimento** y completa:

| Campo                  | Significado                                                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nombre e hipótesis     | Qué pruebas y qué esperas. La hipótesis es opcional.                                                                                                                                                 |
| Clave del flag         | La propiedad `experiment` de las exposiciones.                                                                                                                                                       |
| Variantes y pesos      | Cada valor del flag y la proporción de usuarios que debe recibir. Los pesos son relativos (50/50 o 1/1). Al elegir un flag con reparto gradual se rellenan solos, igual que si los omites en la API. |
| Control                | La variante con la que se compara cada una de las demás. Con el reparto de un flag es su valor por defecto.                                                                                          |
| Evento objetivo        | El evento `track` que cuenta como conversión.                                                                                                                                                        |
| Ventana de conversión  | Opcional. Cuenta conversiones e ingresos solo durante esas horas tras la primera exposición de cada usuario.                                                                                         |
| Inicio y fin previstos | Opcionales. Se ignoran las exposiciones anteriores al inicio, así que una clave reutilizada empieza una cohorte nueva. Decide el fin antes de mirar los resultados.                                  |
| Estado                 | `draft` (borrador), `running` (en curso) o `stopped` (detenido).                                                                                                                                     |
| Métricas de protección | Métricas que una variante no debe empeorar. Consulta [Métricas de protección](#métricas-de-protección).                                                                                              |

Sin inicio previsto, la ejecución empieza la primera vez que el experimento pasa a `running`. Termina en el fin previsto o cuando lo detienes, lo que ocurra antes. Detenerlo y reanudarlo continúa la misma ejecución.

## Interpreta los resultados

La página del experimento muestra, para cada variante:

- **Convertidos / expuestos**: usuarios que dispararon el objetivo tras su primera exposición, sobre los usuarios expuestos en la ejecución.
- **Conversión** con su intervalo de Wilson al 95 %.
- **Diferencia frente al control** en puntos porcentuales (pp) con un intervalo de Newcombe al 95 %. Una diferencia de +2,00 pp significa un 12 % frente a un 10 %.
- **Ingresos por usuario** de las compras de producción de RevenueCat, reembolsos incluidos.

Debajo, **Reparto esperado frente a observado** compara los usuarios expuestos con los pesos.

### Descuadre del reparto (SRM)

Si la asignación funciona, los usuarios expuestos se reparten cerca de los pesos. Pulso aplica una prueba chi-cuadrado de bondad de ajuste a los usuarios expuestos por variante frente a los pesos esperados. Cuando su valor p es **menor que 0,001**, el reparto está descuadrado (sample ratio mismatch): algo envía a los usuarios, o registra las exposiciones, de forma desigual, así que las conversiones están sesgadas en una dirección desconocida. Causas típicas son reglas del flag que se imponen al reparto, una variante que falla o tarda más en cargar antes de enviar la exposición, exposiciones registradas en sitios distintos según la variante o una clave reutilizada sin inicio de ejecución.

- El umbral es estricto a propósito. La comprobación se repite cada vez que abres el experimento, y uno más laxo daría falsas alarmas en experimentos sanos.
- La prueba necesita al menos 5 usuarios esperados en cada variante. Antes, el reparto se muestra pero no se comprueba.
- Las exposiciones cuyo valor no es una de las variantes se muestran aparte y quedan fuera de la prueba.

### Veredicto

Pulso nunca declara un ganador con datos insuficientes. El veredicto sigue estas reglas, en orden:

1. **`srm`**: la comprobación del reparto se hizo y falló (p < 0,001). No se concluye nada más hasta que corrijas la causa y empieces una nueva ejecución.
2. **`collecting`** (recogiendo datos): se cumple alguna de estas condiciones:
   - el experimento no ha empezado (un borrador, o sin inicio de ejecución);
   - una variante tiene menos de **100** usuarios expuestos;
   - la ejecución dura menos de **7 días**, así que puede no recoger los patrones semanales;
   - sigue `running` y no ha pasado su fin previsto.
3. **`better`** (mejor): para al menos una variante, el intervalo del 95 % de la diferencia con el control está entero por encima de cero. La variante con más conversión entre ellas es la ganadora (`winner`).
4. **`worse`** (peor): ninguna variante es mejor y al menos un intervalo está entero por debajo de cero.
5. **`inconclusive`** (no concluyente): todos los intervalos incluyen el cero. Si hay una diferencia real, es menor de lo que esta ejecución puede detectar.

Cada veredicto incluye sus motivos, como qué variantes siguen por debajo de 100 usuarios. Un experimento detenido antes de su fin previsto recibe veredicto, pero también el motivo `stopped_early`: parar en cuanto aparece una diferencia la exagera. Los intervalos suponen asignación aleatoria y horizonte fijo, sin corrección por varias variantes ni por revisiones repetidas, así que es preferible una sola variante frente al control y un fin previsto.

## Métricas de protección

Una variante puede ganar en el objetivo y aun así perjudicar a la app. Las métricas de protección (guardrails) son métricas que una variante no debe empeorar, y se muestran por variante junto a la conversión. Cada una se cuenta sobre la misma cohorte que la conversión: desde la primera exposición de cada usuario en la ejecución hasta su fin o hasta la ventana de conversión.

| Métrica            | Valor por variante                                                                                                      | Se prueba como                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Tasa de cierres    | Usuarios expuestos con un error fatal. También las sesiones con cierre sobre las sesiones que se solapan con la ventana | Usuarios con un cierre / usuarios expuestos                                         |
| Errores no fatales | Usuarios expuestos con un error controlado o no fatal                                                                   | Usuarios con un error / usuarios expuestos                                          |
| Latencia           | p75 de una medida `perf` en ms, `app.start` por defecto (añade `screen.load` o cualquier otro nombre)                   | Usuarios lentos / usuarios medidos: usuarios cuya mediana supera el p75 del control |
| Tasa de reembolsos | Pagadores de producción (usuarios con una compra de pago en la ventana) que además tuvieron un reembolso en la ventana  | Pagadores reembolsados / pagadores. Se ignoran las transacciones de sandbox         |

Cada valor probado recibe un intervalo de Wilson al 95 %, y su diferencia con el control un intervalo de Newcombe al 95 % en puntos porcentuales. Una variante se marca como **peor** cuando ese intervalo está entero por encima de cero, porque en las cuatro métricas más es peor. La diferencia del p75 en ms se muestra pero no se prueba: un percentil no tiene un intervalo sencillo, así que la prueba recae en la proporción de usuarios lentos. Por construcción, la proporción lenta del control ronda el 25 %. Las sesiones con cierre se muestran sin intervalo, porque las sesiones de un mismo usuario no son independientes.

Las métricas de protección nunca cambian el estado del veredicto, pero una variante marcada le añade el motivo `guardrail`. No esperan a que los datos sean suficientes: su función es frenar daños pronto. Eso también significa que una marca temprana puede ser una falsa alarma por mirar a menudo, así que tómala como un motivo para investigar. La tasa de reembolsos compara pagadores, y cuántos usuarios pagan depende de la variante, así que léela junto a la conversión.

Por defecto un experimento muestra cierres, errores no fatales, latencia de `app.start` y reembolsos. Elige otras en el editor, o envía `guardrails` en la API.

## Comparación rápida

Debajo de la lista de experimentos guardados, **Comparar dos grupos cualesquiera** abre una comparación rápida de cualquier flag sin guardarlo. Tiene las mismas cifras de conversión e ingresos, pero no tiene reparto esperado, comprobación del reparto ni veredicto. Usa `GET /api/apps/:appId/experiments?key=&goal=&start=&end=&windowHours=&control=`, que mantiene su comportamiento anterior.

## API

Todas las rutas pertenecen a una app y siguen las reglas de acceso del panel: quien puede leer la app puede listar experimentos y leer sus resultados; crear, editar y borrar necesita el permiso `write` (editores, administradores y tokens de API con el permiso `write`). Una app fuera del alcance de quien llama responde 404.

| Método y ruta                                                  | Permiso | Devuelve                                                                                              |
| -------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /api/apps/:appId/experiments/saved`                       | read    | `{ "experiments": [...] }`, los más recientes primero                                                 |
| `GET /api/apps/:appId/experiments/saved/:experimentId`         | read    | Un experimento                                                                                        |
| `GET /api/apps/:appId/experiments/saved/:experimentId/results` | read    | Variantes, comprobación del reparto y veredicto. `days` (30 por defecto) acota un borrador sin inicio |
| `POST /api/apps/:appId/experiments/saved`                      | write   | El experimento nuevo (201). 409 si el nombre ya existe                                                |
| `PUT /api/apps/:appId/experiments/saved/:experimentId`         | write   | El experimento actualizado. Cambia `status` para empezarlo, detenerlo o reanudarlo                    |
| `DELETE /api/apps/:appId/experiments/saved/:experimentId`      | write   | 204. El flag y los eventos de exposición se mantienen                                                 |

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.com/api/apps/$APP_ID/experiments/saved" \
  -d '{"key":"paywall_v2","name":"Primer mes más barato","goal":"purchase_completed","status":"running","end":1767225600000}'
```

El cuerpo acepta `key`, `name`, `goal` y, opcionalmente, `hypothesis`, `control`, `variants` (`[{ "name": "v2", "weight": 50 }]`, de 2 a 10), `windowHours`, `start` y `end` (milisegundos desde la época), `status` (`draft` por defecto) y `guardrails` (hasta 8 entre `{ "type": "crashes" }`, `{ "type": "errors" }`, `{ "type": "latency", "name": "app.start" }` y `{ "type": "refunds" }`, cada una una vez; la latencia, una vez por nombre). Sin `variants`, se toman del reparto gradual del flag; si no tiene, la petición responde 400. Un cuerpo no válido responde 400 con `error: "Invalid experiment"` y un `detail` que nombra el primer campo incorrecto. Un experimento también tiene `id`, `startedAt` y `stoppedAt` (los fija el servidor al cambiar el estado), `createdBy`, `createdAt` y `updatedAt`.

Los resultados tienen esta forma (abreviada):

```json
{
  "experiment": { "id": "Xb3…", "key": "paywall_v2", "control": "control", "status": "running", "…": "…" },
  "run": {
    "start": 1765000000000,
    "end": null,
    "elapsedDays": 12.4,
    "minDays": 7,
    "minUsersPerArm": 100,
    "computedAt": 1766070000000
  },
  "arms": [
    {
      "variant": "control",
      "users": 1210,
      "converted": 121,
      "rate": 0.1,
      "low": 0.084,
      "high": 0.118,
      "isControl": true,
      "vsControl": null,
      "…": "…"
    },
    {
      "variant": "v2",
      "users": 1190,
      "converted": 155,
      "rate": 0.13,
      "isControl": false,
      "vsControl": { "control": "control", "difference": 0.03, "low": 0.0045, "high": 0.0556, "significant": true, "…": "…" }
    }
  ],
  "srm": {
    "checked": true,
    "threshold": 0.001,
    "users": 2400,
    "chiSquare": 0.17,
    "degreesOfFreedom": 1,
    "pValue": 0.68,
    "mismatch": false,
    "variants": [
      { "variant": "control", "users": 1210, "expectedUsers": 1200, "expectedShare": 0.5, "observedShare": 0.504 },
      "…"
    ],
    "unexpected": []
  },
  "guardrails": [
    {
      "type": "crashes",
      "unit": "users",
      "worse": [],
      "variants": [
        {
          "variant": "control",
          "isControl": true,
          "n": 1210,
          "count": 12,
          "rate": 0.0099,
          "low": 0.0057,
          "high": 0.0172,
          "vsControl": null,
          "worse": false,
          "sessions": 3020,
          "crashedSessions": 12,
          "sessionRate": 0.004
        },
        {
          "variant": "v2",
          "isControl": false,
          "n": 1190,
          "count": 14,
          "rate": 0.0118,
          "vsControl": { "difference": 0.0019, "low": -0.0068, "high": 0.0108, "lowSample": false },
          "worse": false,
          "…": "…"
        }
      ]
    },
    {
      "type": "latency",
      "name": "app.start",
      "unit": "users",
      "threshold": 1180,
      "worse": [],
      "variants": [{ "variant": "v2", "p75": 1210, "p75Difference": 30, "measurements": 2950, "…": "…" }, "…"]
    }
  ],
  "verdict": { "state": "better", "reasons": [], "winner": "v2", "variants": { "v2": "better" } }
}
```

`verdict.reasons` puede contener `not_started`, `few_users`, `too_short`, `before_planned_end`, `srm`, `srm_unchecked`, `unexpected_variants`, `stopped_early` y `guardrail`. Cada métrica de protección lista sus variantes con `n` usuarios (pagadores en los reembolsos), `count` afectados (lentos, en la latencia), `rate` con `low` y `high`, `vsControl` y `worse`, y las variantes marcadas en `worse`. `verdict.variants` está vacío hasta que el veredicto es `better`, `worse` o `inconclusive`.

## Límites y registro de actividad

- Hasta 200 experimentos guardados por app y 10 variantes por experimento.
- Los resultados leen los eventos de exposición de la app durante la ejecución, igual que la comparación rápida, así que abrir un experimento cuesta lo mismo que una comparación. Cada métrica de protección añade una lectura de los errores, sesiones, medidas de rendimiento o ingresos de la ejecución, limitada a los usuarios expuestos.
- Crear, cambiar y borrar experimentos queda en el [registro de actividad](../SECURITY.es.md#registro-de-actividad-y-centro-de-seguridad) como `experiment.create`, `experiment.update` y `experiment.delete`, con el nombre, la clave del flag, el objetivo, el estado (y el anterior cuando cambia) y el número de variantes.

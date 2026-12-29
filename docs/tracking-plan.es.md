# Comprobación del plan de tracking

[English](tracking-plan.md) · Español · [SDKs por plataforma y eventos tipados](platforms.es.md#compartir-un-plan-de-eventos)

Un plan de tracking enumera los eventos propios que envía tu app y las propiedades de cada uno, en el formato de [events.json](../protocol/events.json) que también genera helpers tipados para cada SDK. El servidor puede comparar un plan con los eventos `track` que guardó para una app, para que veas qué se ha desviado antes de fiarte de un gráfico: eventos planificados que nunca llegaron, eventos que nadie planificó y propiedades que faltan, sobran o tienen otro tipo.

La comprobación solo lee. Lee los eventos guardados, devuelve solo recuentos y nombres, nunca valores de propiedades ni IDs de usuario o de sesión, y no guarda nada.

## Petición

`POST /api/apps/:appId/plan-check` con un token bearer o una sesión iniciada que pueda leer la app. Un token de API necesita el scope `read`; una sesión del navegador envía además la cabecera `x-requested-with: pulso`, como las demás peticiones del dashboard.

```sh
curl -X POST "https://example.invalid/api/apps/$APP_ID/plan-check" \
  -H "authorization: Bearer $PULSO_TOKEN" \
  -H "content-type: application/json" \
  -d '{"plan": {"purchase_completed": {"product": "string", "price": "number"}, "trial_started": {"annual": "boolean"}}, "days": 7}'
```

| Campo  | Tipo   | Reglas                                                                                               |
| ------ | ------ | ---------------------------------------------------------------------------------------------------- |
| `plan` | objeto | Obligatorio. De 1 a 200 eventos en el formato de `events.json`, cada uno con hasta 50 propiedades    |
| `days` | entero | Opcional, de 1 a 90, 30 por defecto. Los últimos `days` días UTC, hoy incluido, hasta la hora actual |

Los nombres de eventos y propiedades empiezan por una letra ASCII minúscula y solo contienen minúsculas, dígitos y guiones bajos, hasta 120 caracteres. Los tipos son `string`, `number` o `boolean`. Son las reglas de `bun protocol/events.mjs`, así que cualquier plan que genere helpers dentro de los límites de tamaño se puede comprobar. El cuerpo ocupa como máximo 256.000 bytes. Los JSON Schemas son [trackingPlan.json](../protocol/schemas/trackingPlan.json) y [planCheck.json](../protocol/schemas/planCheck.json).

## Desde la CLI

[`pulso`](../packages/cli/README.md) hace la misma petición e imprime la respuesta JSON. Necesita un token con el alcance `read` en `PULSO_API_TOKEN`:

```sh
pulso plan check --endpoint https://example.invalid --app APP_ID --file protocol/events.json --days 30 --strict
```

Cuando el servidor rechaza el plan, su motivo sale por stderr. Termina con 0 si todo va bien, con 1 si fallan los datos o el servidor y, con `--strict`, con 2 si faltan eventos, difieren propiedades o hay eventos inesperados. Un evento que falta puede ser solo poco frecuente.

## Respuesta

```json
{
  "range": { "from": 1781049600000, "to": 1781611200000, "days": 7 },
  "limits": { "sampleSize": 1000, "unexpectedEvents": 50, "extraProps": 20 },
  "summary": { "plannedEvents": 2, "seenEvents": 1, "missingEvents": 1, "driftEvents": 1, "unexpectedEvents": 1 },
  "events": [
    {
      "name": "purchase_completed",
      "status": "drift",
      "count": 6,
      "sampled": 6,
      "missingProps": [{ "prop": "price", "events": 1 }],
      "typeMismatches": [{ "prop": "price", "expected": "number", "actual": "string", "events": 1 }],
      "extraProps": { "props": [{ "prop": "currency", "events": 2 }], "omitted": 0 }
    },
    {
      "name": "trial_started",
      "status": "missing",
      "count": 0,
      "sampled": 0,
      "missingProps": [],
      "typeMismatches": [],
      "extraProps": { "props": [], "omitted": 0 }
    }
  ],
  "unexpected": { "events": [{ "name": "purchase_complete", "count": 12 }], "omitted": 0 }
}
```

- `range` es la ventana en milisegundos Unix: `from` es el inicio del primer día UTC y `to` la hora actual.
- `events` sigue el orden del plan. `status` es `missing` cuando no se guardó ningún evento con ese nombre en la ventana, `drift` cuando alguna propiedad falta, sobra o tiene otro tipo, y `ok` en otro caso. `count` cuenta todos los eventos guardados con ese nombre en la ventana.
- Las propiedades se comprueban en los `sampled` eventos más recientes, como mucho `limits.sampleSize` (1.000). `missingProps` cuenta los eventos de la muestra sin la propiedad. `typeMismatches` cuenta los eventos de la muestra cuyo valor tenía otro tipo JSON: `string`, `number`, `boolean`, `null`, `object` o `array`. `extraProps` enumera las propiedades no planificadas, las más frecuentes primero.
- `unexpected` enumera los eventos `track` guardados fuera del plan, los más frecuentes primero, con su recuento en la ventana. Los eventos reservados que los SDKs envían por su cuenta nunca son inesperados: `campaign_open` y los eventos de autocaptura `app_installed`, `app_updated`, `app_opened`, `app_backgrounded` y `element_clicked`. Un plan puede incluirlos igualmente.
- Las listas tienen tope: como mucho `limits.unexpectedEvents` (50) eventos inesperados y `limits.extraProps` (20) propiedades no planificadas por evento. Los nombres de más de 120 caracteres o que contienen `@` o `://` nunca se enumeran, porque pueden llevar datos personales. `omitted` cuenta los nombres que quedan fuera por cualquiera de los dos motivos, y `summary.unexpectedEvents` los incluye.
- Solo cuentan los eventos `track`. Quedan fuera pantallas, sesiones, errores, eventos de rendimiento y otras apps.

Las propiedades guardadas son las que conservó el servidor: los [ajustes de privacidad](privacy.es.md) pueden enmascarar valores antes de guardarlos, lo que mantiene su tipo, y los eventos reservados de autocaptura solo conservan sus propiedades listadas. Cuando un plan incluye un evento reservado, sus propiedades listadas nunca son no planificadas: las envían los SDKs, y algunas usan nombres en camelCase como `fromBackground` o `previousVersion` que los nombres del plan no admiten. Las propiedades planificadas de un evento reservado se siguen comprobando por valores ausentes y tipos.

| Estado | Significado                                                                      |
| ------ | -------------------------------------------------------------------------------- |
| 200    | La comparación anterior                                                          |
| 400    | `{ "error": "Invalid tracking plan", "detail": "<ruta>: <mensaje>" }`            |
| 401    | Faltan credenciales o no son válidas                                             |
| 403    | El token o el miembro no puede leer apps, o una sesión no envió la cabecera CSRF |
| 404    | La app no existe o no está entre las apps del token                              |
| 413    | El cuerpo ocupa más de 256.000 bytes                                             |

## Coste

Cada evento planificado cuesta un recuento indexado y una lectura de como mucho 1.000 eventos recientes, y los eventos inesperados salen de una consulta agrupada sobre la ventana. Un plan de 200 eventos lee como mucho 200.000 filas de propiedades.

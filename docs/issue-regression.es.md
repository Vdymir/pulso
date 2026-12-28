# Prueba de regresión de una incidencia

[English](issue-regression.md) · Español · [Reproduce una incidencia](issue-reproduction.es.md) · [Código de una incidencia](issue-checkout.es.md) · [Vincula la corrección](issue-fixes.es.md)

`pulso regression` convierte una [reproducción confirmada](issue-reproduction.es.md) de una app de Expo en una prueba para [E2E](https://e2e.com/), y comprueba que esa prueba **falla sin la corrección y pasa con ella**. E2E lo instalas tú, y tú ejecutas la prueba: el comando solo **escribe y lee archivos**, y no necesita servidor.

## Qué necesitas

- `reproduction.json`, confirmada, y el [checkout](issue-checkout.es.md) con el que se hizo.
- Un clon del mismo repositorio en el commit con la corrección.
- Node 24.8 o posterior, o 22.22.3 o posterior de Node 22, para E2E. La CLI de Pulso no lo necesita.
- Un simulador, un emulador o un teléfono, como para la reproducción.

> **Ejecuta código.** La app, la prueba y los paquetes de E2E se ejecutan con tus permisos. **E2E además envía datos de uso** a `eu.i.posthog.com` salvo que definas `E2E_TELEMETRY_DISABLED=1` o `DO_NOT_TRACK=1`, como hacen los comandos de esta guía. Consulta [su página de telemetría](https://e2e.com/docs/telemetry). Estas pruebas no necesitan cuenta, clave de API ni modelo.

## 1. Crea la prueba

```sh
npx @vdymirlabs/pulso-cli regression create --file reproduction.json --out ./regression-8f464cc --expect-text "Paid 40" --lang es
```

`--expect-text` es un texto que la pantalla muestra **cuando la app funciona**. El comando crea una carpeta, que debe ser nueva y estar fuera del código:

```ts
import { test } from "@e2e-dev/mobile";
import { expect } from "e2e";

test("issue ISSUE_ID does not happen again", async ({ app, device, screen }) => {
  await app.open();
  await device.locator('role="button" label="Remove discount" || label="Remove discount"').tap();
  await device.locator('label="No discount"').first().waitFor({ state: "visible", timeout: 5000 });
  await device.locator('role="button" label="Pay" || label="Pay"').tap();
  // Step 5 waited for the error of the issue, which is not what should happen.
  // What should happen: "Muestra el total"
  await expect(screen.getByText("Paid 40")).toBeVisible();
});
```

Sin `--expect-text`, escribe tú esa última línea: solo tú sabes qué debería pasar. Usa `expect` con algo de la pantalla. `expect(1).toBe(1)` no demuestra nada y no cuenta.

**Qué se traduce.** De los pasos que grabó Agent Device, `open --relaunch`, `press`, `click`, `fill` y `wait` con un selector. El resto no se adivina: los pasos escritos a mano, las coordenadas, otras acciones y los valores ocultos se convierten en una línea que lanza `PULSO_UNFINISHED`, con el paso. Sustituye cada una. Mientras tanto la prueba falla, y `record` la rechaza. Si los pasos se escribieron a mano, indica también qué app es con `--bundle-id com.example.shop`.

## 2. Ejecútala en las dos versiones

El comando muestra estos pasos con tu carpeta y tu dispositivo. Instala E2E ahí:

```sh
cd regression-8f464cc && npm install
```

Abre la app del commit **afectado**, con Metro y la compilación del checkout como en [`pulso reproduce plan`](issue-reproduction.es.md#1-consigue-los-pasos). La prueba tiene que fallar:

```sh
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 npx e2e run '--device=iPhone 18 Pro' --output before
```

Detén ese Metro y haz lo mismo con el clon del commit **corregido**: instala sus dependencias, arranca Metro y compila la app. Ahora tiene que pasar:

```sh
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 npx e2e run '--device=iPhone 18 Pro' --output after
```

- **Mantén `--device`.** Sin él, E2E usa cualquier dispositivo encendido.
- **No toques la prueba entre las dos ejecuciones**, ni siquiera su formato. Si la cambias, repite las dos.
- Al terminar, `npx agent-device daemon stop` en esa carpeta detiene el proceso que E2E deja en marcha.

## 3. Anota la demostración

```sh
npx @vdymirlabs/pulso-cli regression record --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --file reproduction.json \
  --kit regression-8f464cc --before regression-8f464cc/before/report.json --after regression-8f464cc/after/report.json \
  --fixed ../shop-fixed --commit 1260a06000000000000000000000000000000000 --out regression.json --lang es
```

`--fixed` es el clon, no un worktree, y `--commit` el SHA completo de la corrección, que tiene que ser el commit activo ahí.

```text
Demostrado: la prueba falla sin la corrección y pasa con ella
  SÍ el código afectado es el de su commit
  SÍ el código corregido es el de su commit
  SÍ misma prueba, configuración y herramientas en las dos ejecuciones
  SÍ misma plataforma que la reproducción
  SÍ falló con el código afectado por la incidencia
  SÍ pasó con el código corregido
```

## Qué significa demostrado

El código de salida de E2E no basta: 0 también significa omitida o inestable, y 1 también que la app no llegó a cargar. Pulso lee sus informes, y `result.proven` es `true` solo si pasan todas las comprobaciones:

| `checks`          | `pass` cuando                                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `affected-source` | El checkout tiene los archivos de su commit, como en una [reproducción](issue-reproduction.es.md#qué-significa-confirmada)                                                                                         |
| `fixed-source`    | Lo mismo para el clon y `--commit`                                                                                                                                                                                 |
| `test`            | Los dos informes tienen el hash que la prueba y su configuración tienen ahora, con las mismas versiones de E2E                                                                                                     |
| `platform`        | Las dos ejecuciones fueron en la plataforma de la reproducción                                                                                                                                                     |
| `before`          | Un solo intento, que falló en un `expect` de la prueba después de que la app respondiera, o con el error de la incidencia en pantalla. Una prueba que busca ese error, en lugar de lo que debería pasar, no cuenta |
| `after`           | Un solo intento, que pasó, con el mismo `expect` que falló antes                                                                                                                                                   |

Las ejecuciones omitidas, inestables, reintentadas, interrumpidas o parciales, las que usan un modelo y las marcadas con `test.fail` no demuestran nada. Cada comprobación que falla tiene su `reason`.

**Pulso no puede verlo todo.** `declared` enumera lo que solo sabes tú: que la app de cada ejecución se compiló desde su commit y que nadie editó los informes. Además es una sola ejecución de cada una: no demuestra que la prueba sea siempre estable. Y **no dice que la incidencia esté corregida en producción**.

| Código de salida | Significado                                                          |
| ---------------- | -------------------------------------------------------------------- |
| 0                | Creada, o anotada y demostrada                                       |
| 1                | Opciones incorrectas o un archivo que no se puede leer               |
| 2                | Rechazada: sin confirmar, sin terminar o archivos de otra incidencia |
| 3                | Anotada, pero no demuestra la corrección                             |

## El registro

```json
{
  "format": "pulso.issue-regression",
  "version": 1,
  "issue": { "id": "ISSUE_ID", "occurrenceId": "OCCURRENCE_ID", "reproductionSha256": "…" },
  "platform": "ios",
  "test": { "file": "tests/regression.e2e.ts", "sha256": "…" },
  "tool": { "name": "e2e", "version": "0.26.1", "engine": "mobile", "engineVersion": "0.13.1" },
  "before": {
    "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
    "failure": { "code": "ASSERTION_FAILED", "line": 11, "locator": "getByText(\"Paid 40\")", "sameError": true }
  },
  "after": { "commitSha": "1260a06000000000000000000000000000000000", "assertions": 1 },
  "result": { "proven": true }
}
```

Sus textos se recortan y se limpian como en una [reproducción](issue-reproduction.es.md#antes-de-compartirlo), pero **léelo antes de compartirlo**. La prueba también tiene textos de tu app, así que léela antes de subirla. Las capturas, pantallas y trazas de E2E se quedan en `before` y `after`: no están limpias, y el `.gitignore` de la carpeta las excluye.

Para conservar la prueba, copia la carpeta a tu repositorio, sin `node_modules`. [`examples/issue-regression`](../examples/issue-regression) tiene una para la app de ejemplo. Para ver el resultado en la página de la incidencia, [vincúlalo con su pull request](issue-fixes.es.md).

## Límites

- Solo apps de Expo en iOS y Android, en tus propios dispositivos.
- Probado con `e2e` 0.26.1 y `@e2e-dev/mobile` 0.13.1, las versiones que pide la carpeta, en un simulador con iOS 27.2 y un emulador con Android 15, con compilaciones de desarrollo.
- E2E usa su propia versión de Agent Device, la 0.21.45, y es más estricto: un toque cuyo selector encuentra varios elementos falla. Haz el selector más exacto.
- La prueba debe ser un solo archivo que solo importe `e2e` y `@e2e-dev/mobile`, porque el hash no cubre nada más.

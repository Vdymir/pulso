# Reproduce una incidencia

[English](issue-reproduction.md) · Español · [Diagnóstico de incidencias](issue-diagnostics.es.md) · [Código de una incidencia](issue-checkout.es.md) · [Prueba de regresión](issue-regression.es.md)

`pulso reproduce` te ayuda a ver otra vez un error en una app de Expo, en un simulador, un emulador o un teléfono, y guarda lo que salió. La app la ejecutas tú: el comando **muestra pasos y lee archivos**, no necesita servidor y nunca instala, compila ni ejecuta nada. Tu servidor de Pulso tampoco.

## Qué necesitas

- El [diagnóstico](issue-diagnostics.es.md) de la incidencia y su [checkout](issue-checkout.es.md), hecho a partir de ese mismo archivo.
- Una app con Expo y lo necesario para compilarla: Xcode para iOS o el SDK de Android.
- Opcional: [Agent Device](https://agent-device.dev/), una herramienta de línea de comandos de código abierto que maneja la app y graba los pasos. Instálala tú con `npm install -g agent-device` y compruébala con `agent-device doctor`. Sin ella, haz los pasos a mano.

> **Ejecuta código.** Instalar dependencias y abrir la app ejecuta código de ese commit con tus permisos. Si no confías en él, usa una máquina virtual o un equipo sin secretos. No dejes `PULSO_API_TOKEN` en esa terminal.

## 1. Consigue los pasos

```sh
npx @vdymirlabs/pulso-cli reproduce plan --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --file diagnostic.json --lang es
```

Dice qué error buscar, qué hizo antes la persona y los comandos de ese proyecto: cómo instalar las versiones de su lockfile, arrancar Metro y compilar la app. `--platform` elige otra plataforma distinta a la del error, `--project apps/mobile` la carpeta de la app en un monorepo, y `--json` es para agentes.

Lo que hizo la persona viene de la app, así que léelo como una pista. Nunca forma parte de un comando.

En Android, el plan arranca Metro como lo hace Expo de forma predeterminada, accesible desde otros dispositivos de tu red. Los emuladores no pueden abrir uno que solo escuche en `localhost`.

## 2. Haz que ocurra

**Con Agent Device**, en iOS o Android. `--save-script` graba los pasos mientras los haces:

```sh
agent-device open com.example.shop --platform ios --relaunch --save-script=./steps.ad
agent-device snapshot -i
agent-device press 'role=button label="Remove discount"' --settle
agent-device press 'role=button label="Pay"' --settle
agent-device snapshot --force-full > screen.txt
agent-device screenshot error.png
agent-device close
```

`snapshot -i` muestra lo que hay en pantalla, con el texto que debes usar en `press`. El script se escribe con `close`. No escribas contraseñas reales: usa cuentas de prueba, y `fill 'id="password"' "$AD_VAR_PASSWORD" --record-as PASSWORD` para que el valor no quede en el script.

**A mano.** Escribe los pasos en un archivo de texto, uno por línea. Cuando aparezca la pantalla de error de React Native, elige **Copy** y pega el texto en `screen.txt`.

Esa pantalla hace falta: el registro de Metro dice qué error fue, pero normalmente no dónde.

## 3. Anota lo que salió

```sh
npx @vdymirlabs/pulso-cli reproduce record --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --file diagnostic.json \
  --platform ios --outcome reproduced \
  --expected "Muestra el total" --actual "La app falla al pagar sin descuento" \
  --steps steps.ad --agent-device "$(agent-device --version)" \
  --log metro.log --screen screen.txt --screenshot error.png --out reproduction.json --lang es
```

Si escribiste los pasos a mano, omite `--agent-device` e indica dónde fue con `--device "Pixel 9"`.

```text
Reproducida y confirmada
  SÍ el código es el del commit
  SÍ misma plataforma
  SÍ mismo error en el registro
  SÍ misma línea de código
Guardado en reproduction.json
```

| `--outcome`      | Cuándo                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `reproduced`     | Viste el error                                                                                     |
| `not-reproduced` | Hiciste los pasos y no falló. No demuestra que esté corregido                                      |
| `blocked`        | No pudiste probarlo, por ejemplo sin una cuenta de prueba. Solo necesita `--actual`, con el motivo |

## Qué significa confirmada

Tú dices que ocurrió, y Pulso compara los archivos. `result.confirmed` es `true` solo si todo coincide:

| `checks`   | Es `pass` cuando                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`   | Los archivos son los del commit, que tiene un lockfile. No cuentan como cambios las carpetas `ios` y `android` que genera Expo ni los dos scripts que reescribe en `package.json` |
| `platform` | Es la plataforma del error                                                                                                                                                        |
| `error`    | El registro tiene el tipo y el mensaje del error                                                                                                                                  |
| `frame`    | El registro o la pantalla nombran el mismo archivo y la misma línea                                                                                                               |

Si no, la comprobación es `fail`, o `unknown` cuando no hay con qué comparar, y el comando termina con 3. El resultado sigue siendo útil: es lo que tú dices, sin prueba. Si `frame` siempre es `unknown`, [sube los source maps](integrations.es.md) para que el diagnóstico nombre tus archivos.

Confirma que el error volvió a ocurrir, **no su causa**: lo que el diagnóstico deduce sigue por demostrar. También confía en ti: nada demuestra que el registro sea de esta ejecución, ni que el código no cambiara y volviera a su estado.

| Código | Significado                                                      |
| ------ | ---------------------------------------------------------------- |
| 0      | Guardado: confirmada, no reproducida o bloqueada                 |
| 1      | Opciones incorrectas o un archivo que no se puede leer           |
| 2      | Rechazado: los archivos no van juntos o contradicen lo que dices |
| 3      | Guardado como reproducida, pero sin confirmar                    |

## El resultado

`reproduction.json` une el diagnóstico, la revisión y el resultado:

```json
{
  "format": "pulso.issue-reproduction",
  "version": 1,
  "issue": { "id": "ISSUE_ID", "occurrenceId": "OCCURRENCE_ID", "diagnosticSha256": "…", "error": { "type": "TypeError" } },
  "source": { "repository": "https://example.invalid/shop", "commitSha": "8f464ccac3c332167104310e84ac399df933edea" },
  "scenario": {
    "platform": "ios",
    "device": "iPhone 18 Pro",
    "steps": [{ "action": "press", "args": ["role=\"button\" label=\"Pay\" || label=\"Pay\""] }],
    "expected": "Muestra el total",
    "actual": "La app falla al pagar sin descuento"
  },
  "tool": { "name": "agent-device", "version": "0.22.21" },
  "result": { "outcome": "reproduced", "confirmed": true }
}
```

Los pasos escritos a mano son `{ "text": "…" }`. Nunca faltan pasos: un escenario de más de 100 se rechaza en lugar de recortarse. Se omiten los que solo recogen evidencia, como `screenshot`.

## Antes de compartirlo

- **Léelo.** Guarda hasta 40 líneas del registro alrededor del error y 8000 caracteres de la pantalla, limpios con los mismos patrones que un [diagnóstico](issue-diagnostics.es.md#antes-de-compartirlo) y sin la ruta del checkout. Los patrones no reconocen todos los nombres ni secretos, aquí no se aplican las claves extra de tu app, y un snapshot de Android también tiene tus notificaciones.
- **Las capturas se quedan contigo.** Nadie puede limpiar una imagen automáticamente, así que solo se guardan su SHA-256, tamaño y tipo.
- **Los archivos que pasas no se limpian.** Borra `metro.log`, `screen.txt`, `steps.ad` y la captura cuando termines.
- **Pulso no lo recibe** por sí solo. Puedes [vincular su resultado a la incidencia](issue-fixes.es.md), sin las pruebas. `deleteAfter` dice cuándo borrar tu copia.
- **Agent Device tiene sus propios datos.** Guarda sesiones y registros en tu carpeta personal y puede consultar a npm si hay versiones nuevas. Consulta su [página de seguridad](https://agent-device.dev/docs/security-trust).

Para comprobar una corrección, convierte una reproducción confirmada en una [prueba de regresión](issue-regression.es.md). Necesita este checkout.

Después borra el código con [`pulso checkout remove`](issue-checkout.es.md#bórralo). Pide `--force` si Expo cambió `package.json`.

## Límites

- Solo apps de Expo y errores de JavaScript. Un crash nativo se puede anotar, pero no confirmar.
- Una build de desarrollo no se comporta exactamente como la de la tienda. Un error que solo ocurre en Release no tiene pantalla de error, así que no se puede comparar su línea.
- Los pasos de Agent Device se leen como los describe [su ayuda](https://agent-device.dev/docs/replay-e2e). Si una versión posterior los escribe de otra forma, el comando rechaza el archivo en lugar de adivinar.

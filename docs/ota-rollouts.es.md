# Distribución gradual de actualizaciones OTA de Expo

[English](ota-rollouts.md) · Español · [Actualizaciones OTA de Expo](ota.es.md) · [Promueve una actualización](ota-promote.es.md)

De forma predeterminada, una actualización se ofrece a todas las instalaciones en cuanto la publicas. Con `--rollout` la ofreces primero a un porcentaje, miras cómo va y decides tú cada paso. Pulso nunca avanza una distribución por su cuenta. Si quieres, puedes permitir que [pause](ota-policies.es.md) la que se demuestre que va peor.

Funciona con la biblioteca `expo-updates` tal cual, sin añadir nada a la app, sin el SDK de Pulso y sin analíticas.

## Empieza

Añade el primer porcentaje, de 1 a 100, a `ota publish` o a [`ota promote`](ota-promote.es.md):

```sh
npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem --rollout 5 --lang es
```

```text
Publicada ios 1.0.0 → production: 6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10 (gradual: 5 %, activa)
Publicada android 1.0.0 → production: 0b0f4f0e-6a51-4d0c-8f5e-2f9f0a3f7c11 (gradual: 5 %, activa)
```

Los demás siguen recibiendo la **actualización estable**: la más reciente que es para todos en ese canal, plataforma, versión de runtime y clave. Si no hay ninguna, conservan el bundle de su build nativa.

Cada plataforma tiene su propia distribución, así que puedes ir más rápido en una de ellas. `--rollout 100` equivale a no ponerlo.

## Avanza, pausa o cancela

Desde el dashboard, en **Configuración → Actualizaciones OTA → Distribución gradual**, o con la CLI. Ninguno necesita la clave privada, porque la actualización firmada no cambia:

```sh
npx @vdymirlabs/pulso-cli ota rollout --endpoint https://pulso.example.invalid --app APP_ID \
  --update UPDATE_ID --percentage 25
```

| Opción             | Qué ocurre                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `--percentage 25`  | La ofrece al 25 %. 5, 25, 50 y 100 son los pasos habituales, pero vale cualquier número entero. Solo puede subir |
| `--percentage 100` | La ofrece a todos y completa la distribución. Pasa a ser la actualización estable                                |
| `--pause`          | Nadie más la recibe, y a todos se les ofrece la estable hasta que la reanudes                                    |
| `--resume`         | Continúa en el mismo porcentaje, con las mismas instalaciones                                                    |
| `--cancel`         | Termina la distribución para siempre. Para intentarlo de nuevo, publica el export corregido                      |

**Pausar o cancelar no deshace nada.** Las apps solo pasan a actualizaciones más nuevas, así que las que ya la tienen la conservan. Para hacerlas volver, publica otra vez el contenido estable con tu clave, que llega a todos de inmediato y termina la distribución:

```sh
npx @vdymirlabs/pulso-cli ota rollback --endpoint https://pulso.example.invalid --app APP_ID \
  --to STABLE_UPDATE_ID --private-key ../keys/private-key.pem
```

## Ofrecida no es instalada

- **Se ofrece a** es la parte de las instalaciones que puede recibir la actualización. La eliges tú.
- **Vistas usándola** es lo que Pulso mide, solo en las personas cuya app envía [datos de rendimiento](performance.es.md) con consentimiento. Consulta [las actualizaciones en el dashboard](ota.es.md#mira-las-actualizaciones-en-el-dashboard).

Nunca coinciden del todo. Una instalación recibe la actualización cuando la busca, y la ejecuta en el siguiente arranque, así que una app que nadie abre se queda atrás. Deja pasar tiempo suficiente en cada paso antes de leer las cifras.

## Cómo se elige el grupo

`expo-updates` crea un ID aleatorio en cada instalación, lo guarda en el dispositivo y lo envía en cada petición, en la cabecera `EAS-Client-ID`. Pulso lo mezcla con el ID de la actualización para obtener un número de 0 a 100, y lo compara con el porcentaje. Por eso:

- La misma instalación obtiene siempre la misma respuesta, también después de reiniciar la app o el teléfono, o de actualizar la app en la tienda.
- Quien entra en el 5 % sigue dentro en el 25 %.
- Cada actualización sortea su propio grupo, así que las primeras no son siempre las mismas personas. iOS y Android son independientes.
- Borrar la app e instalarla otra vez crea otro ID, que puede caer en otro grupo.

Pulso usa el ID mientras responde, y **no lo guarda, no lo registra ni lo relaciona con las analíticas**. Los grupos pequeños no se reparten con exactitud: con 20 instalaciones, el 5 % puede ser nadie.

Un cliente que no envía el ID, como un `expo-updates` muy antiguo, recibe la actualización cuando llega al 100 %.

## Varias actualizaciones a la vez

- Solo puede haber una actualización gradual abierta, activa o en pausa, por cada canal, plataforma, versión de runtime y clave. Publicar otra falla hasta que la completes o la canceles.
- Una actualización **para todos** siempre se acepta, para que una corrección o un rollback nunca esperen. Termina la distribución abierta, que queda marcada como sustituida, y la CLI te avisa.
- Dos personas no pueden pisarse una decisión. Cada cambio indica el estado en el que se basó, y Pulso lo rechaza si alguien cambió la distribución mientras tanto. Mira el estado nuevo y decide otra vez.
- Repetir el mismo cambio es seguro. También repetir un `ota promote`: no publica dos veces ni mueve el porcentaje.

Los cambios necesitan el alcance `ota` o `manage`, o ser propietario o administrador en el dashboard, y quedan en el [registro de actividad](audit-log.es.md).

## En CI

El workflow de [examples/expo-ota](../examples/expo-ota/.github/workflows/ota-promote.yml) pide el primer porcentaje al ejecutarlo. Da los pasos siguientes desde el dashboard, o con [ota-next-step.yml](ota-policies.es.md#en-ci-con-una-aprobación-para-cada-paso), que pide una aprobación cada vez.

## Límites

- Los pasos son manuales. Pulso no los programa, y solo detiene una distribución por su cuenta si [apruebas las pausas automáticas](ota-policies.es.md). [Compara la actualización](release-comparison.es.md) con la estable, entre las personas vistas con cada una, o mira qué [recomienda](release-recommendations.es.md) Pulso.
- No puedes elegir quién la recibe, por país, versión o persona. Usa otro [canal](ota.es.md#canales) para quienes prueban la app.
- **No vuelvas a una versión anterior de Pulso con una distribución abierta**: no conoce los porcentajes y ofrecería la actualización a todos. Complétala o cancélala antes, y haz un rollback si la cancelaste.

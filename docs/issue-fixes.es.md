# Vincula una incidencia con su corrección

[English](issue-fixes.md) · Español · [Prueba de regresión](issue-regression.es.md) · [Registro de versiones](release-registry.es.md) · [Protocolo](../protocol/issue-fix.md)

Guarda junto a una incidencia lo que se hizo para corregirla: la reproducción, la prueba de regresión, el pull request, el commit, el resultado de CI y los despliegues que tienen la corrección. Tu equipo lo ve al final de la página de la incidencia, en **Intentos de corrección**.

**Es solo información.** Nada de esto resuelve ni reabre la incidencia, fusiona ni despliega. Pulso no abre tus enlaces, no llama a GitHub y no ejecuta código. Tú sigues decidiendo cuándo marcarla como resuelta.

## Antes de empezar

- Un [token de API](https://pulso.vdymirlabs.com/es/docs/deploy/) con el alcance `write`, limitado a la app, en `PULSO_API_TOKEN`. Ese alcance también cambia flags y el estado de las incidencias, así que guárdalo en los secretos de CI, nunca en una app. Un token `read` solo puede ver los intentos.
- Tus versiones y despliegues en el [registro de versiones](release-registry.es.md), si quieres ver dónde está la corrección.

## 1. Envía lo que tengas

Elige un ID para el intento, como el número del pull request. Una incidencia puede tener varios intentos, y puedes completar uno en varias veces:

```sh
export PULSO_API_TOKEN="pat_…"
npx @vdymirlabs/pulso-cli fix report --endpoint https://pulso.example.invalid --app APP_ID --issue ISSUE_ID \
  --id pr-412 --reproduction reproduction.json --regression regression.json \
  --pr https://github.com/example/shop/pull/412 --lang es
```

Los archivos son los de [`pulso reproduce record`](issue-reproduction.es.md) y [`pulso regression record`](issue-regression.es.md). Los dos son opcionales, como las demás opciones:

| Opción                                           | Qué dice                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `--reproduction FILE`, `--regression FILE`       | El resultado de cada registro. También dan el commit afectado y el repositorio                         |
| `--pr URL`                                       | El pull request                                                                                        |
| `--commit FULL_SHA`                              | El commit con la corrección que publicas. Consulta los [squash merges](#qué-commit-es-la-corrección)   |
| `--ci passed\|failed`                            | El resultado de CI, con `--ci-commit FULL_SHA` (por defecto, `--commit`) y, si quieres, `--ci-url URL` |
| `--release ID`, `--deployment ID`                | Uno que tiene la corrección pero se compiló desde otro commit                                          |
| `--affected-commit FULL_SHA`, `--repository URL` | Solo si no hay registros                                                                               |

Repetir un comando es seguro. Si ya había otro valor, no se guarda nada y el comando termina con 2. Pasa `--replace` para cambiarlo a propósito: primero lee el intento, y falla si alguien lo cambia mientras tanto.

`pulso fix list` muestra los intentos de una incidencia en JSON.

## 2. Mira dónde está la corrección

Pulso busca `--commit` en el registro de versiones cada vez que abres la incidencia. Los despliegues de una versión con **exactamente** ese commit aparecen solos, también si CI los registra después.

| En la página                                  | Qué significa                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Declarado, sin verificar**                  | Lo que envió CI, una persona o un agente, aunque la prueba diga que quedó demostrada |
| **Comprobado por Pulso**                      | Si el registro tiene esos commits y si coinciden entre sí                            |
| **Registrado con el commit de la corrección** | El despliegue tiene exactamente ese commit                                           |
| **Declarado, sin verificar** en un despliegue | Alguien lo dijo con `--release` o `--deployment`                                     |

**De un despliegue que no aparece no se sabe nada**: no significa que le falte la corrección. Pulso no tiene la historia de tu código, así que nunca lo adivina por una fecha o una versión más alta. Si publicaste la corrección dentro de un commit posterior, decláralo:

```sh
npx @vdymirlabs/pulso-cli fix report --endpoint https://pulso.example.invalid --app APP_ID --issue ISSUE_ID \
  --id pr-412 --release checkout-2.4.1 --lang es
```

Tener la corrección desplegada tampoco demuestra que el error dejó de ocurrir. [Mira si ha funcionado](issue-verification.es.md) antes de resolver la incidencia.

### Qué commit es la corrección

Usa el que compilas y registras. Con un **squash merge**, es el commit nuevo de `main`, no el último de la rama. La prueba de regresión conserva el commit con el que se ejecutó, así que la página dice **Con otro commit**, y es normal.

## Qué se envía

Solo estos valores. Añade `--dry-run` para ver el cuerpo exacto sin servidor, sin token y sin enviar nada:

```sh
npx @vdymirlabs/pulso-cli fix report --app APP_ID --issue ISSUE_ID --id pr-412 \
  --regression regression.json --dry-run --lang es
```

| De              | Valores                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| Reproducción    | `outcome`, `confirmed`, commit, repositorio, plataforma, y el SHA-256 del diagnóstico y del registro |
| Regresión       | `proven`, los dos commits, repositorio, plataforma, y el SHA-256 de la prueba y del registro         |
| Las opciones    | Las URL, los commits, el resultado y los ID que escribes                                             |
| Con `--replace` | También la revisión que leyó, y las versiones o despliegues que ya estaban declarados                |

Nunca el registro de la app, las pantallas, los pasos, los textos, los nombres de dispositivos ni las rutas. El servidor rechaza cualquier otro campo. Las URL deben ser https, sin usuario, consulta ni fragmento, para que ningún token viaje en ellas.

| Código de salida | Significado                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| 0                | Guardado, o ya estaba                                                                                 |
| 1                | Opciones incorrectas, un archivo que no se puede leer o un error del servidor                         |
| 2                | Rechazado: un registro dañado o de otra incidencia, valores que no coinciden o un valor que ya estaba |

## En GitHub Actions

[`issue-fix.yml`](../examples/issue-fix/.github/workflows/issue-fix.yml) informa de los pull requests de las ramas llamadas `pulso/ISSUE_ID`: el resultado de las pruebas en cada push y, cuando lo fusionas, el commit. El job que ejecuta tu código nunca tiene el token de Pulso.

## Con un agente

El [servidor MCP](mcp-tools.es.md) lee los intentos con `pulso_issue_fixes`. Con las herramientas de escritura activas, `pulso_link_issue_fix` guarda el pull request, los commits y el resultado de CI, y `pulso_declare_fix_release` declara una versión. Las dos exigen `confirm: true` y ninguna cambia el estado de la incidencia. Los archivos de los registros se envían con la CLI.

## Quién puede y por cuánto tiempo

Los editores, los administradores y los tokens con `write` envían intentos. Solo un administrador o un token con `manage` puede borrar uno, por ejemplo si se envió a otra incidencia:

```sh
curl -fsS -X DELETE "$PULSO_URL/api/apps/$APP_ID/issues/$ISSUE_ID/fixes/pr-412" -H "Authorization: Bearer $PULSO_TOKEN"
```

Cada cambio queda en el [registro de actividad](audit-log.es.md) con quién lo hizo, el intento y qué datos cambiaron. Una incidencia tiene hasta 20 intentos, y se borran con ella: cuando la [retención](privacy.es.md) elimina su último caso, o con la app.

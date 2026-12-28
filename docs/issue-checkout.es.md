# Obtén el código de una incidencia

[English](issue-checkout.md) · Español · [Diagnóstico de incidencias](issue-diagnostics.es.md) · [Reproducir una incidencia](issue-reproduction.es.md) · [Registro de versiones](release-registry.es.md)

`pulso checkout` te da el código exacto que ejecutaba un error, en una carpeta aparte que puedes borrar después. Úsalo para investigar una incidencia o preparar una reproducción, en tu máquina o en CI, sin tocar la rama en la que trabajas.

Solo copia archivos: **no instala, compila ni ejecuta nada** del proyecto, y no descarga código. El servidor de Pulso nunca ve tu repositorio.

## Qué necesitas

- Una versión [registrada desde CI](release-registry.es.md) con su `commitSha` y su `repository`, y una app que [la declare](deployment-context.es.md).
- Un clon local de ese repositorio en el que confíes y que ya tenga el commit. Puede ser un clon normal, uno bare u otro worktree.
- Git 2.32 o posterior, y un token de API que solo tenga el alcance `read` para la app.

## Prepáralo

```sh
export PULSO_API_TOKEN=pat_...
npx @vdymirlabs/pulso-cli checkout prepare --endpoint https://pulso.example.invalid --app APP_ID \
  --file diagnostic.json --repository ~/code/shop --lang es
```

`--file` es un [diagnóstico](issue-diagnostics.es.md) que descargaste, o la respuesta completa de `pulso_issue_diagnostic` que guardó un agente. Si usas `--issue ISSUE_ID` en su lugar, el comando se lo pide al servidor, y `--occurrence ID` elige el caso.

```text
Commit 8f464ccac3c332167104310e84ac399df933edea
Árbol 2b1f0c6f6f7d1f3b5a7f0d8f3f8e0f5f0b6f2a11
Repositorio https://example.invalid/shop (remoto origin)
Confirmado por releaseId: checkout-2.4.0
Código /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB/source
214 archivos, iguales que en el commit. No se instaló ni se ejecutó nada.
No es un sandbox: el código que ejecutes ahí puede acceder a tu máquina.
Bórralo con: pulso checkout remove --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB
```

De forma predeterminada crea la carpeta en el directorio temporal del sistema. Elige otra con `--dir`: no debe existir todavía ni estar dentro de un repositorio. `--json` muestra la evidencia con `directory` y `source`.

## Cómo decide qué código es

Quien puede enviar un error o darte un archivo puede escribir cualquier cosa en un diagnóstico, así que este solo indica qué consultar:

1. El diagnóstico debe tener un único commit (`resolved`). Nunca se usa un commit que Pulso solo deduce de la build.
2. Se vuelve a preguntar al [registro](release-registry.es.md) por cada `deploymentId`, `releaseId` y `updateId` de la ocurrencia. Todos los registrados deben llevar a ese commit y a ese repositorio.
3. Un remoto de `--repository` debe ser ese repositorio, por HTTPS o SSH. La dirección del diagnóstico solo se compara, nunca se abre.
4. El commit debe estar en tu clon, con su SHA completo. El comando no lo trae por ti.
5. Cada archivo que escribe se compara con el commit.

Si un paso falla, dice por qué, no deja nada y termina con el código 2. Nunca toma el commit más cercano, una rama ni una etiqueta.

| Mensaje                              | Qué hacer                                                                                                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| No se conoce el commit               | Registra la versión y declárala en la app. Los errores de versiones anteriores siguen sin commit, a menos que también las registres |
| Se registró sin un repositorio único | Envía `repository` al registrar. Para corregir una versión anterior, [bórrala y regístrala otra vez](release-registry.es.md)        |
| El registro no confirma el commit    | La versión se registró de nuevo o alguien editó el archivo. Descarga otra vez el diagnóstico                                        |
| Ningún remoto de --repository es …   | Usa un clon de ese repositorio. Si el tuyo es una copia en la que confías, añade la dirección como remoto con `git remote add`      |
| No tiene el commit                   | Ejecuta `git fetch` en tu clon. En CI, usa `fetch-depth: 0`                                                                         |

## Evidencia

Junto a `source`, `pulso-checkout.json` dice qué código es. No contiene rutas locales, así que puedes guardarlo con los resultados de una [reproducción](issue-reproduction.es.md):

```json
{
  "format": "pulso.source-checkout",
  "version": 1,
  "status": "ready",
  "createdAt": 1798495700000,
  "app": "APP_ID",
  "issueId": "ISSUE_ID",
  "occurrenceId": "OCCURRENCE_ID",
  "repository": "https://example.invalid/shop",
  "commitSha": "8f464ccac3c332167104310e84ac399df933edea",
  "treeSha": "2b1f0c6f6f7d1f3b5a7f0d8f3f8e0f5f0b6f2a11",
  "releaseIds": ["checkout-2.4.0"],
  "matchedBy": ["releaseId"],
  "files": 214,
  "notIncluded": { "submodules": 0, "lfsFiles": 0 }
}
```

`treeSha` identifica el contenido de todos los archivos. Comprueba más tarde que nadie los cambió:

```sh
npx @vdymirlabs/pulso-cli checkout verify --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --lang es
```

Termina con 0 si son los mismos y con 2 si no. No mira dentro de lo que excluye `.gitignore`, como `node_modules`: solo dice cuántos elementos hay.

## Bórralo

```sh
npx @vdymirlabs/pulso-cli checkout remove --dir /tmp/pulso-checkout-8f464ccac3c3-Q2x9aB --lang es
```

Solo borra carpetas que creó `prepare`. Si cambiaste algo en el checkout, pide `--force`, y si dejaste otros archivos junto a `source`, no lo borra.

## En CI

[`issue-checkout.yml`](../examples/issue-checkout/.github/workflows/issue-checkout.yml) prepara el checkout de una incidencia en GitHub Actions, guarda la evidencia y borra el código. Añade tus pasos donde se indica, sin el token de Pulso.

## Qué aísla y qué no

- **Tu clon no cambia.** Git solo lo lee. El checkout tiene su propio repositorio, sin remotos, historial ni credenciales, y solo tu usuario puede abrir su carpeta.
- **Al prepararlo no se ejecuta código.** Git ignora tu configuración y la del clon: hooks, filtros, monitores de archivos y gestores de credenciales. Solo conserva `safe.directory`, y no descarga nada.
- **No es un sandbox.** Instalar dependencias o ejecutar el proyecto ahí ejecuta código con tus permisos: puede leer tus archivos, usar la red y cambiar el checkout. Si no confías en el código, hazlo en un contenedor, una máquina virtual o un trabajo de CI sin secretos.
- **`verify` detecta accidentes, no ataques.** El código que se ejecutó en el checkout también pudo cambiar la evidencia. Si eso importa, prepara otro.
- **Faltan algunas cosas.** Los submódulos son carpetas vacías y los archivos de Git LFS son punteros. `notIncluded` los cuenta. No hay dependencias, archivos `.env` ni nada más que no esté en el commit.
- **Los archivos son byte a byte los del commit.** No se aplican las reglas de fin de línea, codificación ni filtros de `.gitattributes`.
- **Los enlaces no pueden llevar fuera.** Se rechaza un commit con un enlace simbólico a un lugar fuera del checkout.
- **Demuestra el commit, no la build.** El registro dice lo que declaró CI. Pulso no comprueba que la app se compilara de verdad desde ese commit.

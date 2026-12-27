# Contribuir a Pulso

[English](CONTRIBUTING.md) · Español

Gracias por ayudar a mejorar Pulso. Esta guía explica cómo proponer un cambio y qué necesita un pull request para poder integrarse. Las convenciones completas de código, ejemplos y herramientas están en [AGENTS.md](AGENTS.md), y valen tanto para personas como para agentes de IA.

## Antes de empezar

- **Arreglos pequeños**, como erratas, enlaces rotos o un test que falla, pueden ir directamente a un pull request.
- **Funcionalidades y cambios de comportamiento** necesitan antes un issue. Describe el problema y las plataformas afectadas, para acordar el diseño antes de escribir código para cinco SDK.
- **Los problemas de seguridad** no se reportan en un issue público, un pull request ni una discusión. Sigue la [política de seguridad](SECURITY.es.md).

## Preparar el entorno

Usa Bun 1.5 o superior.

```sh
bun install
bun run --filter @vdymirlabs/pulso-server seed   # datos de demostración simulados, opcional; con `--scale 0.1` crea una demo pequeña en un segundo
bun run dev                            # API y panel compilado en http://localhost:4318
bun run dev:dashboard                  # panel con recarga en caliente
```

Los SDK nativos necesitan sus propias herramientas: Xcode para Swift, JDK 17 y Gradle para Kotlin y Kotlin Multiplatform, y Flutter para Dart.

## Reglas para todo cambio

1. **Primero el protocolo.** Una funcionalidad del servidor debe funcionar con todos los SDK. Cambia `protocol/` antes que los clientes y mantén a la par los SDK de JavaScript, Swift, Kotlin, Flutter y Kotlin Multiplatform.
2. **Los contratos públicos no cambian sin avisar.** Las rutas, los códigos de estado, la forma del JSON y las firmas de los SDK son públicos. Una refactorización debe pasar los tests existentes sin modificarlos. Señala en el pull request cualquier cambio de contrato intencionado.
3. **Privacidad por defecto.** Condiciona la recogida de datos al consentimiento en todos los clientes. Analítica, crashes y rendimiento son interruptores separados. Los clientes solo usan claves públicas (`pk_...`) y nunca envían el token de administración.
4. **Los ejemplos son código.** Los fragmentos de `docs/`, `README*`, `skills/` y `packages/mcp` deben coincidir con la API actual. Si cambias una API pública, actualiza el ejemplo correspondiente de `examples/` en el mismo commit y compílalo.
5. **Los archivos generados no se editan a mano.** Regenéralos con su generador, por ejemplo `bun protocol/events.mjs` para `examples/generated/`.
6. **Solo valores de ejemplo.** Usa `pk_demo` y `https://example.invalid` en documentación, tests y ejemplos. Nunca subas claves, tokens ni datos personales reales.
7. **Dos idiomas.** El código, los comentarios, los mensajes de commit y la documentación principal van en inglés. Si cambias un documento que tiene versión en español (`*.es.md`), actualiza ambos. Los textos del panel pasan por `tr("English", "Español")`.

## Commits

- `main` está protegida. Todo cambio entra mediante un pull request que pase la CI, y los pull requests se fusionan con squash en un solo commit.
- Un pull request por funcionalidad o corrección. No mezcles cambios que no estén relacionados, y envía los cambios que solo tocan el formato en su propio pull request.
- Escribe el asunto en inglés y en imperativo, por ejemplo `Count trial conversions as new paid subscriptions`.
- Usa el cuerpo para explicar por qué hace falta el cambio, no solo qué cambia.
- Añade un test que falle sin la corrección y pase con ella.
- `bun install` activa un hook de pre-commit que rechaza los archivos de texto de más de 20 KB. Los que ya eran más grandes se pueden editar, pero no crecer. Consulta [AGENTS.md](AGENTS.md#file-size-limit).

## Verificar

Ejecuta las comprobaciones de lo que hayas tocado:

| Área                                    | Comando                                                                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Servidor, panel, SDK de JavaScript, MCP | `bun fmt && bun run typecheck && bun run lint && bun run test`                                                                   |
| Validadores y esquemas del protocolo    | `bun protocol/generate.mjs --check`                                                                                              |
| Helpers de eventos tipados              | `bun protocol/events.mjs --check`                                                                                                |
| SDK de Swift                            | `swift test --package-path sdks/swift`                                                                                           |
| SDK de Kotlin                           | `sdks/kotlin/gradlew -p sdks/kotlin test`                                                                                        |
| SDK de Kotlin Multiplatform             | `sdks/kotlin/gradlew -p sdks/kotlin-multiplatform jvmTest compileKotlinIosSimulatorArm64`                                        |
| SDK de Flutter                          | `(cd sdks/flutter && flutter analyze && flutter test)`                                                                           |
| Formato en la red                       | `PULSO_CAPTURE=/tmp/swift.json swift test --package-path sdks/swift`, y después `bun protocol/conformance/check.mjs /tmp/*.json` |

La CI ejecuta las mismas comprobaciones en cada pull request. Después de un merge, `main` solo las repite si sus archivos son distintos de los que probó el pull request. Los tags de versión siempre ejecutan todas las comprobaciones. El lint no admite avisos. Corrige lo que señale en el código. Si una regla no aplica a una línea concreta, desactívala solo en esa línea y explica el motivo.

## Pull requests

Un pull request debe incluir:

- Qué cambia y por qué, con un enlace al issue que resuelve.
- Los comandos de verificación que ejecutaste y los que no pudiste ejecutar.
- Capturas en inglés y en español si cambia algo visible del panel.
- Un aviso si cambia el protocolo, una ruta pública o la firma de un SDK.

Cada pull request debe centrarse en un solo cambio. Los cambios grandes se revisan mejor como una serie de pull requests más pequeños.

## Dependencias y workflows

Toda dependencia de ejecución llega a los usuarios, así que la auditoría de publicación solo acepta las dependencias que figuran para cada paquete en `ALLOWED_DEPENDENCIES`, en `.github/ci/release.mjs`. Los paquetes propios de Pulso (`@vdymirlabs/pulso*`) siempre se aceptan. Para añadir una dependencia de ejecución (`dependencies` u `optionalDependencies`) a un paquete publicado:

1. Antes que una dependencia nueva, prefiere lo que ofrece la plataforma o un poco de código propio.
2. Revisa el paquete: quién lo mantiene, cada cuánto y desde cuándo publica versiones, sus propias dependencias, sus scripts de instalación y su tamaño.
3. Añádelo con `bun add` en la carpeta del paquete. `bunfig.toml` solo deja que Bun elija versiones publicadas hace al menos tres días.
4. Añade su nombre a la entrada del paquete en `ALLOWED_DEPENDENCIES` en el mismo pull request, y explica en el pull request por qué hace falta.
5. Ejecuta `bun run --filter @vdymirlabs/pulso build` y después `bun .github/ci/release.mjs pack "$(mktemp -d)"` para auditar los paquetes igual que al publicar.

Las dependencias de desarrollo no se distribuyen y no necesitan entrada.

Si cambias un archivo de `.github/workflows`, ejecuta [zizmor](https://docs.zizmor.sh) y corrige lo que encuentre. Fija cada action al SHA completo de un commit, con su versión en un comentario, mantén el permiso predeterminado `contents: read` y concede más solo al job que lo necesite. Si un hallazgo no aplica a una línea concreta, ignóralo solo en esa línea y explica el motivo, como hacen las líneas de caché de Gradle y Flutter en `platforms.yml`.

```sh
uvx zizmor .github/workflows
```

## Publicar una versión

Los mantenedores publican Pulso etiquetando un commit de `main`. El job `release` de `.github/workflows/platforms.yml` compila, audita y atestigua los archivos, y después crea un borrador de versión en GitHub. Consulta [Verifica las versiones de Pulso](SECURITY.es.md#verifica-las-versiones-de-pulso) para ver qué contiene una versión.

1. **Cambia la versión en todos los sitios.** Pon la versión nueva, por ejemplo `1.2.3`, en cada `packages/*/package.json` y en cada archivo de `VERSION_SOURCES` en `.github/ci/release.mjs`. Entre ellos están los clientes de JavaScript, Swift, Kotlin, Flutter y Kotlin Multiplatform, sus archivos de compilación, el podspec y el servidor MCP. La comprobación enumera cada archivo que todavía no coincide:

   ```sh
   bun .github/ci/release.mjs check --tag v1.2.3
   bun run --filter @vdymirlabs/pulso build
   bun .github/ci/release.mjs pack "$(mktemp -d)"
   ```

2. **Integra el cambio de versión mediante un pull request**, como cualquier otro cambio.
3. **Etiqueta el commit integrado en `main` y sube la etiqueta.** Se recomiendan etiquetas firmadas. El workflow rechaza las etiquetas cuyo commit no está en `main` o cuya versión no coincide con la de los paquetes:

   ```sh
   git fetch origin main
   git tag -s v1.2.3 origin/main -m "Pulso v1.2.3"
   git push origin v1.2.3
   ```

4. **Aprueba el entorno `release`** cuando pasen todas las comprobaciones de las plataformas. El job `github-release` crea un borrador de versión con notas generadas y todos los archivos.
5. **Revisa el borrador y publícalo.** Comprueba que tiene once archivos `.tgz`, `platform-sources.zip`, los dos archivos Compose, `source.spdx.json` y `SHA256SUMS`, verifícalos como lo haría un usuario, edita las notas y publica la versión en GitHub o con `gh release edit v1.2.3 --repo Vdymir/pulso --draft=false`.
6. **Aprueba el entorno `npm`**, solo si la publicación en npm está activada. Este job empieza a la vez que el borrador, así que apruébalo después de revisar el borrador: una versión publicada en npm no se puede reemplazar.
7. **Aprueba el entorno `image`**, solo si la publicación de imágenes está activada y también después de revisar el borrador. El job `publish-image` empieza cuando las dos arquitecturas están compiladas y probadas. Publica `1.2.3`, `1.2` y `latest`, cada una también con `-native`, y mueve `latest` de inmediato, así que publica antes la versión. El resumen del job muestra los digests.

Si el workflow falla antes de publicar nada, borra la etiqueta (`git push origin :refs/tags/v1.2.3` y `git tag -d v1.2.3`), corrige el problema mediante un pull request y etiqueta el nuevo commit. Cuando una versión ya está publicada en GitHub o en npm, nunca muevas su etiqueta. Publica una versión nueva.

### Configuración inicial

- **Limita quién puede crear etiquetas de versión.** En **Settings → Rules → Rulesets**, añade un ruleset de etiquetas para `v*` que active **Restrict creations**, **Restrict updates** y **Restrict deletions**, con solo los mantenedores en la lista de excepciones (bypass list).
- **Protege los entornos `release`, `npm` e `image`.** En **Settings → Environments**, configura **Required reviewers** en cada uno y limita sus ramas y etiquetas de despliegue al patrón de etiqueta `v*`.
- **Publicación de confianza de npm.** Cada uno de los once paquetes `@vdymirlabs/pulso*` confía en GitHub Actions para ejecutar `npm publish` desde el repositorio `Vdymir/pulso`, el workflow `platforms.yml` y el entorno `npm`. Además, cada uno exige la verificación en dos pasos y no admite tokens. npm solo añade un trusted publisher a un paquete que ya existe, así que la primera versión de un paquete nuevo se publica a mano, antes de aprobar el entorno `npm`, que se salta las versiones que npm ya tiene. Hazlo desde una cuenta de npm con verificación en dos pasos:

  ```sh
  # el .tgz del borrador de versión verificado; npm solo genera la procedencia en la CI
  npm publish vdymirlabs-pulso-nuevo-1.2.3.tgz --access public --provenance=false
  npm trust github @vdymirlabs/pulso-nuevo --file platforms.yml --repo Vdymir/pulso --env npm --allow-publish
  npm access set mfa=publish @vdymirlabs/pulso-nuevo
  ```

  Nunca guardes un token de npm en el repositorio.

- **La publicación en npm está activa** mientras la variable del repositorio `NPM_PUBLISH` valga `true`. Dale el valor `false` para pausarla y `true` para reanudarla:

  ```sh
  gh variable set NPM_PUBLISH --body true --repo Vdymir/pulso
  ```

- **La publicación de imágenes está activada** mientras la variable del repositorio `IMAGE_PUBLISH` valga `true`. Ponla en `false` para pausarla. En un repositorio nuevo, protege el entorno `image` antes de activarla: si no existe, GitHub lo crea sin revisores.

  ```sh
  gh variable set IMAGE_PUBLISH --body true --repo Vdymir/pulso
  ```

  La primera publicación de un paquete nuevo puede fallar con `permission_denied: write_package`, porque GitHub todavía lo está creando cuando llega la segunda arquitectura. Repite el job que falló y aprueba `image` otra vez. Después comprueba en **Packages → pulso → Package settings** que el paquete sea público.

## Reportar un bug

Indica el SDK y su versión, la plataforma y la versión del sistema operativo, la versión del servidor de Pulso y los pasos para reproducir el problema. Antes de publicar logs o capturas, oculta las claves, los tokens y los identificadores de usuario.

## Licencia

Al contribuir, aceptas que tus contribuciones se publiquen con la [licencia MIT](LICENSE).

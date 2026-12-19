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
bun run --filter @pulso/server seed   # datos de demostración simulados, opcional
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

La CI ejecuta las mismas comprobaciones en cada push y cada pull request. El lint no admite avisos. Corrige lo que señale en el código. Si una regla no aplica a una línea concreta, desactívala solo en esa línea y explica el motivo.

## Pull requests

Un pull request debe incluir:

- Qué cambia y por qué, con un enlace al issue que resuelve.
- Los comandos de verificación que ejecutaste y los que no pudiste ejecutar.
- Capturas en inglés y en español si cambia algo visible del panel.
- Un aviso si cambia el protocolo, una ruta pública o la firma de un SDK.

Cada pull request debe centrarse en un solo cambio. Los cambios grandes se revisan mejor como una serie de pull requests más pequeños.

## Reportar un bug

Indica el SDK y su versión, la plataforma y la versión del sistema operativo, la versión del servidor de Pulso y los pasos para reproducir el problema. Antes de publicar logs o capturas, oculta las claves, los tokens y los identificadores de usuario.

## Licencia

Al contribuir, aceptas que tus contribuciones se publiquen con la [licencia MIT](LICENSE).

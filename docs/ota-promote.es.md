# Promueve una actualización OTA de Expo

[English](ota-promote.md) · Español · [Actualizaciones OTA de Expo](ota.es.md) · [Valida una actualización](ota-validate.es.md)

`pulso ota promote` publica en `production` el mismo export que probaste en `preview`. No exporta ni compila nada: compara cada archivo con lo que recibe `preview` y con el [informe de validación](ota-validate.es.md#informe-json), y firma otra vez la actualización para el nuevo canal. La clave se queda en tu máquina o en CI, y nunca llega a Pulso.

## Promueve

Necesitas la misma carpeta `dist` que publicaste en `preview`, no un export nuevo del mismo commit, y un token con los alcances `ota` y `releases`. Registra antes el export y tus builds nativas en el [registro de versiones](release-registry.es.md#exports-de-expo).

```sh
export PULSO_API_TOKEN=pat_…

# 1. Pruébalo: publica el export en preview
npx @vdymirlabs/pulso-cli ota publish --endpoint https://pulso.example.invalid --app APP_ID \
  --channel preview --private-key ../keys/private-key.pem --lang es

# 2. Valídalo para producción, con los resultados de las pruebas
npx @vdymirlabs/pulso-cli ota validate --endpoint https://pulso.example.invalid --app APP_ID \
  --channel production --private-key ../keys/private-key.pem \
  --release checkout-2.4.0 --evidence evidence --json --lang es > ota-report.json

# 3. Promuévelo
npx @vdymirlabs/pulso-cli ota promote --endpoint https://pulso.example.invalid --app APP_ID \
  --from preview --channel production --report ota-report.json --private-key ../keys/private-key.pem \
  --deployment 9382716450 --environment production --lang es
```

```text
Export 1bb0f9cb71b3e8a3313255aa8c027c0b4500655446837ac24a391fa58ae802b9
Commit 8f464ccac3c332167104310e84ac399df933edea · checkout-2.4.0
Verificada ios 1.0.0 → preview: 92cf7f32-3ffc-4ae7-b3b6-25e55e2f7c30
Archivos subidos: 0 de 31
Publicada ios 1.0.0 → production: 6f1c1d5e-3b1a-4c5e-9a53-0d6f7f2b8a10
Despliegue registrado: 9382716450
```

`--dry-run` lo comprueba todo y no cambia nada. `--platform`, `--dir`, `--project`, `--certificate` y `--key-id` funcionan como en `ota publish`, y `--message` sustituye el mensaje de la lista de actualizaciones. `--rollout 5` la ofrece antes al 5 % de producción: consulta la [distribución gradual](ota-rollouts.es.md). Si validaste una sola plataforma, promuévela con la misma `--platform`.

## Qué comprueba

Todo se comprueba antes del primer cambio. Si algo no coincide, dice qué es, sale con `1` y no publica nada.

| Qué                     | Debe cumplirse                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Informe                 | Pasó, abarca estas plataformas, es de esta app, este export y el canal de destino, y tiene menos de 24 horas                                                                                                                                      |
| Archivos                | El ID del export, con el SHA-256 de sus bundles y assets, es el del informe                                                                                                                                                                       |
| Origen                  | Lo que recibe ahora `--from`, para esa plataforma, versión de runtime y clave, tiene una firma válida y exactamente el mismo bundle y los mismos assets                                                                                           |
| Procedencia             | El informe confirmó el commit y la versión, y el registro sigue teniendo esa versión con este commit y este export                                                                                                                                |
| Destino                 | Las actualizaciones están activadas, `updates.url` es la de esta app, el certificado está registrado y vigente, y el registro tiene una build nativa con esa versión de runtime para el canal. La build solo puede faltar si el informe lo aceptó |
| Firma                   | Tu clave privada corresponde al certificado de la app, que verifica el nuevo manifiesto                                                                                                                                                           |
| Actualizaciones después | El destino no recibió ya este export y lo reemplazó más tarde                                                                                                                                                                                     |

El informe puede aceptar que falte otra evidencia con `--allow-missing`, como `rollback` la primera vez. No puede aceptar que falten `commit` o `release`.

La nueva actualización conserva la versión de runtime, los archivos y la configuración de la app del origen. Solo cambian su ID, su fecha, su canal y su firma. **La configuración es la que publicaste en `preview`**, así que una dirección de API de pruebas en `extra` o en el bundle también llegaría a producción. Si la configuración del proyecto es ahora distinta, `promote` avisa con los nombres de los campos. Usa la misma en los dos canales, y cambia solo `expo-channel-name`.

## Registra el despliegue

`--deployment` y `--environment` van juntos y son opcionales. Después de publicar, registran el despliegue con la versión, el export y el ID de cada actualización, para que luego sepas de dónde salió cada una. Pulso no deduce el ambiente a partir del canal.

## Si falla

Ejecuta otra vez el mismo comando, con el mismo `--deployment`:

- Lo que el destino ya recibe, o está distribuyendo, no se publica de nuevo, tampoco si se cortó la conexión y no sabes si llegó. El porcentaje se queda como está.
- Si solo faltó registrar el despliegue, el comando lo registra.
- Las dos plataformas se publican juntas, o no se publica ninguna.
- Si el servidor perdió un archivo, se sube desde tu export.
- Si el informe caducó, valida otra vez. No hace falta exportar ni repetir las pruebas.

Si desde entonces el destino pasó a otra actualización, repetir un trabajo antiguo no la deshace. El error da el comando `ota rollback` por si de verdad quieres volver.

## En CI

[examples/expo-ota](../examples/expo-ota/.github/workflows/ota-promote.yml) tiene un workflow de GitHub Actions que continúa el de [`ota validate`](ota-validate.es.md#en-ci). Toma el export de esa ejecución, lo publica en `preview`, espera la aprobación del entorno `production`, lo valida otra vez y lo promueve. Falla al empezar si ese entorno no tiene revisores obligatorios, porque GitHub no esperaría.

Usa el ID de la ejecución como `--deployment`, sin el número de intento, para que un trabajo repetido conserve el mismo. Deja que se ejecute una sola promoción a la vez, con `concurrency`: el servidor no bloquea el canal entre la comprobación y la publicación.

## Límites

- El informe no está firmado. `promote` vuelve a comprobar los archivos, el origen, el certificado y el registro, pero toma de él los resultados de las pruebas. Usa solo informes de tu propio CI.
- Solo se puede promover lo que el canal de origen recibe ahora. Si `preview` ya tiene un export más nuevo, promueve ese o publica este ahí otra vez. Una distribución abierta en `preview` debe terminar antes.
- No demuestra que alguien probara la actualización en `preview`, ni que funcione en una build de producción. La versión de runtime solo garantiza el mismo código nativo con la política `fingerprint`.

# Atribución de campañas

[English](attribution.md) · [Privacidad](privacy.es.md)

En **Analítica → Atribución** el panel muestra qué campañas traen usuarios y sesiones nuevas, y cuántos llegan a un evento de conversión. Pulso solo guarda cinco campos de campaña, los parámetros `utm_*` sin su prefijo: `source`, `medium`, `campaign`, `term` y `content`.

## Enviar campañas

Llama a `trackCampaign` cuando la app se abra desde un enlace. Cada SDK lee los parámetros `utm_*` por su cuenta y nunca envía ni guarda la URL.

```ts
import { campaignFromUrl } from "@vdymirlabs/pulso";

const campaign = campaignFromUrl(window.location.href); // página de entrada web o enlace profundo en React Native
if (campaign) pulso.trackCampaign(campaign);
```

```swift
.onOpenURL { url in
  if let campaign = PulsoCampaign(url: url) { Task { await pulso.trackCampaign(campaign) } }
}
```

```kotlin
PulsoCampaign.fromUrl(intent.data?.toString() ?: "")?.let(pulso::trackCampaign) // Android
```

```kotlin
PulsoCampaign.fromUrl(link)?.let(pulso::trackCampaign)                             // Kotlin Multiplatform
```

```dart
final campaign = PulsoCampaign.fromUri(uri);
if (campaign != null) pulso.trackCampaign(campaign);
```

También puedes pasar valores que ya tengas, por ejemplo de un referente de instalación o de un enrutador de enlaces: `pulso.trackCampaign({ source: "newsletter", medium: "email", campaign: "spring" })` en JavaScript, o `PulsoCampaign(source: "newsletter", medium: "email")` en los SDK nativos.

Todos los SDK aplican las mismas reglas antes de enviar:

- Solo se envían los cinco campos, como un evento `track` llamado `campaign_open`. No se le añaden las superpropiedades.
- Los valores se recortan y se cortan a 100 caracteres. Se descartan los que contienen `://`, `@`, `?`, `&` o `=`, para que no se cuele una URL, una consulta o un correo.
- No se envía nada si faltan fuente, medio y campaña a la vez, ni sin consentimiento de analítica.

El servidor vuelve a aplicar las mismas reglas y no guarda ninguna otra propiedad de `campaign_open`, así que también se limpian los eventos de SDK antiguos o de clientes HTTP directos.

## Modelos

| Modelo                      | Cuenta                                            | Se atribuye a                                                                                                                                                      |
| --------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Primer contacto del usuario | Usuarios cuya primera sesión empezó en el periodo | La primera campaña de esa primera sesión. Un usuario cuya primera sesión no tuvo campaña queda sin atribuir, aunque una sesión posterior llegue desde una campaña. |
| Sesión                      | Sesiones que empezaron en el periodo              | La primera campaña registrada en la sesión.                                                                                                                        |

La actividad anónima sigue al usuario tras `identify`, así que una campaña vista antes de iniciar sesión cuenta para el usuario identificado. Con un evento de conversión, una sesión convierte cuando el evento ocurre en ella, y un usuario nuevo convierte cuando el evento ocurre durante o después de su primera sesión.

Los valores desconocidos nunca se descartan. Una campaña sin el campo agrupado aparece como **Fuente desconocida** (o medio, etc.), cada fuente se muestra tal como llegó y las sesiones sin campaña aparecen como **Directo o sin atribuir**.

## API

Los miembros y los tokens de API con permiso `read` sobre la app pueden leer el informe:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/attribution?days=30&model=first_user&by=source&goal=purchase_completed"
```

| Parámetro | Valores                                                    | Por defecto  |
| --------- | ---------------------------------------------------------- | ------------ |
| `model`   | `first_user`, `session`                                    | `first_user` |
| `by`      | `source`, `medium`, `campaign`, `term`, `content`          | `source`     |
| `goal`    | Nombre opcional de un evento `track`, hasta 120 caracteres | Ninguno      |
| `days`    | De 1 a 365                                                 | 30           |

La respuesta tiene la misma forma que en la [versión en inglés](attribution.md#api). `value: null` es una campaña sin el campo agrupado. `converted` y `rate` son `null` sin objetivo. Se devuelven como mucho 100 filas, de más a menos frecuente; `otherRows` indica cuántas quedaron fuera.

## Privacidad

Los datos de campaña viven en eventos y sesiones de analítica normales, así que los [controles de privacidad](privacy.es.md) se aplican sin cambios: consentimiento en cada SDK, depuración en el servidor, periodo de retención de analítica, exportación y borrado de un usuario.

# Atribución de campañas

[English](attribution.md) · [Privacidad](privacy.es.md)

En **Comportamiento → Atribución** el panel muestra qué campañas traen usuarios y sesiones nuevas, y cuántos llegan a un evento de conversión. Pulso solo guarda cinco campos de campaña, los parámetros `utm_*` sin su prefijo: `source`, `medium`, `campaign`, `term` y `content`.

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

El servidor vuelve a aplicar las mismas reglas y no guarda ninguna otra propiedad de `campaign_open`, así que también se limpian los eventos de SDK antiguos o de clientes HTTP directos. Los informes leen igual los eventos guardados antes de esas reglas: un `campaign_open` solo cuenta si fuente, medio o campaña tiene un valor que las reglas conservan (un número guardado por un cliente antiguo se lee como texto), y los booleanos, objetos y valores vacíos cuentan como ausentes. Un `campaign_open` sin ningún valor así se ignora: cuenta el siguiente válido de la sesión o, si no hay ninguno, la sesión es directa.

## Modelos

El panel ofrece el primer modelo como **usuarios nuevos, por su primera campaña** y el segundo como **sesiones, por la campaña que contienen**.

| Modelo                      | Cuenta                                            | Se atribuye a                                                                                                                                                      |
| --------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Primer contacto del usuario | Usuarios cuya primera sesión empezó en el periodo | La primera campaña de esa primera sesión. Un usuario cuya primera sesión no tuvo campaña queda sin atribuir, aunque una sesión posterior llegue desde una campaña. |
| Sesión                      | Sesiones que empezaron en el periodo              | La primera campaña registrada en la sesión.                                                                                                                        |

La actividad anónima sigue al usuario tras `identify`, así que una campaña vista antes de iniciar sesión cuenta para el usuario identificado. Con un evento de conversión, una entrada convierte cuando el evento ocurre desde su campaña y dentro de su ventana, las mismas [ventanas](#ventanas) que usa la tabla de conversión: por defecto, en la misma sesión en el modelo de sesión y en 30 días en el de primer contacto. Un objetivo anterior a la campaña nunca cuenta, ni siquiera en la misma sesión. Con el mismo objetivo y la misma ventana, las dos tablas cuentan las mismas conversiones.

Los valores desconocidos nunca se descartan. Una campaña sin el campo agrupado aparece como **Fuente desconocida** (o medio, etc.), cada fuente se muestra tal como llegó y las sesiones sin campaña aparecen como **Directo o sin atribuir**.

## API

Los miembros y los tokens de API con permiso `read` sobre la app pueden leer el informe:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/attribution?days=30&model=first_user&by=source&goal=purchase_completed"
```

| Parámetro    | Valores                                                    | Por defecto                                          |
| ------------ | ---------------------------------------------------------- | ---------------------------------------------------- |
| `model`      | `first_user`, `session`                                    | `first_user`                                         |
| `by`         | `source`, `medium`, `campaign`, `term`, `content`          | `source`                                             |
| `goal`       | Nombre opcional de un evento `track`, hasta 120 caracteres | Ninguno                                              |
| `windowDays` | Días enteros de 1 a 365                                    | 30 para `first_user`, la misma sesión para `session` |
| `days`       | De 1 a 365                                                 | 30                                                   |

La respuesta tiene la misma forma que en la [versión en inglés](attribution.md#api). `value: null` es una campaña sin el campo agrupado. `converted` y `rate` son `null` sin objetivo. Se devuelven como mucho 100 filas, de más a menos frecuente; `otherRows` indica cuántas quedaron fuera.

## Conversión e ingresos por campaña

Bajo la tabla de atribución, **Conversión e ingresos por campaña** muestra, para el evento de conversión que elijas, qué pasó después de cada campaña en cualquiera de los dos modelos. Cada fila es una combinación de fuente, medio y campaña (`—` marca un campo que falta), ordenada por usuarios atribuidos, más una fila **Directo o sin atribuir** para las entradas sin campaña.

| Columna              | Significado                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Usuarios             | Usuarios atribuidos. En el modelo de sesión, los usuarios distintos detrás de las sesiones de la fila.                      |
| Sesiones             | Solo en el modelo de sesión: sesiones atribuidas.                                                                           |
| Con conversión       | Usuarios (primer contacto) o sesiones (modelo de sesión) con el evento objetivo dentro de su ventana, junto al denominador. |
| Conversión (IC 95 %) | Conversiones divididas por el denominador, con un intervalo de Wilson al 95 %.                                              |
| Frente al total      | Diferencia con la tasa de todos los usuarios o sesiones del periodo, en puntos porcentuales.                                |
| Ingresos netos       | Ingresos de producción de RevenueCat dentro de la ventana, netos de reembolsos.                                             |
| Usuarios de pago     | Usuarios cuyos ingresos netos dentro de la ventana son mayores que cero.                                                    |
| Ingresos por usuario | Ingresos netos divididos por los usuarios atribuidos.                                                                       |

### Ventanas

Cada entrada tiene un ancla: el momento de su primer `campaign_open`, o el inicio de la sesión si no tiene campaña. Los eventos objetivo y los ingresos cuentan desde el ancla hasta el final de la ventana, ambos incluidos.

| Modelo                      | Ventana por defecto                                                 | Con `windowDays`                                                       |
| --------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Primer contacto del usuario | 30 días después del ancla, en cualquier sesión del usuario          | Esos días después del ancla                                            |
| Sesión                      | La misma sesión: desde el ancla hasta el último evento de la sesión | Esos días después del ancla, en cualquier sesión posterior del usuario |

La ventana puede terminar después del periodo elegido, así que los usuarios y sesiones recientes han tenido menos tiempo para convertir que los antiguos.

### Reglas

- Un evento objetivo o una compra anterior a la campaña nunca se le atribuye, ni siquiera en la misma sesión.
- Un usuario cuenta una vez por fila. En el modelo de sesión, un usuario con sesiones de dos campañas cuenta en las dos filas, y una compra dentro de ambas ventanas cuenta en las dos filas, pero una sola vez en cada una.
- Las filas con menos de 30 usuarios se marcan como **muestra pequeña**: su intervalo es demasiado amplio para ordenarlas frente a otras filas.
- La tabla describe lo que pasó después de cada campaña. No muestra que una campaña causara una conversión; los usuarios que llegan desde campañas distintas también se diferencian en otras cosas.

### Qué se excluye

- Los ingresos de sandbox y los eventos de RevenueCat que no están ligados a un usuario de Pulso.
- Las campañas posteriores a la primera de una sesión, y los campos `term` y `content`, por los que la tabla de conversión no agrupa.
- Los eventos objetivo de otras apps, los eventos `screen` y los eventos fuera de la ventana.

Si la app no tiene ningún ingreso de producción de RevenueCat, las columnas de ingresos quedan vacías (`null` en la API) en lugar de cero. Sin objetivo, las columnas de conversión quedan vacías, y una fila sin usuarios ni sesiones no tiene tasa en lugar de 0 %.

### API de conversión

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/attribution/conversion?days=30&model=first_user&goal=purchase_completed&windowDays=7"
```

| Parámetro    | Valores                                                    | Por defecto                                          |
| ------------ | ---------------------------------------------------------- | ---------------------------------------------------- |
| `model`      | `first_user`, `session`                                    | `first_user`                                         |
| `goal`       | Nombre opcional de un evento `track`, hasta 120 caracteres | Ninguno                                              |
| `windowDays` | Días enteros de 1 a 365                                    | 30 para `first_user`, la misma sesión para `session` |
| `days`       | De 1 a 365                                                 | 30                                                   |

La respuesta tiene la misma forma que en la [versión en inglés](attribution.md#conversion-api). `total`, `attributed` y `converted` cuentan usuarios en el modelo de primer contacto y sesiones en el de sesión. En el modelo de sesión se rellenan `sessions`, `convertedSessions` y `sessionConversion`, y `conversion` es la parte de los usuarios de la fila con al menos una sesión con conversión. `converters`, `conversion` y el `converted` general son `null` sin objetivo; `revenue`, `payingUsers` y `revenuePerUser` son `null` cuando `revenueTracked` es `false`. Se devuelven como mucho 100 filas de campaña; `otherRows` indica cuántas quedaron fuera.

## Privacidad

Los datos de campaña viven en eventos y sesiones de analítica normales, así que los [controles de privacidad](privacy.es.md) se aplican sin cambios: consentimiento en cada SDK, depuración en el servidor, periodo de retención de analítica, exportación y borrado de un usuario.

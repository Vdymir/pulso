# Privacidad y protección de datos

[English](privacy.md) · Español · [Referencia del SDK](sdk.es.md) · [Política de seguridad](../SECURITY.es.md)

Pulso se ejecuta en tu propio servidor, así que los datos personales que envían tus apps se quedan en un único archivo SQLite que controlas tú. Esta guía explica qué guarda Pulso, las capas que evitan que entren datos personales, cuánto tiempo conserva cada tipo de dato y cómo atender las solicitudes de acceso y de supresión.

## Qué guarda Pulso

Todo está en el archivo SQLite que indica `DATABASE_PATH`, `/data/pulso.db` en Docker. Cada fila pertenece a una app.

| Datos                     | Contenido                                                                                                                                                                                                                                                                                           | Ajuste de conservación |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Eventos                   | Nombre, hora, sesión, ID de usuario, ID anónimo, plataforma, versión de la app y propiedades                                                                                                                                                                                                        | `analyticsDays`        |
| Sesiones                  | Inicio, última actividad, duración, número de eventos y si la sesión terminó en crash                                                                                                                                                                                                               | `analyticsDays`        |
| Campañas                  | Fuente, medio, campaña, término y contenido de los eventos `campaign_open`. Nunca URL, referentes ni identificadores de clic                                                                                                                                                                        | `analyticsDays`        |
| Captura automática        | Solo si una app la activa: rutas de pantalla con los IDs reemplazados, versión y build de `app_installed` y `app_updated`, `fromBackground` de `app_opened`, y etiqueta, nombre `data-pulso`, ID del elemento y ruta de `element_clicked`. Nunca texto, URL, valores de campos ni otras propiedades | `analyticsDays`        |
| Perfiles de usuario       | ID de usuario, rasgos enviados con `identify`, primera y última actividad                                                                                                                                                                                                                           | `analyticsDays`        |
| Vínculos de IDs anónimos  | Qué IDs anónimos pertenecen a cada ID de usuario                                                                                                                                                                                                                                                    | `analyticsDays`        |
| Rendimiento               | Nombre de la métrica, valor, unidad y atributos                                                                                                                                                                                                                                                     | `analyticsDays`        |
| Respuestas a encuestas    | Mostrada, descartada o completada, las respuestas, ID de usuario, ID anónimo, sesión, plataforma y versión de la app                                                                                                                                                                                | `analyticsDays`        |
| Errores y crashes         | Tipo, mensaje, stack, etiquetas, datos extra, breadcrumbs e información del dispositivo. Las incidencias los agrupan y guardan contadores                                                                                                                                                           | `errorsDays`           |
| Feedback                  | Mensaje, email de contacto opcional, captura opcional y metadatos                                                                                                                                                                                                                                   | `feedbackDays`         |
| Capturas del feedback     | La imagen adjunta a un reporte de feedback                                                                                                                                                                                                                                                          | `screenshotDays`       |
| Ingresos                  | Eventos de RevenueCat: producto, precio, tienda, país, IDs de transacción y el webhook sin los atributos del suscriptor                                                                                                                                                                             | `revenueDays`          |
| Equipo del panel          | Emails y nombres de los miembros, hashes de contraseñas, sesiones y hashes de los tokens de API                                                                                                                                                                                                     | Hasta que lo borres    |
| Configuración de las apps | Nombres de las apps, claves públicas, secretos de webhooks, feature flags y source maps                                                                                                                                                                                                             | Hasta que lo borres    |
| Notificaciones de alertas | Nombre de la app, tipo de incidencia, mensaje limpio, origen y versión, porcentajes sin crashes, o totales de uso e ingresos, con su estado de envío                                                                                                                                                | 30 días                |
| Registro de actividad     | Acciones del panel y de la API: hora, email del miembro o nombre del token, dirección del cliente, destino y detalles                                                                                                                                                                               | 365 días               |

Pulso no guarda las direcciones IP de los usuarios de tus apps: no registra el tráfico de los SDK ni los webhooks. En el panel y en `/api`, el servidor usa la dirección de quien llama en memoria para frenar los inicios de sesión fallidos, y la guarda en el [registro de actividad](#registro-de-actividad) con cada intento de inicio de sesión y cada acción registrada. Tu proxy inverso puede seguir registrando direcciones, así que incluye sus logs en tu propio plan de conservación. Los SDK guardan en el dispositivo una cola, las preferencias de consentimiento y un ID anónimo, y también la última versión y build de la app si la captura automática del ciclo de vida está activa. En el SDK de JavaScript, `anonymousId: false` evita guardar el ID anónimo.

## Capas de privacidad

Cada capa limita lo que recibe la siguiente:

1. **Consentimiento en el SDK.** Analítica, crashes y rendimiento son interruptores separados, y rendimiento también requiere analítica. Al revocar uno se descartan sus datos pendientes en el dispositivo.
2. **Filtrado en el SDK.** Antes de enviar, los SDK sustituyen los valores de las claves sensibles y ocultan emails, tokens Bearer y secretos en URLs.
3. **Limpieza en el servidor.** Antes de guardar, el servidor aplica las mismas reglas y algunas más, para todos los clientes.
4. **Conservación.** Cada app puede borrar datos automáticamente tras el plazo que elijas.
5. **Supresión y exportación.** Puedes borrar o descargar todo lo que se guarda sobre un usuario.

### Consentimiento y filtrado en cada SDK

| SDK                  | Consentimiento                                                                                           | Filtrado                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| JavaScript           | Opción `consent: { analytics, crashes, performance }`, `setConsent({ ... })`                             | Activado por defecto. `redact: false` lo desactiva |
| Swift                | `configureConsent(analytics:crashes:performance:)`, `setConsent(_:)`                                     | Siempre activado                                   |
| Android (Kotlin)     | `configureConsent(analytics, crashes, performance)`, `setConsent(granted)`                               | Siempre activado                                   |
| Kotlin Multiplatform | `configureConsent(analytics, crashes, performance)`, `setConsent(value)`                                 | Siempre activado                                   |
| Flutter              | `Pulso.create(consent: ...)`, `configureConsent(analytics:, crashes:, performance:)`, `setConsent(bool)` | Siempre activado                                   |

Los SDK nativos guardan el consentimiento y lo conceden todo por defecto. Si tu app necesita consentimiento previo, desactiva la recogida antes de registrar nada o crea el cliente solo después del consentimiento. Consulta las [opciones de privacidad del SDK](sdk.es.md#privacidad-y-control-de-volumen) y los [límites del consentimiento](integraciones.md#tipos-entornos-y-consentimiento).

## Limpieza en el servidor

La limpieza está activada por defecto en todas las apps. Antes de guardar eventos, reportes de error (mensaje, stack, datos extra, breadcrumbs y etiquetas), rasgos de `identify`, información del dispositivo y metadatos del feedback, Pulso sustituye:

| Encuentra                                                                                                                                                                                                                                                   | Lo guarda como      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Emails dentro de un texto                                                                                                                                                                                                                                   | `[email]`           |
| Tokens Bearer                                                                                                                                                                                                                                               | `Bearer [redacted]` |
| Valores de `token`, `key`, `password`, `secret`, `access_token` y `api_key` en la query de una URL                                                                                                                                                          | `?token=[redacted]` |
| JSON Web Tokens                                                                                                                                                                                                                                             | `[jwt]`             |
| Números de tarjeta que superan el algoritmo de Luhn y empiezan por un prefijo de tarjeta conocido                                                                                                                                                           | `[card]`            |
| Cualquier valor bajo una clave que contenga `password`, `passwd`, `token`, `authorization`, `cookie`, `secret`, `apikey`, `email`, `phone` o `creditcard`, sin distinguir mayúsculas. `api_key`, `api-key`, `credit_card` y `credit-card` también coinciden | `[redacted]`        |
| Cualquier valor bajo una clave que contenga una de las claves extra de la app                                                                                                                                                                               | `[redacted]`        |

La lista de claves es la misma que usan los SDK, así que limpiar datos que un SDK ya filtró no cambia nada. La limpieza en el servidor también protege los datos de versiones antiguas de los SDK, de los clientes de JavaScript configurados con `redact: false` y de quien llame a la API HTTP directamente.

Algunos valores se conservan a propósito:

- Los identificadores `id`, `userId`, `anonymousId`, `externalId` y `sessionId`, para que los eventos sigan unidos a sus usuarios y sesiones. Usa IDs internos opacos como ID de usuario, nunca emails: Pulso guarda los IDs tal como llegan.
- El mensaje del feedback y el email de contacto que la persona escribió en el formulario, porque decidió enviarlos. Pide que no incluyan datos personales en el feedback y revisa las capturas antes de compartirlas.

La limpieza se aplica a los datos que llegan a partir de ahora. No reescribe los datos ya guardados.

> **Cambio de comportamiento.** Si una de tus apps de JavaScript usa `redact: false`, ahora el servidor limpia igualmente sus datos. Para seguir guardando los datos de esa app tal como llegan, desactiva la limpieza en esa app.

### Claves extra y desactivar la limpieza

Abre la sección **Privacidad** de la app en el panel. Ahí puedes añadir claves extra, como `address` o `dni`, y desactivar la limpieza. Las claves extra coinciden con nombres de propiedades sin distinguir mayúsculas y como parte de un nombre más largo: `address` también coincide con `homeAddress` e `ipAddress`. Cada clave tiene entre 2 y 60 letras, dígitos, `_`, `.` o `-`, y una app admite hasta 50.

Desactiva la limpieza solo si necesitas los valores originales y tienes una base legal para guardarlos. Cambiar estos ajustes requiere el rol `admin` o un token de API con el alcance `manage`.

## Conservación

Por defecto no caduca nada. En la sección **Privacidad** de la app, elige cuánto tiempo conservar cada tipo de dato, o **Conservar siempre**. El panel ofrece los plazos más habituales. Desde la API puedes indicar cualquier número de días entre 7 y 3650, o `null` para conservar los datos hasta que los borres.

| Ajuste           | Borra                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `analyticsDays`  | Eventos, muestras de rendimiento y respuestas a encuestas por su fecha, y sesiones, perfiles de usuario y vínculos de IDs anónimos por su última actividad              |
| `errorsDays`     | Las ocurrencias de errores y crashes. Una incidencia se elimina cuando no le queda ninguna ocurrencia                                                                   |
| `feedbackDays`   | Los reportes de feedback, incluidos el mensaje, el email de contacto y la captura                                                                                       |
| `screenshotDays` | Solo la captura de cada reporte de feedback. El reporte se conserva                                                                                                     |
| `revenueDays`    | Los eventos de RevenueCat y los vínculos entre usuarios de RevenueCat y de Pulso. Cambia el histórico de ingresos, el MRR y los pagadores afectados por cada incidencia |

Pulso aplica los plazos en cuanto los guardas, al arrancar el servidor y después cada hora. El panel te pide confirmación antes de que un plazo más corto borre datos. Los datos borrados no se pueden recuperar desde Pulso y los gráficos solo muestran lo que queda, así que con un plazo de 90 días los primeros meses de un gráfico anual aparecen vacíos.

Puntos de partida, que debes adaptar a tu asesoría legal y a tus necesidades:

| Datos     | Sugerencia                                               | Motivo                                                                                                                               |
| --------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Analítica | 13 meses (395 días desde la API) o 730 días              | Permite comparar un mes con el mismo mes del año anterior                                                                            |
| Errores   | 90 días                                                  | Cubre varias versiones. Las incidencias resueltas rara vez necesitan ocurrencias más antiguas                                        |
| Feedback  | 365 días                                                 | Conserva el contexto de las peticiones abiertas                                                                                      |
| Capturas  | 30 días                                                  | Las capturas son lo que más probablemente muestra datos personales en pantalla                                                       |
| Ingresos  | Conservar, o más que tu periodo de facturación más largo | Defínelo solo si tu contabilidad lo permite. Con planes anuales, usa más de un año, como 730 días, para que el MRR los siga contando |

Pulso no es tu sistema contable. App Store, Google Play y RevenueCat guardan su propio registro de cada transacción.

## Solicitudes de acceso, portabilidad y supresión

Cuando alguien pida sus datos o su borrado, busca su ID de usuario: el ID que tu app pasa a `identify`. Las personas que nunca iniciaron sesión aparecen en **Usuarios** como `anon:` seguido de su ID anónimo.

En el panel, abre **Usuarios** y selecciona a la persona. **Descargar datos (JSON)** exporta todo lo que Pulso guarda sobre ella y **Eliminar datos de este usuario** lo borra tras confirmar su ID. Ambas acciones requieren el rol `admin` y quedan en el [registro de actividad](#registro-de-actividad) con un seudónimo en lugar del ID de usuario.

Para scripts, crea en **Acceso** un token de API con el alcance `manage`, limitado a la app y con una caducidad corta. Un token Bearer no necesita la cabecera CSRF del panel. Sustituye los valores de ejemplo y codifica el ID de usuario para URL si contiene caracteres reservados como `/` o espacios.

```sh
export PULSO_URL="https://example.invalid"
export PULSO_TOKEN="pat_..."
APP_ID="APP_ID"
USER_ID="user_123"

# Exportar: perfil, IDs anónimos, sesiones, eventos, errores, rendimiento, feedback, respuestas a encuestas y compras
curl -fsS "$PULSO_URL/api/apps/$APP_ID/users/$USER_ID/export" \
  -H "Authorization: Bearer $PULSO_TOKEN" -o "pulso-$USER_ID.json"

# Borrar: el cuerpo debe repetir el ID de usuario. Responde 204 No Content
curl -fsS -X DELETE "$PULSO_URL/api/apps/$APP_ID/users/$USER_ID" \
  -H "Authorization: Bearer $PULSO_TOKEN" -H "content-type: application/json" \
  -d "{\"confirm\":\"$USER_ID\"}"
```

La exportación incluye la actividad anónima del usuario antes de iniciar sesión. Las capturas del feedback aparecen como `has_screenshot` en lugar de la imagen. Un ID de usuario desconocido devuelve una exportación con listas vacías, así que revisa el ID si el archivo sale vacío. HTTP 403 indica que el token no tiene el alcance `manage` y HTTP 404, que la app no existe o queda fuera de las apps del token.

El borrado elimina los eventos, sesiones, errores, muestras de rendimiento, feedback, respuestas a encuestas, perfil, vínculos de IDs anónimos e ingresos locales del usuario, y recalcula las incidencias afectadas. No alcanza a las copias de seguridad, a los datos personales escritos en texto libre de otros registros, a los datos del dispositivo ni a los datos de RevenueCat. Si la app sigue enviando eventos de ese usuario, Pulso crea un perfil nuevo, así que deja de registrarlo también en la app. Para borrar sus datos en RevenueCat, usa las herramientas de borrado de RevenueCat.

Los mismos ajustes están disponibles en la API. Leerlos requiere el alcance `read`. Guardarlos requiere `manage`, recibe el objeto completo y devuelve cuántas filas se borraron en ese momento:

```sh
curl -fsS -X PUT "$PULSO_URL/api/apps/$APP_ID/privacy" \
  -H "Authorization: Bearer $PULSO_TOKEN" -H "content-type: application/json" \
  -d '{"scrub":true,"scrubKeys":["address"],"retention":{"analyticsDays":395,"errorsDays":90,"feedbackDays":365,"screenshotDays":30,"revenueDays":null}}'
```

## Registro de actividad

El registro de actividad guarda quién cambió qué en Pulso, así que contiene datos personales de tu equipo más que de los usuarios de tus apps:

- El email del miembro que actuó, o el nombre del token de API, y la dirección del cliente que vio el servidor. Detrás de un proxy inverso, esa dirección es la del proxy salvo que definas `TRUST_PROXY=1`.
- Emails de miembros en los detalles de las invitaciones y los cambios de miembros, y el email escrito en cada inicio de sesión fallido, que puede ser de alguien que no es miembro.
- Un seudónimo de cada usuario final cuyos datos se exportaron o borraron: `sha256:` seguido de los primeros 16 caracteres hexadecimales del hash SHA-256 del ID de usuario. No lleva sal, así que quien conozca el ID puede compararlo. Trátalo como un dato personal seudonimizado, no como un dato anónimo.

Nunca se registran contraseñas, tokens, cookies de sesión, enlaces de invitación ni secretos de webhooks. Las entradas se borran a los 365 días, al arrancar el servidor y después cada hora. Este plazo no sigue los ajustes de conservación de las apps. Eliminar a un miembro, borrar una app o borrar los datos de un usuario no elimina sus entradas, así que el registro puede demostrar que el borrado se hizo. Solo el propietario y los administradores pueden leer el registro. Consulta [Registro de actividad y Centro de seguridad](../SECURITY.es.md#registro-de-actividad-y-centro-de-seguridad) para ver la lista completa de acciones.

## RevenueCat

Los webhooks de RevenueCat incluyen `subscriber_attributes`, que pueden contener el email, el teléfono, el nombre y la dirección IP del cliente. Pulso no los usa, así que los descarta antes de guardar un webhook. Al arrancar, el servidor también los elimina de los webhooks que guardaron versiones anteriores.

## Datos borrados y copias de seguridad

Pulso activa `secure_delete` en SQLite, así que las filas borradas o caducadas se sobrescriben en el archivo de la base de datos en lugar de quedarse en páginas libres. Las copias de seguridad, las copias del archivo y las instantáneas del volumen hechas antes de un borrado siguen conteniendo esos datos. Define también un plazo de conservación para tus copias y recuerda que restaurar una copia antigua recupera los datos borrados.

Las [copias programadas](../apps/website/src/content/docs/es/docs/deploy.md#copias-de-seguridad) van rotando: con los valores por defecto, los datos borrados desaparecen de ellas a los 7 días. Las copias que guardes en otro sitio, y el archivo `pulso.db.before-restore-…` que deja una restauración, se quedan hasta que los borres.

## Tu responsabilidad

Pulso es una herramienta. Te ayuda a recoger menos datos, conservarlos menos tiempo y atender las solicitudes, pero cumplir el RGPD, la CCPA y leyes similares sigue siendo responsabilidad de quien opera el servidor y las apps. Eso incluye elegir una base legal, pedir consentimiento cuando haga falta, describir Pulso en tu política de privacidad, proteger el servidor y sus copias y responder a las solicitudes a tiempo. Consulta la [política de seguridad](../SECURITY.es.md) para proteger tu instalación.

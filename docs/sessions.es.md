# Línea de tiempo de una sesión

[English](sessions.md)

En **Analítica → Usuarios**, abre un usuario y elige una sesión, desde **Sesiones recientes** o desde cualquier fila de la línea de tiempo que tenga sesión. Pulso muestra entonces todo lo que el SDK de esa persona envió con ese ID de sesión, en el orden en que ocurrió: pantallas, eventos, errores controlados, crashes, mediciones de rendimiento y feedback. Los errores y crashes enlazan con su incidencia y el feedback con la bandeja de entrada.

Los miembros y tokens de API con el permiso `read` pueden consultar los mismos datos:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/users/$USER_ID/sessions?limit=30"
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/users/$USER_ID/sessions/$SESSION_ID?limit=500"
```

## Qué muestra una sesión

| Elemento     | Origen                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| Pantalla     | Eventos `screen`, con sus propiedades tras la limpieza en el servidor.                                   |
| Evento       | Eventos `track`, con sus propiedades tras la limpieza en el servidor.                                    |
| Error, crash | Errores enviados con el ID de sesión. Los informes con `fatal: true` aparecen como crashes.              |
| Rendimiento  | Mediciones `perf` con su valor y unidad.                                                                 |
| Feedback     | Feedback enviado con el ID de sesión: tipo y los primeros 120 caracteres. Nunca el correo ni la captura. |

Los elementos se ordenan por hora, y por origen e ID dentro del mismo milisegundo, así las páginas nunca se solapan ni saltan elementos. Cada página tiene como mucho 1000 elementos (500 por defecto). Si hay más, la respuesta incluye `next: { ts, key }`: pásalos como `afterTs` y `afterKey` para leer la página siguiente. `counts` cubre siempre la sesión entera.

## Qué no muestra nunca

- **La actividad de otra persona.** Solo cuentan las filas guardadas con el ID del usuario o con uno de sus IDs anónimos vinculados, el mismo conjunto que borra la eliminación. Si otra persona inicia sesión sin una sesión nueva, sus filas siguen en su propia línea de tiempo. El resumen guardado de la sesión (`session`) sigue a quien inició sesión por última vez, así que tras ese cambio es `null` y `window` describe el tramo propio del usuario.
- **Crashes desvinculados.** Los SDK envían los crashes de la ejecución anterior en el siguiente arranque y sin ID de sesión, a propósito. Pulso no adivina a qué sesión pertenecen. `detachedCrashes` solo cuenta los crashes desvinculados de este usuario cuya hora cae dentro de la sesión, y el dashboard enlaza con la pestaña Errores en lugar de colocarlos en la sesión. La marca `crashed` de la lista de sesiones solo cuenta crashes enviados con el ID de sesión.
- **Datos que no se recogieron o ya no existen.** El consentimiento de analítica, crashes y rendimiento son interruptores separados en cada SDK (rendimiento también requiere analítica), así que una sesión solo contiene lo que el usuario permitió. Eliminar un usuario, los periodos de retención y borrar una app quitan las filas que lee la línea de tiempo, que desaparecen de ella al momento.

La lista de sesiones se construye con las filas propias del usuario, de la más reciente a la más antigua, con un máximo de 100 por petición.

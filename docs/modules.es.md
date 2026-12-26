# Módulos

[English](modules.md)

Pulso tiene seis módulos. Cada app usa los que necesita, y el dashboard solo muestra sus secciones. Una app que solo quiere seguir errores ve **Resumen**, **Errores**, **Versiones** y su configuración, y nada más.

| Módulo        | Secciones                                                            | De dónde salen sus datos                                     |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| `errors`      | Errores, Versiones                                                   | Fallos y excepciones que informa el SDK                      |
| `analytics`   | Eventos, Embudos, Retención, Atribución, Usuarios, En vivo, Informes | Eventos, pantallas y sesiones que envía el SDK               |
| `performance` | Rendimiento                                                          | Tiempos de arranque, pantallas y peticiones que envía el SDK |
| `flags`       | Flags, y Experimentos si `analytics` también está activo             | Tu app los lee; los experimentos cuentan eventos             |
| `feedback`    | Feedback, y Encuestas si `analytics` también está activo             | Mensajes y respuestas que la gente envía desde tu app        |
| `revenue`     | Ingresos                                                             | El [webhook de RevenueCat](integrations.es.md), sin SDK      |

**Resumen**, **Alertas**, **Salud del SDK**, **Privacidad** y **Ajustes** aparecen siempre, solo con lo que usa la app:

- **Resumen** tiene las cifras de sus módulos. Con `errors` a solas son las incidencias abiertas, los errores por día y las incidencias más frecuentes.
- **Las tasas sin fallos** necesitan sesiones. Llegan con `analytics`, así que una app con solo `errors` no las tiene salvo que también envíe sesiones.
- **Alertas** ofrece reglas sobre sus módulos, y los [resúmenes](digests.es.md) llevan solo sus números. Una regla que ya existe sigue funcionando si ocultas su módulo.
- **El portafolio** deja fuera de sus totales e incidencias lo que oculta cada app.

## Elegir los módulos de una app

Elígelos al crear la app, o después en **Ajustes → Módulos**. Cambiarlos requiere el permiso `manage`. Las apps creadas antes de que existieran los módulos los usan todos.

El código de **Ajustes → Instalación** sigue la elección, así que solo configura lo que usa la app.

La API acepta la misma lista. `modules` es opcional al crear una app:

```sh
curl -X PATCH -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  -d '{ "modules": ["errors"] }' "https://pulso.example.invalid/api/apps/$APP_ID"
```

`GET /api/apps/:appId` devuelve `modules`, y `GET /api/apps/:appId/modules` añade `lastData`, cuándo recibió datos cada módulo por última vez. Los flags se leen, no se envían, así que no aparecen ahí.

## Qué hace desactivar un módulo

- **Oculta, nunca borra.** Los datos siguen ahí y vuelven al activar el módulo. La [retención](privacy.es.md) se sigue aplicando.
- **El servidor sigue guardando lo que llega.** Las versiones de tu app que ya están instaladas lo siguen enviando. Ajustes te avisa si un módulo oculto recibió datos en los últimos 7 días. Para que dejen de llegar, desactiva el módulo también en tu app.
- **Los flags siguen funcionando.** Ocultarlos no cambia los valores que lee tu app.
- **Los enlaces siguen abriendo.** Un enlace a una sección oculta, como la persona de un error, funciona igual que antes.

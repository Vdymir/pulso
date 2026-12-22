# Embudos y rutas

[English](funnels.md)

En **Comportamiento → Embudos** el dashboard responde dos preguntas: cuántos usuarios avanzan por una secuencia de pasos y qué hacen justo antes o después de un evento. Ambas consultas solo leen datos y necesitan el permiso `read`, así que los miembros y los tokens de API pueden usarlas.

## Embudos

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/funnel" \
  -d '{"steps": ["paywall_viewed", {"event": "purchase_completed", "where": [{"property": "plan", "op": "eq", "value": "pro"}]}], "days": 30, "windowHours": 24, "mode": "closed"}'
```

La respuesta tiene una fila por paso: `name`, `users`, `conversion` (total), `stepConversion` (desde el paso anterior) y `medianSecFromPrev`. Las peticiones con nombres de eventos simples y sin `mode` funcionan exactamente igual que antes.

| Campo         | Valores                                                     | Significado                                                                                                                                               |
| ------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `steps`       | De 2 a 10 nombres de evento o `{ event, where }`            | Un paso con `where` solo cuenta eventos cuyas propiedades cumplen todas las condiciones (hasta 5).                                                        |
| `windowHours` | De 1 a 2.160, por defecto 24                                | Todos los pasos de un intento deben ocurrir dentro de este tiempo desde su primer paso.                                                                   |
| `mode`        | `closed` (por defecto) u `open`                             | Los embudos cerrados empiezan en el paso 1. Los abiertos permiten entrar en cualquier paso y seguir en orden.                                             |
| `days`        | De 1 a 365, por defecto 30                                  | Rango de fechas en días UTC que termina hoy.                                                                                                              |
| `where[].op`  | `eq`, `neq`, `contains`, `gt`, `lt`, `exists`, `not_exists` | Los valores se comparan como texto (`contains` no distingue mayúsculas). `gt` y `lt` comparan números. Una propiedad ausente cumple `neq` y `not_exists`. |

### Definiciones

| Cifra               | Cómo se mide                                                                                                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Embudo cerrado      | Cada usuario cuenta una vez, en el paso más avanzado de un mismo intento. Cada repetición del paso 1 abre un intento nuevo y nunca se combinan pasos de intentos distintos. Solo cuentan usuarios con ID. |
| Embudo abierto      | Un intento puede empezar en cualquier paso k y después debe seguir k+1, k+2… en orden, con la misma ventana. Un paso cuenta a todos los usuarios que algún intento cubrió.                                |
| Conversión total    | Cerrado: usuarios en el paso entre usuarios en el paso 1. Abierto: usuarios en el paso entre todos los que entraron en algún paso.                                                                        |
| Conversión por paso | Usuarios que pasaron del paso anterior a este en un mismo intento, entre los usuarios del paso anterior. En un embudo abierto el paso 1 no tiene conversión por paso.                                     |
| Tiempo mediano      | Mediana del tiempo desde el paso anterior dentro del intento que llegó más lejos (cerrado) o del primer intento que cubrió ambos pasos (abierto).                                                         |

### Desglose por plataforma o versión

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/funnel/breakdown" \
  -d '{"steps": ["paywall_viewed", "purchase_completed"], "by": "app_version"}'
```

Recibe el mismo cuerpo más `by` (`platform` o `app_version`) y devuelve `{ by, segments: [{ value, users, steps }], omitted }`. Cada usuario pertenece a la plataforma o versión del evento con el que entró en el embudo, así que quien actualiza a mitad de camino se queda con la versión con la que empezó. Los eventos sin ese dato van a `unknown`. Se devuelven los 15 segmentos con más usuarios; `omitted` cuenta el resto.

## Rutas

```sh
curl -X POST -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/paths" \
  -d '{"event": "Paywall", "direction": "forward", "depth": 3, "branches": 5, "kind": "screen"}'
```

| Campo             | Valores                                 | Significado                                                                                 |
| ----------------- | --------------------------------------- | ------------------------------------------------------------------------------------------- |
| `event`           | Nombre de evento o pantalla             | El ancla. Cada sesión cuenta una vez, desde su primer evento que cumple el ancla y `where`. |
| `where`           | Hasta 5 filtros de propiedades          | Los mismos operadores que en los pasos del embudo, aplicados al ancla.                      |
| `direction`       | `forward` (por defecto) o `backward`    | Eventos posteriores al ancla, o anteriores, en la misma sesión.                             |
| `depth`           | De 1 a 6, por defecto 3                 | Cuántos eventos seguir.                                                                     |
| `branches`        | De 1 a 10, por defecto 5                | Hijos que se conservan por nodo. Los más pequeños se agrupan en un nodo `other`.            |
| `kind`            | `all` (por defecto), `screen` o `track` | Qué eventos forman la ruta.                                                                 |
| `collapseRepeats` | `true` (por defecto) o `false`          | Tratar repeticiones consecutivas de un evento como un único paso.                           |
| `days`            | De 1 a 365, por defecto 30              | Solo cuentan las anclas dentro de este rango.                                               |

La respuesta es un árbol en orden por niveles: `{ event, direction, depth, sessions, sampled, nodes }`. Cada nodo tiene `id`, `parent`, `depth`, `type` (`event`; `end` cuando la sesión terminó o, hacia atrás, empezó; y `other`), `name`, `sessions` y `share` de las sesiones del ancla.

### Límites

Las rutas leen como máximo las 5.000 sesiones más recientes que contienen el ancla y los primeros 1.000 eventos y pantallas de cada una; `sampled` es `true` cuando coincidieron más sesiones. Los embudos procesan los eventos usuario a usuario, así que la memoria no crece con los datos. Todas las consultas se limitan a una app y a un rango de fechas.

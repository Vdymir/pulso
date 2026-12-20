# Cohortes

[English](cohorts.md) · Español · [Privacidad](privacy.es.md)

Una cohorte es un segmento guardado de los usuarios de una app, como «usuarios de iOS con el plan Pro que compraron al menos dos veces en los últimos 30 días». Abre **Usuarios** en una app para ver sus cohortes bajo el buscador de usuarios, crear una, ver una vista previa antes de guardarla y recorrer sus miembros. Pulsa un miembro para abrir su línea de tiempo.

Las cohortes son **dinámicas**: Pulso guarda solo la definición y calcula los miembros cada vez que se lee una cohorte. Los miembros siguen a los nuevos eventos, a los plazos de conservación y al borrado de usuarios sin ningún paso extra, y una cohorte nunca guarda una copia de los datos de nadie.

## Definición

Una cohorte parte de los usuarios con una sesión en los últimos `activeDays` días (de 1 a 365, 30 por defecto) y se queda con los que cumplen **todas** (`all`) o **alguna** (`any`) de hasta 10 condiciones:

| Condición     | Operadores                                                  | Incluye a los usuarios que…                                                                      |
| ------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `trait`       | `eq`, `neq`, `contains`, `gt`, `lt`, `exists`, `not_exists` | tienen un rasgo de `identify` con ese valor. `gt` y `lt` comparan números                        |
| `platform`    | `eq`, `neq`                                                 | tuvieron una sesión en esa plataforma dentro de la ventana activa                                |
| `app_version` | `eq`, `neq`                                                 | tuvieron una sesión en esa versión de la app dentro de la ventana activa                         |
| `first_seen`  | `within`, `before`                                          | tuvieron su primera sesión en los últimos N días (`within`) o antes (`before`)                   |
| `event`       | `did`, `did_not`                                            | registraron un evento o pantalla al menos `count` veces en los últimos N días (`did_not`: menos) |
| `revenue`     | `paid`, `not_paid`                                          | tuvieron una compra de pago en producción de RevenueCat en los últimos N días                    |

Los operadores negativos (`neq`, `not_exists`, `did_not`, `not_paid`) incluyen a los usuarios sin datos para la condición: un usuario sin el rasgo `plan` cumple `plan neq pro`. Los rasgos vienen de `identify`, así que los usuarios anónimos (`anon:<id>`) solo cumplen condiciones de rasgo negativas. Una condición `event` también puede exigir que una propiedad del evento tenga un valor (`where`).

```json
{
  "name": "Compradores Pro",
  "description": "Plan Pro, compraron al menos dos veces este mes",
  "definition": {
    "match": "all",
    "activeDays": 30,
    "conditions": [
      { "type": "trait", "key": "plan", "op": "eq", "value": "pro" },
      { "type": "event", "op": "did", "kind": "track", "name": "purchase", "count": 2, "days": 30 },
      { "type": "platform", "op": "eq", "value": "ios" }
    ]
  }
}
```

## API

Todas las rutas pertenecen a una app y siguen las reglas de acceso del panel: quien puede leer la app puede listar, ver y previsualizar cohortes; crear, editar y borrar requiere el permiso `write` (editores, administradores y tokens de API con el permiso `write`). Una app fuera del alcance de quien llama responde 404.

| Método y ruta                                    | Permiso | Devuelve                                                                      |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------- |
| `GET /api/apps/:appId/cohorts`                   | read    | Las cohortes guardadas, por nombre                                            |
| `GET /api/apps/:appId/cohorts/:cohortId`         | read    | Una cohorte                                                                   |
| `GET /api/apps/:appId/cohorts/:cohortId/members` | read    | Tamaño, población y una página de miembros. Admite `limit` (1-100) y `cursor` |
| `POST /api/apps/:appId/cohorts/preview`          | read    | Lo mismo para una definición sin guardar `{ "definition": …, "limit": 20 }`   |
| `POST /api/apps/:appId/cohorts`                  | write   | La cohorte nueva (201). 409 si el nombre ya existe                            |
| `PUT /api/apps/:appId/cohorts/:cohortId`         | write   | La cohorte actualizada                                                        |
| `DELETE /api/apps/:appId/cohorts/:cohortId`      | write   | 204                                                                           |

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/cohorts/$COHORT_ID/members?limit=100"
```

Los miembros llegan ordenados por actividad más reciente. Devuelve `nextCursor` como `cursor` para pedir la página siguiente; es `null` en la última. Una definición no válida responde 400 con `error: "Invalid cohort"` y un `detail` que indica el primer campo erróneo.

## Límites

- Hasta 100 cohortes por app, 10 condiciones por cohorte, ventanas de 1 a 365 días y páginas de hasta 100 miembros.
- Cada condición se ejecuta como una consulta indexada sobre su ventana de tiempo en esa app, así que calcular una cohorte cuesta lo mismo que un informe del panel. En una base de pruebas con 1 millón de eventos y 50.000 usuarios, una cohorte de cinco condiciones devuelve su tamaño y su primera página en menos de medio segundo.
- Crear, cambiar y borrar cohortes queda en el [registro de actividad](../SECURITY.es.md#registro-de-actividad-y-centro-de-seguridad) como `cohort.create`, `cohort.update` y `cohort.delete`, con los tipos de condición pero nunca los valores por los que filtras.

## Privacidad

Una definición puede contener valores que escribes, como el valor de un rasgo. No filtres por datos personales como emails; filtra por planes, países u otras categorías. Borrar una cohorte borra solo su definición. Borrar un usuario lo saca de todas las cohortes a la vez, porque los miembros siempre se calculan con los datos que quedan.

# API de Remote Config

[English](remote-config.md) · Español

Remote Config guarda ajustes tipados por app y entorno y los publica como snapshots inmutables. Es independiente de los [feature flags](../protocol/README.md): la API existente `/api/apps/:appId/flags` y la evaluación `/v1/flags` no cambian.

El dashboard escribe los valores con la API admin y los SDK los leen con `GET /v1/config`. Para leerlos en una app, consulta la [guía del SDK](remote-config-sdk.es.md).

## Entornos

La API admin acepta los alias `dev`, `preview` y `prod`, y los nombres canónicos `development`, `preview` y `production`. Las respuestas y filas guardadas usan el nombre canónico. Cualquier otro entorno devuelve `400 {"error":"Unknown environment"}`.

Una clave pública de config pertenece a una única app y un único entorno. Ningún parámetro ni cuerpo de la petición permite seleccionar otro entorno u otra app.

## API admin

Todas las rutas `/api` requieren un principal autenticado con acceso a la app. `GET` necesita `read`; `POST`, `PATCH` y `DELETE` necesitan `write`. Una app fuera del alcance del principal devuelve `404`.

### Claves

Las claves son definiciones tipadas compartidas por todos los entornos de una app.

| Método  | Ruta                                | Cuerpo / respuesta                                                                                                                                                   |
| ------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/api/apps/:appId/config/keys`      | `200 {"keys": Key[]}` ordenado por clave                                                                                                                             |
| `POST`  | `/api/apps/:appId/config/keys`      | `{key,type,defaultValue,description?,archived?}` → `201 Key`; clave duplicada `409`                                                                                  |
| `PATCH` | `/api/apps/:appId/config/keys/:key` | `{type?,defaultValue?,description?,archived?,expectedRevision?}` → `200 Key`; inexistente `404`; cambio de tipo `400`; revisión obsoleta `409` con `currentRevision` |

`key` cumple `^[a-zA-Z0-9_.:-]{1,80}$`. `type` es `boolean`, `string`, `number` o `json` y es **inmutable** tras crearlo. Los valores `number` deben ser finitos. `json` acepta un objeto o un array, con cualquier JSON dentro, y rechaza números no finitos. Usa los otros tipos para un solo texto, número o booleano: los SDK tienen un getter para cada uno. `description` admite hasta 500 caracteres; una cadena vacía se guarda como omitida y `null` la borra en `PATCH`. `message` admite hasta 500 caracteres.

Una `Key` devuelta es:

```json
{
  "key": "paywall_title",
  "type": "string",
  "defaultValue": "Upgrade",
  "description": "Título del paywall",
  "archived": false,
  "revision": 1,
  "createdAt": 1790000000000,
  "updatedAt": 1790000000000
}
```

`description` se omite si está vacía. Cada cambio en `defaultValue`, `description` o `archived` incrementa `revision`; reenviar el mismo valor no cuenta como cambio. Enviar solo `expectedRevision` sin cambios devuelve la clave sin modificar. Los snapshots antiguos nunca cambian cuando cambia la definición de una clave.

`archived: true` archiva la clave sin borrar su historial. Publicar un valor para una clave archivada devuelve `400`. Los snapshots nuevos omiten las claves archivadas. Los ya publicados conservan su contenido, y un rollback copia exactamente el snapshot destino aunque alguna de sus claves se archivara después.

### Versión activa, versiones y publicación

| Método | Ruta                                                  | Cuerpo / respuesta                                                                             |
| ------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET`  | `/api/apps/:appId/config/envs/:env/active`            | `200 Version` activa; la versión `0` es `{version:0, values:{}, message:null, createdAt:null}` |
| `GET`  | `/api/apps/:appId/config/envs/:env/versions`          | `200 {"versions": [{version,message,createdAt,rollbackOf?}]}` de más reciente a más antigua    |
| `POST` | `/api/apps/:appId/config/envs/:env/versions`          | `{values:{key:{value?,enabled?}}, message?, expectedVersion?}` → `201 Version`                 |
| `GET`  | `/api/apps/:appId/config/envs/:env/versions/:version` | `200 Version`; inexistente `404`; la versión `0` es el snapshot vacío                          |
| `POST` | `/api/apps/:appId/config/envs/:env/rollback`          | `{toVersion, message?, expectedVersion?}` → `201 Version` de la versión nueva añadida          |

`Version` es el snapshot interno/admin con metadatos:

```json
{
  "version": 3,
  "values": {
    "paywall_title": { "type": "string", "value": "Pro", "enabled": true },
    "new_checkout": { "type": "boolean", "value": false, "enabled": false }
  },
  "message": "Activar título Pro",
  "createdAt": 1790000000000
}
```

Los rollbacks incluyen además `"rollbackOf": <toVersion>`. El snapshot interno guardado es `{version, values}` con entradas `{type, value, enabled}`; `message`, `createdAt` y `rollbackOf` son metadatos de la versión.

Publicar **fusiona** `values` sobre la instantánea activa del entorno, así que omitir una clave nunca la reinicia:

- Una clave presente en `values` usa el `value` indicado si viene y, si no, conserva el valor de la instantánea activa, o el `defaultValue` de la clave si es nueva. Su `enabled` usa la bandera indicada si viene y, si no, conserva el estado de la entrada activa, o `true` para una clave nueva.
- Una clave ausente de `values` se conserva exactamente como está en la instantánea activa (valor y `enabled`, incluidas las entradas deshabilitadas). Una clave no archivada que todavía no está en la instantánea activa se añade con su `defaultValue` y `enabled: true`.
- Las claves archivadas se excluyen de toda instantánea nueva, aunque la anterior las contuviera. Enviar una clave archivada en `values` devuelve `400`.
- Todos los valores se validan antes de escribir nada. Claves desconocidas o archivadas, tipos incorrectos, números no finitos y JSON inválido devuelven `400` sin cambiar la versión activa.
- El snapshot serializado no puede superar 64 KiB (65.536 bytes UTF-8). Un snapshot mayor devuelve `413 {"error":"Published configuration exceeds 64 KiB"}` y no guarda nada. El límite del cuerpo de publish es 131.072 bytes.
- La versión nueva es la versión activa actual del entorno más uno. La versión `0` es siempre el estado vacío anterior a publicar.

Ejemplo: si la instantánea activa tiene `paywall_title: "Pro"` (habilitada) y `new_checkout` deshabilitada, publicar `{"values":{"paywall_title":{"value":"Basic"}}}` cambia solo el título y mantiene `new_checkout` deshabilitada. Las claves nuevas definidas en la app se añaden con sus valores por defecto y habilitadas.

Publicar y hacer rollback se ejecutan cada uno en una única transacción SQLite `BEGIN IMMEDIATE` que inserta el snapshot inmutable, actualiza el puntero de versión activa del entorno y escribe la auditoría (`config.publish` o `config.rollback`). Un fallo de validación, conflicto, restricción o inserción de auditoría revierte la transacción completa.

`expectedVersion` es concurrencia optimista opcional. Si está presente y no coincide con la versión activa del entorno, publish y rollback responden `409` con `{"error":"Configuration changed since you opened it","currentVersion":N}` y no escriben nada. No hay tabla de borradores separada: editar claves cambia las definiciones vivas, publicar materializa el snapshot del entorno, y `expectedVersion` junto con `expectedRevision` de las claves protegen frente a clientes obsoletos.

`rollback` nunca modifica ni borra versiones antiguas. Añade una versión nueva cuyos valores copian exactamente `toVersion` (incluidas las entradas deshabilitadas y las claves archivadas después de esa instantánea), la activa y la enlaza con `rollbackOf`. Cuando la instantánea restaurada contiene claves cuya definición está archivada ahora, la respuesta y la auditoría incluyen `archivedKeys` con sus nombres ordenados; la instantánea se restaura igualmente de forma exacta. `toVersion: 0` añade un snapshot vacío. Una versión desconocida devuelve `404`. Un trigger de la base de datos rechaza `UPDATE` sobre `config_versions`.

### Claves públicas de config

| Método   | Ruta                                            | Cuerpo / respuesta                                                               |
| -------- | ----------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET`    | `/api/apps/:appId/config/envs/:env/keys`        | `200 {"keys":[{id,env,name,createdAt,createdBy}]}` solo claves activas           |
| `POST`   | `/api/apps/:appId/config/envs/:env/keys`        | `{name?}` → `201 {id,key,env,name,createdAt}`; `key` se muestra **una sola vez** |
| `DELETE` | `/api/apps/:appId/config/envs/:env/keys/:keyId` | Revoca una clave → `204`; inexistente, ya revocada o de otra app/entorno → `404` |

`key` empieza por `pck_` y se genera con 24 bytes aleatorios. Solo se guarda su hash SHA-256; las respuestas de listado exponen el ID y metadatos, nunca la clave ni el hash. Revocar marca `revoked_at` sin borrar la fila. Una clave de otra app o entorno no se puede revocar por esa ruta. Estas claves son independientes de las claves públicas de app (`pk_`), tokens admin, tokens de API y secretos de RevenueCat; ninguno se acepta en la ruta SDK de config.

Acciones de auditoría: `config.key.create`, `config.key.update`, `config.publish`, `config.rollback`, `config.public_key.create`, `config.public_key.revoke`. Los detalles de auditoría nunca contienen claves públicas de config ni valores publicados.

## API SDK

### `GET /v1/config`

Cabeceras:

- `x-pulso-config-key: pck_…` (obligatoria). La clave selecciona su app y entorno; una clave desconocida o revocada devuelve `401 {"error":"invalid config key"}`. La petición nunca acepta un parámetro de entorno, una clave de app `pk_`, un token admin ni la clave de otra app.
- `If-None-Match` (opcional): se compara con el `ETag` de la respuesta y acepta etiquetas débiles (`W/`) y listas separadas por comas.

Respuestas:

- `200` con `ETag` fuerte `"<sha256 del cuerpo JSON>"` y cuerpo:

  ```json
  {
    "version": 3,
    "values": {
      "paywall_title": { "type": "string", "value": "Pro" },
      "max_upload_mb": { "type": "number", "value": 10 }
    }
  }
  ```

  Solo se devuelven entradas con `enabled: true`, sin el campo `enabled`. La versión `0` devuelve `{ "version": 0, "values": {} }`.

- `304` sin cuerpo y con el mismo `ETag` cuando `If-None-Match` coincide. El cliente conserva su `{version, values}` en caché por app y entorno.
- `401` si falta, es inválida o está revocada la clave de config.

Toda respuesta lleva `Access-Control-Allow-Origin: *`. Las respuestas 200 y 304 incluyen `Access-Control-Expose-Headers: ETag`, `Cache-Control: no-cache` y `Vary: x-pulso-config-key, if-none-match`. `OPTIONS /v1/config` responde `204` con `Access-Control-Allow-Methods` que incluye `GET`.

## Almacenamiento y copias de seguridad

El módulo añade cuatro tablas mediante `openDb`: `config_keys`, `config_envs`, `config_versions` y `config_public_keys`, todas con `ON DELETE CASCADE` desde `apps`. Las bases de datos y copias existentes se actualizan en el siguiente `openDb` sin tocar flags ni otros datos. Las copias SQLite existentes incluyen las tablas nuevas automáticamente mediante el flujo normal de backup `VACUUM INTO`. No hace falta una migración destructiva.

## Notas de contrato para clientes

Estos detalles importan a los clientes:

- Publicar y hacer rollback devuelven `201` (se añade una versión nueva).
- `expectedVersion` en publish/rollback y `expectedRevision` en `PATCH /keys/:key` son campos opcionales de concurrencia.
- Las respuestas admin `Version` incluyen `message`, `createdAt` y, en rollbacks, `rollbackOf`.
- El `POST` de clave pública acepta un `name` opcional; la respuesta incluye `id`, `key`, `env`, `name` y `createdAt`.
- Los números de versión solo crecen en un mismo servidor. Uno restaurado de una copia de seguridad responde con uno menor, así que el cliente siempre toma el último `200`.
- El rollback copia claves archivadas si el snapshot destino las contenía y las informa en `archivedKeys`; archivar solo afecta a publicaciones nuevas.

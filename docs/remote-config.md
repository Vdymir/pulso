# Remote Config API

English · [Español](remote-config.es.md)

Remote Config stores typed application settings per app and environment and publishes them as immutable snapshots. It is independent of [feature flags](../protocol/README.md): the existing `/api/apps/:appId/flags` API and `/v1/flags` evaluation are unchanged.

The dashboard writes the values with the admin API, and the SDKs read them with `GET /v1/config`. To read them in an app, see the [SDK guide](remote-config-sdk.md).

## Environments

The admin API accepts the aliases `dev`, `preview` and `prod`, and the canonical names `development`, `preview` and `production`. All responses and stored rows use the canonical names. Any other environment returns `400 {"error":"Unknown environment"}`.

A public config key belongs to exactly one app and one environment. There is no request parameter or body field that selects another environment or app.

## Admin API

Every `/api` route requires a signed-in principal with access to the app. `GET` needs `read`; `POST`, `PATCH` and `DELETE` need `write`. An app outside the principal's reach returns `404`.

### Keys

Keys are typed definitions shared by every environment of an app.

| Method  | Path                                | Body / answer                                                                                                                                                         |
| ------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/api/apps/:appId/config/keys`      | `200 {"keys": Key[]}` ordered by key                                                                                                                                  |
| `POST`  | `/api/apps/:appId/config/keys`      | `{key,type,defaultValue,description?,archived?}` → `201 Key`; duplicate key `409`                                                                                     |
| `PATCH` | `/api/apps/:appId/config/keys/:key` | `{type?,defaultValue?,description?,archived?,expectedRevision?}` → `200 Key`; unknown `404`; type change `400`; stale `expectedRevision` `409` with `currentRevision` |

`key` matches `^[a-zA-Z0-9_.:-]{1,80}$`. `type` is `boolean`, `string`, `number` or `json` and is **immutable** after creation. `number` values must be finite. `json` accepts an object or an array, with any JSON inside, and rejects non-finite numbers. Use the other types for a single text, number or boolean: the SDKs have a getter for each. `description` is up to 500 characters; an empty string is stored as omitted and `null` clears it on `PATCH`. `message` is up to 500 characters.

A returned `Key` is:

```json
{
  "key": "paywall_title",
  "type": "string",
  "defaultValue": "Upgrade",
  "description": "Title of the paywall",
  "archived": false,
  "revision": 1,
  "createdAt": 1790000000000,
  "updatedAt": 1790000000000
}
```

`description` is omitted when empty. Every change to `defaultValue`, `description` or `archived` increments `revision`; sending the same value again is not a change. Changing only `expectedRevision` with no fields returns the key unchanged. The values of old snapshots never change when a key definition changes.

`archived: true` soft-deletes a key without removing its history. Publishing a value for an archived key returns `400`. New snapshots omit archived keys. Already published snapshots keep what they contained, and a rollback copies the target snapshot exactly, even if one of its keys was archived later.

### Active version, versions and publishing

| Method | Path                                                  | Body / answer                                                                                              |
| ------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/apps/:appId/config/envs/:env/active`            | `200 Version` of the active version; version `0` is `{version:0, values:{}, message:null, createdAt:null}` |
| `GET`  | `/api/apps/:appId/config/envs/:env/versions`          | `200 {"versions": [{version,message,createdAt,rollbackOf?}]}` newest first                                 |
| `POST` | `/api/apps/:appId/config/envs/:env/versions`          | `{values:{key:{value?,enabled?}}, message?, expectedVersion?}` → `201 Version`                             |
| `GET`  | `/api/apps/:appId/config/envs/:env/versions/:version` | `200 Version`; unknown `404`; version `0` is the empty snapshot                                            |
| `POST` | `/api/apps/:appId/config/envs/:env/rollback`          | `{toVersion, message?, expectedVersion?}` → `201 Version` of the new appended version                      |

`Version` is the admin/internal snapshot plus metadata:

```json
{
  "version": 3,
  "values": {
    "paywall_title": { "type": "string", "value": "Pro", "enabled": true },
    "new_checkout": { "type": "boolean", "value": false, "enabled": false }
  },
  "message": "Enable Pro title",
  "createdAt": 1790000000000
}
```

Rollbacks also include `"rollbackOf": <toVersion>`. The stored internal snapshot is `{version, values}` with `{type, value, enabled}` entries; `message`, `createdAt` and `rollbackOf` are version metadata.

Publishing **merges** `values` over the environment's active snapshot, so omitting a key never resets it:

- A key present in `values` uses its supplied `value` when given and otherwise keeps the active snapshot's value, or the key's `defaultValue` if it is new. Its `enabled` uses the supplied flag when given and otherwise keeps the active entry's state, or `true` for a new key.
- A key absent from `values` is kept exactly as it is in the active snapshot (value and `enabled`, including disabled entries). A non-archived key that is not in the active snapshot yet is added with its `defaultValue` and `enabled: true`.
- Archived keys are excluded from every new snapshot, even if the previous active snapshot contained them. Sending an archived key in `values` returns `400`.
- Every value is checked before any row is written. Unknown keys, archived keys, wrong types, non-finite numbers and invalid JSON return `400` without changing the active version.
- The serialized snapshot must be at most 64 KiB (65,536 UTF-8 bytes). Larger snapshots return `413 {"error":"Published configuration exceeds 64 KiB"}` and nothing is stored. The request body limit for publish is 131,072 bytes.
- The new version number is the environment's current active version plus one. Version `0` is always the empty pre-publish state.

Example: if the active snapshot has `paywall_title: "Pro"` (enabled) and `new_checkout` disabled, publishing `{"values":{"paywall_title":{"value":"Basic"}}}` changes only the title and keeps `new_checkout` disabled. New keys defined in the app are added with their defaults and enabled.

Publish and rollback each run in one `BEGIN IMMEDIATE` SQLite transaction that inserts the immutable snapshot, updates the environment's active version pointer, and writes the audit entry (`config.publish` or `config.rollback`). A failed validation, conflict, constraint or audit insert rolls back the whole transaction.

`expectedVersion` is optional optimistic concurrency. When present and different from the environment's active version, publish and rollback answer `409` with `{"error":"Configuration changed since you opened it","currentVersion":N}` and write nothing. There is no separate draft table: key edits are live definitions, publishing materializes the environment snapshot, and `expectedVersion` plus key `expectedRevision` protect against stale clients.

`rollback` never mutates or deletes an old version. It appends a new version whose values are an exact copy of `toVersion` (including disabled entries and keys archived after that snapshot), sets it active, and links it with `rollbackOf`. When the restored snapshot contains keys whose definition is currently archived, the response and audit entry include `archivedKeys` with their sorted names; the snapshot itself is still restored exactly. `toVersion: 0` appends an empty snapshot. Unknown versions return `404`. Snapshots are protected by a database trigger that rejects `UPDATE` on `config_versions`.

### Public config keys

| Method   | Path                                            | Body / answer                                                                   |
| -------- | ----------------------------------------------- | ------------------------------------------------------------------------------- |
| `GET`    | `/api/apps/:appId/config/envs/:env/keys`        | `200 {"keys":[{id,env,name,createdAt,createdBy}]}` active keys only             |
| `POST`   | `/api/apps/:appId/config/envs/:env/keys`        | `{name?}` → `201 {id,key,env,name,createdAt}`; `key` is shown **only once**     |
| `DELETE` | `/api/apps/:appId/config/envs/:env/keys/:keyId` | Revokes a key → `204`; unknown, revoked or from another app/environment → `404` |

`key` starts with `pck_` and is generated with 24 random bytes. Only its SHA-256 hash is stored; list responses expose the key ID and metadata, never the raw key or hash. Revocation sets `revoked_at` without deleting the row. A key from another app or environment cannot be revoked through this route. These keys are independent from app public keys (`pk_`), admin tokens, API tokens and RevenueCat secrets; none of those are accepted on the SDK config route.

Audit actions: `config.key.create`, `config.key.update`, `config.publish`, `config.rollback`, `config.public_key.create`, `config.public_key.revoke`. Audit details never contain public config keys or published values.

## SDK API

### `GET /v1/config`

Headers:

- `x-pulso-config-key: pck_…` (required). The key selects its app and environment; an unknown or revoked key returns `401 {"error":"invalid config key"}`. The request never accepts an environment query parameter, an app `pk_` key, an admin token or another app's key.
- `If-None-Match` (optional): compared against the response `ETag`, accepting weak tags (`W/`) and comma-separated lists.

Responses:

- `200` with strong `ETag: "<sha256 of the JSON body>"` and body:

  ```json
  {
    "version": 3,
    "values": {
      "paywall_title": { "type": "string", "value": "Pro" },
      "max_upload_mb": { "type": "number", "value": 10 }
    }
  }
  ```

  Only entries with `enabled: true` are returned, and the `enabled` field is omitted. Version `0` returns `{ "version": 0, "values": {} }`.

- `304` with empty body and the same `ETag` when `If-None-Match` matches. Clients keep their cached `{version, values}` keyed by app environment.
- `401` for a missing, invalid or revoked config key.

Every response carries `Access-Control-Allow-Origin: *`. The 200 and 304 responses include `Access-Control-Expose-Headers: ETag`, `Cache-Control: no-cache` and `Vary: x-pulso-config-key, if-none-match`. `OPTIONS /v1/config` answers `204` with `Access-Control-Allow-Methods` including `GET`.

## Storage and backups

The module adds four tables through `openDb`: `config_keys`, `config_envs`, `config_versions` and `config_public_keys`, all with `ON DELETE CASCADE` from `apps`. Existing databases and backups are upgraded on the next `openDb` without touching flags or other data. Existing SQLite backups include the new tables automatically through the normal `VACUUM INTO` backup path. No destructive migration is needed.

## Contract notes for clients

These details matter to clients:

- Publish and rollback return `201` (a new version is appended).
- `expectedVersion` on publish/rollback and `expectedRevision` on `PATCH /keys/:key` are optional concurrency fields.
- Admin `Version` responses include `message`, `createdAt` and, for rollbacks, `rollbackOf`.
- Public key `POST` accepts an optional `name`; the response includes `id`, `key`, `env`, `name` and `createdAt`.
- Version numbers only grow on one server. A server restored from a backup answers with a lower one, so a client always takes the last `200`.
- Rollback copies archived keys if the target snapshot contained them and reports them in `archivedKeys`; archiving only affects new publishes.

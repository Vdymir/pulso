---
title: Despliegue con Docker
description: Despliega la API y el panel de Pulso con Docker Compose, configura la URL pública y respalda SQLite.
---

## Antes de actualizar

Compose publica en `127.0.0.1:4318` y espera que el proxy HTTPS esté en el mismo host. Si el proxy usa la misma red de Docker, conecta a `http://pulso:4318`. Para un proxy remoto, define `PULSO_BIND_ADDRESS` con una IP privada y limita el acceso al proxy mediante el firewall. `PULSO_HOST_PORT` cambia únicamente el puerto del host. `PUBLIC_URL` no configura TLS.

El proceso usa el UID y GID 1000. Detén la instancia, crea y verifica una copia de seguridad y comprueba que ese usuario pueda escribir en `/data`, la base y sus archivos WAL y SHM. Si el volumen existente pertenece a root, ajusta los permisos solo en los datos de Pulso antes de reiniciar. Conserva el token actual y el nombre del proyecto Compose.

## Instalación con archivo secreto

Desde la raíz, usa Docker Compose 2.24.4 o posterior. Para una instalación nueva en Bash o Zsh, crea el archivo una sola vez. El directorio privado restringe el acceso en el host y el archivo permite la lectura al UID del contenedor.

```sh
mkdir -m 700 secrets &&
  openssl rand -hex 32 > secrets/admin_token &&
  chmod 444 secrets/admin_token
```

Guarda una copia del token en tu gestor de secretos. Para migrar, coloca el token existente en ese archivo en vez de generar otro. Sustituye el dominio de ejemplo por tu dirección HTTPS.

```sh
export PUBLIC_URL="https://example.invalid"
docker compose -f docker-compose.yml -f compose.secrets.yml up -d --build
```

El archivo se monta en `/run/secrets/admin_token` mediante `ADMIN_TOKEN_FILE`. Usa ambos archivos Compose en cada actualización y recrea el contenedor al rotar el secreto. Si usas la configuración anterior, ejecuta solo `docker compose up -d --build` con `ADMIN_TOKEN` definido. En producción se requiere una única fuente de credenciales.

## Verifica el despliegue

Configura HTTPS delante del puerto 4318. Entra al panel con el token de administración. Crea una app y verifica que la URL del webhook use tu dominio público. El SDK solo necesita la clave pública de la app.

## Conserva la base de datos

Compose monta el volumen pulso-data en `/data`. Respalda `/data/pulso.db` con una herramienta compatible con SQLite. Prueba la restauración en un entorno separado antes de actualizar. Conserva el volumen al reemplazar el contenedor.

[Política de seguridad](/es/docs/reference/security/)

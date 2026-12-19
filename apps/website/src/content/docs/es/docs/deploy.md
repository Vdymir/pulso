---
title: Despliegue con Docker
description: Despliega la API y el panel de Pulso con Docker Compose, configura la URL pública y respalda SQLite.
---

Ejecuta desde la raíz del repositorio. Sustituye la URL de ejemplo por tu dirección HTTPS pública. Genera el token una sola vez y guárdalo de forma segura para los reinicios.

```sh
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export PUBLIC_URL="https://example.invalid"
docker compose up -d --build
```

## Verifica el despliegue

Configura HTTPS delante del puerto 4318. Entra al panel con el token de administración. Crea una app y verifica que la URL del webhook use tu dominio público. El SDK solo necesita la clave pública de la app.

## Conserva la base de datos

Compose monta el volumen pulso-data en `/data`. Respalda `/data/pulso.db` con una herramienta compatible con SQLite. Prueba la restauración en un entorno separado antes de actualizar. Conserva el volumen al reemplazar el contenedor.

[Política de seguridad](/es/docs/reference/security/)

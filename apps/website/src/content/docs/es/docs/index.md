---
title: Ejecuta Pulso en local
---

Instala Bun 1.5 o posterior. Usa una copia nueva del repositorio para la demo opcional, que genera tres apps simuladas con 60 días de actividad.

```sh
git clone https://github.com/Vdymir/pulso.git
cd pulso
bun install --frozen-lockfile
bun run --filter @pulso/dashboard build
# Demo opcional
(cd apps/server && bun src/seed.ts)
bun run dev
```

Abre [localhost:4318](http://localhost:4318) e inicia sesión con el token temporal que imprime el servidor. Elige **Nueva app** para obtener una clave pública. Mantén el token de administración fuera del cliente.

[Conecta una app](https://github.com/Vdymir/pulso/blob/main/docs/integraciones.md) · [SDK por plataforma](https://github.com/Vdymir/pulso/blob/main/docs/platforms.md) · [Despliegue](https://github.com/Vdymir/pulso#deploy)

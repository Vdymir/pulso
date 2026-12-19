---
title: Ejecuta Pulso en local
description: Ejecuta Pulso en local con Bun, explora una demo con tres apps y crea tu primera clave pública del SDK.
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

## Siguientes pasos

- [Envía tu primer evento](/es/docs/first-event/)
- [Explora la demo](/es/docs/analysis/)
- [Elige una plataforma](/es/docs/platforms/)
- [Despliega con Docker](/es/docs/deploy/)

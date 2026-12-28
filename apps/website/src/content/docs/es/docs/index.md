---
title: Ejecuta Pulso en local
description: Ejecuta una instancia vacía de Pulso con Bun, crea tu primera clave pública del SDK y, si quieres, explora una demo con tres apps en una base de datos aparte.
head:
  - tag: title
    content: "Analítica open source en tu equipo | Pulso"
---

Pulso es gratis y de código abierto (MIT). Puedes probarlo en tu equipo o alojarlo en tu servidor. Para distribuir [actualizaciones OTA de Expo](/es/docs/reference/ota/) necesitas un servidor accesible por HTTPS. Puedes publicar sin activar la analítica.

Instala Bun 1.5 o posterior y arranca una instancia vacía en una copia nueva del repositorio.

```sh
git clone https://github.com/Vdymir/pulso.git
cd pulso
bun install --frozen-lockfile
bun run --filter @vdymirlabs/pulso-dashboard build
bun run dev
```

Abre [localhost:4318](http://localhost:4318) e inicia sesión con el token temporal que imprime el servidor. Cambia en cada ejecución hasta que definas `ADMIN_TOKEN`. Elige **Nueva app** para obtener una clave pública. Mantén el token de administración fuera del cliente.

Tus datos se guardan en `apps/server/pulso.db`. El servidor muestra la ruta que usa al arrancar.

## Demo opcional

La demo crea tres apps simuladas con 60 días de actividad. Guárdala en su propia base de datos para que no se mezcle con tus apps. Detén el servidor con <kbd>Ctrl</kbd>+<kbd>C</kbd> y ejecuta estos comandos desde la raíz del repositorio en Bash o Zsh.

```sh
DATABASE_PATH="$PWD/demo.db" bun run --filter @vdymirlabs/pulso-server seed
DATABASE_PATH="$PWD/demo.db" bun run dev
```

Para volver a tu instancia, detén la demo y ejecuta `bun run dev`.

## Siguientes pasos

- [Envía tu primer evento](/es/docs/first-event/)
- [Explora la demo](/es/docs/analysis/)
- [Elige una plataforma](/es/docs/platforms/)
- [Despliega con Docker](/es/docs/deploy/)

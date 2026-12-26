---
title: Envía tu primer evento
description: Conecta una app JavaScript, envía un evento de prueba y diagnostica problemas de entrega en Salud del SDK.
head:
  - tag: title
    content: "Envía tu primer evento de analítica | Pulso"
---

## Conecta una app JavaScript

Crea una app para pruebas. Copia su clave pública desde Ajustes. En el directorio de tu app, ejecuta `npx @vdymirlabs/pulso-cli init --test`, como se explica en la [guía de integración](/es/docs/reference/integrations/). Enviará `pulso_test` al servidor elegido.

## Comprueba la entrega

Abre Eventos en la misma app y elige el intervalo adecuado. Busca `pulso_test`. Importa el cliente generado al iniciar la app. Tras obtener el consentimiento para analítica, registra la acción cuando se complete.

```ts
pulso.track("workout_completed", { minutes: 32 });
```

## ¿Faltan eventos?

- Revisa el entorno y la clave pública. Un teléfono físico necesita una URL HTTPS accesible. En el teléfono, localhost apunta al propio dispositivo.
- Revisa consentimiento y muestreo en la [configuración del cliente](/es/docs/reference/sdk/).
- Abre Salud del SDK. Solo cuenta las peticiones que llegaron al servidor. Reconecta el dispositivo y espera a que se envíe la cola.

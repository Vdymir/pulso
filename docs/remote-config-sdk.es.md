# Remote Config en tu app

[English](remote-config-sdk.md) · Español

Cómo lee una app [Remote Config](remote-config.es.md), primero con el SDK de JavaScript y al final con los nativos.

Valores que el dashboard publica por app y entorno, al margen de los flags. El módulo es opcional: añade
`config()` de `@vdymirlabs/pulso/modules` a los módulos de un cliente de `createClient`, o pasa `config` a
`createExpoPulso`, que mantiene todo lo demás. `createPulso` no lo incluye. Las apps sin él no hacen ninguna petición de config.

```ts
import { analytics, config, createClient, errors } from "@vdymirlabs/pulso/modules";

export const pulso = createClient({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  modules: [
    analytics(), // un cliente solo tiene los módulos de esta lista
    errors(),
    config({
      configKey: "pck_demo", // la clave de la app y el entorno, en Configuración remota; se muestra una vez
      defaults: { "checkout-new": false, greeting: "Hola", maxItems: 3, theme: { dark: true } },
    }),
  ],
});

pulso.getBoolean("checkout-new"); // boolean, false si no se sabe
pulso.getString("greeting"); // string, "" si no se sabe
pulso.getNumber("maxItems"); // number, 0 si no se sabe
pulso.getJson<{ sort?: string }>("theme", {}); // objeto o array, undefined si no se sabe
pulso.getValue("greeting"); // el valor del servidor o el default
pulso.getValues(); // todos: los defaults con lo publicado por el servidor
const stop = pulso.onConfigChange(() => console.log(pulso.getValues()));
await pulso.refreshConfig(); // pedir ahora, aunque acabe de refrescar
```

Android y Kotlin Multiplatform comparten la clave opcional `pck_` y los getters tipados de `dev.pulso` o `dev.pulso.shared`.
Android acepta `configKey`, `configDefaults` y `configRefreshIntervalMs` en `Pulso`. El host de KMP también
proporciona `configFetch`, un adaptador GET que devuelve estado, cuerpo y ETag. Ambos exponen `getBoolean`,
`getString`, `getNumber`, `getJson`, `getValue`, `getValues`, `onConfigChange` y `refreshConfig`. KMP llama al
adaptador desde `refreshConfig()`, `foreground()` y, una vez por intervalo, `flush()`, siempre en el hilo que
llama y nunca al crear el cliente; Android usa su transporte GET y actualiza al volver al
primer plano y según el intervalo configurado.

Los getters nunca lanzan. Una entrada publicada llega al getter solo si su tipo declarado (`boolean`,
`string`, `number` o `json`) coincide con el valor y el número es finito; cualquier otra cosa — un tipo
distinto, una caché corrupta, una clave que falta — responde el `fallback`, luego el default y por último el
valor cero (`false`, `""`, `0`, `undefined`). Tipa las claves una vez, a partir de los defaults, y las claves
que faltan o de otro tipo dan error de compilación:

```ts
declare module "@vdymirlabs/pulso" {
  interface Register {
    config: { "checkout-new": boolean; greeting: string; maxItems: number; theme: { dark: boolean } };
  }
}
```

En React, `useConfig(key, fallback?)` rerenderiza cuando cambia el valor y `useConfigValues()` los lista
todos, desde `@vdymirlabs/pulso/react`.

La clave de config debe empezar por `pck_` (la clave por app y entorno creada en Configuración remota). Si
falta, es una clave pública de app (`pk_…`) o un secreto, el módulo se desactiva: devuelve los defaults y no
hace ninguna petición. El cliente pide una vez al arrancar, otra cuando la app pasa a primer plano o vuelve la
conexión, y sondea cada `refreshIntervalMs` (cinco minutos por defecto, cero para no sondear nunca). Los
refrescos automáticos esperan al menos un intervalo desde el último intento, los concurrentes comparten una
única petición y `refreshConfig()` se salta la espera. La instantánea y su ETag quedan en caché bajo un hash
de endpoint, clave de app y clave de config — la clave nunca se guarda ni se escribe en logs — así que el
próximo arranque responde desde la caché antes que la red y revalida con `If-None-Match`. Un `401` conserva
los defaults o la última caché y no escribe nada para la clave rechazada.

Consulta también [Swift y Android](platforms.es.md#configuración-remota), [Flutter](remote-config-flutter.es.md) y [Kotlin Multiplatform](../sdks/kotlin-multiplatform/README.md#remote-config).

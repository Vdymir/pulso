# Integrar Pulso en una app

[English](integrations.md) · Español

## Instalar

Los paquetes de JavaScript están publicados en npm con el prefijo `@vdymirlabs`. Ejecuta la CLI en el directorio de tu app. Te pedirá la URL del servidor y la clave pública de **Ajustes**. El parámetro opcional `--test` envía un evento real llamado `pulso_test`.

```sh
npx @vdymirlabs/pulso-cli init --test
```

La CLI detecta el gestor de paquetes y crea pulso.ts o pulso.mjs sin sobrescribir archivos. Usa `--lang es` para ver la CLI en español, --dry-run para revisar la selección y --skip-install si ya instalaste las dependencias. `--lang es --help` muestra todos los comandos y sus opciones. En Expo Router instala los módulos nativos mediante Expo. Importa el cliente generado al iniciar la app. En React Native sin Expo Router sigue la [configuración manual](sdk.es.md). El endpoint de una app física debe ser accesible desde el teléfono.

Para instalar solo algunos módulos, nómbralos: `init --only errors` instala `@vdymirlabs/pulso-errors`, e `init --only errors,flags` crea un cliente con esos dos. Consulta [Instala solo lo que usas](modules.es.md#instala-solo-lo-que-usas).

Para instalar los paquetes tú mismo, añade `@vdymirlabs/pulso` y las integraciones que necesites, como `@vdymirlabs/pulso-expo`. Usa la misma versión en todos los paquetes `@vdymirlabs/pulso*`. [SECURITY.es.md](../SECURITY.es.md#verifica-las-versiones-de-pulso) explica cómo verificarlos.

### Instalar desde el código

Para probar cambios que aún no se han publicado, compila y empaqueta los paquetes desde la raíz del repositorio con Bun 1.5 o superior, y pásaselos a la CLI con `--local`:

```sh
bun install --frozen-lockfile
bun run --filter @vdymirlabs/pulso build
mkdir -p dist/packages
for p in packages/*; do (cd "$p" && bun pm pack --quiet --destination ../../dist/packages); done
export PULSO_REPO="$PWD"

# en el directorio de tu app, en la misma terminal
node "$PULSO_REPO/packages/cli/index.js" init --local "$PULSO_REPO/dist/packages" --test
```

## Expo Router

```tsx
import { Stack } from "expo-router";
import { PulsoProvider } from "@vdymirlabs/pulso-expo";
import { pulso } from "../pulso";

export default function Layout() {
  return (
    <PulsoProvider client={pulso}>
      <Stack />
    </PulsoProvider>
  );
}
```

También puedes pasar apiKey y endpoint al proveedor en vez de crear el cliente aparte. Monta un único proveedor raíz. Elige una sola estrategia de seguimiento de pantallas para evitar duplicados.

```ts
import { createExpoPulso } from "@vdymirlabs/pulso-expo";
import { stalls } from "@vdymirlabs/pulso/performance";
import { AppState } from "react-native";

export const pulso = createExpoPulso({
  endpoint: "https://pulso.example.invalid",
  publicKey: "pk_demo",
  debug: __DEV__,
  autoTrack: { device: false, screens: true, startup: true, network: true, install: true, opens: true },
  excludeScreens: ["/checkout/card"],
  performance: { instrumentFetch: true, sampleRate: 0.2 },
  integrations: [stalls({ appState: AppState, threshold: 500 })],
});
```

Los segmentos de Expo Router conservan plantillas como /users/[id]. screen.duration suma tiempo en primer plano hasta desmontar o cambiar la ruta. app.start mide hasta el montaje del proveedor, [desde el inicio del proceso](performance.es.md#arranque-de-la-app) si está instalado `@vdymirlabs/pulso-native` y desde la creación del cliente si no. Para medir la primera vista útil desactiva startup y llama a markAppReady cuando esté visible. first_open indica primera apertura observada con ese almacenamiento y clave. Reinstalar o borrar datos puede cambiar el conteo. app_open registra arranque y retorno del fondo. NetInfo pausa envíos y registra connectivity_changed. Los bloqueos js.stall son retrasos del temporizador de JS y pueden incluir pausas del sistema.

## Tipos, entornos y consentimiento

```ts
import { createTypedPulso, forEnvironment, mmkvStorage } from "@vdymirlabs/pulso";
type Events = { paywall_viewed: { source: "home" | "settings" } };
const client = createTypedPulso<Events>({
  endpoint,
  publicKey,
  consent: { analytics: false, performance: false, crashes: false },
  eventSampleRates: { paywall_viewed: 1 },
  compression: true,
  storage: mmkvStorage(mmkv),
});
client.setConsent({ analytics: true, performance: true });
client.track("paywall_viewed", { source: "home" });
```

Usa una instancia MMKV con getString, set y remove. AsyncStorage también funciona. El núcleo sigue admitiendo createPulso con su genérico de flags. Para separar desarrollo, staging y producción registra tres apps con claves diferentes y crea un solo cliente mediante `forEnvironment(env, {dev, staging, prod}, {endpoint})`. Nunca pases como `publicKey` un token de API, el token de administración ni la autorización del webhook de RevenueCat: el SDK rechaza los valores que empiezan por `sk_`, `pat_`, `rcw_` o `Bearer ` y sigue desactivado.

Conserva las preferencias de consentimiento en la app y pásalas antes de inicializar. Revocar una categoría elimina los eventos pendientes correspondientes. Las solicitudes ya enviadas no se pueden retirar. Rendimiento depende de analítica. Los flags, los identificadores de sesión y el feedback explícito tienen un ciclo independiente. Si necesitas cero actividad antes del consentimiento, retrasa la creación del cliente. Usa reset al cerrar sesión y espera a identify antes de registrar actividad de otra cuenta.

El filtro predeterminado oculta campos sensibles comunes, emails en texto y credenciales Bearer. Los identificadores de identidad se conservan para correlación. Usa identificadores internos sin datos personales. Configura beforeSend para reglas del producto y normalizeScreen para rutas con nombres propios. Las capturas, el mensaje y el email explícito del formulario de feedback requieren revisión de la app.

En Usuarios, el borrado requiere confirmar el identificador. DELETE /api/apps/:appId/users/:userKey requiere autenticación administrativa y un cuerpo JSON con confirm igual al identificador. Elimina datos vinculados, incluidas transacciones locales, y recalcula incidencias. Afecta los totales históricos. No cubre copias de seguridad, datos incrustados en texto libre, dispositivos ni RevenueCat. Los eventos nuevos pueden recrear el perfil. Para exportar los datos de un usuario, definir plazos de conservación o configurar la limpieza en el servidor, consulta [Privacidad y protección de datos](privacy.es.md).

Para seguir a un usuario durante una sesión, con pantallas, eventos, errores, rendimiento y feedback en orden, consulta [Línea de tiempo de una sesión](sessions.es.md).

## RevenueCat

Configura Purchases antes de iniciar Pulso. Añade la integración al array integrations del cliente. Mantén las llamadas de autenticación de Purchases y Pulso coordinadas. Usa el mismo identificador interno en ambos.

```ts
import { revenueCat, commerce } from "@vdymirlabs/pulso/revenuecat";
const integration = revenueCat({ purchases: Purchases, entitlement: "pro" });
// Al crear el cliente, usa integrations: [integration].
const shop = commerce(pulso);
await shop.paywall(() => RevenueCatUI.presentPaywall());
await shop.purchase(productId, () => Purchases.purchasePackage(selected));
await shop.restore(() => Purchases.restorePurchases());
```

Cada línea representa una acción independiente en su manejador. El listener sincroniza el alias, premium y cambios de derechos. Los envoltorios registran la apertura y el cierre, o los resultados de operaciones que pasen por ellos. No interceptan las compras internas de un paywall presentado por terceros. Los importes provienen exclusivamente del webhook. Comprueba las cancelaciones y restauraciones con una cuenta sandbox antes de lanzar. Consulta [Ingresos](revenue.es.md) para ver cómo se miden los ingresos y el LTV por cohorte.

## Experimentos e inspección

En Flags configura un flag de texto con valor de control y reparto gradual del 50 % para la variante. Usa una clave nueva por experimento. Llama a `useExperiment("paywall_v2")` de @vdymirlabs/pulso/experiments dentro de PulsoProvider en la vista expuesta. Evita asignar variantes locales como defaults y espera una asignación antes de mostrar el experimento. Las simulaciones del inspector no se contabilizan como exposiciones.

En Experimentos elige la clave y el evento objetivo. Se cuenta una conversión por usuario desde su primera exposición, limitada a cohortes que entraron en el período. Si reutilizas una clave, indica el **inicio de la ejecución** (y, si quieres, el fin): se ignoran las exposiciones anteriores, así que quien participó en una ejecución previa entra en la nueva con su primera exposición dentro de ella. Una ventana de conversión opcional limita conversiones e ingresos a esas horas tras cada exposición. Quien vio después otra variante se queda en la primera y se cuenta como cruce. Los ingresos incluyen reembolsos y excluyen sandbox.

Cada variante muestra un intervalo de Wilson para su tasa de conversión. Las demás se comparan con el control (la variante llamada `control`, la que elijas o, si no, la primera) mediante un intervalo de Newcombe para la diferencia en puntos porcentuales, la mejora relativa y un intervalo normal para la diferencia de ingresos por usuario. Una diferencia solo se considera clara si su intervalo excluye el cero, y los grupos con menos de 100 usuarios se marcan como muestra baja. Son aproximaciones a horizonte fijo. Define de antemano el período, el objetivo y el tamaño de muestra. No hay corrección por consultas repetidas o comparaciones múltiples.

La API acepta las mismas opciones: `GET /api/apps/:appId/experiments?key=&goal=&start=&end=&windowHours=&control=`, con `start` y `end` como fechas ISO 8601 o milisegundos desde la época.

Para conservar un experimento con su reparto esperado, sus fechas y un veredicto que espera a tener datos suficientes, guárdalo como se explica en [Experimentos](experiments.es.md).

Con debug activo monta `<Debugger client={pulso} />` de @vdymirlabs/pulso/devtools en web o `<PulsoDebugger client={pulso} />` de @vdymirlabs/pulso-expo/debugger.js en móvil. Pasa `language="es"` al inspector para verlo en español. El historial local conserva 50 eventos. Limpiarlo no altera la cola. Mantén debug desactivado en producción. En vivo consulta los últimos 50 eventos y vistas cada tres segundos mientras la pestaña esté visible. Errores muestra alertas cuando una incidencia abierta afecta a clientes de pago y separa a los **suscriptores activos** (una suscripción de pago de producción cubría el momento del error) de los **compradores** (alguna compra de producción en cualquier fecha, que no demuestra pérdida de ingresos). También indica qué parte de los eventos lleva ID de usuario, porque los errores anónimos no se pueden asociar a compras, además de la versión y OTA.

## Diagnóstico nativo y mapas

Instala `@vdymirlabs/pulso-native`, añade `nativeCrashes()` a integrations y recompila la app con Expo Modules. Expo Go no incluye el módulo. Android 11+ consulta cierres recientes del proceso principal: los de Java sin pila, los nativos con la señal y el hilo que falló de su tombstone (Android 12+), y los ANR con el hilo principal de su traza. iOS usa diagnósticos históricos de cierres y bloqueos de MetricKit, con frames que el servidor puede simbolizar con un dSYM. Pasa `app: { version, buildNumber }` a `createPulso` para asociar los informes a la build exacta ([ANR, bloqueos y pilas nativas](native-diagnostics.es.md)). MetricKit entrega los informes de cierres poco después del siguiente arranque, y el módulo los envía en cuanto llegan. Los bloqueos pueden tardar hasta un día ([limitaciones](native-diagnostics.es.md#limitaciones)). Estos registros no se asignan al usuario ni a la sesión que los recupera. No garantizan detectar cada cierre o calcular las sesiones nativas sin fallos.

Sube mapas JavaScript v3 planos desde CI con `PULSO_API_TOKEN` en el entorno del proceso, nunca en la app: un token de API creado en **Acceso** solo con el alcance `sourcemaps` y limitado a la app. `PULSO_ADMIN_TOKEN` está obsoleto, pero sigue funcionando con un aviso. Usa el nombre exacto del archivo que aparece en el stack. Para OTA usa el updateId como release, en otros casos usa la versión. Si utilizas Hermes, genera primero el mapa compuesto correspondiente al bundle.

```sh
npx @vdymirlabs/pulso-cli upload-map --endpoint https://pulso.example.invalid \
  --app APP_ID --release VERSION_O_UPDATE_ID --platform ios --file main.jsbundle --map ./main.jsbundle.map
```

El servidor descarta sourcesContent y conserva la traza original. Los mapas no simbolizan binarios nativos: sube los mappings de R8 y los dSYM como se explica en [Simbolización nativa](symbolication.es.md).

## Rendimiento

Ejecuta `bun run --filter @vdymirlabs/pulso bench` y después `bun run --filter @vdymirlabs/pulso-dashboard bench:sdk`. El primer comando usa Node (además de Bun), memoria y transporte simulado. El segundo mide con Vite y suma los archivos gzip que necesita el punto de entrada. El tamaño diferido incluye feedback e instrumentación web. El resultado de memoria depende del recolector de basura. Para validar el presupuesto móvil, mide arranque frío, uso de memoria y actividad de red en builds de producción de cada plataforma.

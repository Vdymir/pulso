# Compara dos versiones

[English](release-comparison.md) · Español · [Salud de las versiones](release-health.es.md) · [Distribución gradual](ota-rollouts.es.md)

Pon dos versiones, builds, actualizaciones OTA o despliegues uno al lado del otro y mira qué fue distinto: cierres, errores, arranque, pantallas, peticiones, conversión, activación, embudos y compras. Cada cifra dice de cuántas personas sale y cómo de segura es.

**Muestra una diferencia, no su causa.** Nadie recibe una versión al azar: quienes actualizan pronto suelen ser los más activos o tener móviles más nuevos. Para demostrar una causa, haz un [experimento](experiments.es.md). Para decidir sobre una actualización que está llegando a las personas, mira su [recomendación](release-recommendations.es.md).

## Compara

Abre **Estabilidad → Versiones → Comparar dos**. Empieza con la versión más nueva que se ha visto frente a la más usada. Cambia lo que necesites y elige **Comparar**:

- **Comparar por**: versión de la app, actualización OTA, número de build o los [ID de versión y de despliegue](deployment-context.es.md) que envía tu app. Siempre en una sola plataforma, porque cada versión tiene una mezcla distinta.
- **Fechas**: _mientras las dos estaban en uso_ lee los mismos días para ambas, y es la comparación más justa. _Fechas propias para cada una_ sirve para versiones que nunca coincidieron. Entonces la temporada, las campañas y todo lo que cambió también está en la diferencia.
- **A quién y qué medir**: solo personas nuevas o solo las que ya usaban la app, un entorno, un canal o un runtime. Aquí eliges también los eventos de conversión, activación y embudo.

Los SDK no necesitan cambios. Una versión aparece cuando la usan personas que aceptaron la analítica.

## Quién está en cada lado

Una persona está en un lado cuando una sesión, un evento o una medición suya **dice que usaba esa versión**.

- **Ofrecida no es vista.** Una [distribución](ota-rollouts.es.md#ofrecida-no-es-instalada) al 25 % no pone al 25 % de las personas en el lado nuevo. La tabla muestra las dos cifras por separado, y el porcentaje es el de hoy.
- **¿Actualizó entre medias?** Está en los dos lados, cada vez con lo que hizo allí. Si se quitara, en el lado antiguo solo quedarían quienes nunca actualizan.
- **Lo desconocido sigue siendo desconocido.** Los registros que no dicen su versión se cuentan bajo la tabla y no están en ningún lado.

## Lee el resultado

Cada lado muestra su valor, el rango en el que probablemente está el real y de cuántas personas sale.

| Observado                  | Qué significa                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Peor**, **Mejor**        | Todo el rango de la diferencia está a un lado del cero. Los tiempos, además, tienen que cambiar al menos un 5 %       |
| **Sin diferencia clara**   | El rango incluye el cero. No significa que sean iguales: un rango amplio quiere decir que aún no se sabe              |
| **Evidencia insuficiente** | Hay pocas personas (100 por lado, o 30 en los tiempos), no hay datos o es demasiado pronto. El motivo aparece al lado |

Los rangos son del 95 %, así que de vez en cuando una diferencia parece clara por azar, y más si miras cada día hasta encontrarla.

## Qué cuenta cada cifra

| Cifra      | Cómo se mide                                                                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cierres    | Personas con un cierre inesperado vinculado a una sesión. Los informes sin sesión, como los cierres nativos que se envían en el siguiente arranque, se cuentan bajo la tabla y no están en ningún porcentaje                              |
| Errores    | Personas con un error que no cerró la app                                                                                                                                                                                                 |
| Velocidad  | p50 y p95 de los arranques en frío y de las 10 pantallas y las 10 peticiones con más mediciones. Los arranques solo se comparan si los dos lados cuentan desde el mismo momento                                                           |
| Conversión | Personas que hicieron el evento en las 24 horas, o el tiempo que elijas, desde su primer registro en esa versión, y en esa misma versión                                                                                                  |
| Activación | Lo mismo para las personas nuevas, desde su primera sesión                                                                                                                                                                                |
| Embudo     | Personas que llegaron a cada paso en la misma versión, de entre las que dieron el primero                                                                                                                                                 |
| Compras    | Personas con un primer pago en producción en ese tiempo. La tienda no dice qué versión lo vendió, así que va a la última con la que se vio a quien compró. Las pruebas gratuitas y las renovaciones no cuentan, y no se muestran importes |

En estos porcentajes solo están las personas que ya completaron su tiempo de seguimiento, para que la versión nueva no parezca peor solo por ser nueva.

## API

Los miembros y los tokens con el permiso `read` obtienen los mismos datos. Solo lee, y responde con recuentos, nunca con personas:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  "https://pulso.example.invalid/api/apps/$APP_ID/release-comparison" -d '{
    "platform": "ios",
    "baseline": { "appVersion": "2.3.0" },
    "candidate": { "appVersion": "2.4.0" },
    "window": { "mode": "concurrent", "days": 14 },
    "conversion": "checkout_completed"
  }'
```

`GET /api/apps/$APP_ID/release-comparison/options?days=30` lista las versiones que puedes comparar. Todos los campos y métodos están en el [protocolo](../protocol/release-comparison.md).

## Límites

- Quienes no comparten los informes de fallos parecen iguales a quienes no tuvieron ninguno. Lee con cuidado la proporción de cada lado si cambiaste cómo pides el [consentimiento](privacy.es.md).
- Alguien cuyas sesiones antiguas ya se [borraron por antigüedad](stored-data.es.md) cuenta como persona nueva.
- Un país o una [cohorte](cohorts.es.md) guardada aún no pueden acotar una comparación.
- Las comparaciones no se guardan ni se repiten solas. Para recibir un aviso cuando una actualización vaya peor, usa las [recomendaciones](release-recommendations.es.md#alertas).

# Qué hacer con una versión

[English](release-recommendations.md) · Español · [Compara dos versiones](release-comparison.es.md) · [Distribución gradual](ota-rollouts.es.md)

Mientras una actualización OTA llega a las personas, Pulso la compara con la que todos tenían antes y recomienda una de cinco cosas, con sus motivos. **Una recomendación no cambia nada.** Pausar, subir el porcentaje o volver atrás es decisión tuya, salvo que apruebes las [pausas automáticas](ota-policies.es.md) en un canal.

| Recomendación               | Qué significa                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Continuar**               | Está demostrado que las métricas que marcaste como necesarias siguen dentro de su margen, ninguna otra empeoró y no hay dudas |
| **Observar**                | Nada empeoró, pero no hay datos suficientes para decir que está bien                                                          |
| **Investigar**              | Algo empeoró, o lo parece. Averigua por qué antes de ofrecerla a más personas                                                 |
| **Pausar**                  | Una métrica importante empeoró más que su margen                                                                              |
| **Considerar volver atrás** | Lo mismo con una grave, como los cierres, y hay una actualización anterior que Pulso verificó                                 |

La falta de datos nunca es una buena noticia. Una app que no informa de sus cierres recibe **Observar**, no **Continuar**.

## Míralas

Abre **Estabilidad → Versiones → Recomendaciones**. La última actualización de cada canal, plataforma y runtime aparece durante 14 días, y mientras su distribución siga abierta. Cada una dice por qué, qué impide una acción más drástica, la evidencia de cada métrica y si puedes volver atrás.

Para las versiones de una tienda, elígelas en **Otras dos versiones** con el día en que empezó la nueva. Pulso no puede pausar ni revertir una tienda, así que recomienda **Investigar** como mucho.

Los SDK no necesitan cambios. Una persona cuenta si aceptó la analítica y se la ve usando la actualización, como en una [comparación](release-comparison.es.md#quién-está-en-cada-lado).

## Por qué tarda en acusar y en absolver

- **No mira todo el rato.** Si miras cada hora hasta que algo parezca mal, algo lo parecerá. Cada actualización tiene un plan fijo de una revisión cada 6 horas, y la probabilidad de una falsa alarma se reparte entre todas. Entre dos revisiones la respuesta no cambia, por mucho que recargues.
- **Cuenta todas las métricas.** Cuantas más vigilas, más evidencia necesita cada una. Desactiva aquellas por las que no harías nada.
- **Claro no es lo mismo que importante.** Cada métrica tiene un margen. Una diferencia real por debajo no importa, y una grande sin demostrar solo lleva a **Investigar**.
- **Las mismas personas en los dos lados.** Quien actualizó entre medias está en ambos. Pulso amplía los rangos por eso, y no se fía de la conversión ni de las compras cuando la mayoría usó las dos.

Por eso necesita personas. Con los umbrales por defecto, demostrar que los cierres no crecieron más de medio punto pide unas 12.000 personas por lado cuando el 1 % tiene un cierre, y unas 4.000 cuando es el 0,2 %. Un problema claro necesita muchas menos: unas 2.600 por lado para pasar del 1 % al 3 %, y 800 del 1 % al 5 %. Una app pequeña verá a menudo **Observar**. Si no te sirve, sube el margen de los cierres o acorta la evaluación.

## Umbrales

Quien puede gestionar la app los cambia con **Cambiar umbrales**. Cada cambio queda en el [registro de auditoría](audit-log.es.md) con los valores de antes y de después, porque cambiar las reglas durante una distribución cambia su respuesta.

| Ajuste                         | Por defecto | Qué hace                                                                                    |
| ------------------------------ | ----------- | ------------------------------------------------------------------------------------------- |
| Evaluar cada versión durante   | 14 días     | Menos días son menos revisiones, y cada una necesita menos evidencia                        |
| Personas por lado              | 200         | Con menos, solo se menciona una diferencia muy evidente, como señal temprana que investigar |
| Horas antes de **Continuar**   | 24 h        | Para que cubra al menos un día entero                                                       |
| Registros con versión conocida | 90 %        | Por debajo, recomienda **Investigar** como mucho                                            |
| Personas que usaron ambas      | 50 %        | Por encima, la conversión, la activación y las compras llevan a **Investigar** como mucho   |
| Seguir a cada persona          | 24 h        | Cuánto tiempo tienen para ocurrir la conversión, la activación y las compras                |

Cada métrica tiene el empeoramiento que importa, la acción más drástica a la que puede llevar y si es necesaria para continuar:

| Métrica                          | Margen                | Como máximo             | Necesaria para continuar |
| -------------------------------- | --------------------- | ----------------------- | ------------------------ |
| Personas con un cierre           | 0,5 puntos            | Considerar volver atrás | Sí                       |
| Personas con otro error          | 3 puntos              | Pausar                  | No                       |
| Arranque de la app               | 20 % de la referencia | Pausar                  | No                       |
| Pantallas y peticiones           | 30 % de la referencia | Investigar              | No                       |
| Conversión, activación y compras | 10 % de la referencia | Pausar                  | No                       |

La conversión y la activación solo se miden cuando eliges sus eventos.

## Volver atrás

Pulso solo sugiere volver atrás tras comprobar que hay una actualización anterior para todos en el mismo canal, plataforma, runtime y clave, que es la que se compara, que su contenido es distinto, que no se publicó nada más nuevo, que todos sus archivos están en el servidor, que su certificado es válido y que la app sirve actualizaciones. Si algo falla, ves qué es, y la recomendación se queda en **Pausar**.

**Pulso no puede saber si la actualización anterior funciona con los datos que la nueva guardó en el dispositivo.** Compruébalo tú. Después, prepara el comando en **Actualizaciones OTA**: se [firma en tu lado](ota.es.md), nunca en Pulso.

## Incidencias externas a la app

Si tu proveedor de pagos se cae en plena distribución, la actualización nueva puede parecer culpable. Anótalo en **Incidencias externas a la app**, con sus fechas y su plataforma. Mientras una coincida con la evaluación, Pulso no sugiere volver atrás ni **Continuar**.

Pulso todavía no detecta estas incidencias. Una lista vacía significa que nadie anotó ninguna, no que no pasara nada.

## Alertas

Crea una [regla](alerts.es.md) del tipo **Recomendación sobre una versión** y elige a partir de qué recomendación quieres enterarte. Recibes un aviso por cada actualización y recomendación, y otro solo si se vuelve más urgente. No hay aviso cuando la situación mejora, así que mira la página antes de subir el porcentaje. Si una política [pausa una distribución](ota-policies.es.md), el aviso te dice eso, sea cual sea la recomendación de la regla.

## API

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/release-recommendations"
```

Para evaluar las dos versiones que elijas:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  "https://pulso.example.invalid/api/apps/$APP_ID/release-recommendations" -d '{
    "platform": "ios",
    "baseline": { "appVersion": "2.3.0" },
    "candidate": { "appVersion": "2.4.0" },
    "since": "2026-12-20"
  }'
```

Las dos solo leen, con el permiso `read`. Todos los campos, ajustes y métodos están en el [protocolo](../protocol/release-recommendation.md).

## Límites

- Describe una diferencia entre dos grupos de personas, no su causa. Quienes actualizan primero no son como los demás.
- Quienes no comparten los informes de fallos parecen iguales a quienes no tuvieron ninguno.
- El porcentaje de peticiones con fallo aún no tiene rango, así que está en las comparaciones pero no aquí.
- Los datos que llegan más de una hora después de una revisión cuentan en la siguiente, y pueden cambiar las cifras de un periodo anterior.
- Justo después de subir un porcentaje, puede verse a pocas personas usando la actualización para las que la tienen ofrecida. Tardan un tiempo en recibirla.

# ¿Ha funcionado la corrección?

[English](issue-verification.md) · Español · [Vincula la corrección](issue-fixes.es.md) · [Recomendaciones de versiones](release-recommendations.es.md) · [Protocolo](../protocol/issue-verification.md)

Una incidencia sin errores nuevos puede estar corregida, o puede que nadie haya llegado todavía a esa pantalla. Pulso compara cada cuánto ocurría el error antes con cada cuánto ocurre en las versiones que tienen la corrección, entre las personas que podían sufrirlo.

**Nunca cambia la incidencia.** Tú decides cuándo marcarla como resuelta.

## Antes de empezar

- Un [intento de corrección](issue-fixes.es.md) con su commit.
- El despliegue de ese commit en el [registro de versiones](release-registry.es.md), con su versión y compilación o su actualización. Así sabe Pulso quién tiene la corrección.
- Usuarios con consentimiento de analítica. Los SDK no necesitan cambios.

## Verlo

Abre la incidencia. Cada intento tiene una sección **¿Ha funcionado?**, con una respuesta por plataforma:

| Respuesta                | Qué significa                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Sin verla en uso**     | No se ha visto a nadie usar código con la corrección, o Pulso no sabe cuál la tiene                        |
| **Faltan datos**         | Es pronto, la ha usado poca gente o no hay con qué comparar. Que no haya errores todavía no demuestra nada |
| **Mejor, sin verificar** | Ocurre claramente menos, pero quedan errores o alguna duda                                                 |
| **Sigue ocurriendo**     | Con la corrección continúa, a la mitad del ritmo anterior o más                                            |
| **Verificada**           | Ningún error con la corrección, donde debería haber habido varios y el azar no lo explicaría               |
| **Ha vuelto**            | Se verificó y después volvió a ocurrir en código con la corrección                                         |

Debajo están la muestra, lo que falta para una respuesta más firme y las versiones con sus errores.

Por ejemplo, antes de la corrección 2.800 días de uso llegaron al pago y 280 tuvieron el error. Con la corrección hubo 2.000 sin ninguno. Al ritmo anterior habrían sido unos 200, así que está **Verificada**.

## Cómo cuenta

- **Un día de uso es una persona en un día.** Quien tiene diez errores en un día cuenta una vez.
- **Por la versión que se ejecutó, no por cuándo llegaron los datos.** Los errores de quien no actualizó, los informes enviados tarde y los cierres de una sesión anterior nunca cuentan contra la corrección. Los que no dicen su versión aparecen como desconocidos.
- **Una versión posterior no tiene la corrección por serlo.** Regístrala con su commit. Si se compiló con otro, [declárala](issue-fixes.es.md). Una versión declarada nunca está **Verificada**, porque solo lo dice alguien.
- **No mira todo el rato.** Hay una comprobación cada 6 horas durante 14 días, desde que 200 personas llegaron al flujo con la corrección. Recargar no adelanta las buenas noticias.
- **Cada plataforma va aparte.** Una corrección puede funcionar en iOS y no en Android.

### Qué precede al error

Pulso busca la pantalla o el evento que precede a casi todos los errores, y solo cuenta a quien llegó ahí. Si se equivoca, pulsa **Cambiar qué precede al error** y escribe el nombre exacto de una pantalla, un evento o una operación de rendimiento.

Elige algo que ocurra con el error y sin él. Un evento como `payment_failed` desaparece con el error, y entonces parecería que nadie estuvo expuesto. Si la corrección cambió el nombre de la pantalla, usa un evento que envíen las dos versiones.

Sin ese paso, Pulso solo sabe quién abrió la app. Lo dice, y la respuesta es como máximo **Mejor, sin verificar**.

### Incidencias nuevas parecidas

Tras una corrección, el mismo error puede aparecer con otro nombre, porque cambió el código. Pulso muestra las incidencias nuevas con el mismo tipo, mensaje o lugar. Abre cada una. Si es otro problema, pulsa **Es otro problema**. Hasta entonces no hay **Verificada**. Nunca se unen solas.

## Cuánto uso necesita

Más cuanto más raro es el error. Estos son los días de uso sin errores que hacen falta, con 14 días anteriores a la corrección, los umbrales por defecto y una plataforma:

| Personas | 1 de cada 10 días de uso lo tenía | 1 de cada 20 | 1 de cada 100 |
| -------- | --------------------------------- | ------------ | ------------- |
| 300      | 118                               | 266          | 1.820         |
| 1.000    | 110                               | 239          | 1.448         |

Hacen falta más cuando los errores son de unas pocas personas que los repiten. Los umbrales son los de las [recomendaciones](release-recommendations.es.md#umbrales): **con menos de 200 personas en cada lado no hay respuesta**, salvo que bajes ese número.

## Qué no puede decir

- **Que la corrección sea la causa.** La misma versión tiene otros cambios, y un problema de un servidor puede terminar ese mismo día. Pulso avisa cuando las versiones sin la corrección también mejoraron y cuando anotaste una incidencia externa en esos días. El resto no lo ve.
- **Que no ocurra nunca.** Verificada es «claramente menos que antes, y no se ha visto ninguno». En nuestras simulaciones con una corrección que dejaba 1 de cada 10 errores, se dio por verificada en algún momento hasta en el 14 % de los casos, y la mayoría cambió después al llegar un error. Con una corrección que no hacía nada, o que dejaba la mitad de los errores, en ninguno.
- **Nada firme sobre informes sin persona.** Los cierres que iOS y Android informan en el siguiente arranque no dicen de quién son en algunos SDK. Se cuentan, pero no pueden quedar en **Verificada**.
- **Nada cuando los datos ya no están.** La respuesta se calcula al mirar. Si la [retención](privacy.es.md) borra los días anteriores a la corrección, vuelve a **Faltan datos**. Anota la respuesta cuando cierres la incidencia.
- **Nada de una corrección que tarda demasiado.** Se busca durante 90 días desde que registras el despliegue.

## Desde la API

Con un token que tenga el alcance `read`:

```sh
curl -fsS -H "Authorization: Bearer $PULSO_API_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/issues/$ISSUE_ID/fixes/pr-412/verification"
```

Para corregir el flujo o descartar una incidencia parecida, envía el `review.revision` que leíste, con el alcance `write`. Cada lista sustituye a la anterior:

```sh
curl -fsS -X PATCH -H "Authorization: Bearer $PULSO_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"revision":0,"flows":[{"platform":"ios","kind":"screen","name":"Checkout"}],"dismissed":["OTHER_ISSUE_ID"]}' \
  "https://pulso.example.invalid/api/apps/$APP_ID/issues/$ISSUE_ID/fixes/pr-412/verification"
```

Estos cambios quedan en el [registro de actividad](audit-log.es.md). Un agente lee lo mismo con `pulso_fix_verification` del [servidor MCP](mcp-tools.es.md), y no puede corregir nada.

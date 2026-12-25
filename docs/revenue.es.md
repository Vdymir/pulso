# Ingresos

[English](revenue.md) · Español · [Conectar RevenueCat](integrations.es.md#revenuecat) · [Cohortes](cohorts.es.md)

La pestaña **Ingresos** muestra lo que RevenueCat envía por su webhook: ventas brutas, reembolsos, ingresos netos, ganancia estimada, MRR, suscripciones, pruebas gratuitas, bajas e ingresos por producto, tienda, país y plataforma. Los precios están en USD. Los reembolsos cuentan como ingresos negativos y los eventos de sandbox quedan fuera salvo que los incluyas. Para conectar RevenueCat, consulta [Conectar RevenueCat](../README.es.md#conectar-revenuecat).

Los ingresos se cruzan con el uso por el ID de usuario: llama a `Purchases.logIn(userId)` y a `pulso.identify(userId)` con el mismo ID, o a `pulso.linkRevenueCat(await Purchases.getAppUserID())` para usuarios anónimos de RevenueCat. Las compras que no se pueden cruzar cuentan en los totales, pero no en lo que necesita datos de uso, como los ingresos por plataforma o el LTV por cohorte.

## LTV por cohorte

**LTV por cohorte** muestra cuántos ingresos aporta por usuario cada cohorte de adquisición a medida que envejece. Responde a preguntas como «¿los usuarios que llegaron en noviembre pagan más a los 30 días que los de octubre?» o «¿Android alcanza a iOS a los 90 días?».

### Definiciones

| Término                    | Significado                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Alta (primera vez visto)   | El inicio de la primera sesión del usuario en Pulso. Un usuario es un ID de usuario, o un ID anónimo hasta que se identifica, como en el resto de Pulso            |
| Grupo                      | La semana UTC (de lunes a domingo) o el mes natural de la primera sesión (por defecto, la semana), o la plataforma de esa primera sesión                           |
| Ingresos netos             | Compras y renovaciones de producción menos reembolsos, en USD antes de comisiones e impuestos. Los eventos de sandbox siempre quedan fuera                         |
| Dn                         | Ingresos netos de los primeros n + 1 días tras la primera sesión, en ventanas de 24 horas desde ese momento. D0 son las primeras 24 horas y D7 los primeros 8 días |
| Ingresos por usuario en Dn | Ingresos netos hasta Dn de los usuarios que llegaron a Dn, divididos entre todos ellos, paguen o no                                                                |
| Pagadores                  | Usuarios con al menos una compra de producción. La conversión es pagadores entre usuarios                                                                          |
| ARPU y ARPPU               | Ingresos netos hasta hoy divididos entre usuarios y entre pagadores. No sirven para comparar grupos de distinta edad: compara los días                             |

Los días son **D0, D1, D7, D14, D30, D60, D90, D180 y D365**: el primer día, la primera semana y los horizontes habituales de las suscripciones (mes, trimestre, semestre y año).

### Celdas incompletas

Un usuario cuenta en Dn solo cuando han pasado n + 1 días completos desde su primera sesión. Los valores nunca se extrapolan:

- Una celda está **completa** cuando todos los usuarios del grupo llegaron a ese día. El panel colorea las celdas completas en una escala verde.
- Una celda está **incompleta** cuando solo llegaron algunos. El valor cubre solo a esos usuarios, que son los más antiguos del grupo, y el panel la muestra rayada con cuántos usuarios cubre (por ejemplo `57/94`).
- Cuando ningún usuario llegó a un día, la celda queda vacía. El panel oculta los días a los que no llegó ningún grupo.

El gráfico de líneas dibuja los ingresos por usuario de todos los usuarios y de hasta cinco de los grupos más grandes. Cada línea termina en el último día al que llegaron todos los usuarios de su grupo, y los días están equiespaciados, no a escala.

### Exclusiones y casos límite

- **Sin datos de ingresos.** Si a la app nunca llegó un evento de RevenueCat, ni de producción ni de sandbox, los campos de ingresos son `null` (desconocidos), no `0`, y el panel lo indica. Los tamaños de las cohortes se muestran igualmente. Si solo llegaron eventos de sandbox, los ingresos son `0`.
- **Ingresos sin cruzar.** Los ingresos sin ID de usuario, o cuyo usuario nunca tuvo una sesión, no tienen alta y quedan fuera.
- **Ingresos anteriores a la primera sesión.** Los ingresos de hasta un día antes de la primera sesión cuentan en D0, para absorber diferencias de reloj entre los dispositivos y RevenueCat. Los anteriores son de antes de que Pulso conociera al usuario, quedan fuera y se cuentan en `revenueData.excludedBeforeFirstSeen`.
- **Conservación y borrado.** El alta sale de las sesiones conservadas. Si una app hace caducar los datos de analítica, los usuarios cuyas primeras sesiones se borraron parecen más nuevos de lo que son: conserva la analítica al menos tanto como la ventana de LTV que consultes. Los usuarios borrados desaparecen de todos los grupos.
- **Cohortes guardadas.** Elegir una cohorte guardada deja solo a sus miembros **actuales**, los que lista su página de miembros, y los sigue agrupando por alta o plataforma.

### API

`GET /api/apps/:appId/revenue/ltv` requiere acceso de lectura a la app, como el resto de rutas de ingresos. Una app fuera del alcance de quien llama responde 404.

| Parámetro | Valores                              | Por defecto                                                     |
| --------- | ------------------------------------ | --------------------------------------------------------------- |
| `group`   | `week`, `month` o `platform`         | `week`                                                          |
| `cohort`  | ID de una cohorte guardada de la app | Todos los usuarios. Un ID desconocido responde 404              |
| `from`    | Fecha de alta, `YYYY-MM-DD` (UTC)    | 180 días antes de `to`. Se retrasa al inicio de su semana o mes |
| `to`      | Última fecha de alta, incluida       | Hoy. Las fechas posteriores se quedan en hoy                    |

La ventana entre `from` y `to` puede durar hasta 731 días. Los valores no válidos responden 400 con `error: "Invalid LTV query"` y un `detail` que nombra el primer campo incorrecto.

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/revenue/ltv?group=month&from=2026-07-01"
```

La respuesta tiene la forma descrita en la [versión en inglés](revenue.md#api): `revenueData` indica si hay datos de RevenueCat, `total` resume a todos los usuarios (`key: "all"`) y `groups` trae una fila por semana (`2026-10-05`, el lunes), mes (`2026-10`) o plataforma (o `unknown`). Cada fila tiene `users`, `payingUsers`, `payingConversion`, `netRevenue`, `arpu`, `arppu` y `marks`, con un elemento por día: `day`, `users` (el denominador), `complete`, `netRevenue`, `revenuePerUser` y `payingUsers`. Las semanas y los meses van de más antiguo a más reciente y las plataformas por tamaño; los grupos sin usuarios no aparecen.

En una base de datos de prueba con 10.000 usuarios, 30.000 sesiones, 100.000 eventos y 6.000 eventos de ingresos, el informe tarda unos 15 ms.

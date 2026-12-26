---
title: Explora la demo
description: Usa los datos de FitTrack para crear un embudo, leer un experimento de paywall guardado, comparar campañas y cohortes de adquisición, e investigar errores por versión.
head:
  - tag: title
    content: "Explora embudos, experimentos y errores | Pulso"
---

Inicia la [demo local opcional](/es/docs/#demo-opcional), selecciona FitTrack y elige 30 días. Tus cifras pueden variar respecto a las capturas.

## Detecta una caída de conversión

En Embudos añade `app_opened`, `paywall_viewed` y `trial_started` en ese orden. Elige una ventana de 24 horas y calcula. Compara qué proporción llega al paywall y qué proporción de quienes lo ven empieza una prueba. El denominador cambia en cada pregunta.

Cambia **sin desglose** por **con desglose por versión de la app** y vuelve a calcular para ver si alguna versión convierte peor. En **Rutas**, elige **después de** y `paywall_viewed` para ver adónde van quienes no empiezan una prueba. Consulta [Embudos y rutas](https://github.com/Vdymir/pulso/blob/main/docs/funnels.es.md) para los embudos abiertos y los filtros por paso.

## Evalúa el paywall

En Experimentos abre el experimento guardado **New paywall**. Compara los valores `control` y `v2` del flag `new-paywall` sobre `trial_started`, y su periodo planificado ya terminó, así que muestra un veredicto.

Revisa primero **Reparto esperado frente a observado**. Si los usuarios expuestos no se reparten cerca del 50/50 previsto, la comprobación indica un descuadre del reparto (SRM) y las conversiones no son fiables hasta que corrijas la asignación. Después compara la conversión de cada variante y su diferencia con el control. En la demo, el intervalo del 95 % de la diferencia está entero por encima de cero, así que el veredicto es **Una variante convierte mejor**. El intervalo de los ingresos por usuario todavía incluye el cero: `v2` inicia más pruebas, pero los datos aún no demuestran que ingrese más.

En **Métricas de protección**, comprueba que `v2` no empeora los cierres, los errores no fatales, la latencia de arranque o de carga de pantalla, ni los reembolsos. Una métrica marcada es motivo para investigar aunque el objetivo mejore. Para probar otro flag u otro objetivo sin guardar un experimento, abre **Comparar dos grupos cualesquiera** debajo de la lista. Consulta [Experimentos](https://github.com/Vdymir/pulso/blob/main/docs/experiments.es.md) para las reglas del veredicto y las llamadas del SDK que registran las exposiciones.

## Compara campañas

En Atribución deja **usuarios nuevos, por su primera campaña**, escribe `trial_started` como evento de conversión y aplica. La tabla muestra de dónde llegaron los usuarios nuevos. Debajo, **Conversión e ingresos por campaña** muestra, para cada fuente, medio y campaña, cuántos de esos usuarios empezaron una prueba en 30 días, con un intervalo del 95 %, la diferencia con el total de usuarios nuevos y sus ingresos netos en la misma ventana.

En los últimos 30 días la mayoría de los usuarios nuevos llegó de la campaña `spring_launch`. Las filas con menos de 30 usuarios se marcan como **muestra pequeña**: su intervalo es demasiado amplio para ordenarlas frente a las demás. Cambia a **sesiones, por la campaña que contienen** para atribuir cada sesión a su propia campaña. Su ventana por defecto es la misma sesión y las compras de la demo empiezan como pruebas gratuitas, así que elige una ventana más larga para ver ingresos. La tabla describe lo que pasó después de cada campaña, no lo que la campaña provocó. Consulta [Atribución de campañas](https://github.com/Vdymir/pulso/blob/main/docs/attribution.es.md) para las ventanas y las reglas.

## Compara cohortes de adquisición

En Ingresos busca **LTV por cohorte**. Cada fila agrupa a los usuarios por la semana en que se vieron por primera vez, y cada columna muestra los ingresos netos por usuario hasta ese día: D0 son las primeras 24 horas, D7 los primeros 8 días, y así sucesivamente. Las celdas rayadas están incompletas porque algunos usuarios del grupo aún no han llegado a ese día.

Compara los grupos en el mismo día y no por ARPU, porque los grupos más antiguos han tenido más tiempo para pagar. Agrupa por mes de alta para una vista más estable, o por plataforma inicial para comparar iOS y Android. Consulta [Ingresos](https://github.com/Vdymir/pulso/blob/main/docs/revenue.es.md#ltv-por-cohorte) para las definiciones.

## Investiga una versión

En Errores abre un problema y compara la primera y la última versión afectadas. Revisa la traza y los usuarios de pago antes de priorizar la corrección. En Rendimiento compara el percentil 75 de arranque entre días completos. El tramo punteado indica un día parcial.

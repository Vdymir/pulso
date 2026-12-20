---
title: Explora la demo
description: Usa los datos de FitTrack para crear un embudo, evaluar un experimento de paywall e investigar errores por versión.
---

Inicia la [demo local opcional](/es/docs/#demo-opcional), selecciona FitTrack y elige 30 días. Tus cifras pueden variar respecto a las capturas.

## Detecta una caída de conversión

En Embudos añade `app_opened`, `paywall_viewed` y `trial_started` en ese orden. Elige una ventana de 24 horas y calcula. Compara qué proporción llega al paywall y qué proporción de quienes lo ven empieza una prueba. El denominador cambia en cada pregunta.

Elige **Desglose** por versión de la app y vuelve a calcular para ver si alguna versión convierte peor. En **Rutas**, elige Después de y `paywall_viewed` para ver adónde van quienes no empiezan una prueba. Consulta [Embudos y rutas](https://github.com/Vdymir/pulso/blob/main/docs/funnels.es.md) para los embudos abiertos y los filtros por paso.

## Evalúa el paywall

En Experimentos introduce `new-paywall` y `trial_started`. Compara las conversiones tras la exposición. Si el intervalo de confianza de la diferencia incluye el cero, la mejora observada por sí sola no permite declarar una variante ganadora.

## Investiga una versión

En Errores abre un problema y compara la primera y la última versión afectadas. Revisa la traza y los usuarios de pago antes de priorizar la corrección. En Rendimiento compara el percentil 75 de arranque entre días completos. El tramo punteado indica un día parcial.

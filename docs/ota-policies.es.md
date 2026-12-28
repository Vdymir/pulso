# Pausas automáticas de una distribución OTA

[English](ota-policies.md) · Español · [Distribución gradual](ota-rollouts.es.md) · [Qué hacer con una versión](release-recommendations.es.md)

Pulso compara cada actualización gradual con la anterior y [recomienda](release-recommendations.es.md) qué hacer. De forma predeterminada, lo haces tú. Si prefieres no depender de que alguien lea un aviso de madrugada, puedes permitir que Pulso **pause** las distribuciones de un canal cuando se demuestre que una actualización va peor.

Es lo único que puede hacer. **Nunca publica, sube un porcentaje, reanuda, cancela ni vuelve atrás.** Volver atrás necesita tu firma, y tu clave privada nunca llega a Pulso.

## Apruébalas

1. Revisa los [umbrales](release-recommendations.es.md#umbrales) de la app. Deciden cuánto es ir peor. Una métrica puede llevar a una pausa si su acción máxima es **Pausar** o **Considerar volver atrás**.
2. En **Configuración → Actualizaciones OTA → Pausas automáticas**, elige **Permitir pausas automáticas** en el canal. El diálogo enumera las métricas que pueden llevar a una pausa.
3. Apruébalo. Hace falta permiso para gestionar la app: el propietario, un administrador o un token con el alcance `manage`.

Abarca las distribuciones abiertas de ese canal y las próximas. Una actualización que publicaste para todos a la vez no tiene nada que pausar.

## Revócalas

Elige **Revocar** en el mismo sitio. Funciona al momento, también para una revisión que Pulso esté evaluando en ese instante. Puede hacerlo cualquiera que pueda cambiar distribuciones, con el alcance `ota` o `manage`.

**Si alguien cambia los umbrales, la aprobación deja de contar** hasta que se dé otra vez, porque Pulso pausaría por motivos que nadie aprobó. La página dice **Necesita otra aprobación** y, mientras tanto, Pulso no pausa nada. Una actualización de Pulso que añada un umbral hace lo mismo.

## Cuándo pausa

Pulso revisa cada actualización cada 6 horas. Solo pausa si:

- la última revisión demuestra que una métrica empeoró más que su margen, con personas suficientes en los dos lados;
- la revisión tiene datos posteriores al último cambio de la distribución. Después de subir el porcentaje o de reanudar, Pulso espera a la siguiente, que tarda hasta 7 horas;
- nada más puede explicar la diferencia: una [incidencia externa a la app](release-recommendations.es.md#incidencias-externas-a-la-app) que alguien anotó, muchos registros que no dicen qué usaban o un uso mucho mayor de la actualización nueva. En esos casos te deja la decisión;
- no ha pausado antes esa actualización. **Si la reanudas, Pulso no vuelve a pausarla.**

Si alguien cambia la distribución, los umbrales o la política mientras Pulso prepara su respuesta, la descarta y empieza de nuevo. Si la revisión falla, no pausa nada.

## Después de una pausa

Nadie más recibe la actualización, pero las apps que ya la tienen la conservan. Mira **Versiones → Recomendaciones** y decide:

- **Reanúdala**, si crees que la causa no es la actualización.
- **Cancélala** y publica una corregida.
- **Vuelve** a la anterior, [firmada por ti](ota-rollouts.es.md#avanza-pausa-o-cancela), para que llegue también a quienes tienen la nueva.

**Qué decidió Pulso** dice lo que hizo tras cada revisión, con la cifra en la que se basó, o por qué dejó la distribución como estaba. La pausa queda en el [registro de actividad](audit-log.es.md) con quién aprobó la política. Las [reglas de alerta](alerts.es.md) de recomendaciones sobre versiones también te avisan.

## En CI, con una aprobación para cada paso

[examples/expo-ota](../examples/expo-ota/.github/workflows/ota-next-step.yml) tiene un workflow de GitHub Actions que da el siguiente paso de una distribución. Alguien lo inicia con el ID de la actualización, y:

1. El primer trabajo lee la recomendación con un token que solo puede leer y escribe un resumen. Falla si el entorno `production` no tiene revisores obligatorios, porque entonces GitHub no esperaría.
2. Si Pulso recomienda **Continuar**, un segundo trabajo espera una aprobación y sube el porcentaje. Si recomienda **Considerar volver atrás**, otro trabajo espera una aprobación y firma el rollback con la clave que guardas en GitHub. Con cualquier otra recomendación no se ejecuta nada más.
3. Tras la aprobación, el trabajo lee otra vez la recomendación y se detiene si no es exactamente lo que se aprobó. Al subir el porcentaje envía la revisión aprobada, así que Pulso lo rechaza si la distribución cambió.

[`ota-promote.yml`](ota-promote.es.md#en-ci) exige lo mismo para llevar una actualización de `preview` a `production`. Los revisores obligatorios necesitan un repositorio público o un plan de GitHub que los incluya en los privados.

## API

```sh
# Qué está autorizado y qué significa para cada distribución abierta
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies"

# Aprueba las pausas automáticas en production, con el settingsId y la revisión de la respuesta anterior (0 la primera vez)
curl -X PUT -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies/production" \
  -d '{ "mode": "auto_pause", "revision": 0, "settingsId": "0123456789abcdef" }'

# Qué decidió Pulso tras cada revisión, y por qué
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies/decisions?updateId=$UPDATE_ID"

# Revócalas
curl -X DELETE -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/ota/policies/production"
```

Todos los campos y reglas están en el [protocolo](../protocol/ota-policies.md).

## Límites

- No es un freno de emergencia. La primera revisión llega 7 horas después de publicar, y una demostración necesita [muchas personas](release-recommendations.es.md#por-qué-tarda-en-acusar-y-en-absolver). Empieza con un porcentaje pequeño y mantén tus [alertas](alerts.es.md).
- Muestra una diferencia entre dos grupos de personas, no su causa. Puede pausar una actualización que está bien.
- Una actualización que ni siquiera arranca no envía nada, así que no se puede demostrar que vaya peor. Pulso la muestra como poco usada y te la deja a ti.
- La aprobación sigue en pie si quien la dio deja el equipo. Revócala si no debe seguir.
- Pulso sigue las 10 actualizaciones más recientes en evaluación. Una distribución que no aparece en **Distribuciones abiertas** nunca se pausa.
- Entre la última comprobación de un rollback en CI y su publicación, alguien aún podría publicar otra actualización. No publiques a mano mientras se ejecuta un trabajo.

# Entérate si Pulso mismo se cae

[English](external-probes.md) · Español · [Monitores de servicios](service-monitors.es.md) · [Despliegue](https://pulso.vdymirlabs.com/es/docs/deploy/) · [Protocolo](../protocol/probes.md)

Pulso te avisa cuando tu backend se cae, pero no puede avisarte de que se cayó su propio servidor: una máquina apagada no envía nada. Una **sonda** es un programa pequeño en **otra máquina** que mira Pulso desde fuera y te avisa por su cuenta.

Es opcional. Sin sonda no cambia nada. Viene con la CLI y necesita Node.js 22.13 o Bun 1.5, pero no el código ni la base de datos de Pulso. Con una basta para enterarte. No es una red que vigile desde todo el mundo.

## Pon en marcha una sonda

Ejecútala donde no llegue un fallo del servidor de Pulso: otro proveedor, tu oficina o un ordenador pequeño en casa. No en la misma máquina, y mejor tampoco en el mismo centro de datos.

1. Escribe dónde avisarte, en un archivo que solo puedas leer tú. Usa el mismo formato que los [destinos de alertas](alert-destinations.es.md) de Pulso, con los tipos `webhook`, `slack`, `discord`, `telegram` y `email`, hasta 10:

   ```sh
   (umask 077 && cat > destinations.json <<'JSON'
   [{ "id": "phone", "name": "Mi teléfono", "type": "telegram", "locale": "es", "botToken": "123456:REPLACE_WITH_YOUR_BOT_TOKEN", "chatId": 123456789 }]
   JSON
   )
   export PULSO_PROBE_DESTINATIONS_FILE="$PWD/destinations.json"
   ```

2. Envía una prueba a cada destino:

   ```sh
   npx @vdymirlabs/pulso-cli probe test --endpoint https://pulso.example.invalid --lang es
   ```

   Un `webhook` recibe el mismo [formato firmado](alert-destinations.es.md) que las alertas de Pulso, con `pulso` como ID de la app y los tipos `pulso_down`, `pulso_still_down`, `pulso_recovered` y `test`.

3. Iníciala con la dirección que usan tus apps, para que también vea tu proxy y tu certificado:

   ```sh
   npx @vdymirlabs/pulso-cli probe --endpoint https://pulso.example.invalid --lang es
   ```

## Qué detecta

Pide `GET /health` cada minuto, con un 10 % de variación, y con una conexión nueva cada vez.

| Dice                                      | Cuándo                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| No respondió a tiempo                     | El servidor está apagado, congelado o demasiado ocupado                                           |
| Falló la conexión                         | No hay nada escuchando ahí, o lo rechaza un cortafuegos                                           |
| No se encontró su nombre                  | El DNS no tiene ninguna dirección para él                                                         |
| Su certificado TLS no es válido           | Caducó, es de otro nombre o no lo firmó nadie en quien confíe la máquina                          |
| Falló el servidor que tiene delante       | El proxy responde con un 5xx porque no llega a Pulso                                              |
| Su dirección redirige                     | Una página de inicio de sesión u otra dirección. La sonda nunca la sigue                          |
| Responde algo que no es Pulso             | Una página de mantenimiento u otro sitio                                                          |
| No puede leer su base de datos            | Pulso responde, pero `/health` falla                                                              |
| Sus alertas o sus monitores se detuvieron | Pulso responde, pero no completa una ronda de alertas en 20 minutos, o no mira sus monitores en 5 |

- **Caído** necesita 3 fallos seguidos, separados 20 segundos. Son unos 2 minutos. La caída empieza con el primero.
- **De vuelta** necesita 2 respuestas buenas seguidas, y la caída termina con la primera.
- Si vuelve a caer en menos de 30 minutos, te avisa, y después espera 30 minutos sin fallos para decir que volvió. Un servidor que sube y baja no te llena de mensajes.
- Mientras siga caído recibes un recordatorio 1, 6 y 24 horas después del inicio, y ninguno más.

### Cuando la que no tiene red es la sonda

Después de cada fallo, la sonda mira un **control**: otra dirección que debe responder en ese momento. Si no responde ninguna, el fallo no cuenta, y no te avisa de una caída que puede ser tuya.

Sin `--control`, los controles son los servidores que reciben tus mensajes, como `api.telegram.org`, sin tu secreto. Si no se puede llegar a ellos, tampoco llegaría ningún mensaje. Puedes elegir otros, en cualquier servidor menos el de Pulso. Basta con que responda uno, con cualquier estado:

```sh
npx @vdymirlabs/pulso-cli probe --endpoint https://pulso.example.invalid --control https://example.com,https://example.org
```

Solo demuestra que la sonda llega a algún sitio. Si el problema está en el camino entre la sonda y Pulso, la sonda dirá que Pulso está caído aunque otros sí lleguen.

## Mantenla en marcha

### Como servicio

Con `npm install -g @vdymirlabs/pulso-cli`, para systemd en `/etc/systemd/system/pulso-probe.service`:

```ini
[Unit]
Description=Pulso probe
Wants=network-online.target
After=network-online.target

[Service]
DynamicUser=yes
StateDirectory=pulso-probe
LoadCredential=destinations:/etc/pulso-probe/destinations.json
Environment=PULSO_PROBE_DESTINATIONS_FILE=%d/destinations
ExecStart=/usr/bin/env pulso probe --endpoint https://pulso.example.invalid --state /var/lib/pulso-probe/state.json
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

### En un contenedor

La imagen de Pulso no incluye la CLI. Usa la de Bun o la de Node:

```sh
docker run -d --name pulso-probe --restart unless-stopped \
  -v pulso-probe:/state -v "$PWD/destinations.json:/run/destinations.json:ro" \
  -e PULSO_PROBE_DESTINATIONS_FILE=/run/destinations.json \
  oven/bun:1.5-slim bunx --bun @vdymirlabs/pulso-cli probe \
  --endpoint https://pulso.example.invalid --state /state/probe.json
```

### Con cron

`--once` mira hasta estar segura, te avisa si algo cambió y termina. El archivo de estado une una ejecución con la siguiente. Cron tiene un `PATH` corto propio, así que di dónde están Node.js y `pulso`:

```cron
PATH=/usr/local/bin:/usr/bin:/bin
*/5 * * * * PULSO_PROBE_DESTINATIONS_FILE=$HOME/destinations.json pulso probe --once --every 5m --endpoint https://pulso.example.invalid >/dev/null
```

| Código de salida | Significado                                                            |
| ---------------- | ---------------------------------------------------------------------- |
| `0`              | Pulso está activo                                                      |
| `2`              | Pulso está caído o se detuvieron sus alertas                           |
| `3`              | No lo sabe: no tiene red, o falló solo algunas veces                   |
| `1`              | Ajustes incorrectos, otra sonda tiene el estado o se perdió un mensaje |

### En CI programado

Si no tienes otra máquina, puede hacerlo un trabajo programado. Con `--once` puedes omitir los destinos: el trabajo falla cuando Pulso está caído, y tu CI te avisa como de cualquier otro fallo. Para eso necesita un `--control`.

```yaml
name: Pulso probe
on:
  schedule:
    - cron: "*/15 * * * *"
permissions: {}
jobs:
  probe:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: >-
          npx @vdymirlabs/pulso-cli probe --once
          --endpoint https://pulso.example.invalid --control https://example.com
```

Es la opción más débil. GitHub inicia tarde los trabajos programados cuando está ocupado, a veces se los salta, y los desactiva en repositorios públicos sin actividad durante 60 días. Cada trabajo empieza sin estado, así que todas las ejecuciones fallan hasta que Pulso vuelve, y nadie dice que volvió.

## Ajustes

| Opción           | Por defecto   | Significado                                                            |
| ---------------- | ------------- | ---------------------------------------------------------------------- |
| `--endpoint URL` | Obligatoria   | Dirección de Pulso. HTTPS, salvo en la misma máquina                   |
| `--interval N`   | `60`          | Segundos entre miradas, de 5 a 3600. Mientras confirma, 20 como máximo |
| `--timeout N`    | `10`          | Segundos que espera una respuesta, de 1 a 60                           |
| `--failures N`   | `3`           | Fallos seguidos para decir que está caído, de 2 a 10                   |
| `--recoveries N` | `2`           | Respuestas buenas seguidas para decir que volvió, de 1 a 10            |
| `--control LIST` | Los destinos  | Direcciones HTTPS, separadas por comas                                 |
| `--name NAME`    | Ninguno       | Va en los mensajes, para saber qué sonda fue                           |
| `--state FILE`   | En `~/.pulso` | Lo que recuerda. Cada sonda necesita el suyo                           |
| `--once`         | Desactivada   | Mira una vez y termina                                                 |
| `--every TIME`   | `1h`          | Con `--once`, cada cuánto la ejecutas, como `15m`. Solo lo usa Pulso   |
| `--lang en\|es`  | `en`          | Idioma de lo que imprime. Cada mensaje usa el `locale` de su destino   |

| Variable                   | Significado                                                                      |
| -------------------------- | -------------------------------------------------------------------------------- |
| `PULSO_PROBE_DESTINATIONS` | El JSON con los destinos. Obligatoria, salvo con `--once`                        |
| `PULSO_PROBE_TOKEN`        | La credencial para [informar a Pulso](#haz-que-pulso-sepa-de-la-sonda). Opcional |

Las dos pueden venir de un archivo: `PULSO_PROBE_DESTINATIONS_FILE` y `PULSO_PROBE_TOKEN_FILE`.

## Pausa los mensajes

Antes de actualizar o mover Pulso, en la máquina de la sonda:

```sh
npx @vdymirlabs/pulso-cli probe pause --endpoint https://pulso.example.invalid --for 2h
```

Siempre tiene un final, 14 días como máximo. La sonda sigue mirando. Cuando termina la pausa, solo te avisa de lo que siga mal. `probe resume` la termina antes, y `probe status` la muestra. Pasa el mismo `--state` que usa la sonda, si tiene uno.

## Haz que Pulso sepa de la sonda

Una sonda que muere tampoco dice nada. Si informa a Pulso, Pulso se da cuenta, y además muestra las caídas que vio la sonda.

1. Como administrador, abre **Seguridad**, después **Sondas externas**, y elige **Añadir sonda**. Elige a quién avisar si deja de informar: son los destinos de alertas del servidor, salvo los gestores de incidencias.
2. Copia su credencial, que se muestra una sola vez, en un archivo que solo pueda leer la sonda. Pon su ruta en `PULSO_PROBE_TOKEN_FILE` y reinicia la sonda.

- La sonda informa cada 5 minutos, o en cada ejecución con `--once`.
- Para Pulso deja de informar cuando faltan 3 informes, y nunca antes de 15 minutos. Te avisa una vez, y otra cuando vuelve.
- El tiempo que Pulso estuvo caído no cuenta como silencio de la sonda.
- Cuando Pulso vuelve, la sonda envía las caídas que vio. Se muestran como lo que dice esa sonda. No cambian el [historial](service-history.es.md) ni los [incidentes](service-incidents.es.md) de tus servicios, que son de cada app.
- Pulso guarda las últimas 200 caídas de cada sonda, durante el tiempo que diga `PULSO_MONITOR_HISTORY_DAYS`.

**Relojes.** Los relojes de dos máquinas difieren, así que la sonda envía «hace tanto tiempo» y Pulso cuenta hacia atrás con su propio reloj. Si el de la sonda se desvía más de 2 minutos, Pulso lo dice. Las horas de los mensajes de la sonda son las de su propio reloj.

## Seguridad

- La credencial de una sonda (`prb_…`) solo envía sus propios informes. No lee nada, no abre otra ruta y no puede elegir qué pide Pulso. Reemplázala o bórrala en **Sondas externas**, y deja de funcionar en ese momento. Nunca le des a una sonda un token de API ni el de administración: los rechaza.
- Pulso acepta un informe cada 5 segundos de cada sonda, de 8 KB como máximo, y solo valores de listas cerradas. Con una credencial robada se pueden inventar caídas de esa sonda, o hacer que parezca viva.
- Los secretos de los destinos se quedan en la máquina de la sonda. No los envía a Pulso, no los imprime, no los escribe en su estado ni los admite como opciones, que podrían leer otros usuarios de la máquina.
- Solo usa HTTPS fuera de su propia máquina, siempre comprueba los certificados y nunca sigue redirecciones.
- `/health` es público. Con `?background=1` añade una palabra, `ok` o `stalled`, y nada sobre qué se detuvo, y [otra sobre el disco](storage.es.md#mira-cuánto-ocupa): `ok`, `low` o `full`.

## Límites

- Una sonda mira desde un solo lugar. Dos sondas te avisan dos veces, y Pulso no compara lo que dicen.
- Solo mira Pulso. Tus servicios los comprueba [el propio Pulso](service-monitors.es.md).
- No ve caídas más cortas que su intervalo, ni lo que pasa mientras su propia máquina está apagada.
- Se conecta directamente, e ignora variables de proxy como `HTTPS_PROXY`.
- Un mensaje puede llegar dos veces si la sonda se detiene justo después de enviarlo. Los que fallan los sigue intentando mientras sigan siendo ciertos.

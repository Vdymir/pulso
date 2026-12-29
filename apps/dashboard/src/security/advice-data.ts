// Advice for the checks about app data: webhooks, scrubbing, retention, limits and backups.
import type { SecurityCheck } from "../api.ts";
import { tr } from "../locale.ts";
import type { Advice } from "./advice-access.ts";
import { DEPLOY_DOCS, fullDate, plural } from "./text.ts";

export const DATA_ADVICE: Record<string, (check: SecurityCheck, n: number) => Advice> = {
  revenuecat_signature: (_c, n) => ({
    title: tr(
      `RevenueCat webhooks are not signed in ${plural(n, "app", "apps")}`,
      `Los webhooks de RevenueCat no están firmados en ${plural(n, "app", "apps")}`,
    ),
    passed: tr("RevenueCat webhooks are signed", "Los webhooks de RevenueCat están firmados"),
    why: tr(
      "These apps receive RevenueCat events, but Pulso cannot check that each one really comes from RevenueCat and was not changed on the way.",
      "Estas apps reciben eventos de RevenueCat, pero Pulso no puede comprobar que cada uno venga de verdad de RevenueCat y no se haya modificado.",
    ),
    fix: tr(
      "Copy the signing secret of the webhook in RevenueCat into the Settings of each app.",
      "Copia el signing secret del webhook de RevenueCat en los Ajustes de cada app.",
    ),
    appSection: "settings",
  }),
  scrubbing_off: (_c, n) => ({
    title: tr(
      `Personal data scrubbing is off in ${plural(n, "app", "apps")}`,
      `La limpieza de datos personales está desactivada en ${plural(n, "app", "apps")}`,
    ),
    passed: tr("Personal data scrubbing is on in every app", "La limpieza de datos personales está activa en todas las apps"),
    why: tr(
      "Emails, card numbers, tokens and other personal data that reach Pulso by mistake are stored as they arrive.",
      "Los emails, números de tarjeta, tokens y otros datos personales que lleguen a Pulso por error se guardan tal cual.",
    ),
    fix: tr(
      "Turn scrubbing on in the Privacy settings of each app, unless you have a documented reason not to.",
      "Activa la limpieza en los ajustes de Privacidad de cada app, salvo que tengas un motivo documentado.",
    ),
    appSection: "privacy",
  }),
  retention_unset: (_c, n) => ({
    title: tr(
      `${plural(n, "app keeps", "apps keep")} data forever`,
      `${plural(n, "app conserva", "apps conservan")} los datos para siempre`,
    ),
    passed: tr("Every app has a retention period", "Todas las apps tienen un periodo de conservación"),
    why: tr(
      "Data stays until someone deletes it by hand. Privacy laws such as the GDPR ask you to keep personal data only as long as you need it.",
      "Los datos se quedan hasta que alguien los borra a mano. Leyes como el RGPD piden guardar los datos personales solo el tiempo necesario.",
    ),
    fix: tr(
      "Choose how long to keep each kind of data in the Privacy settings of each app.",
      "Elige cuánto tiempo conservar cada tipo de dato en los ajustes de Privacidad de cada app.",
    ),
    appSection: "privacy",
  }),
  ingest_unlimited: (_c, n) => ({
    title: tr(
      `${plural(n, "app has", "apps have")} no ingest limit`,
      `${plural(n, "app no tiene", "apps no tienen")} límite de ingesta`,
    ),
    passed: tr("Every app has an ingest limit", "Todas las apps tienen un límite de ingesta"),
    why: tr(
      "The public key travels inside the app, so anyone can copy it and send events until the disk is full. A bug that sends in a loop does the same.",
      "La clave pública va dentro de la app, así que cualquiera puede copiarla y enviar eventos hasta llenar el disco. Un error que envía en bucle hace lo mismo.",
    ),
    fix: tr(
      "Set a limit well above your busiest minute in the Settings of each app, or PULSO_INGEST_LIMIT for all of them.",
      "Define un límite bastante por encima de tu minuto de más tráfico en los Ajustes de cada app, o PULSO_INGEST_LIMIT para todas.",
    ),
    appSection: "settings",
  }),
  ingest_throttled: (_c, n) => ({
    title: tr(
      `${plural(n, "app", "apps")} went over the ingest limit in the last 24 hours`,
      `${plural(n, "app superó", "apps superaron")} el límite de ingesta en las últimas 24 horas`,
    ),
    passed: tr("No app went over its ingest limit in the last 24 hours", "Ninguna app superó su límite en las últimas 24 horas"),
    why: tr(
      "Devices keep what Pulso refuses and send it later, but their queues are small. If this goes on, they drop the oldest events.",
      "Los dispositivos guardan lo que Pulso rechaza y lo envían después, pero sus colas son pequeñas. Si se alarga, descartan los eventos más antiguos.",
    ),
    fix: tr(
      "Look for an event that repeats too much in the Events section. Raise the limit if the traffic is real, or rotate the public key if someone is misusing it.",
      "Busca un evento que se repita demasiado en la sección Eventos. Sube el límite si el tráfico es real, o rota la clave pública si alguien abusa de ella.",
    ),
    appSection: "settings",
  }),
  backups: (c) => {
    const { state, lastAt, error } = c.data ?? {};
    const last = typeof lastAt === "number" ? fullDate(lastAt) : null;
    const passed = tr("Backups are up to date", "Las copias de seguridad están al día");
    const why = tr(
      "Everything that your apps send lives in one database file. If the disk fails or someone deletes the volume, only a backup brings it back.",
      "Todo lo que envían tus apps está en un único archivo de base de datos. Si falla el disco o alguien borra el volumen, solo una copia lo recupera.",
    );
    const link = { href: `${DEPLOY_DOCS}#${tr("backups", "copias-de-seguridad")}`, label: tr("Backup guide", "Guía de copias") };
    if (state === "pending") {
      return {
        title: tr("The first backup has not finished yet", "La primera copia de seguridad aún no ha terminado"),
        passed,
        why,
        fix: tr("Check again in a few minutes.", "Vuelve a comprobarlo en unos minutos."),
        link,
      };
    }
    if (state === "failed" || state === "stale") {
      const since = last
        ? tr(`The last good backup is from ${last}.`, `La última copia válida es del ${last}.`)
        : tr("There is no good backup.", "No hay ninguna copia válida.");
      return {
        title:
          state === "failed"
            ? tr("The last backup failed", "La última copia de seguridad falló")
            : tr("The newest backup is too old", "La copia de seguridad más reciente es demasiado antigua"),
        passed,
        why: `${since} ${tr("Newer data would be lost.", "Los datos posteriores se perderían.")}`,
        fix: error
          ? tr(`Fix this error: ${error}`, `Corrige este error: ${error}`)
          : tr(
              "Look for backup errors in the server log and check PULSO_BACKUP_DIR.",
              "Busca errores de copia en el registro del servidor y revisa PULSO_BACKUP_DIR.",
            ),
        link,
      };
    }
    if (state === "incomplete" && String(error).startsWith("The telemetry of the backends")) {
      return {
        title: tr(
          "The last backup lacks the traces and logs of the backends",
          "A la última copia le faltan las trazas y los registros de los backends",
        ),
        passed,
        why: tr(
          "Everything else was copied. PULSO_BACKUP_TELEMETRY=on asks for them too, and their file could not be read.",
          "Todo lo demás se copió. PULSO_BACKUP_TELEMETRY=on las pide también, y no se pudo leer su archivo.",
        ),
        fix: tr(`Fix this error: ${error}`, `Corrige este error: ${error}`),
        link,
      };
    }
    if (state === "incomplete") {
      return {
        title: tr("The last backup lacks files of OTA updates", "A la última copia le faltan archivos de actualizaciones OTA"),
        passed,
        why: tr(
          "The database was copied, but the server has lost files that apps download with their updates. Those downloads fail now, and would after a restore.",
          "La base de datos se copió, pero el servidor ha perdido archivos que las apps descargan con sus actualizaciones. Esas descargas fallan ahora, y fallarían tras restaurar.",
        ),
        fix: tr(`Fix this error: ${error}`, `Corrige este error: ${error}`),
        link,
      };
    }
    return {
      title: tr("Pulso is not making backups", "Pulso no está haciendo copias de seguridad"),
      passed,
      why,
      fix: tr(
        "Set PULSO_BACKUP_DIR to a directory on another disk. You can ignore this if another tool backs up the database.",
        "Define PULSO_BACKUP_DIR con un directorio en otro disco. Puedes ignorarlo si otra herramienta ya copia la base.",
      ),
      link,
    };
  },
};

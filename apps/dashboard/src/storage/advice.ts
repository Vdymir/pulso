// What the checks of the storage mean and how to fix them. Security shows them, and the page of the system too.
import type { SecurityCheck } from "../api.ts";
import { counted, date, int } from "../format.ts";
import { tr } from "../locale.ts";
import type { Advice } from "../security/advice-access.ts";

export const STORAGE_DOCS = tr(
  "https://pulso.vdymirlabs.com/docs/reference/storage/",
  "https://pulso.vdymirlabs.com/es/docs/reference/storage/",
);
const link = { href: STORAGE_DOCS, label: tr("Storage guide", "Guía de almacenamiento"), external: true };
const free = tr(
  "Free some space or grow the volume. Shorter retention periods and lower limits for traces and logs also help, from the next sweep on.",
  "Libera espacio o amplía el volumen. También ayudan plazos de conservación más cortos y límites más bajos de trazas y registros, desde la próxima limpieza.",
);

const reserve = (check: SecurityCheck): Advice => {
  const { apps, telemetry } = check.data ?? {};
  const passed = tr("The disk has room for everything", "En el disco cabe todo");
  if (apps === "full")
    return {
      title: tr("There is no space, so the apps have to wait", "No queda espacio, así que las apps tienen que esperar"),
      passed,
      why: tr(
        "Pulso refuses what the apps send before the disk is full, so that nothing is damaged. They keep it and try again, but their queues are small and drop the oldest events in the end.",
        "Pulso rechaza lo que envían las apps antes de que el disco se llene, para que nada se dañe. Ellas lo guardan y lo vuelven a intentar, pero sus colas son pequeñas y al final descartan los eventos más antiguos.",
      ),
      fix: `${free} ${tr("Pulso goes on by itself.", "Pulso sigue por su cuenta.")}`,
      link,
    };
  return {
    title:
      telemetry === "errors_only"
        ? tr(
            "Only the errors of the backend logs are stored, to save space",
            "De los registros de los backends solo se guardan los errores, para ahorrar espacio",
          )
        : tr(
            "Traces and logs of the backends are not stored, to save space",
            "No se guardan trazas ni registros de los backends, para ahorrar espacio",
          ),
    passed,
    why: tr(
      "The disk is close to the space that Pulso keeps free. What matters least stops first, so that the apps can still send.",
      "El disco se acerca al espacio que Pulso deja libre. Lo menos importante se detiene primero, para que las apps puedan seguir enviando.",
    ),
    fix: free,
    link,
  };
};

const PROBLEMS: Record<string, string> = {
  no_folder: tr(
    "Its folder does not exist. Mount its disk, or change PULSO_TELEMETRY_PATH.",
    "Su carpeta no existe. Monta su disco o cambia PULSO_TELEMETRY_PATH.",
  ),
  corrupt: tr(
    "It is damaged. Stop Pulso, move the file away with its -wal and -shm files, and start again: the next one begins empty.",
    "Está dañado. Detén Pulso, aparta el archivo junto con sus archivos -wal y -shm y vuelve a arrancar: el siguiente empieza vacío.",
  ),
  locked: tr(
    "Another program keeps it locked. Close it, and Pulso goes on by itself.",
    "Otro programa lo tiene bloqueado. Ciérralo y Pulso seguirá por su cuenta.",
  ),
  disk_full: tr(
    "Its disk is full. Free some space, and Pulso goes on by itself.",
    "Su disco está lleno. Libera espacio y Pulso seguirá por su cuenta.",
  ),
  stopped: tr(
    "What writes it is not running. Pulso starts it again by itself. If this stays, look at the log of the server.",
    "Lo que lo escribe no está en marcha. Pulso lo arranca de nuevo por su cuenta. Si sigue así, mira el registro del servidor.",
  ),
  failed: tr(
    "It cannot be opened. Check its path and its permissions. The log of the server has the reason.",
    "No se puede abrir. Revisa su ruta y sus permisos. El registro del servidor tiene el motivo.",
  ),
};

const file = (check: SecurityCheck): Advice => {
  const { problem, moving, lostAt } = check.data ?? {};
  const passed = tr("The file of the traces and logs works", "El archivo de las trazas y los registros funciona");
  if (typeof problem === "string" && problem !== "moving")
    return {
      title: tr("The file of the traces and logs cannot be used", "No se puede usar el archivo de las trazas y los registros"),
      passed,
      why: tr(
        "The apps and the rest of the dashboard work as always. Traces and logs of the backends are not stored or shown meanwhile, and if that file ever had data, erasing a person has to wait.",
        "Las apps y el resto del panel funcionan como siempre. Mientras tanto no se guardan ni se muestran trazas ni registros de los backends, y si ese archivo tuvo datos alguna vez, borrar a una persona tiene que esperar.",
      ),
      fix: Object.hasOwn(PROBLEMS, problem) ? PROBLEMS[problem]! : problem,
      link,
    };
  if (typeof moving === "number" || problem === "moving")
    return {
      title: tr("An update is moving the traces and logs", "Una actualización está moviendo las trazas y los registros"),
      passed,
      why:
        typeof moving === "number"
          ? tr(
              `They go to a file of their own. Rows to go: ${int(moving)}. Until it ends, some may be missing in the searches.`,
              `Pasan a su propio archivo. Filas pendientes: ${int(moving)}. Hasta que termine, pueden faltar algunos en las búsquedas.`,
            )
          : tr("They go to a file of their own.", "Pasan a su propio archivo."),
      fix: tr(
        "Nothing to do. If Pulso stops, it goes on when it starts again.",
        "No hay que hacer nada. Si Pulso se detiene, continúa al arrancar de nuevo.",
      ),
      link,
    };
  return {
    title: tr(
      "The file of the traces and logs was missing, and a new one began",
      "Faltaba el archivo de las trazas y los registros, y empezó uno nuevo",
    ),
    passed,
    why:
      typeof lostAt === "number"
        ? tr(
            `Pulso noticed on ${date(lostAt)}. What backends sent before is not in the new one.`,
            `Pulso lo notó el ${date(lostAt)}. Lo que enviaron antes los backends no está en el nuevo.`,
          )
        : tr("What backends sent before is not in it.", "Lo que enviaron antes los backends no está en él."),
    fix: tr(
      "If you still have the old one, stop Pulso and put it back. If you deleted it on purpose, ignore this: it goes away in 7 days.",
      "Si aún tienes el anterior, detén Pulso y vuelve a ponerlo. Si lo borraste a propósito, ignóralo: este aviso desaparece en 7 días.",
    ),
    link,
  };
};

const WORDS: Record<string, (check: SecurityCheck) => Advice> = {
  disk_reserve: reserve,
  disk_days: (check) => {
    const days = Number(check.data?.days ?? 0);
    return {
      title: tr(
        `The disk may run out of space in ${counted(days, "day", "days")}`,
        `El disco puede quedarse sin espacio en ${counted(days, "día", "días")}`,
      ),
      passed: tr("The disk has room for more than 3 weeks", "El disco tiene sitio para más de 3 semanas"),
      why: tr(
        "This is the shortest estimate, from how much the files grew in the last two weeks. It may take longer.",
        "Es la estimación más corta, según lo que crecieron los archivos en las últimas dos semanas. Puede tardar más.",
      ),
      fix: free,
      link,
    };
  },
  telemetry_file: file,
  erasures_pending: (check) => {
    const n = check.count ?? 0;
    return {
      title: tr(
        `${counted(n, "erasure has", "erasures have")} not finished`,
        `${counted(n, "borrado sin", "borrados sin")} terminar`,
      ),
      passed: tr("Every erasure finished", "Todos los borrados terminaron"),
      why: tr(
        "What is left is in the file of the traces and logs, which could not be used.",
        "Lo que falta está en el archivo de las trazas y los registros, que no se podía usar.",
      ),
      fix: tr(
        "Fix that file. Pulso tries again when it starts and every 10 minutes.",
        "Arregla ese archivo. Pulso lo vuelve a intentar al arrancar y cada 10 minutos.",
      ),
      link,
    };
  },
};
/** Null when the check is about something else. */
export const storageAdvice = (check: SecurityCheck): Advice | null =>
  Object.hasOwn(WORDS, check.id) ? WORDS[check.id]!(check) : null;

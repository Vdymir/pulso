// Prepares the command that brings an earlier update back.
import { useId } from "react";
import type { OtaUpdate } from "../../api.ts";
import { useCopy } from "../../charts.tsx";
import { Dialog } from "../../Dialog.tsx";
import { date, platformName } from "../../format.ts";
import { tr } from "../../locale.ts";
import { rollbackCommand } from "./commands.ts";

export const Rollback = ({
  appId,
  update,
  severalKeys,
  onClose,
}: {
  appId: string;
  update: OtaUpdate;
  severalKeys: boolean;
  onClose: () => void;
}) => {
  const titleId = useId();
  const { copied, copy } = useCopy();
  const command = rollbackCommand(appId, update, severalKeys);
  const platform = platformName(update.platform);
  return (
    <Dialog labelledBy={titleId} onClose={onClose}>
      <h2 id={titleId}>{tr("Go back to this update", "Volver a esta actualización")}</h2>
      <p>
        {tr(
          `${platform} builds of ${update.channel} with runtime ${update.runtimeVersion} will get the content published on ${date(update.publishedAt)}${update.message ? `, “${update.message}”` : ""}.`,
          `Las builds de ${platform} del canal ${update.channel} con runtime ${update.runtimeVersion} recibirán el contenido publicado el ${date(update.publishedAt)}${update.message ? `, «${update.message}»` : ""}.`,
        )}
      </p>
      <p>
        {tr(
          "Run this in the Expo project, on the computer that has the private key. Pulso cannot do it from here: every update is signed with your key, which must never leave your side.",
          "Ejecútalo en el proyecto de Expo, en el ordenador que tiene la clave privada. Pulso no puede hacerlo desde aquí: cada actualización se firma con tu clave, que nunca debe salir de tu lado.",
        )}
      </p>
      <pre>{command}</pre>
      <ul className="set-list">
        <li>
          {tr(
            "Replace pat_… with an API token that can publish OTA updates of this app, and the path with that of your key.",
            "Sustituye pat_… por un token de API que pueda publicar actualizaciones OTA de esta app, y la ruta por la de tu clave.",
          )}
        </li>
        {severalKeys && (
          <li>
            {tr(
              `It was signed with the key “${update.keyId}”. Use that private key, in a checkout that has its certificate.`,
              `Se firmó con la clave «${update.keyId}». Usa esa clave privada, en una copia del proyecto que tenga su certificado.`,
            )}
          </li>
        )}
        <li>
          {tr(
            `It only changes ${platform}. If the other platform needs it too, do the same with its update.`,
            `Solo cambia ${platform}. Si la otra plataforma también lo necesita, haz lo mismo con su actualización.`,
          )}
        </li>
        <li>
          {tr(
            "Apps get it the next time they look for updates. Add --dry-run to try the command without publishing.",
            "Las apps la reciben la próxima vez que busquen actualizaciones. Añade --dry-run para probar el comando sin publicar.",
          )}
        </li>
      </ul>
      <div className="set-acts">
        <button type="button" className="primary" data-autofocus onClick={() => copy(command)}>
          {copied ? tr("Copied", "Copiado") : tr("Copy command", "Copiar comando")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
    </Dialog>
  );
};

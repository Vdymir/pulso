// Gradual rollouts: pulso ota rollout, and the --rollout flag of publish and promote.
import { describeUpdate } from "./ota-api.js";

const STATUS = (tr) => ({
  active: tr("active", "activa"),
  paused: tr("paused", "en pausa"),
  completed: tr("completed", "completada"),
  cancelled: tr("cancelled", "cancelada"),
  superseded: tr("replaced by a newer update", "sustituida por una actualización más reciente"),
});

/** Describes the rollout of an update after its ID, or nothing when everyone was offered it at once. */
export const describeRollout = ({ rollout }, tr) =>
  rollout
    ? tr(
        ` (gradual: ${rollout.percentage}%, ${STATUS(tr)[rollout.status]})`,
        ` (gradual: ${rollout.percentage} %, ${STATUS(tr)[rollout.status]})`,
      )
    : "";

/** Reads a whole percentage from 1 to 100. */
export const parsePercentage = (flag, value, tr) => {
  const percentage = /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (percentage < 1 || percentage > 100)
    throw Error(tr(`Expected --${flag} from 1 to 100`, `Se espera --${flag} entre 1 y 100`));
  return percentage;
};

/** The `rollout` of a publication. 100, like no flag, offers it to everyone at once. */
export const rolloutBody = ({ rollout }, tr) => {
  const percentage = rollout === undefined ? 100 : parsePercentage("rollout", rollout, tr);
  return percentage === 100 ? {} : { rollout: { percentage } };
};

/** Finds out before uploading whether the server would refuse a gradual update, or what one for everyone would end. */
export const checkRollout = ({ settings, rollouts = [], body, audiences, tr }) => {
  // An older server would ignore the percentage and offer the update to everyone.
  if (body.rollout && settings.rollouts !== true)
    throw Error(
      tr(
        "This server does not support gradual rollouts. Update Pulso first",
        "Este servidor no admite la distribución gradual. Actualiza antes Pulso",
      ),
    );
  for (const audience of audiences) {
    const open = rollouts.find(
      (u) =>
        ["active", "paused"].includes(u.rollout.status) &&
        ["channel", "platform", "runtimeVersion", "keyId"].every((name) => u[name] === audience[name]),
    );
    if (!open) continue;
    const which = describeUpdate(open) + describeRollout(open, tr);
    if (body.rollout)
      throw Error(tr(`Finish or cancel this rollout first: ${which}`, `Completa o cancela antes esta distribución: ${which}`));
    console.error(tr(`Warning: this ends the rollout of ${which}`, `Aviso: esto termina la distribución de ${which}`));
  }
};

const ACTIONS = ["percentage", "pause", "resume", "cancel"];

/** Whether the flags name exactly one change. */
export const hasOneAction = (values) => ACTIONS.filter((name) => values[name] !== undefined).length === 1;

/** Changes the rollout of one update. The content is already signed, so it takes no private key. */
export const rollout = async ({ api, values, tr }) => {
  const change = values.pause
    ? { status: "paused" }
    : values.resume
      ? { status: "active" }
      : values.cancel
        ? { status: "cancelled" }
        : { percentage: parsePercentage("percentage", values.percentage, tr) };
  const path = "/updates/" + encodeURIComponent(values.update);
  const before = await api("GET", path);
  if (!before.rollout)
    throw Error(tr(`Update ${values.update} is not gradual`, `La actualización ${values.update} no es gradual`));
  // The server refuses the change if somebody else changed the rollout after this read.
  const after = await api("PUT", path + "/rollout", { revision: before.rollout.revision, ...change });
  console.log(describeUpdate(after) + describeRollout(after, tr));
  if (values.pause || values.cancel)
    console.log(
      tr(
        "Apps that already have it keep it. To bring them back, use pulso ota rollback",
        "Las apps que ya la tienen la conservan. Para hacerlas volver, usa pulso ota rollback",
      ),
    );
};

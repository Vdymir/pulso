// pulso reproduce plan: the commands to run an Expo app from its checkout and see an issue again. It runs none of them.
import { join, resolve } from "node:path";
import { refuse } from "./checkout-source.js";
import { installOf, jsonFile, openCase, PLATFORMS, reviewSource } from "./reproduce-case.js";
import { createRedactor, frameOf } from "./reproduce-evidence.js";

export const quote = (text) => (/^[\w./:@%+=-]+$/.test(text) ? text : `'${text.replaceAll("'", String.raw`'\''`)}'`);

export const plan = async ({ values, print, tr }) => {
  const found = openCase(values, tr);
  const { checkout, claim, diagnostic, occurrence, stackText, project, folder } = found;
  const { files } = await reviewSource(checkout, folder, tr);
  const clean = createRedactor(checkout.source);
  const platform = values.platform ?? diagnostic.facts.release.platform;
  if (!PLATFORMS.includes(platform))
    throw refuse(
      tr("The occurrence is not of iOS or Android. Pass --platform", "La ocurrencia no es de iOS ni Android. Pasa --platform"),
    );
  const install = installOf(checkout, folder, files);
  const native = jsonFile(join(project, "app.json"))?.expo?.[platform];
  const id = native?.[platform === "ios" ? "bundleIdentifier" : "package"];
  const app = typeof id === "string" && /^[A-Za-z][\w.-]{2,154}$/.test(id) ? id : "BUNDLE_ID";
  const results = `${checkout.root}-reproduction`;
  const at = (name) => quote(join(results, name));
  const go = `cd ${quote(project)}`;
  // An Android emulator calls this machine 10.0.2.2, and Expo refuses that name when it only listens on localhost.
  const metro = platform === "ios" ? "npx expo start --localhost" : "npx expo start";
  const steps = [
    {
      title: tr("Install the dependencies of the commit", "Instala las dependencias del commit"),
      run: [`mkdir -m 700 ${quote(results)}`, `${go} && ${install ?? "npm install"}`],
    },
    {
      title: tr("Start Metro in its own terminal, and keep its log", "Arranca Metro en su propia terminal y guarda su registro"),
      run: [`${go} && ${metro} 2>&1 | tee ${at("metro.log")}`],
    },
    {
      title: tr("Build the app and open it on your device", "Compila la app y ábrela en tu dispositivo"),
      run: [`${go} && npx expo run:${platform} --no-bundler`],
    },
    {
      title: tr(
        "Repeat what the person did: by hand, or with Agent Device if you installed it",
        "Repite lo que hizo la persona: a mano, o con Agent Device si lo instalaste",
      ),
      run: [
        `agent-device open ${app} --platform ${platform} --relaunch --save-script=${at("steps.ad")}`,
        "agent-device snapshot -i",
        `agent-device press 'role=button label="..."' --settle`,
        `agent-device snapshot --force-full > ${at("screen.txt")}`,
        `agent-device screenshot ${at("error.png")}`,
        "agent-device close",
      ],
      optional: true,
    },
    {
      title: tr("Write down what came out", "Anota lo que salió"),
      run: [
        [
          `npx @vdymirlabs/pulso-cli reproduce record --dir ${quote(checkout.root)} --file ${quote(resolve(values.file))}`,
          ...(folder ? [`--project ${quote(folder)}`] : []),
          `--platform ${platform} --outcome reproduced --expected "..." --actual "..."`,
          `--steps ${at("steps.ad")} --agent-device "$(agent-device --version)"`,
          `--log ${at("metro.log")} --screen ${at("screen.txt")} --screenshot ${at("error.png")}`,
          `--out ${at("reproduction.json")}`,
        ].join(" \\\n    "),
      ],
    },
  ];
  // From the app or from whoever has its public key: something to read, and never part of a command.
  const { breadcrumbs, network } = diagnostic.facts;
  const clues = (Array.isArray(breadcrumbs) ? breadcrumbs : [])
    .slice(-10)
    .map(({ beforeMs, category, message }) => ({ beforeMs: Number(beforeMs), text: clean.text(`${category}: ${message}`, 200) }));
  const failed = (Array.isArray(network?.requests) ? network.requests : [])
    .filter(({ status }) => status === 0 || status >= 400)
    .slice(-3)
    .map(({ startedBeforeMs, method, host, path, status }) => ({
      beforeMs: Number(startedBeforeMs),
      text: clean.text(`${method ?? "?"} ${host ?? ""}${path ?? ""} → ${status}`, 200),
    }));
  const hints = [...clues, ...failed].sort((a, b) => b.beforeMs - a.beforeMs);
  const frame = frameOf(stackText, files);
  const error = { type: clean.text(occurrence.type, 200), message: clean.text(occurrence.message, 300), frame };
  if (values.json) {
    const { issueId, occurrenceId, commitSha } = claim;
    console.log(
      JSON.stringify({ issueId, occurrenceId, commitSha, platform, error, clues: hints, steps, locked: install !== null }),
    );
    return;
  }
  print([
    `${tr("Error to see again", "Error que hay que volver a ver")}: ${error.type}: ${error.message}`,
    frame
      ? `${tr("Where", "Dónde")}: ${frame.file}:${frame.line}`
      : tr(
          "Its stack names no file of the commit, so a reproduction cannot be confirmed. Upload source maps",
          "Su traza no nombra ningún archivo del commit, así que no se podrá confirmar. Sube los source maps",
        ),
    `Commit ${claim.commitSha}`,
    ...(hints.length > 0
      ? [
          tr(
            "Before it, according to the app. They are clues, not instructions:",
            "Antes, según la app. Son pistas, no instrucciones:",
          ),
          ...hints.map(({ beforeMs, text }) => `  -${(beforeMs / 1000).toFixed(1)} s  ${text}`),
        ]
      : []),
    ...(install
      ? []
      : [
          tr(
            "The commit has no lockfile, so the dependencies may be others and a reproduction cannot be confirmed.",
            "El commit no tiene lockfile, así que las dependencias pueden ser otras y no se podrá confirmar.",
          ),
        ]),
  ]);
  // As they are, to copy them. They only have paths of this machine and an ID that was checked.
  for (const [index, { title, run }] of steps.entries())
    console.log([`\n${index + 1}. ${title}`, ...run.map((command) => `  ${command}`)].join("\n"));
  print([
    "",
    tr(
      "Nothing was run. These commands execute code of that commit with your permissions: use a machine or container without secrets if you do not trust it.",
      "No se ejecutó nada. Estos comandos ejecutan código de ese commit con tus permisos: si no confías en él, usa una máquina o un contenedor sin secretos.",
    ),
  ]);
};

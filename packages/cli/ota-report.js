// The report of `pulso ota validate`: what each check found, for people and as JSON.

/** Every check, in the order of the report. The names are part of the JSON and of --allow-missing. */
export const CHECKS = [
  ...["target", "certificate", "commit", "release", "bundle", "assets", "source-map", "runtime", "build"],
  ...["signature", "rollback", "unit", "integration", "e2e"],
];

export const pass = (detail) => ({ status: "pass", detail });
export const warn = (detail) => ({ status: "warn", detail });
export const fail = (detail) => ({ status: "fail", detail });
/** There is nothing to decide with, which is neither good nor bad news about the update. */
export const missing = (detail) => ({ status: "missing", detail });

/** The exit code of each result. 1 is left for errors that prevent the validation itself. */
export const EXIT_CODES = { pass: 0, fail: 2, incomplete: 3 };

const isSecret = (name) => /TOKEN|SECRET|PASSW|PRIVATE|CREDENTIAL|_KEY$/i.test(name);
/** Hides the secrets of the environment and keeps each text on one line, because Expo and the server write some. */
export const createCleaner = (env) => {
  const secrets = Object.entries(env)
    .filter(([name, value]) => value && isSecret(name))
    .flatMap(([name, value]) =>
      // A key of several lines may be quoted in part. Short values, such as "production", are not secrets.
      value.split(/\s+/).filter((part) => part.length >= (name === "PULSO_API_TOKEN" ? 1 : 16)),
    )
    .sort((a, b) => b.length - a.length);
  return (text) =>
    secrets
      .reduce((clean, secret) => clean.replaceAll(secret, "***"), text)
      // eslint-disable-next-line no-control-regex -- control characters could forge lines of a CI log.
      .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ")
      .trim();
};

/** Runs a command that prints text of a project, a server or a file, and cleans it and the message of its error. */
export const runCleanly = async (command) => {
  const clean = createCleaner(process.env);
  const print = (lines) => {
    for (const line of lines) console.log((line.startsWith("  ") ? "  " : "") + clean(line));
  };
  try {
    await command(print);
  } catch (error) {
    throw Object.assign(Error(clean(error.message)), { exitCode: error.exitCode });
  }
};

export const resultOf = (checks) => {
  if (checks.some((check) => check.status === "fail")) return "fail";
  return checks.some((check) => check.status === "missing" && !check.allowed) ? "incomplete" : "pass";
};

export const describeReport = (report, tr) => {
  const labels = {
    pass: tr("PASS", "BIEN"),
    warn: tr("WARN", "AVISO"),
    fail: tr("FAIL", "FALLA"),
    missing: tr("MISSING", "FALTA"),
  };
  const count = (status) => report.checks.filter((check) => check.status === status && !check.allowed).length;
  const rows = report.checks.map(({ check, platform, status, allowed, detail }) =>
    [
      labels[status].padEnd(8),
      [check, platform].filter(Boolean).join(" ").padEnd(19),
      (allowed ? tr("(allowed) ", "(permitido) ") : "") + detail,
    ].join(" "),
  );
  const [failed, absent, warned] = [count("fail"), count("missing"), count("warn")];
  const allowed = report.checks.filter((check) => check.allowed).length;
  const totals = [
    failed && tr(`${failed} failed`, `${failed} con fallos`),
    absent && tr(`${absent} without evidence`, `${absent} sin evidencia`),
    allowed && tr(`${allowed} allowed without evidence`, `${allowed} permitidas sin evidencia`),
    warned && tr(`${warned} with warnings`, `${warned} con avisos`),
  ].filter(Boolean);
  const verdict = {
    pass: tr("Ready to publish", "Se puede publicar"),
    fail: tr("Do not publish", "No publiques"),
    incomplete: tr("Not confirmed: evidence is missing", "Sin confirmar: falta evidencia"),
  }[report.result];
  const unknown = tr("unknown", "desconocido");
  return [
    `${report.app} → ${report.channel}`,
    `Export ${report.artifactId ?? unknown}`,
    `Commit ${report.commitSha ?? unknown}`,
    "",
    ...rows,
    "",
    verdict + (totals.length ? `. ${totals.join(", ")}` : ""),
    tr("Nothing was published or changed.", "No se publicó ni se cambió nada."),
  ].join("\n");
};

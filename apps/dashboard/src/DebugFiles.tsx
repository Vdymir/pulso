import { useState } from "react";
import { api, type DebugFiles as DebugFileList, type Symbolication } from "./api.ts";
import { DataTable } from "./charts.tsx";
import { date, int } from "./format.ts";
import { useApi } from "./hooks.ts";
import { tr } from "./locale.ts";
import { useAccess } from "./session.tsx";

const size = (bytes: number) =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : bytes >= 1000
      ? `${Math.round(bytes / 1000)} KB`
      : `${int(bytes)} B`;

/** The name of each kind of debug file, as people know it. */
const KIND: Record<DebugFileList["files"][number]["kind"], string> = { r8: "R8 mapping", dsym: "dSYM", elf: "ELF symbols" };

/** R8 mappings, dSYMs and ELF symbols uploaded from CI, and whether this server can run the tools that use them. */
export const DebugFiles = ({ appId }: { appId: string }) => {
  const response = useApi<DebugFileList>(`/api/apps/${appId}/debug-files`);
  const { error, reload } = response;
  // Older servers answer this path with something else; treat that as "no debug files".
  const data = Array.isArray(response.data?.files) ? response.data : null;
  const canUpload = useAccess().can("sourcemaps");
  const [failure, setFailure] = useState<string | null>(null);
  const remove = async (id: string) => {
    if (
      !confirm(
        tr(
          "Delete this debug file? Crashes from its build will show raw frames.",
          "¿Eliminar este archivo de depuración? Los fallos de su build mostrarán frames sin simbolizar.",
        ),
      )
    )
      return;
    try {
      await api(`/api/apps/${appId}/debug-files/${id}`, { method: "DELETE" });
      setFailure(null);
      reload();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    }
  };
  const tool = (ok: boolean, name: string) =>
    ok ? (
      <span className="badge good">{name}</span>
    ) : (
      <span className="badge warn">
        {name} {tr("not installed", "no instalado")}
      </span>
    );
  return (
    <section className="card stack" aria-label={tr("Native debug files", "Archivos de depuración nativos")}>
      <h2>{tr("Native debug files", "Archivos de depuración nativos")}</h2>
      <p className="muted small" style={{ margin: 0 }}>
        {tr(
          "Upload the R8 mapping of each Android build, the dSYMs of each Apple build, and the unstripped native libraries or Flutter symbols of each build from CI. Pulso keeps the original stack and resolves it with the file of the exact build: the version and build number for R8, the Mach-O UUID on Apple, the GNU build ID for native libraries and Dart.",
          "Sube desde CI el mapping de R8 de cada build de Android, los dSYM de cada build de Apple y las bibliotecas nativas sin strip o los símbolos de Flutter de cada build. Pulso conserva el stack original y lo resuelve con el archivo de la build exacta: versión y número de build para R8, UUID Mach-O en Apple, build ID GNU para bibliotecas nativas y Dart.",
        )}
      </p>
      {data && (
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {tool(data.toolchain.retrace, "R8 retrace")}
          {tool(data.toolchain.symbolizer !== null, data.toolchain.symbolizer ?? "llvm-symbolizer")}
        </div>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {failure && (
        <div className="error-box" role="alert">
          {failure}
        </div>
      )}
      {data && (
        <DataTable
          rows={data.files}
          columns={[
            { key: "k", label: tr("Type", "Tipo"), render: (f) => KIND[f.kind] },
            { key: "n", label: tr("File", "Archivo"), render: (f) => f.name },
            {
              key: "b",
              label: tr("Build", "Build"),
              render: (f) =>
                f.kind === "r8" ? (
                  `${f.release} (${f.build})`
                ) : (
                  <code className="small">
                    {f.arch} {f.uuid}
                  </code>
                ),
            },
            { key: "s", label: tr("Size", "Tamaño"), num: true, render: (f) => size(f.size) },
            { key: "u", label: tr("Uploaded", "Subido"), render: (f) => date(f.uploadedAt) },
            ...(canUpload
              ? [
                  {
                    key: "x",
                    label: "",
                    render: (f: DebugFileList["files"][number]) => (
                      <button type="button" className="danger small" onClick={() => void remove(f.id)}>
                        {tr("Delete", "Eliminar")}
                      </button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      <pre className="small">{`PULSO_API_TOKEN=pat_… npx @vdymirlabs/pulso-cli upload-mapping --endpoint ${window.location.origin} --app ${appId} \\
  --release 1.4.0 --build 42 --file app/build/outputs/mapping/release/mapping.txt
PULSO_API_TOKEN=pat_… npx @vdymirlabs/pulso-cli upload-dsym --endpoint ${window.location.origin} --app ${appId} \\
  --file MyApp.xcarchive/dSYMs
PULSO_API_TOKEN=pat_… npx @vdymirlabs/pulso-cli upload-symbols --endpoint ${window.location.origin} --app ${appId} \\
  --file build/symbols`}</pre>
    </section>
  );
};

const STATUS: Record<Symbolication["status"], () => string> = {
  symbolicated: () => tr("Symbolicated", "Simbolizado"),
  partial: () => tr("Partly symbolicated", "Simbolizado en parte"),
  missing_debug_files: () => tr("No debug file for this build", "Sin archivo de depuración para esta build"),
  missing_build: () => tr("The report has no build number", "El informe no trae número de build"),
  toolchain_unavailable: () => tr("The server cannot run the toolchain", "El servidor no puede ejecutar las herramientas"),
  failed: () => tr("Symbolication failed", "Falló la simbolización"),
};

/** One line under the stack trace: how a native stack was resolved, or why it was not. */
export const SymbolicationNote = ({ value }: { value: Symbolication }) => {
  const good = value.status === "symbolicated";
  const tool = KIND[value.kind];
  const hint =
    value.status === "missing_debug_files" && value.kind === "r8"
      ? tr(
          ` Upload the R8 mapping for ${value.release ?? "?"} (${value.build ?? "?"}).`,
          ` Sube el mapping de R8 de ${value.release ?? "?"} (${value.build ?? "?"}).`,
        )
      : value.status === "missing_build"
        ? tr(
            " Set the build number in the SDK so the mapping of the exact build can be found.",
            " Configura el número de build en el SDK para encontrar el mapping de la build exacta.",
          )
        : "";
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row" style={{ gap: 8 }}>
        <span className={`badge ${good ? "good" : "warn"}`}>
          {tool} · {STATUS[value.status]()}
        </span>
        {hint && <span className="muted small">{hint.trim()}</span>}
      </div>
      {value.missing && value.missing.length > 0 && (
        <details>
          <summary className="small">
            {value.kind === "elf"
              ? tr(`${value.missing.length} libraries without symbols`, `${value.missing.length} bibliotecas sin símbolos`)
              : tr(`${value.missing.length} images without a dSYM`, `${value.missing.length} imágenes sin dSYM`)}
          </summary>
          <p className="muted small" style={{ margin: "4px 0" }}>
            {value.kind === "elf"
              ? tr(
                  "System libraries never have symbols; upload your unstripped .so files and the Flutter .symbols folder of this build.",
                  "Las bibliotecas del sistema nunca tienen símbolos; sube tus .so sin strip y la carpeta .symbols de Flutter de esta build.",
                )
              : tr(
                  "System libraries never have a dSYM; upload the ones from your app and its frameworks.",
                  "Las bibliotecas del sistema nunca tienen dSYM; sube los de tu app y sus frameworks.",
                )}
          </p>
          <pre className="small">{value.missing.join("\n")}</pre>
        </details>
      )}
    </div>
  );
};

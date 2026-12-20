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

/** R8 mappings and dSYMs uploaded from CI, and whether this server can run the tools that use them. */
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
          "Upload the R8 mapping of each Android build and the dSYMs of each Apple build from CI. Pulso keeps the original stack and resolves it with the file of the exact build: the version and build number on Android, the Mach-O UUID on Apple.",
          "Sube desde CI el mapping de R8 de cada build de Android y los dSYM de cada build de Apple. Pulso conserva el stack original y lo resuelve con el archivo de la build exacta: versión y número de build en Android, UUID Mach-O en Apple.",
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
            { key: "k", label: tr("Type", "Tipo"), render: (f) => (f.kind === "r8" ? "R8 mapping" : "dSYM") },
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
  --file MyApp.xcarchive/dSYMs`}</pre>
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
  const tool = value.kind === "r8" ? "R8 mapping" : "dSYM";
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
            {tr(`${value.missing.length} images without a dSYM`, `${value.missing.length} imágenes sin dSYM`)}
          </summary>
          <p className="muted small" style={{ margin: "4px 0" }}>
            {tr(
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

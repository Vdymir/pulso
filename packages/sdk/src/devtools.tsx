import { useState, useEffect } from "react";
import type { PulsoClient } from "./types.js";

export function useInspector(client: PulsoClient<any>) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!client.inspect) return;
    const id = setInterval(() => tick((x) => x + 1), 500);
    return () => clearInterval(id);
  }, [client]);
  return client.inspect?.();
}

export function Debugger({ client }: { client: PulsoClient<any> }) {
  const info = useInspector(client);
  if (!info) return null;
  return (
    <details style={{ font: "13px monospace", padding: 12 }}>
      <summary>
        Pulso · {info.online ? "En línea" : "Sin conexión"} · {info.pending} en cola · {info.sent} enviados
      </summary>
      <p>{info.user ?? "Anónimo"} · {info.version} · Sesión {info.session} {info.premium && "· Premium"}</p>
      <button onClick={() => void client.flush()}>Enviar ahora</button>
      <button onClick={() => client.clearInspector?.()}>Limpiar historial</button>
      {Object.entries(client.getFlags()).map(([k, v]) => (
        <div key={k}>
          {k} = {JSON.stringify(v)}
          <button
            onClick={() => {
              try {
                const next = JSON.parse(prompt("Valor JSON", JSON.stringify(v)) ?? "null");
                if (typeof next === typeof v) client.simulateFlag?.(k, next);
              } catch {
                /* Cancelado o valor inválido */
              }
            }}
          >
            Simular
          </button>
          <button onClick={() => client.simulateFlag?.(k)}>Restablecer</button>
        </div>
      ))}
      {[...info.events].reverse().map((e) => (
        <details key={e.id}>
          <summary>
            {new Date(e.ts).toLocaleTimeString()} · {e.kind} {"name" in e && e.name}
          </summary>
          <pre>{JSON.stringify(e, null, 2)}</pre>
        </details>
      ))}
    </details>
  );
}

import { createElement as h } from "react";
import { View, ScrollView, Text, Button, TextInput } from "react-native";
import { useInspector } from "@vdymirlabs/pulso/devtools";

export function PulsoDebugger({ client, language = "en" }) {
  const tr = (en, es) => (language === "es" ? es : en);
  const state = useInspector(client);
  if (!state || !__DEV__) return null;
  return h(
    ScrollView,
    { style: { maxHeight: 400, backgroundColor: "#101620", padding: 12 } },
    h(
      Text,
      { style: { color: "white" } },
      `Pulso · ${state.online ? tr("Online", "En línea") : "Offline"} · ${tr("Queued", "Cola")} ${state.pending} · ${tr("Sent", "Enviados")} ${state.sent}`,
    ),
    h(
      Text,
      { style: { color: "white" } },
      [state.user ?? tr("Anonymous", "Anónimo"), state.version, state.session, state.premium && "Premium"]
        .filter(Boolean)
        .join(" · "),
    ),
    h(Button, { title: tr("Clear history", "Limpiar historial"), onPress: () => client.clearInspector() }),
    h(Button, { title: tr("Send now", "Enviar ahora"), onPress: () => void client.flush() }),
    ...Object.entries(client.getFlags()).map(([key, value]) =>
      h(
        View,
        { key },
        h(Text, { style: { color: "white" } }, key),
        h(TextInput, {
          key: JSON.stringify(value),
          defaultValue: JSON.stringify(value),
          style: { color: "#99e1d4" },
          onSubmitEditing: (e) => {
            try {
              const v = JSON.parse(e.nativeEvent.text);
              if (typeof v === typeof value) client.simulateFlag(key, v);
            } catch {
              // Ignore input that is not valid JSON yet while the user is typing.
            }
          },
        }),
        h(Button, { title: tr("Reset", "Restablecer"), onPress: () => client.simulateFlag(key) }),
      ),
    ),
    ...[...state.events]
      .reverse()
      .map((event) =>
        h(Text, { key: event.id, selectable: true, style: { color: "#c2d4fa", marginVertical: 6 } }, JSON.stringify(event)),
      ),
  );
}

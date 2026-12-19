import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const mobile = [
  "react-native",
  "expo-router",
  "expo-device",
  "expo-application",
  "expo-updates",
  "@react-native-community/netinfo",
  "@react-native-async-storage/async-storage",
];
export default defineConfig({
  resolve: {
    alias: [
      { find: "@pulso/sdk/react", replacement: fileURLToPath(new URL("./src/react.tsx", import.meta.url)) },
      ...mobile.map((name) => ({
        find: name,
        replacement: fileURLToPath(new URL("./test/mobile-stub.js", import.meta.url)) + "?name=" + encodeURIComponent(name),
      })),
    ],
  },
  test: { environment: "node" },
});

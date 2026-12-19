import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const target = process.env.PULSO_API ?? "http://localhost:4318";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": target, "/v1": target, "/health": target },
  },
  build: { outDir: "dist", emptyOutDir: true },
});

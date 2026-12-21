import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Before the app, so that the stylesheet of a screen comes later and wins.
import "./styles.css";
import { App } from "./App.tsx";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

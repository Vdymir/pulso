import { locale, switchLanguage, tr } from "./locale.ts";

export const Language = () => (
  <select value={locale} aria-label={tr("Language", "Idioma")} onChange={(e) => switchLanguage(e.target.value)}>
    <option value="en" lang="en">
      English
    </option>
    <option value="es" lang="es">
      Español
    </option>
  </select>
);

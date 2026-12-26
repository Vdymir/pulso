// The films and their first frames. The source of the film is not in this repository: it is a 3D scene that maps
// captures of the real dashboard, with the demo data, onto the screen of a laptop.
import enLight from "./assets/film/wide-en-light.mp4?url";
import enDark from "./assets/film/wide-en-dark.mp4?url";
import esLight from "./assets/film/wide-es-light.mp4?url";
import esDark from "./assets/film/wide-es-dark.mp4?url";
import enLightTall from "./assets/film/reel-en-light.mp4?url";
import enDarkTall from "./assets/film/reel-en-dark.mp4?url";
import esLightTall from "./assets/film/reel-es-light.mp4?url";
import esDarkTall from "./assets/film/reel-es-dark.mp4?url";
import enLightStill from "./assets/film/wide-en-light.webp?url";
import enDarkStill from "./assets/film/wide-en-dark.webp?url";
import esLightStill from "./assets/film/wide-es-light.webp?url";
import esDarkStill from "./assets/film/wide-es-dark.webp?url";
import enLightTallStill from "./assets/film/reel-en-light.webp?url";
import enDarkTallStill from "./assets/film/reel-en-dark.webp?url";
import esLightTallStill from "./assets/film/reel-es-light.webp?url";
import esDarkTallStill from "./assets/film/reel-es-dark.webp?url";

/** Seconds of the film, the same as in its scene. */
export const duration = 35;
export const chapters = [
  { id: "usage", at: 4.6 },
  { id: "crash", at: 10.2 },
  { id: "product", at: 16.4 },
  { id: "speed", at: 22.2 },
  { id: "revenue", at: 27.4 },
] as const;

export const films = {
  en: { wide: { light: enLight, dark: enDark }, tall: { light: enLightTall, dark: enDarkTall } },
  es: { wide: { light: esLight, dark: esDark }, tall: { light: esLightTall, dark: esDarkTall } },
};
export const stills = {
  en: { wide: { light: enLightStill, dark: enDarkStill }, tall: { light: enLightTallStill, dark: enDarkTallStill } },
  es: { wide: { light: esLightStill, dark: esDarkStill }, tall: { light: esLightTallStill, dark: esDarkTallStill } },
};

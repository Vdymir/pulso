// The server lists the 20 most common platforms.
import { int } from "../../format.ts";
import { tr } from "../../locale.ts";

export const omittedPlatformsText = (n: number) =>
  tr(
    `${int(n)} less common platforms are not shown. A platform is what each app says of itself.`,
    `No se muestran ${int(n)} plataformas menos comunes. La plataforma es la que cada app dice de sí misma.`,
  );

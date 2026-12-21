import enPortfolio from "./assets/en-portfolio.png";
import esPortfolio from "./assets/es-portfolio.png";

/** The dashboard screenshot that link previews and structured data show. */
export const socialImage = (es: boolean) => (es ? esPortfolio : enPortfolio);

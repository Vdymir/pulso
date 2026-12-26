import enCard from "./assets/social-en.png";
import esCard from "./assets/social-es.png";
import enPortfolio from "./assets/en-portfolio.png";
import esPortfolio from "./assets/es-portfolio.png";

/** The 1200 by 630 card that link previews show. */
export const socialImage = (es: boolean) => (es ? esCard : enCard);
/** The dashboard screenshot of the structured data. */
export const screenshot = (es: boolean) => (es ? esPortfolio : enPortfolio);

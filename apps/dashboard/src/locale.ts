export const locale = localStorage.getItem("pulso:language") === "es" ? "es" : "en";
document.documentElement.lang = locale;
export const tr = (english: string, spanish: string) => (locale === "es" ? spanish : english);
export const decimal = (n: number, digits: number) =>
  n.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export function switchLanguage(value: string) {
  if (value !== "es" && value !== "en") return;
  localStorage.setItem("pulso:language", value);
  location.reload();
}

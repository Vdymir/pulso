// The questions at the end of the landing page. Its structured data repeats them.
export const questions = (es: boolean, docs: string) => {
  const t = (en: string, spanish: string) => (es ? spanish : en);
  return [
    {
      question: t("Can I try Pulso without connecting my app?", "¿Puedo probar Pulso sin conectar mi app?"),
      answer: t(
        "Yes. Run the optional demo in a separate database to explore FitTrack and two other apps with 60 days of simulated activity.",
        "Sí. Ejecuta la demo opcional en una base de datos aparte para explorar FitTrack y otras dos apps con 60 días de actividad simulada.",
      ),
      href: docs + t("#optional-demo", "#demo-opcional"),
    },
    {
      question: t("Do I need RevenueCat?", "¿Necesito RevenueCat?"),
      answer: t(
        "Only for the subscription reports. You can already explore events, funnels, errors and performance with the SDK alone.",
        "Solo para los informes de suscripciones. Con el SDK ya puedes explorar eventos, embudos, errores y rendimiento.",
      ),
      href: docs + "reference/integrations/#revenuecat",
    },
    {
      question: t("What happens offline?", "¿Qué pasa si el dispositivo pierde conexión?"),
      answer: t(
        "The SDK queues events locally and retries delivery. SDK Health only counts requests once they reach your server.",
        "El SDK guarda eventos en una cola local y reintenta el envío. Salud del SDK solo cuenta las solicitudes que llegan al servidor.",
      ),
      href: docs + "first-event/",
    },
    {
      question: t("Where does my data live?", "¿Dónde se guardan mis datos?"),
      answer: t(
        "Pulso stores your data in SQLite. With Docker Compose, the database lives in a persistent volume on your server. You manage backups.",
        "Pulso guarda los datos en SQLite. Con Docker Compose, la base de datos reside en un volumen persistente de tu servidor. Tú gestionas los respaldos.",
      ),
      href: docs + "deploy/",
    },
  ];
};

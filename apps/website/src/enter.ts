// Sections come in as the page reaches them. Charts are written from left to right, as a recorder does, bars grow
// from their start and text rises. Everything is visible without this script, and with reduced motion it does nothing.
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const kinds = {
  rise: {
    items: `.band > .txt > *, .phone, .lanes li, .call, .band tr, .weight h3, .weight dl > div, .rec .lab, .band figcaption,
      .attention li, .reach li, .issue h3, .frames, .steps li, .paywall > div, .facts > div, .index > div, blockquote,
      .under, .faq details, .band .note`,
    from: { opacity: 0, transform: "translateY(16px)" },
    duration: 560,
  },
  write: { items: ".plot svg", from: { clipPath: "inset(0 100% 0 0)" }, duration: 1300 },
  grow: {
    items: ".share i, .weight dd i, .interval .span",
    from: { transform: "scaleX(0)", transformOrigin: "0 50%" },
    duration: 900,
  },
} as const;
type Kind = keyof typeof kinds;

const enter = (element: HTMLElement | SVGElement, delay: number) => {
  const { from, duration } = kinds[element.dataset.enter as Kind];
  delete element.dataset.enter;
  element.animate([from, {}], { duration, delay, easing: EASE, fill: "backwards" });
};

if (matchMedia("(prefers-reduced-motion: no-preference)").matches) {
  const observer = new IntersectionObserver(
    (entries) => {
      let row = 0;
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        const element = target as HTMLElement;
        observer.unobserve(element);
        // Rows follow each other. Charts and bars share an axis, so they start together.
        enter(element, element.dataset.enter === "rise" ? Math.min(row++, 8) * 60 : 120);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  for (const [kind, { items }] of Object.entries(kinds))
    for (const element of document.querySelectorAll<HTMLElement>(items)) {
      if (element.getBoundingClientRect().top < innerHeight) continue;
      element.dataset.enter = kind;
      observer.observe(element);
    }
}

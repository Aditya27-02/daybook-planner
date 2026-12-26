import type { PhoneBridge } from "./phone-bridge.js";

/** Where the screen bends. Numbers are CSS pixels from the left (vertical) or the top (horizontal). */
export type Fold = { axis: "vertical" | "horizontal"; start: number; end: number; half: boolean };

/** Tells the styles about the bend: nothing important lies on it, and a half-open
 *  phone shows one thing on each half. */
export function applyFold(fold: Fold | null | undefined, root = document.documentElement) {
  const size = fold?.axis === "vertical" ? window.innerWidth : window.innerHeight;
  // Just after folding, an old answer may still name a bend this screen no longer has.
  const usable = fold && [fold.start, fold.end].every(Number.isFinite) && fold.start > size * 0.25 && fold.end >= fold.start && fold.end < size * 0.75;
  if (!usable) {
    delete root.dataset.fold;
    delete root.dataset.half;
    return;
  }
  root.dataset.fold = fold.axis;
  if (fold.half) root.dataset.half = "yes";
  else delete root.dataset.half;
  root.style.setProperty("--fold-start", `${Math.round(fold.start)}px`);
  root.style.setProperty("--fold-end", `${Math.round(fold.end)}px`);
}

/** Follows the phone while it is opened, half opened and closed. */
export function followFold(phone: PhoneBridge | undefined): (() => void) | undefined {
  if (!phone?.getFold) return undefined;
  let last = 0;
  const look = () => {
    const mine = ++last;
    void phone.getFold!().then(({ fold }) => { if (mine === last) applyFold(fold); }, () => applyFold(null));
  };
  look();
  window.addEventListener("daybook-fold", look);
  window.addEventListener("resize", look);
  return () => {
    last = -1;
    window.removeEventListener("daybook-fold", look);
    window.removeEventListener("resize", look);
  };
}

/** Opening or turning the phone lays everything out again. The card you were
 *  reading stays where it was instead of jumping away. */
export function keepPlace(main: HTMLElement): () => void {
  let seen: { element: Element; top: number } | null = null;
  let width = main.clientWidth;
  const note = () => {
    if (main.clientWidth !== width) return;
    const edge = main.getBoundingClientRect().top;
    seen = null;
    if (main.scrollTop < 8) return;
    for (const element of main.querySelectorAll("section, article, .chat-bubble, li, .day-page")) {
      const top = element.getBoundingClientRect().top - edge;
      if (top >= -4) {
        seen = { element, top };
        return;
      }
    }
  };
  const settle = new ResizeObserver(() => {
    if (main.clientWidth === width) return;
    width = main.clientWidth;
    if (seen?.element.isConnected) main.scrollTop += seen.element.getBoundingClientRect().top - main.getBoundingClientRect().top - seen.top;
  });
  main.addEventListener("scroll", note, { passive: true });
  settle.observe(main);
  return () => {
    main.removeEventListener("scroll", note);
    settle.disconnect();
  };
}

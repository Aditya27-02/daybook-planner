import type { PhoneBridge } from "./phone-bridge.js";

const KEY = "daybook.colours";
/** The phone's own shades by name: a = main colour, n = greys, m = tinted greys. */
const NAMES = ["a100", "a200", "a500", "a600", "a700", "a900", "n10", "n50", "n100", "n800", "n900", "m100", "m200", "m400", "m500", "m600", "m700"];
export type Colours = "phone" | "daybook";

export function coloursChosen(): Colours {
  try {
    return localStorage.getItem(KEY) === "daybook" ? "daybook" : "phone";
  } catch {
    return "phone";
  }
}

export function chooseColours(next: Colours) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Applies until the app is closed.
  }
}

/** Dresses Daybook in the colours of the wallpaper. Older phones keep Daybook's green. */
export async function applyColours(phone: PhoneBridge | undefined, chosen = coloursChosen(), root = document.documentElement): Promise<boolean> {
  const shades = chosen === "phone" ? await phone?.getColours?.().then((answer) => answer.shades, () => null) : null;
  const complete = shades && NAMES.every((name) => /^#[0-9a-f]{6}$/i.test(shades[name] ?? ""));
  for (const name of NAMES) {
    if (complete) root.style.setProperty(`--${name}`, shades[name]);
    else root.style.removeProperty(`--${name}`);
  }
  if (complete) root.dataset.colours = "phone";
  else delete root.dataset.colours;
  return Boolean(complete);
}

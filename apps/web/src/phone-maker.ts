const KEY = "daybook.phone-maker";

/** Who made this phone, so that steps in the settings match what is really there. */
export function phoneMaker(agent = navigator.userAgent): "samsung" | "other" {
  if (/\bSM-[A-Z]\d|samsung/i.test(agent)) return "samsung";
  try {
    return /samsung/i.test(localStorage.getItem(KEY) ?? "") ? "samsung" : "other";
  } catch {
    return "other";
  }
}

/** Newer Android versions no longer name the phone to web pages, so the app asks the phone itself. */
export function rememberMaker(maker: string | undefined) {
  if (!maker) return;
  try {
    localStorage.setItem(KEY, maker);
  } catch {
    // Then the general wording is shown.
  }
}

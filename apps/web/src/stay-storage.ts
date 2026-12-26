import type { AwayStay } from "@daybook/core";

const KEY = "daybook.stay.v1";

/** The town you said you are staying in. It never leaves this device. */
export function readSavedStay(): AwayStay | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as AwayStay | null;
    return saved && typeof saved.label === "string" && Number.isFinite(saved.lat) && Number.isFinite(saved.lng) && Number.isFinite(Date.parse(saved.from)) ? saved : null;
  } catch {
    return null;
  }
}

export function saveStay(stay: AwayStay | null): void {
  try {
    if (stay) localStorage.setItem(KEY, JSON.stringify(stay));
    else localStorage.removeItem(KEY);
  } catch {
    // Applies until the app is closed.
  }
}

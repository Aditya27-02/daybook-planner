import { chooseCountry } from "@daybook/core";

const KEY = "daybook.country.v1";

/** The country picked in Settings, or "" to follow the phone's clock. */
export function countryChosen(): string {
  try {
    const saved = localStorage.getItem(KEY) ?? "";
    return /^[A-Z]{2}$/.test(saved) ? saved : "";
  } catch {
    return "";
  }
}

export function saveCountry(country: string): void {
  chooseCountry(country || undefined);
  try {
    if (country) localStorage.setItem(KEY, country);
    else localStorage.removeItem(KEY);
  } catch {
    // It still counts until Daybook is closed.
  }
}

// Money, holidays and examples ask for the country while the first screen is drawn.
chooseCountry(countryChosen() || undefined);

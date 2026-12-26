import { describe, expect, it } from "vitest";
import { outingWords, planOutings } from "./together.js";
import { parseOpeningHours } from "./errands.js";
import type { HourWeather } from "./outings.js";

const from = { lat: 54.78, lng: 9.43 };
const spot = (id: string, kind: string, hours?: string) => ({ id, name: `Der ${id}`, kind, lat: 54.781, lng: 9.431, ...(hours ? { week: parseOpeningHours(hours) } : {}) });
const spots = [spot("strand", "beach"), spot("museum", "museum", "Tu-Su 10:00-17:00"), spot("bowling", "bowling_alley"), spot("cafe", "cafe"), spot("kino", "cinema"), spot("park", "park")];
const sky = (rain: number): HourWeather[] => Array.from({ length: 24 * 6 }, (_n, i) => ({ at: new Date(2026, 11, 23, i).getTime(), rainMm: rain, rainChance: rain ? 90 : 0, gustKmh: 10, code: 1 }));
const now = new Date(2026, 11, 23, 9);
const arrive = new Date(2026, 11, 23, 19, 30);

describe("things to do together", () => {
  it("waits until you arrive and respects Christmas closing", () => {
    const ideas = planOutings({ spots, from, now, firstDay: arrive, weather: sky(0), max: 6, days: 5 });
    expect(ideas.every((idea) => idea.day >= "2026-12-24")).toBe(true);
    expect(ideas.filter((idea) => idea.day === "2026-12-24").every((idea) => ["beach", "park"].includes(idea.spot.kind))).toBe(true);
    expect(ideas.filter((idea) => ["2026-12-25", "2026-12-26"].includes(idea.day)).every((idea) => ["beach", "park", "cinema", "cafe"].includes(idea.spot.kind))).toBe(true);
    expect(new Set(ideas.map((idea) => idea.spot.id)).size).toBe(ideas.length);
  });
  it("goes inside in the rain, and never where it is closed or unwanted", () => {
    const wet = planOutings({ spots, from, now, weather: sky(2), max: 9, not: ["kino"] });
    expect(wet.some((idea) => idea.spot.kind === "beach" || idea.spot.id === "kino")).toBe(false);
    expect(wet[0].spot.id).toBe("museum");
    const monday = planOutings({ spots: [spots[1]], from, now: new Date(2026, 11, 28, 9), days: 1, weather: [] });
    expect(monday).toEqual([]);
    expect(planOutings({ spots, from, now, days: 1, busy: [{ start: now.getTime(), end: now.getTime() + 20 * 3_600_000 }] })).toEqual([]);
  });
  it("keeps the AI to the real places", async () => {
    const ideas = planOutings({ spots, from, now, weather: sky(0) });
    expect(await outingWords(async () => `Begin with ${ideas[0].spot.name} and bring a warm flask.`, ideas, "Ort")).toContain("warm flask");
    expect(await outingWords(async () => "Visit the great Sea Palace, open until 22:00, and enjoy.", ideas, "Ort")).toBeUndefined();
  });
});

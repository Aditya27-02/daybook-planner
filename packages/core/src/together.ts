import { hereRegion } from "./region.js";
import { plainAnswer, unknownNumbers, type AskAi } from "./assistant.js";
import { dayKey, shopsShut, type WeekHours } from "./errands.js";
import type { HourWeather } from "./outings.js";
import { haversineDistanceMeters } from "./places.js";
import { isCafeLike, type Haunt, type Spot } from "./visits.js";

/** Ideas for an outing for two, chosen for the place, the days and the weather. */
export type Outing = { spot: Spot & { week?: WeekHours | null }; day: string; part: "daytime" | "evening"; reasons: string[]; checkHours: boolean };
type Sort = "outside" | "green" | "culture" | "fun" | "cosy" | "show";

/** The kinds asked for on the map, by what they are good for. */
export const OUTING_KINDS: Record<Sort, string[]> = {
  outside: ["natural:beach", "tourism:viewpoint", "tourism:zoo", "historic:castle", "man_made:lighthouse"],
  green: ["leisure:park", "leisure:nature_reserve"],
  culture: ["tourism:museum", "tourism:aquarium", "tourism:gallery"],
  fun: ["leisure:bowling_alley", "leisure:escape_game", "leisure:ice_rink", "leisure:water_park", "leisure:sauna", "leisure:miniature_golf"],
  cosy: ["amenity:cafe", "amenity:ice_cream"],
  show: ["amenity:cinema", "amenity:theatre"],
};
const SORT_OF = new Map(Object.entries(OUTING_KINDS).flatMap(([sort, tags]) => tags.map((tag) => [tag.split(":")[1], sort as Sort])));
const inOpenAir = (sort: Sort) => sort === "outside" || sort === "green";
const WHY: Record<Sort, string> = { outside: "fresh air", green: "a quiet walk", culture: "something to talk about", fun: "something to do together", cosy: "a warm place to sit", show: "a cosy evening" };
export const OUTING_LABEL: Record<string, string> = {
  beach: "Beach", viewpoint: "Viewpoint", park: "Park", nature_reserve: "Nature", zoo: "Zoo", castle: "Castle", lighthouse: "Lighthouse", museum: "Museum", aquarium: "Aquarium", gallery: "Gallery",
  bowling_alley: "Bowling", escape_game: "Escape room", ice_rink: "Ice skating", water_park: "Swimming", sauna: "Sauna", miniature_golf: "Mini golf", cafe: "Café", ice_cream: "Ice cream", cinema: "Cinema", theatre: "Theatre",
};

function weatherOn(hours: HourWeather[], day: string, part: Outing["part"]): { dry: boolean; known: boolean } {
  const [from, to] = part === "daytime" ? [11, 16] : [17, 22];
  const mine = hours.filter((hour) => dayKey(new Date(hour.at)) === day && new Date(hour.at).getHours() >= from && new Date(hour.at).getHours() < to);
  return { known: mine.length > 0, dry: mine.length > 0 && mine.filter((hour) => (hour.rainMm >= 0.3 && hour.rainChance >= 50) || hour.gustKmh >= 60).length <= 1 };
}

function openAt(week: WeekHours | null | undefined, date: Date, part: Outing["part"]): boolean | undefined {
  if (!week || shopsShut(date)) return undefined;
  const [from, to] = part === "daytime" ? [11 * 60, 16 * 60] : [17 * 60 + 30, 21 * 60];
  return week[date.getDay()].some((span) => Math.min(span.close, to) - Math.max(span.open, from) >= 90);
}

/** Where nearly everything shuts early on 24 and 31 December. */
const EARLY_EVES = new Set(["DE", "AT", "CH"]);

export function planOutings(input: {
  spots: (Spot & { week?: WeekHours | null })[];
  from: { lat: number; lng: number };
  now: Date;
  /** Not before you arrive. */
  firstDay?: Date;
  days?: number;
  weather?: HourWeather[];
  haunts?: Haunt[];
  /** Ideas you did not like. */
  not?: string[];
  busy?: { start: number; end: number }[];
  max?: number;
}): Outing[] {
  const { spots, from, now, weather = [], haunts = [], not = [], busy = [], max = 6 } = input;
  // An hour to arrive and settle in.
  const start = input.firstDay && input.firstDay > now ? new Date(input.firstDay.getTime() + 3_600_000) : now;
  const tastes = new Map<Sort, number>();
  for (const haunt of haunts) {
    const sort = haunt.spot && (isCafeLike(haunt.spot.kind) ? "cosy" : SORT_OF.get(haunt.spot.kind));
    if (sort) tastes.set(sort, Math.min(3, (tastes.get(sort) ?? 0) + 1));
  }
  const out: Outing[] = [];
  const used = new Set<string>(not);
  const sortsUsed = new Map<Sort, number>();
  for (let ahead = 0; ahead < (input.days ?? 5) && out.length < max; ahead += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + ahead, 12);
    const day = dayKey(date);
    const eve = EARLY_EVES.has(hereRegion().country) && date.getMonth() === 11 && (date.getDate() === 24 || date.getDate() === 31);
    const holiday = shopsShut(date);
    for (const part of ["daytime", "evening"] as const) {
      if (out.length >= max) break;
      const hour = part === "daytime" ? 13 : 19;
      const begins = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
      if (begins < start.getTime() || busy.some((b) => b.start < begins + 2 * 3_600_000 && b.end > begins)) continue;
      const sky = weatherOn(weather, day, part);
      const best = spots
        .flatMap((spot) => {
          const sort = SORT_OF.get(spot.kind);
          if (!sort || used.has(spot.id)) return [];
          if (inOpenAir(sort) && (part === "evening" || (sky.known && !sky.dry))) return [];
          if (sort === "show" && part === "daytime") return [];
          if (sort === "culture" && part === "evening") return [];
          // Nearly everything shuts at midday on 24 and 31 December, and museums on the feast days.
          if (eve && !inOpenAir(sort)) return [];
          if (holiday && !inOpenAir(sort) && sort !== "show" && sort !== "cosy") return [];
          const open = openAt(spot.week, date, part);
          if (open === false || (sort === "cosy" && part === "evening" && !open)) return [];
          const far = haversineDistanceMeters(from, spot) / 1000;
          const been = haunts.some((haunt) => haversineDistanceMeters(haunt, spot) < 90);
          const score = 10 - Math.min(8, far) + (tastes.get(sort) ?? 0) - (sortsUsed.get(sort) ?? 0) * 7 + (open ? 3 : 0) + (been ? -2 : 1) +
            (sort === "outside" ? 5 : 0) + (inOpenAir(sort) && sky.dry ? 3 : 0) - (holiday && sort === "cosy" ? 2 : 0) + (sort === "fun" && part === "evening" ? 2 : 0) + (sort === "cosy" ? -1 : 0) + (spot.kind === "gallery" ? -3 : 0);
          return [{ spot, sort, open, score, been }];
        })
        .sort((a, b) => b.score - a.score || a.spot.name.localeCompare(b.spot.name))[0];
      if (!best) continue;
      used.add(best.spot.id);
      sortsUsed.set(best.sort, (sortsUsed.get(best.sort) ?? 0) + 1);
      out.push({
        spot: best.spot, day, part, checkHours: !inOpenAir(best.sort) && best.open !== true,
        reasons: [
          WHY[best.sort],
          ...(sky.known ? [inOpenAir(best.sort) ? "it should stay dry" : sky.dry ? [] : "good for wet weather"].flat() : []),
          ...(best.been ? ["you have been there before"] : []),
          ...(holiday && inOpenAir(best.sort) ? ["possible on a public holiday"] : []),
        ],
      });
    }
  }
  return out;
}

export async function outingWords(ask: AskAi, ideas: Outing[], town: string): Promise<string | undefined> {
  if (!ideas.length) return undefined;
  const facts = ideas.map((idea) => `${new Date(`${idea.day}T12:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}, ${idea.part}: ${idea.spot.name} (${OUTING_LABEL[idea.spot.kind] ?? idea.spot.kind}); ${idea.reasons.join(", ")}`).join("\n");
  const raw = await ask({
    system:
      "You suggest outings for a couple. In at most 70 words, recommend how to spend the time using only the listed places, in their order, and add one small thoughtful touch such as what to bring or a question to ask each other. " +
      "Warm, natural, no clichés, no headings. Do not invent opening hours, prices or other places.",
    prompt: `Town: ${town}\n${facts}`,
    maxTokens: 180,
    patient: true,
  });
  const text = plainAnswer(raw);
  return text.length > 30 && text.length < 700 && ideas.some((idea) => text.includes(idea.spot.name)) && unknownNumbers(text, facts).length === 0 ? text : undefined;
}

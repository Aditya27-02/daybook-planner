import {
  haversineDistanceMeters,
  hoursFromWebsite,
  parseOpeningHours,
  pickTrip,
  readConnections,
  readHourlyWeather,
  type Connection,
  type TripPoint,
  type GeoPoint,
  type HourWeather,
  type SavedPlace,
  type TripPlan,
  type WeekHours,
  stopName,
} from "@daybook/core";
import { learnFetch } from "./learn-client.js";

/** Both services are free and need no account. They receive only the points
 *  below: never names of tasks, bills or anything else from Daybook. */
const TRIPS = "https://api.transitous.org/api";
const WEATHER = "https://api.open-meteo.com/v1/forecast";

const MAPS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];

export type ShopHours = { hours: WeekHours | null; source: "website" | "map" | "none" };

const KNOWN_SHOPS = "daybook.shop-hours.v1";
type KnownShops = Record<string, { at: number; tags: Record<string, string> }>;

function readKnownShops(): KnownShops {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KNOWN_SHOPS) ?? "{}");
    return saved && typeof saved === "object" ? (saved as KnownShops) : {};
  } catch {
    return {};
  }
}

function rememberShop(key: string, tags: Record<string, string>): void {
  const { name = "", opening_hours = "", website = tags["contact:website"] ?? "" } = tags;
  const recent = Object.entries(readKnownShops()).slice(-49);
  try {
    localStorage.setItem(
      KNOWN_SHOPS,
      JSON.stringify({
        ...Object.fromEntries(recent),
        [key]: { at: Date.now(), tags: { name, opening_hours, website } },
      }),
    );
  } catch {
    // Only a convenience; it is looked up again next time.
  }
}

const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\d]+/gu, "");

/** Finds when a shop is open. Its own website wins, because the free map is
 *  sometimes out of date. Only the shop's
 *  name and position are sent. */
export async function findShopHours(shop: { label: string; lat: number; lng: number }): Promise<ShopHours> {
  // City centres have hundreds of shops, so ask for this one by its longest word.
  const word = (shop.label.split(",")[0].match(/[\p{L}\d]+/gu) ?? [])
    .filter((part) => !/^(?:apotheke|pharmacy|markt|store|shop|hamburg|berlin)$/i.test(part))
    .sort((a, b) => b.length - a.length)[0] ?? shop.label.match(/[\p{L}\d]+/u)?.[0];
  if (!word) return { hours: null, source: "none" };
  const query =
    `[out:json][timeout:8];nwr["name"~"${word}",i](around:300,${shop.lat},${shop.lng});out tags;`;
  const wanted = plain(shop.label.split(",")[0]);
  const ask = async (server: string): Promise<Record<string, string>> => {
    const answer = (await readJson(`${server}?data=${encodeURIComponent(query)}`)) as {
      elements?: { tags?: Record<string, string> }[];
    };
    const match = (answer.elements ?? [])
      .map((element) => element.tags ?? {})
      .find(
        (t) =>
          t.name &&
          (t.opening_hours || t.website || t["contact:website"]) &&
          (plain(t.name).includes(wanted) || wanted.includes(plain(t.name))),
      );
    if (!match) throw new Error("not listed");
    return match;
  };
  // These free servers are often busy: ask both, wait, and try once more. What
  // was found is remembered, so the same shop is not looked up again and again.
  const key = `${wanted}@${shop.lat.toFixed(3)},${shop.lng.toFixed(3)}`;
  const known = readKnownShops()[key];
  const pause = (ms: number) => new Promise<undefined>((done) => setTimeout(() => done(undefined), ms));
  const askAll = () => Promise.any(MAPS.map(ask));
  let tags = known && Date.now() - known.at < 7 * 86_400_000 ? known.tags : undefined;
  if (!tags) {
    tags = await Promise.race([
      askAll().catch(() => pause(2500).then(askAll)).catch(() => undefined),
      pause(12_000),
    ]);
    if (tags) rememberShop(key, tags);
    else tags = known?.tags;
  }
  const site = tags?.website || tags?.["contact:website"];
  if (site && /^https:\/\/[^/@]+\.[a-z]{2,}(?:\/|$)/i.test(site)) {
    try {
      const page = await learnFetch(site);
      const found = page.ok ? hoursFromWebsite(await page.text()) : null;
      const hours = found ? parseOpeningHours(found) : null;
      if (hours) return { hours, source: "website" };
    } catch {
      // Fall back to the map's hours.
    }
  }
  const hours = tags?.opening_hours ? parseOpeningHours(tags.opening_hours) : null;
  return { hours, source: hours ? "map" : "none" };
}

async function readJson(url: string): Promise<unknown> {
  const response = await learnFetch(url);
  if (!response.ok) throw new Error(`Service answered ${response.status}`);
  return JSON.parse(await response.text());
}

export async function findDestination(
  name: string,
  near: GeoPoint,
  places: SavedPlace[],
): Promise<{ label: string; lat: number; lng: number } | null> {
  const wanted = name.toLowerCase();
  const saved = places
    .filter((place) => place.name.toLowerCase() === wanted)
    .sort((a, b) => haversineDistanceMeters(near, a) - haversineDistanceMeters(near, b))[0];
  if (saved) return { label: saved.name, lat: saved.lat, lng: saved.lng };
  // Bills carry the owner's name too, which no map knows: try the shop first.
  const shopOnly = /^.*?\b\S*(?:apotheke|pharmacy|markt|store|shop|bäckerei|praxis)\b/i.exec(name)?.[0];
  type Found = { name?: string; lat?: number; lon?: number; areas?: { name?: string; default?: boolean }[] };
  let first: Found | undefined;
  for (const attempt of new Set([shopOnly ?? name, name])) {
    const found = (await readJson(
      `${TRIPS}/v1/geocode?text=${encodeURIComponent(attempt)}` +
        `&place=${near.lat.toFixed(2)},${near.lng.toFixed(2)}&placeBias=5`,
    )) as Found[];
    first = Array.isArray(found) ? found[0] : undefined;
    if (first) break;
  }
  if (typeof first?.lat !== "number" || typeof first.lon !== "number" || !first.name) return null;
  const town = first.areas?.find((area) => area.default)?.name;
  return {
    label: town && !first.name.includes(town) ? `${first.name}, ${town}` : first.name,
    lat: first.lat,
    lng: first.lon,
  };
}

export async function planTrip(
  from: GeoPoint,
  to: { lat: number; lng: number },
  arriveBy: string | undefined,
  clock: (iso: string) => string,
  errand?: Parameters<typeof pickTrip>[4],
): Promise<TripPlan | null> {
  const now = new Date();
  const query = new URLSearchParams({
    fromPlace: `${from.lat.toFixed(4)},${from.lng.toFixed(4)}`,
    toPlace: `${to.lat},${to.lng}`,
    time: arriveBy ?? now.toISOString(),
    arriveBy: String(Boolean(arriveBy)),
    numItineraries: "4",
  });
  const answer = (await readJson(`${TRIPS}/v5/plan?${query}`)) as Parameters<typeof pickTrip>[0];
  return pickTrip(answer, arriveBy, now, clock, errand);
}

/** For places whose buses and metros the free timetable does not know. Opens only when tapped. */
export const transitUrl = (from: GeoPoint, to: { lat: number; lng: number }) =>
  "https://www.google.com/maps/dir/?api=1&travelmode=transit" +
  `&origin=${from.lat.toFixed(4)},${from.lng.toFixed(4)}&destination=${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;

type Named = { type?: string; name?: string; lat?: number; lon?: number; modes?: string[] };
const toPoint = (found?: Named): TripPoint | null =>
  typeof found?.lat === "number" && typeof found.lon === "number" && found.name
    ? { label: found.name, lat: found.lat, lng: found.lon }
    : null;

const tidy = (found?: Named): Named | undefined => found?.name ? { ...found, name: stopName(found.name) } : found;

/** The railway station of a town, not its centre or a bus stop of that name. */
export async function findStation(town: string): Promise<TripPoint | null> {
  const found = (await readJson(`${TRIPS}/v1/geocode?text=${encodeURIComponent(town)}&type=STOP`)) as Named[];
  if (!Array.isArray(found)) return null;
  return toPoint(tidy(found.find((stop) => stop.modes?.some((mode) => /RAIL/.test(mode))) ?? found[0]));
}

/** A typed start: a station or a full address. */
export async function findStart(text: string): Promise<TripPoint | null> {
  const found = (await readJson(`${TRIPS}/v1/geocode?text=${encodeURIComponent(text)}`)) as Named[];
  if (!Array.isArray(found)) return null;
  const whole = found[0]?.type === "PLACE" ? found.find((f) => f.type === "STOP" && f.modes?.some((m) => /RAIL/.test(m))) : undefined;
  return toPoint(tidy(whole ?? found[0]));
}

/** Also used by the phone to look the same journey up again by itself. */
export function connectionsUrl(from: GeoPoint, to: GeoPoint, leaveAt: string): string {
  return `${TRIPS}/v5/plan?${new URLSearchParams({
    fromPlace: `${from.lat.toFixed(4)},${from.lng.toFixed(4)}`,
    toPlace: `${to.lat},${to.lng}`,
    time: leaveAt,
    arriveBy: "false",
    numItineraries: "5",
  })}`;
}

export async function findConnections(
  from: GeoPoint,
  to: GeoPoint,
  leaveAt: string,
  clock: (iso: string) => string,
): Promise<Connection[]> {
  return readConnections(await readJson(connectionsUrl(from, to, leaveAt)), leaveAt, clock);
}

/** Connections that are there by a time, for the day of an appointment. */
export async function findArrivals(from: GeoPoint, to: GeoPoint, arriveBy: string, clock: (iso: string) => string): Promise<Connection[]> {
  const query = new URLSearchParams({
    fromPlace: `${from.lat.toFixed(4)},${from.lng.toFixed(4)}`,
    toPlace: `${to.lat},${to.lng}`,
    time: arriveBy,
    arriveBy: "true",
    numItineraries: "8",
  });
  return readConnections(await readJson(`${TRIPS}/v5/plan?${query}`), new Date().toISOString(), clock);
}

/** Two decimals is roughly a kilometre: enough for weather, not an address. */
export async function loadWeather(at: GeoPoint, days = 2): Promise<HourWeather[]> {
  return readHourlyWeather(
    await readJson(
      `${WEATHER}?latitude=${at.lat.toFixed(2)}&longitude=${at.lng.toFixed(2)}` +
        "&hourly=precipitation_probability,precipitation,weather_code,wind_gusts_10m" +
        `&forecast_days=${days}&timeformat=unixtime`,
    ),
  );
}

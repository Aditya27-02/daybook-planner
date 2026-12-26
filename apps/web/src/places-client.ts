import {
  branchesFor, findHaunts, haversineDistanceMeters, isCafeLike, OUTING_KINDS, planOutings, readSpots, sameBrand, worthNaming,
  type GeoPoint, type Haunt, type HourWeather, type Outing, type SavedPlace, type Spot, type Stay, type WeekHours,
} from "@daybook/core";
import { learnFetch } from "./learn-client.js";
import { findShopHours, loadWeather } from "./outing-client.js";
import type { PhoneBridge } from "./phone-bridge.js";

/** A free search over OpenStreetMap. It gets a point or a shop's name, never who asks or why. */
const PHOTON = "https://photon.komoot.io";
const SHOPS = ["shop", "amenity:cafe", "amenity:restaurant", "amenity:fast_food", "amenity:bar", "amenity:pub", "amenity:pharmacy", "amenity:library", "amenity:cinema", "leisure:fitness_centre", "leisure:sports_centre", "tourism:museum"];
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function photon(path: string): Promise<Spot[]> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await learnFetch(`${PHOTON}/${path}`);
      if (response.ok) return readSpots(JSON.parse(await response.text()));
      if (attempt >= 2 || (response.status < 500 && response.status !== 429)) throw new Error(`HTTP ${response.status}`);
    } catch (reason) {
      if (attempt >= 2) throw reason;
    }
    await pause(700 * (attempt + 1));
  }
}
const around = (at: GeoPoint, km: number, limit: number, tags: string[]) =>
  photon(`reverse?lat=${at.lat.toFixed(4)}&lon=${at.lng.toFixed(4)}&radius=${km}&limit=${limit}&lang=default${tags.map((tag) => `&osm_tag=${tag}`).join("")}`);
/** The branches of a shop near a point. */
export const findBranches = (name: string, near: GeoPoint) =>
  photon(`api/?q=${encodeURIComponent(name.slice(0, 60))}&lat=${near.lat.toFixed(2)}&lon=${near.lng.toFixed(2)}&zoom=13&limit=20`);

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}
function keep(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // It can be worked out again.
  }
}

const USUAL = "daybook.usual-places.v1";
export type UsualPlaces = {
  at: number;
  haunts: Haunt[];
  /** What was found at a point, or null when you said it is wrong or nothing is there. */
  names: { lat: number; lng: number; spot: Spot | null }[];
  photosAllowed?: boolean;
  timeline?: boolean;
};
export const readUsual = (): UsualPlaces => read(USUAL, { at: 0, haunts: [], names: [] });
export const forgetUsual = () => localStorage.removeItem(USUAL);

/** Works out your usual places. Only points where you were more than once, or paid, are looked up. */
export async function learnUsual(phone: PhoneBridge, saved: SavedPlace[], payments: { shop: string; at: number }[], lookups = 8): Promise<UsualPlaces> {
  const old = readUsual();
  const visits = await phone.readVisits!({ sinceMs: Date.now() - 400 * 86_400_000 });
  const stays: Stay[] = [...visits.stays, ...visits.photos, ...visits.timeline];
  const haunts = findHaunts(stays).slice(0, 150);
  const names = [...old.names];
  const named = (haunt: Haunt) => names.find((item) => haversineDistanceMeters(item, haunt) < 60);
  let failed = false;
  let left = lookups;
  for (const haunt of worthNaming(haunts, saved)) {
    if (left <= 0 || failed) break;
    if (named(haunt)) continue;
    left -= 1;
    try {
      const found = await around(haunt, 0.06, 15, SHOPS);
      // The payment says which of several shops in one building it was.
      const paidAt = visits.stays.find((stay) => stay.paid && haversineDistanceMeters(stay, haunt) < 90)?.paid;
      const shop = payments.find((payment) => paidAt && payment.shop && Math.abs(payment.at - paidAt) < 5 * 60_000)?.shop;
      const useful = (spot: Spot) => (/supermarket|pharmacy|bakery|chemist/.test(spot.kind) || isCafeLike(spot.kind) ? 0 : 25) + haversineDistanceMeters(spot, haunt);
      const spot = (shop && found.find((item) => sameBrand(item.name, shop))) || found.sort((a, b) => useful(a) - useful(b))[0] || null;
      names.push({ lat: haunt.lat, lng: haunt.lng, spot });
      await pause(400);
    } catch {
      failed = true;
    }
  }
  const next: UsualPlaces = {
    at: Date.now(), names: names.slice(-300), photosAllowed: visits.photosAllowed, timeline: visits.timeline.length > 0,
    haunts: haunts.map((haunt) => ({ ...haunt, ...(!haunt.home && named(haunt)?.spot ? { spot: named(haunt)!.spot! } : {}) })),
  };
  keep(USUAL, next);
  return next;
}
export function wrongUsual(haunt: Haunt): UsualPlaces {
  const old = readUsual();
  const next = {
    ...old,
    names: [...old.names.filter((item) => haversineDistanceMeters(item, haunt) >= 60), { lat: haunt.lat, lng: haunt.lng, spot: null }],
    haunts: old.haunts.map((item) => (item.key === haunt.key ? { ...item, spot: undefined } : item)),
  };
  keep(USUAL, next);
  return next;
}

/** Your own branch if it is known, otherwise the closest ones. */
export async function branchesNear(name: string, near: GeoPoint | null): Promise<ReturnType<typeof branchesFor>> {
  const { haunts } = readUsual();
  const mine = branchesFor(name, haunts, [], near);
  if (mine.length || !near) return mine;
  return branchesFor(name, haunts, await findBranches(name, near), near);
}

export type OutingPlace = { town: string; lat: number; lng: number; firstDay?: Date };
const SPOTS = "daybook.outing-spots.v1";
type Known = Record<string, { at: number; spots: (Spot & { week?: WeekHours | null })[] }>;

/** Places to go out near a town, from the map; kept for three days. */
async function outingSpots(place: OutingPlace): Promise<Known[string]> {
  const key = `${place.lat.toFixed(2)},${place.lng.toFixed(2)}`;
  const known = read<Known>(SPOTS, {});
  if (known[key] && Date.now() - known[key].at < 3 * 86_400_000) return known[key];
  const lists = await Promise.allSettled(Object.entries(OUTING_KINDS).map(([sort, tags]) => around(place, sort === "cosy" ? 2.5 : 8, sort === "cosy" ? 15 : 30, tags)));
  const spots = lists.flatMap((list) => (list.status === "fulfilled" ? list.value : []));
  if (spots.length === 0) {
    if (known[key]) return known[key];
    throw new Error("The map does not answer right now.");
  }
  const found = { at: Date.now(), spots: [...new Map(spots.map((spot) => [spot.id, spot])).values()] };
  keep(SPOTS, Object.fromEntries([...Object.entries(known).filter(([name]) => name !== key).slice(-3), [key, found]]));
  return found;
}

export async function findOutings(place: OutingPlace, options: { not: string[]; busy: { start: number; end: number }[]; now: Date }): Promise<{ ideas: Outing[]; weather: HourWeather[] }> {
  const [found, weather] = await Promise.all([outingSpots(place), loadWeather(place, 6).catch((): HourWeather[] => [])]);
  const plan = () => planOutings({ spots: found.spots, from: place, firstDay: place.firstDay, weather, haunts: readUsual().haunts, ...options });
  let ideas = plan();
  // Opening hours only for what was chosen; a closed place makes room for another.
  for (let round = 0; round < 2; round += 1) {
    const open = ideas.filter((idea) => idea.checkHours && idea.spot.week === undefined);
    if (open.length === 0) break;
    await Promise.all(open.map(async ({ spot }) => {
      const hours = await findShopHours({ label: spot.name, lat: spot.lat, lng: spot.lng }).catch(() => null);
      const mine = found.spots.find((item) => item.id === spot.id);
      if (mine) mine.week = hours?.hours ?? null;
    }));
    ideas = plan();
  }
  const key = `${place.lat.toFixed(2)},${place.lng.toFixed(2)}`;
  keep(SPOTS, { ...read<Known>(SPOTS, {}), [key]: found });
  return { ideas, weather };
}

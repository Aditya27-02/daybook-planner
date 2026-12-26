import { haversineDistanceMeters, type SavedPlace } from "./places.js";

/** Learns your usual places from stays, payments, photos and an exported Google Maps Timeline. */
export type Stay = { lat: number; lng: number; from: number; to: number; paid?: number; type?: string };
export type Spot = { id: string; name: string; kind: string; lat: number; lng: number; street?: string; town?: string };
export type Haunt = { key: string; lat: number; lng: number; visits: number; minutes: number; nightMinutes: number; last: number; paid: number; home?: boolean; spot?: Spot };

const NEAR = 90;
const HOUR = 3_600_000;
const dayOf = (ms: number) => new Date(ms).toLocaleDateString("en-CA");

/** Minutes between midnight and 6 in the morning. */
function nightMinutes(stay: Stay): number {
  let sum = 0;
  for (let at = stay.from; at < Math.min(stay.to, stay.from + 48 * HOUR); at += HOUR / 2) if (new Date(at).getHours() < 6) sum += 30;
  return sum;
}

export function findHaunts(stays: Stay[]): Haunt[] {
  const groups: { lat: number; lng: number; n: number; days: Set<string>; minutes: number; night: number; last: number; paid: number; home: number }[] = [];
  for (const stay of [...stays].sort((a, b) => a.from - b.from)) {
    if (!Number.isFinite(stay.lat) || !Number.isFinite(stay.lng) || stay.to < stay.from) continue;
    let group = groups.find((g) => Math.abs(g.lat - stay.lat) < 0.002 && haversineDistanceMeters(g, stay) <= NEAR);
    if (!group) groups.push((group = { lat: stay.lat, lng: stay.lng, n: 0, days: new Set(), minutes: 0, night: 0, last: 0, paid: 0, home: 0 }));
    group.lat += (stay.lat - group.lat) / (group.n + 1);
    group.lng += (stay.lng - group.lng) / (group.n + 1);
    group.n += 1;
    group.days.add(dayOf(stay.from));
    group.minutes += (stay.to - stay.from) / 60_000;
    group.night += nightMinutes(stay);
    group.last = Math.max(group.last, stay.to);
    if (stay.paid) group.paid += 1;
    if (/home/i.test(stay.type ?? "")) group.home += 1;
  }
  const haunts = groups.map((g): Haunt => ({
    key: `${g.lat.toFixed(4)},${g.lng.toFixed(4)}`, lat: g.lat, lng: g.lng, visits: g.days.size, minutes: Math.round(g.minutes), nightMinutes: g.night, last: g.last, paid: g.paid,
  }));
  // Where most nights are spent, and only if there were several.
  const home = haunts.map((haunt, i) => ({ haunt, score: groups[i].night + groups[i].home * 600 })).filter((x) => x.haunt.visits >= 3 && x.score >= 600).sort((a, b) => b.score - a.score)[0]?.haunt;
  if (home) home.home = true;
  return haunts.sort((a, b) => b.visits - a.visits || b.minutes - a.minutes);
}

/** Places worth a name. Where you sleep is never looked up on the internet. */
export const worthNaming = (haunts: Haunt[], saved: SavedPlace[]) =>
  haunts.filter((h) => !h.home && !h.spot && h.nightMinutes < 240 && (h.visits >= 2 || h.paid > 0) && !saved.some((place) => haversineDistanceMeters(place, h) < Math.max(NEAR, place.radiusMeters)));

type PhotonAnswer = { features?: { geometry?: { coordinates?: number[] }; properties?: Record<string, unknown> }[] };
/** Photon is a free search over OpenStreetMap. */
export function readSpots(answer: unknown): Spot[] {
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : undefined);
  return ((answer as PhotonAnswer | null)?.features ?? []).flatMap((feature) => {
    const p = feature.properties ?? {};
    const [lng, lat] = feature.geometry?.coordinates ?? [];
    const name = text(p.name);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return [];
    const street = [text(p.street), text(p.housenumber)].filter(Boolean).join(" ");
    const town = text(p.city) ?? text(p.town) ?? text(p.village);
    return [{ id: `${String(p.osm_type ?? "")}${String(p.osm_id ?? name)}`, name, kind: String(p.osm_value ?? "place"), lat, lng, ...(street ? { street } : {}), ...(town ? { town } : {}) }];
  });
}

/** "ALDI Nord" and "Aldi" are the same shop to you. */
export const brandOf = (name: string) =>
  name.toLocaleLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/\b(?:nord|sud|gmbh|kg|markt|supermarkt|city|center|the|der|die|das|filiale)\b/g, " ").replace(/[^\p{L}\d]+/gu, " ").trim();
export const sameBrand = (a: string, b: string) => {
  const [x, y] = [brandOf(a), brandOf(b)];
  return x.length > 1 && y.length > 1 && (x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
};

const GOING_OUT = /^(?:cafe|coffee|ice_cream|bakery|restaurant|fast_food|bar|pub|biergarten)$/;
export const isCafeLike = (kind: string) => GOING_OUT.test(kind);

/** The branch you mean: yours if you have one, otherwise the nearest ones. */
export function branchesFor(name: string, haunts: Haunt[], nearby: Spot[], from: { lat: number; lng: number } | null, max = 4): { spot: Spot; usual: boolean }[] {
  const mine = haunts.filter((h) => h.spot && sameBrand(h.spot.name, name) && (!from || haversineDistanceMeters(from, h) < 30_000)).map((h) => ({ spot: h.spot!, usual: true }));
  if (mine.length) return mine.slice(0, 2);
  const seen = new Set<string>();
  return nearby
    .filter((spot) => sameBrand(spot.name, name) && !/^(?:city|town|village|suburb|street|residential|bus_stop|house)$/.test(spot.kind) && !seen.has(spot.id) && seen.add(spot.id))
    .map((spot) => ({ spot, usual: false, far: from ? haversineDistanceMeters(from, spot) : 0 }))
    .filter((item) => item.far < 10_000)
    .sort((a, b) => a.far - b.far)
    .slice(0, max)
    .map(({ spot, usual }) => ({ spot, usual }));
}

export function placeFromSpot(name: string, spot: Spot, nowIso: string): SavedPlace {
  return { id: `map-${spot.id}`, name: name.trim().slice(0, 60), ...(spot.street || spot.town ? { branch: [spot.street, spot.town].filter(Boolean).join(", ").slice(0, 60) } : {}), lat: spot.lat, lng: spot.lng, radiusMeters: 120, createdAt: nowIso };
}

/** Opens the Google Maps app; this address needs no key and costs nothing. */
export const googleMapsUrl = (spot: { name?: string; lat: number; lng: number; town?: string }) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(spot.name ? [spot.name, spot.town ?? `${spot.lat},${spot.lng}`].filter(Boolean).join(", ") : `${spot.lat},${spot.lng}`)}`;

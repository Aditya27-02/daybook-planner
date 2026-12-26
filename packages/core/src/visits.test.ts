import { describe, expect, it } from "vitest";
import { branchesFor, findHaunts, googleMapsUrl, placeFromSpot, readSpots, sameBrand, worthNaming, type Stay } from "./visits.js";

const H = 3_600_000;
const t = (day: number, hour: number) => new Date(2026, 10, day, hour).getTime();
const stay = (lat: number, lng: number, day: number, hour: number, hours: number, more: Partial<Stay> = {}): Stay => ({ lat, lng, from: t(day, hour), to: t(day, hour) + hours * H, ...more });
// Made-up points.
const stays = [
  ...[1, 2, 3, 4].map((day) => stay(50.1, 8.1, day, 22, 9)),
  stay(50.2, 8.2, 2, 12, 0.5, { paid: t(2, 12) }), stay(50.2003, 8.2002, 5, 12, 0.5), stay(50.2, 8.2, 9, 15, 0.4),
  stay(50.3, 8.3, 3, 15, 1),
];
const spot = (id: string, name: string, lat: number, kind = "supermarket") => ({ id, name, kind, lat, lng: 8.2 });

describe("usual places", () => {
  it("groups stays and knows home by the nights", () => {
    const haunts = findHaunts(stays);
    expect(haunts.map((h) => h.visits)).toEqual([4, 3, 1]);
    expect(haunts[0].home).toBe(true);
    expect(haunts[1]).toMatchObject({ paid: 1 });
    expect(worthNaming(haunts, []).map((h) => h.visits)).toEqual([3]);
    expect(worthNaming(haunts, [{ id: "a", name: "Aldi", lat: 50.2, lng: 8.2, radiusMeters: 120, createdAt: "" }])).toEqual([]);
    expect(findHaunts([{ lat: NaN, lng: 1, from: 1, to: 2 }])).toEqual([]);
  });
  it("prefers your branch, then the nearest", () => {
    const from = { lat: 50.2, lng: 8.2 };
    const near = [spot("far", "ALDI Nord", 50.25), spot("near", "Aldi", 50.21), spot("no", "Rewe", 50.2), spot("street", "Aldi", 50.2, "residential")];
    expect(branchesFor("aldi", [], near, from).map((b) => b.spot.id)).toEqual(["near", "far"]);
    const haunt = { ...findHaunts(stays)[1], spot: spot("mine", "ALDI SÜD", 50.2) };
    expect(branchesFor("Aldi", [haunt], near, from)).toEqual([{ spot: haunt.spot, usual: true }]);
    expect(sameBrand("Aldi", "Baldi Bar")).toBe(false);
    expect(sameBrand("Der", "Die")).toBe(false);
  });
  it("reads map answers and links to Google Maps", () => {
    const spots = readSpots({ features: [{ geometry: { coordinates: [9.4, 54.7] }, properties: { osm_id: 5, osm_type: "N", osm_value: "cafe", name: "Kaffee & Kuchen", street: "Weg", housenumber: "1", city: "Ort" } }, { properties: {} }] });
    expect(spots).toEqual([{ id: "N5", name: "Kaffee & Kuchen", kind: "cafe", lat: 54.7, lng: 9.4, street: "Weg 1", town: "Ort" }]);
    expect(readSpots(null)).toEqual([]);
    expect(googleMapsUrl(spots[0])).toBe("https://www.google.com/maps/search/?api=1&query=Kaffee%20%26%20Kuchen%2C%20Ort");
    expect(placeFromSpot("Café", spots[0], "2026-01-01").branch).toBe("Weg 1, Ort");
  });
});

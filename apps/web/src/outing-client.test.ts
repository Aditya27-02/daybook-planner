// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findShopHours } from "./outing-client.js";

const shop = { label: "Alsterarkaden-Apotheke, Hamburg", lat: 53.55, lng: 9.99 };
const listed = { elements: [{ tags: { name: "Alsterarkaden-Apotheke", opening_hours: "Mo-Fr 08:30-19:00", website: "https://shop.example.com/" } }] };
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());
const answer = (reply: (url: string) => Response) => {
  const asked = vi.fn(async (url: string | URL | Request) => reply(String(url)));
  vi.stubGlobal("fetch", asked);
  return asked;
};

it("uses the server that works, prefers the shop's website, then remembers the shop", async () => {
  const asked = answer((url) =>
    url.includes("overpass-api.de") ? new Response("busy", { status: 502 })
    : url.includes("overpass") ? Response.json(listed)
    : new Response("Öffnungszeiten Mo – Fr 08:30 – 19:30 Uhr"),
  );
  const first = await findShopHours(shop);
  expect(first.source).toBe("website");
  expect(first.hours?.[2]).toEqual([{ open: 510, close: 1170 }]);
  asked.mockClear();
  await findShopHours(shop);
  expect(asked.mock.calls.some(([url]) => String(url).includes("overpass"))).toBe(false);
});

it("falls back to the map, and says so when nothing answers", async () => {
  answer((url) => (url.includes("overpass") ? Response.json(listed) : new Response("", { status: 500 })));
  expect((await findShopHours(shop)).source).toBe("map");
  localStorage.clear();
  const asked = answer(() => new Response("<html>error</html>"));
  expect(await findShopHours(shop)).toEqual({ hours: null, source: "none" });
  expect(asked).toHaveBeenCalledTimes(4);
});

import { describe, expect, it } from "vitest";
import { makeTask } from "./index.js";
import {
  clearLocationHistory,
  computeTravelBuffersForTasks,
  emptyLocationDataState,
  estimateTravelBufferMinutes,
  evaluateLocationArrival,
  findBranchesByName,
  formatDistance,
  haversineDistanceMeters,
  isValidLocationDataState,
  snoozePlaceAlertForVisit,
  type LocationDataState,
  type SavedPlace,
} from "./places.js";

const aldiCentral: SavedPlace = {
  id: "aldi-central",
  name: "Aldi",
  branch: "Central",
  lat: 52.52,
  lng: 13.405,
  radiusMeters: 150,
  createdAt: "2026-12-22T08:00:00.000Z",
};

const aldiNorth: SavedPlace = {
  id: "aldi-north",
  name: "Aldi",
  branch: "North",
  lat: 52.55,
  lng: 13.41,
  radiusMeters: 150,
  createdAt: "2026-12-22T08:05:00.000Z",
};

const away = { lat: 52.5, lng: 13.38 };

describe("places and location", () => {
  it("computes straight-line distance and travel buffers without external maps", () => {
    const meters = haversineDistanceMeters(aldiCentral, aldiNorth);
    expect(meters).toBeGreaterThan(3000);
    expect(meters).toBeLessThan(3700);
    expect(formatDistance(120)).toBe("120 m");
    expect(formatDistance(meters)).toMatch(/^\d+\.\d km$/);
    expect(estimateTravelBufferMinutes(100)).toBe(0);
    expect(estimateTravelBufferMinutes(meters)).toBeGreaterThanOrEqual(5);
    expect(estimateTravelBufferMinutes(500_000)).toBe(120);

    const task = { ...makeTask("Buy eggs", 15), place: "Aldi" };
    const buffers = computeTravelBuffersForTasks(
      [task],
      [aldiCentral, aldiNorth],
      away,
    );
    expect(buffers).toHaveLength(1);
    expect(buffers[0].placeName).toBe("Aldi (Central)");
    expect(buffers[0].bufferMinutes).toBeGreaterThanOrEqual(5);
  });

  it("alerts once per visit, stays silent until leaving, and skips done tasks", () => {
    const eggs = { ...makeTask("buy eggs", 15), place: "Aldi" };
    let state: LocationDataState = {
      ...emptyLocationDataState(),
      places: [aldiCentral, aldiNorth],
      permission: "granted",
    };

    // Arrive at Central branch -> exactly 1 alert
    const arrive1 = evaluateLocationArrival({
      point: { lat: aldiCentral.lat, lng: aldiCentral.lng },
      tasks: [eggs],
      state,
      nowMs: 1_000_000,
    });
    expect(arrive1.enteredPlaces.map((p) => p.id)).toEqual(["aldi-central"]);
    expect(arrive1.triggeredAlerts).toHaveLength(1);
    expect(arrive1.triggeredAlerts[0].task.id).toBe(eggs.id);
    state = arrive1.nextState;

    // Stay inside same visit -> no repeat alert
    const stillHere = evaluateLocationArrival({
      point: { lat: aldiCentral.lat + 0.0001, lng: aldiCentral.lng },
      tasks: [eggs],
      state,
      nowMs: 1_060_000,
    });
    expect(stillHere.triggeredAlerts).toHaveLength(0);
    state = stillHere.nextState;

    // Leave -> records exit
    const leave1 = evaluateLocationArrival({
      point: away,
      tasks: [eggs],
      state,
      nowMs: 1_120_000,
    });
    expect(leave1.exitedPlaces.map((p) => p.id)).toEqual(["aldi-central"]);
    state = leave1.nextState;

    // Mark task done and return -> zero alerts
    const doneEggs = { ...eggs, done: true };
    const returnDone = evaluateLocationArrival({
      point: { lat: aldiCentral.lat, lng: aldiCentral.lng },
      tasks: [doneEggs],
      state,
      nowMs: 1_200_000,
    });
    expect(returnDone.enteredPlaces).toHaveLength(1);
    expect(returnDone.triggeredAlerts).toHaveLength(0);
  });

  it("matches any saved branch and supports snooze until the next visit", () => {
    const milk = { ...makeTask("buy milk", 10), place: "aldi" };
    expect(findBranchesByName([aldiCentral, aldiNorth], "ALDI")).toHaveLength(2);

    let state: LocationDataState = {
      ...emptyLocationDataState(),
      places: [aldiCentral, aldiNorth],
      permission: "granted",
    };

    // Visit North branch
    const north = evaluateLocationArrival({
      point: { lat: aldiNorth.lat, lng: aldiNorth.lng },
      tasks: [milk],
      state,
      nowMs: 2_000_000,
    });
    expect(north.triggeredAlerts).toHaveLength(1);
    expect(north.triggeredAlerts[0].place.branch).toBe("North");
    const visitId = north.triggeredAlerts[0].visitId;
    state = snoozePlaceAlertForVisit(north.nextState, milk.id, visitId);

    // Same visit after snooze -> silent
    const stillNorth = evaluateLocationArrival({
      point: { lat: aldiNorth.lat, lng: aldiNorth.lng },
      tasks: [milk],
      state,
      nowMs: 2_060_000,
    });
    expect(stillNorth.triggeredAlerts).toHaveLength(0);
    state = stillNorth.nextState;

    // Leave North, arrive at Central -> fresh visit alerts again
    state = evaluateLocationArrival({
      point: away,
      tasks: [milk],
      state,
      nowMs: 2_120_000,
    }).nextState;
    const central = evaluateLocationArrival({
      point: { lat: aldiCentral.lat, lng: aldiCentral.lng },
      tasks: [milk],
      state,
      nowMs: 2_200_000,
    });
    expect(central.triggeredAlerts).toHaveLength(1);
    expect(central.triggeredAlerts[0].place.branch).toBe("Central");
  });

  it("clears location history while preserving saved places and validates state", () => {
    const eggs = { ...makeTask("buy eggs", 15), place: "Aldi" };
    const initial = {
      ...emptyLocationDataState(),
      places: [aldiCentral],
      permission: "granted" as const,
    };
    const afterVisit = evaluateLocationArrival({
      point: { lat: aldiCentral.lat, lng: aldiCentral.lng },
      tasks: [eggs],
      state: initial,
      nowMs: 3_000_000,
    }).nextState;
    expect(afterVisit.history).toHaveLength(1);
    expect(afterVisit.lastPosition).toBeDefined();
    expect(isValidLocationDataState(afterVisit)).toBe(true);

    const cleared = clearLocationHistory(afterVisit);
    expect(cleared.history).toEqual([]);
    expect(cleared.lastPosition).toBeUndefined();
    expect(cleared.visitStates).toEqual({});
    expect(cleared.places).toEqual([aldiCentral]);
    expect(isValidLocationDataState(cleared)).toBe(true);
    expect(isValidLocationDataState({ places: "bad" })).toBe(false);
    expect(
      isValidLocationDataState({
        ...cleared,
        places: [{ ...aldiCentral, lat: 999 }],
      }),
    ).toBe(false);
  });
});

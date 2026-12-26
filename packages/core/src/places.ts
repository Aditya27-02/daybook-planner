import type { Task } from "./types.js";

export type GeoPoint = {
  lat: number;
  lng: number;
  accuracyMeters?: number;
  recordedAt?: string;
};

export type SavedPlace = {
  id: string;
  name: string;
  branch?: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  createdAt: string;
};

export type PlaceVisitState = {
  placeId: string;
  inside: boolean;
  activeVisitId: string | null;
  lastEnteredAt?: string;
  lastExitedAt?: string;
};

export type PlaceTaskAlertState = {
  alertedVisitId?: string;
  snoozedVisitId?: string;
};

export type LocationPermissionState =
  | "unknown"
  | "granted"
  | "denied"
  | "unavailable";

export type LocationHistoryEntry = {
  id: string;
  placeId?: string;
  placeName?: string;
  branch?: string;
  event: "enter" | "exit" | "check";
  at: string;
  lat?: number;
  lng?: number;
};

export type LocationDataState = {
  places: SavedPlace[];
  visitStates: Record<string, PlaceVisitState>;
  taskAlerts: Record<string, PlaceTaskAlertState>;
  history: LocationHistoryEntry[];
  lastPosition?: GeoPoint;
  permission: LocationPermissionState;
  backgroundPermission: LocationPermissionState;
};

export type PlaceAlertTrigger = {
  task: Task;
  place: SavedPlace;
  visitId: string;
};

export type TaskTravelBuffer = {
  taskId: string;
  placeName: string;
  fromLabel: string;
  distanceMeters: number;
  bufferMinutes: number;
};

export const DEFAULT_PLACE_RADIUS_METERS = 150;
export const MIN_PLACE_RADIUS_METERS = 25;
export const MAX_PLACE_RADIUS_METERS = 5000;
export const MAX_LOCATION_HISTORY = 200;
export const MAX_PLACE_NAME_LENGTH = 120;

export const LOCATION_FOREGROUND_RATIONALE =
  "Daybook checks your location on this device only to remind you when you " +
  "arrive at places you saved, to plan your way and to learn your usual shops. " +
  "Free map, weather and timetable services get only the points they need, never who asks.";

export const LOCATION_BACKGROUND_RATIONALE =
  "Background location (Android only) lets Daybook trigger saved place " +
  "geofences even when the app is closed. It is optional and stays separate " +
  "from foreground location. You can turn it off or delete history anytime.";

export const LOCATION_API_LINKS = {
  geofencing:
    "https://developer.android.com/develop/sensors-and-location/location/geofencing",
  backgroundLocation:
    "https://developer.android.com/develop/sensors-and-location/location/permissions/background",
  playServicesLocation:
    "https://developers.google.com/android/guides/setup",
} as const;

const VALID_PERMISSIONS = new Set<string>([
  "unknown",
  "granted",
  "denied",
  "unavailable",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizePlaceName(name: string): string {
  return name.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

export function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function isValidGeoPoint(value: unknown): value is GeoPoint {
  if (!isPlainObject(value)) return false;
  if (!isValidCoordinate(value.lat, value.lng)) return false;
  if (
    value.accuracyMeters !== undefined &&
    (typeof value.accuracyMeters !== "number" ||
      !Number.isFinite(value.accuracyMeters) ||
      value.accuracyMeters < 0)
  ) {
    return false;
  }
  if (
    value.recordedAt !== undefined &&
    (typeof value.recordedAt !== "string" ||
      !Number.isFinite(Date.parse(value.recordedAt)))
  ) {
    return false;
  }
  return true;
}

export function isValidSavedPlace(value: unknown): value is SavedPlace {
  if (!isPlainObject(value)) return false;
  if (typeof value.id !== "string" || !value.id.trim()) return false;
  if (
    typeof value.name !== "string" ||
    !value.name.trim() ||
    value.name.trim().length > MAX_PLACE_NAME_LENGTH
  ) {
    return false;
  }
  if (
    value.branch !== undefined &&
    (typeof value.branch !== "string" ||
      value.branch.trim().length > MAX_PLACE_NAME_LENGTH)
  ) {
    return false;
  }
  if (!isValidCoordinate(value.lat, value.lng)) return false;
  if (
    typeof value.radiusMeters !== "number" ||
    !Number.isFinite(value.radiusMeters) ||
    value.radiusMeters < MIN_PLACE_RADIUS_METERS ||
    value.radiusMeters > MAX_PLACE_RADIUS_METERS
  ) {
    return false;
  }
  if (
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt))
  ) {
    return false;
  }
  return true;
}

export function isValidLocationDataState(
  value: unknown,
): value is LocationDataState {
  if (!isPlainObject(value)) return false;
  if (!Array.isArray(value.places) || value.places.some((p) => !isValidSavedPlace(p))) {
    return false;
  }
  if (
    typeof value.permission !== "string" ||
    !VALID_PERMISSIONS.has(value.permission)
  ) {
    return false;
  }
  if (
    typeof value.backgroundPermission !== "string" ||
    !VALID_PERMISSIONS.has(value.backgroundPermission)
  ) {
    return false;
  }
  if (
    value.lastPosition !== undefined &&
    !isValidGeoPoint(value.lastPosition)
  ) {
    return false;
  }
  if (!isPlainObject(value.visitStates)) return false;
  for (const [key, entry] of Object.entries(value.visitStates)) {
    if (!key || !isPlainObject(entry)) return false;
    if (
      typeof entry.placeId !== "string" ||
      typeof entry.inside !== "boolean" ||
      (entry.activeVisitId !== null && typeof entry.activeVisitId !== "string")
    ) {
      return false;
    }
  }
  if (!isPlainObject(value.taskAlerts)) return false;
  for (const [key, entry] of Object.entries(value.taskAlerts)) {
    if (!key || !isPlainObject(entry)) return false;
    if (
      (entry.alertedVisitId !== undefined &&
        typeof entry.alertedVisitId !== "string") ||
      (entry.snoozedVisitId !== undefined &&
        typeof entry.snoozedVisitId !== "string")
    ) {
      return false;
    }
  }
  if (!Array.isArray(value.history)) return false;
  for (const item of value.history) {
    if (!isPlainObject(item)) return false;
    if (
      typeof item.id !== "string" ||
      (item.event !== "enter" &&
        item.event !== "exit" &&
        item.event !== "check") ||
      typeof item.at !== "string" ||
      !Number.isFinite(Date.parse(item.at))
    ) {
      return false;
    }
    if (
      (item.lat !== undefined || item.lng !== undefined) &&
      !isValidCoordinate(item.lat, item.lng)
    ) {
      return false;
    }
  }
  return true;
}

export function emptyLocationDataState(): LocationDataState {
  return {
    places: [],
    visitStates: {},
    taskAlerts: {},
    history: [],
    permission: "unknown",
    backgroundPermission: "unknown",
  };
}

/** Straight-line great-circle distance in meters (no external map API). */
/** The place you call home, however you named it. */
export const homeOf = <T extends { name: string }>(places: T[]): T | undefined =>
  places.find((place) => /^(?:my |mein )?(?:home|house|flat|apartment|zuhause|zu hause|haus|wohnung)$/i.test(place.name.trim()));

export function haversineDistanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusMeters = 6_371_000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Estimates travel buffer minutes from straight-line distance only. */
export function estimateTravelBufferMinutes(
  distanceMeters: number,
  speedKmh = 30,
): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 200) return 0;
  const safeSpeed =
    Number.isFinite(speedKmh) && speedKmh > 0 ? speedKmh : 30;
  const rawMinutes = (distanceMeters / 1000 / safeSpeed) * 60;
  return Math.min(120, Math.max(5, Math.ceil(rawMinutes)));
}

export function formatDistance(distanceMeters: number): string {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) return "Unknown";
  if (distanceMeters < 1000) return `${Math.round(distanceMeters)} m`;
  return `${(distanceMeters / 1000).toFixed(1)} km`;
}

export function findBranchesByName(
  places: SavedPlace[],
  name: string,
): SavedPlace[] {
  const target = normalizePlaceName(name);
  if (!target) return [];
  return places.filter((place) => normalizePlaceName(place.name) === target);
}

export function matchPlaceBranch(
  point: { lat: number; lng: number },
  places: SavedPlace[],
): SavedPlace | null {
  let closest: { place: SavedPlace; distance: number } | null = null;
  for (const place of places) {
    const distance = haversineDistanceMeters(point, place);
    if (distance <= place.radiusMeters) {
      if (!closest || distance < closest.distance) {
        closest = { place, distance };
      }
    }
  }
  return closest?.place ?? null;
}

export function formatPlaceLabel(place: SavedPlace): string {
  return place.branch?.trim()
    ? `${place.name} (${place.branch.trim()})`
    : place.name;
}

/** Computes straight-line travel buffers from the user's current position (or
 *  previous placed task) to open tasks tagged with a saved place. */
export function computeTravelBuffersForTasks(
  tasks: Task[],
  places: SavedPlace[],
  currentPosition?: GeoPoint,
): TaskTravelBuffer[] {
  const buffers: TaskTravelBuffer[] = [];
  let prevPoint: { lat: number; lng: number; label: string } | null =
    currentPosition && isValidCoordinate(currentPosition.lat, currentPosition.lng)
      ? {
          lat: currentPosition.lat,
          lng: currentPosition.lng,
          label: "Current location",
        }
      : null;

  for (const task of tasks) {
    if (task.done || !task.place?.trim()) continue;
    const branches = findBranchesByName(places, task.place);
    if (branches.length === 0) continue;
    let chosen = branches[0];
    if (prevPoint && branches.length > 1) {
      chosen = [...branches].sort(
        (a, b) =>
          haversineDistanceMeters(prevPoint!, a) -
          haversineDistanceMeters(prevPoint!, b),
      )[0];
    }
    if (prevPoint) {
      const distanceMeters = haversineDistanceMeters(prevPoint, chosen);
      const bufferMinutes = estimateTravelBufferMinutes(distanceMeters);
      if (bufferMinutes > 0) {
        buffers.push({
          taskId: task.id,
          placeName: formatPlaceLabel(chosen),
          fromLabel: prevPoint.label,
          distanceMeters,
          bufferMinutes,
        });
      }
    }
    prevPoint = {
      lat: chosen.lat,
      lng: chosen.lng,
      label: formatPlaceLabel(chosen),
    };
  }
  return buffers;
}

/** Evaluates a location update against all saved place branches.
 *  Guarantees at most one alert per task per visit; leaving resets the visit
 *  so a later return starts a fresh visit. */
export function evaluateLocationArrival(params: {
  point: GeoPoint;
  tasks: Task[];
  state: LocationDataState;
  nowMs: number;
  recordCheck?: boolean;
}): {
  nextState: LocationDataState;
  triggeredAlerts: PlaceAlertTrigger[];
  enteredPlaces: SavedPlace[];
  exitedPlaces: SavedPlace[];
} {
  const { point, tasks, state, nowMs, recordCheck = false } = params;
  if (!isValidCoordinate(point.lat, point.lng)) {
    return {
      nextState: state,
      triggeredAlerts: [],
      enteredPlaces: [],
      exitedPlaces: [],
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const nextVisitStates: Record<string, PlaceVisitState> = {
    ...state.visitStates,
  };
  const nextTaskAlerts: Record<string, PlaceTaskAlertState> = {
    ...state.taskAlerts,
  };
  const nextHistory: LocationHistoryEntry[] = [...state.history];
  const enteredPlaces: SavedPlace[] = [];
  const exitedPlaces: SavedPlace[] = [];

  for (const place of state.places) {
    const distance = haversineDistanceMeters(point, place);
    const isInside = distance <= place.radiusMeters;
    const prev = nextVisitStates[place.id] ?? {
      placeId: place.id,
      inside: false,
      activeVisitId: null,
    };

    if (isInside && !prev.inside) {
      const visitId = `${place.id}@${nowMs}`;
      nextVisitStates[place.id] = {
        placeId: place.id,
        inside: true,
        activeVisitId: visitId,
        lastEnteredAt: nowIso,
        ...(prev.lastExitedAt ? { lastExitedAt: prev.lastExitedAt } : {}),
      };
      nextHistory.push({
        id: `${place.id}-enter-${nowMs}`,
        placeId: place.id,
        placeName: place.name,
        ...(place.branch ? { branch: place.branch } : {}),
        event: "enter",
        at: nowIso,
        lat: point.lat,
        lng: point.lng,
      });
      enteredPlaces.push(place);
    } else if (!isInside && prev.inside) {
      nextVisitStates[place.id] = {
        placeId: place.id,
        inside: false,
        activeVisitId: null,
        ...(prev.lastEnteredAt ? { lastEnteredAt: prev.lastEnteredAt } : {}),
        lastExitedAt: nowIso,
      };
      nextHistory.push({
        id: `${place.id}-exit-${nowMs}`,
        placeId: place.id,
        placeName: place.name,
        ...(place.branch ? { branch: place.branch } : {}),
        event: "exit",
        at: nowIso,
        lat: point.lat,
        lng: point.lng,
      });
      exitedPlaces.push(place);
    } else if (!Object.hasOwn(nextVisitStates, place.id)) {
      nextVisitStates[place.id] = prev;
    }
  }

  if (recordCheck && enteredPlaces.length === 0 && exitedPlaces.length === 0) {
    nextHistory.push({
      id: `check-${nowMs}`,
      event: "check",
      at: nowIso,
      lat: point.lat,
      lng: point.lng,
    });
  }

  const triggeredAlerts: PlaceAlertTrigger[] = [];
  const triggeredTaskIds = new Set<string>();
  const openPlaceTasks = tasks.filter(
    (task) => !task.done && typeof task.place === "string" && task.place.trim(),
  );

  for (const place of state.places) {
    const visit = nextVisitStates[place.id];
    if (!visit?.inside || !visit.activeVisitId) continue;
    const visitId = visit.activeVisitId;
    const placeNorm = normalizePlaceName(place.name);
    for (const task of openPlaceTasks) {
      if (triggeredTaskIds.has(task.id)) continue;
      if (normalizePlaceName(task.place!) !== placeNorm) continue;
      const alertState = nextTaskAlerts[task.id];
      if (
        alertState?.alertedVisitId === visitId ||
        alertState?.snoozedVisitId === visitId
      ) {
        continue;
      }
      nextTaskAlerts[task.id] = {
        ...alertState,
        alertedVisitId: visitId,
      };
      triggeredTaskIds.add(task.id);
      triggeredAlerts.push({ task, place, visitId });
    }
  }

  return {
    nextState: {
      ...state,
      visitStates: nextVisitStates,
      taskAlerts: nextTaskAlerts,
      history: nextHistory.slice(-MAX_LOCATION_HISTORY),
      lastPosition: {
        lat: point.lat,
        lng: point.lng,
        ...(point.accuracyMeters !== undefined
          ? { accuracyMeters: point.accuracyMeters }
          : {}),
        recordedAt: point.recordedAt ?? nowIso,
      },
    },
    triggeredAlerts,
    enteredPlaces,
    exitedPlaces,
  };
}

export function snoozePlaceAlertForVisit(
  state: LocationDataState,
  taskId: string,
  visitId: string,
): LocationDataState {
  const prev = state.taskAlerts[taskId] ?? {};
  return {
    ...state,
    taskAlerts: {
      ...state.taskAlerts,
      [taskId]: {
        ...prev,
        alertedVisitId: visitId,
        snoozedVisitId: visitId,
      },
    },
  };
}

export function clearLocationHistory(
  state: LocationDataState,
): LocationDataState {
  return {
    ...state,
    visitStates: {},
    taskAlerts: {},
    history: [],
    lastPosition: undefined,
  };
}

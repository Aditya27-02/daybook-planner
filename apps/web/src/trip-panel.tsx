import { useEffect, useRef, useState } from "react";
import {
  departureTime,
  departureTown,
  earlyAlarm,
  refreshTrip,
  tripKey,
  tripStart,
  unfinishedPickups,
  type Connection,
  type GeoPoint,
  type PlanResult,
  type SavedTrip,
  type SoundState,
  type Task,
  type TripPoint,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";
import { findConnections, findStation, findStart, transitUrl } from "./outing-client.js";

const TRIPS_KEY = "daybook.trips.v1";
const RING_KEY = "daybook.leave-rings-on-silent.v1";
const DAY = 86_400_000;
const STALE = 10 * 60_000;

export type Trips = Record<string, SavedTrip>;

export function readTrips(): Trips {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TRIPS_KEY) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as Trips) : {};
  } catch {
    return {};
  }
}

export function saveTrips(trips: Trips): void {
  try {
    localStorage.setItem(TRIPS_KEY, JSON.stringify(trips));
  } catch {
    // The trip still works while the app is open.
  }
}

export const leaveRingsOnSilent = () => {
  try {
    return localStorage.getItem(RING_KEY) !== "off";
  } catch {
    return true;
  }
};

const samePoint = (a: TripPoint, b: TripPoint) => Math.abs(a.lat - b.lat) < 0.001 && Math.abs(a.lng - b.lng) < 0.001;

/** One card for each journey in the next two days: which train to take, from
 *  where, and what changed since it was last looked up. */
export function TripPanel({
  tasks,
  planned,
  startFor,
  trips,
  onTrips,
  readPoint,
  onLeaveAt,
  bridge,
  usualWake,
  localZone,
  now,
  ring,
  onRing,
}: {
  tasks: Task[];
  planned: PlanResult;
  /** Where you will be when this trip begins: home, or where you are staying. */
  startFor: (taskId: string, leaveAt: string) => TripPoint | undefined;
  trips: Trips;
  onTrips: (change: (trips: Trips) => Trips) => void;
  readPoint: () => Promise<GeoPoint | null>;
  onLeaveAt: (task: Task, at: string) => Promise<void>;
  bridge?: DaybookNativeBridge;
  usualWake: string;
  localZone: string;
  now: number;
  ring: boolean;
  onRing: (on: boolean) => void;
}) {
  const journeys = tasks.flatMap((task) => {
    const town = task.done || task.recurrence ? null : departureTown(task.title);
    const slot = planned.scheduled.find((entry) => entry.task.id === task.id)?.slot;
    const leaveAt = town ? departureTime(task, slot) : undefined;
    if (!town || !leaveAt) return [];
    const ahead = Date.parse(leaveAt) - now;
    return ahead > -30 * 60_000 && ahead < 2 * DAY ? [{ task, town, leaveAt }] : [];
  });
  return (
    <>
      {journeys.map(({ task, town, leaveAt }) => (
        <TripCard
          key={task.id}
          usual={startFor(task.id, leaveAt)}
          {...{ task, town, leaveAt, readPoint, onLeaveAt, bridge, usualWake, localZone, now, ring, onRing }}
          trip={trips[task.id]}
          onTrip={(change) => onTrips((all) => ({ ...all, [task.id]: change(all[task.id]) }))}
        />
      ))}
    </>
  );
}

function TripCard({
  task,
  town,
  leaveAt,
  usual,
  trip,
  onTrip,
  readPoint,
  onLeaveAt,
  bridge,
  usualWake,
  localZone,
  now,
  ring,
  onRing,
}: {
  task: Task;
  town: string;
  leaveAt: string;
  usual?: TripPoint;
  trip?: SavedTrip;
  onTrip: (change: (trip: SavedTrip | undefined) => SavedTrip) => void;
  readPoint: () => Promise<GeoPoint | null>;
  onLeaveAt: (task: Task, at: string) => Promise<void>;
  bridge?: DaybookNativeBridge;
  usualWake: string;
  localZone: string;
  now: number;
  ring: boolean;
  onRing: (on: boolean) => void;
}) {
  const [start, setStart] = useState("");
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [elsewhere, setElsewhere] = useState("");
  const lookedAt = useRef("");
  const clock = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: localZone });
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: localZone });

  async function look(from: TripPoint, picked = false) {
    setBusy(true);
    setProblem("");
    setElsewhere("");
    try {
      const to = !picked && trip ? trip.to : await findStation(town);
      if (!to) {
        setProblem(`I could not find a station for ${town}.`);
        return;
      }
      const options = await findConnections(from, to, leaveAt, clock);
      const checked = new Date().toISOString();
      onTrip((old) => {
        const fixedFrom = picked || old?.fixedFrom;
        const same = !picked && old?.leaveAt === leaveAt && samePoint(old.from, from);
        return refreshTrip({ ...(same ? old : {}), from, to, leaveAt, ...(fixedFrom ? { fixedFrom } : {}) }, options, checked);
      });
      setChanging(false);
      if (options.length === 0) setProblem(`No connection to ${town} was found after ${clock(leaveAt)}. Google Maps may know more trains and buses.`);
      if (options.length === 0) setElsewhere(transitUrl(from, to));
    } catch {
      setProblem("The timetable did not answer. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  // Look again when the leaving time changes, when the answer is old, and by
  // itself the first time if Home is saved. Never asks for location here.
  const from = tripStart(trip, usual);
  const old = !trip?.checkedAt || now - Date.parse(trip.checkedAt) > STALE;
  const key = `${leaveAt}|${from?.lat},${from?.lng}|${old ? Math.floor(now / STALE) : ""}`;
  useEffect(() => {
    if (!from || lookedAt.current === key) return;
    lookedAt.current = key;
    if (old || trip?.leaveAt !== leaveAt || !samePoint(trip.from, from)) void look(from);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const reachable = (option: Connection) => Date.parse(option.leaveAt) >= Date.parse(leaveAt);
  const chosen = trip?.chosen && reachable(trip.chosen) ? trip.chosen : undefined;
  const others = (trip?.options ?? []).filter(
    (option) => reachable(option) && (!chosen || tripKey(option) !== tripKey(chosen)),
  );
  const early = earlyAlarm(leaveAt, usualWake, now);
  return (
    <section className="weather-hint" aria-label={`Trip to ${town}`}>
      <p>
        <b>Trip to {town}</b> · you leave {day(leaveAt)} at {clock(leaveAt)}
      </p>
      {trip?.notice && <p role="alert">{trip.notice}</p>}
      {chosen && trip && (
        <>
          <p>
            From {trip.from.label}: {chosen.walkMinutes ? `walk ${chosen.walkMinutes} min, then ` : ""}
            {chosen.steps}, arriving {clock(chosen.arriveAt)}.
            {Date.parse(chosen.leaveAt) - Date.parse(leaveAt) >= 5 * 60_000 &&
              ` You could leave as late as ${clock(chosen.leaveAt)}.`}
          </p>
          {chosen.warning && <p role="note">{chosen.warning}</p>}
          <p className="note">
            {chosen.live ? "Live times" : "Timetable only, no live times yet"}
            {trip.checkedAt ? `, checked ${clock(trip.checkedAt)}` : ""}.
            {bridge?.getSoundState && " Your phone checks again an hour and 15 minutes before you leave."}
          </p>
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
      {elsewhere && <a className="map-link" href={elsewhere} target="_blank" rel="noreferrer">Look in Google Maps</a>}
      {(!from || changing) && (
        <form
          className="trip-start"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!start.trim()) return;
            setBusy(true);
            const found = await findStart(start.trim()).catch(() => undefined);
            setBusy(false);
            if (found) await look(found, true);
            else setProblem(found === null ? `I could not find “${start.trim()}”.` : "The timetable did not answer. Try again.");
          }}
        >
          <label>
            Where do you start?
            <input
              value={start}
              onChange={(event) => setStart(event.target.value)}
              placeholder="Station or address"
              autoComplete="off"
            />
          </label>
          <div className="preview-actions">
            <button type="submit" className="primary" disabled={busy || !start.trim()}>
              Find trains
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const at = await readPoint();
                if (at) await look({ label: "where you are", lat: at.lat, lng: at.lng }, true);
                else setProblem("I could not read your location. Type a station instead.");
              }}
            >
              Use my location
            </button>
          </div>
        </form>
      )}
      <div className="preview-actions">
        {chosen && Date.parse(chosen.leaveAt) - Date.parse(leaveAt) >= 5 * 60_000 && (
          <button type="button" disabled={busy} onClick={() => void onLeaveAt(task, chosen.leaveAt)}>
            Leave at {clock(chosen.leaveAt)} instead
          </button>
        )}
        {from && !changing && (
          <>
            <button type="button" disabled={busy} onClick={() => void look(from)}>
              {busy ? "Checking…" : "Check again"}
            </button>
            <button type="button" onClick={() => setChanging(true)}>
              Change start
            </button>
          </>
        )}
        {early && bridge?.openAlarmClock && (
          <button
            type="button"
            onClick={() =>
              void bridge.openAlarmClock!({ hour: early.getHours(), minute: early.getMinutes(), label: task.title })
                .then((r) => !r.opened && setProblem("I could not open your clock app."))
                .catch(() => setProblem("I could not open your clock app."))
            }
          >
            Set a {clock(early.toISOString())} alarm
          </button>
        )}
      </div>
      {others.length > 0 && (
        <details>
          <summary>Later trains</summary>
          {others.map((option) => (
            <p key={tripKey(option)}>
              {option.steps}, arriving {clock(option.arriveAt)}.{" "}
              <button
                type="button"
                onClick={() => onTrip((now) => ({ ...now!, chosen: option, notice: undefined }))}
              >
                Take this one
              </button>
            </p>
          ))}
        </details>
      )}
      {bridge?.getSoundState && (
        <label className="trip-ring">
          <input type="checkbox" checked={ring} onChange={(event) => onRing(event.target.checked)} /> Ring for “leave”
          reminders even when the phone is on silent
        </label>
      )}
    </section>
  );
}

export function useRing(): [boolean, (on: boolean) => void] {
  const [ring, setRing] = useState(leaveRingsOnSilent);
  return [
    ring,
    (on) => {
      setRing(on);
      try {
        localStorage.setItem(RING_KEY, on ? "on" : "off");
      } catch {
        // Applies until the app is closed.
      }
    },
  ];
}

/** Asks once a pickup should be over, instead of leaving it open for ever. */
export function PickupQuestions({
  tasks,
  now,
  onDone,
  onNotYet,
}: {
  tasks: Task[];
  now: number;
  onDone: (task: Task) => Promise<void>;
  onNotYet: (task: Task) => Promise<void>;
}) {
  return (
    <>
      {unfinishedPickups(tasks, now).map((task) => (
        <section key={task.id} className="weather-hint" aria-label="Pickup check">
          <p>
            Did you {task.title[0].toLowerCase()}
            {task.title.slice(1)}
            {task.place ? ` at ${task.place}` : ""}?
          </p>
          <div className="preview-actions">
            <button type="button" className="primary" onClick={() => void onDone(task)}>
              Yes, I have it
            </button>
            <button type="button" onClick={() => void onNotYet(task)}>
              Not yet
            </button>
          </div>
        </section>
      ))}
    </>
  );
}

const WHY: Record<string, string> = {
  silent: "Your phone is on silent",
  vibrate: "Your phone only vibrates",
  volume: "Your notification volume is at zero",
  dnd: "Do Not Disturb is on",
};

/** Says so before a reminder is missed, not after. */
export function SilentWarning({
  bridge,
  nextReminderAt,
  now,
  ring,
}: {
  bridge?: DaybookNativeBridge;
  nextReminderAt?: number;
  now: number;
  ring: boolean;
}) {
  const [sound, setSound] = useState<SoundState | null>(null);
  const due = nextReminderAt !== undefined && nextReminderAt - now < DAY;
  useEffect(() => {
    if (!due || !bridge?.getSoundState) return;
    let live = true;
    const read = () =>
      void bridge
        .getSoundState!()
        .then((next) => live && setSound(next))
        .catch(() => undefined);
    read();
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", read);
    };
  }, [due, bridge, now]);
  if (!due || !sound?.silent || !sound.reason) return null;
  return (
    <p className="weather-hint" role="status">
      {WHY[sound.reason] ?? "Your phone is quiet"}, so reminders will show without a sound.
      {ring && " “Leave” reminders still ring."}
    </p>
  );
}

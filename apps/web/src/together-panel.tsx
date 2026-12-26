import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { googleMapsUrl, OUTING_LABEL, outingWords, type AskAi, type Event, type Haunt, type Outing, type SavedPlace, type StudyPack } from "@daybook/core";
import { findOutings, forgetUsual, learnUsual, readUsual, wrongUsual, type OutingPlace, type UsualPlaces } from "./places-client.js";
import type { PhoneBridge } from "./phone-bridge.js";
import { loadLearnState } from "./storage.js";

const MEMORY = "daybook.together.v1";
type Memory = { not: string[]; words?: { key: string; text: string } };
function readMemory(): Memory {
  try {
    return { not: [], ...(JSON.parse(localStorage.getItem(MEMORY) ?? "{}") as Partial<Memory>) };
  } catch {
    return { not: [] };
  }
}
const dayName = (day: string) => new Date(`${day}T12:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });

export function TogetherCard({ place, events, now, ask, db, onAdd, onMore }: {
  place: OutingPlace;
  events: Event[];
  now: number;
  ask?: AskAi;
  db: IDBDatabase | null;
  onAdd: (idea: Outing) => Promise<void>;
  /** Shown on Today only, where the card is short. */
  onMore?: () => void;
}) {
  const [ideas, setIdeas] = useState<Outing[] | null>(null);
  const [memory, setMemory] = useState(readMemory);
  const [problem, setProblem] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const [saved, setSaved] = useState<StudyPack[]>([]);
  const busy = events.filter((event) => !event.allDay && !added.some((name) => event.title.includes(name))).map((event) => ({ start: Date.parse(event.start), end: Date.parse(event.end) }));
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const hour = Math.floor(now / 3_600_000);
  const day = place.firstDay?.getTime();

  const look = useCallback(async () => {
    setProblem("");
    try {
      const found = await findOutings({ town: place.town, lat: place.lat, lng: place.lng, ...(day ? { firstDay: new Date(day) } : {}) }, { not: memory.not, busy: busyRef.current, now: new Date() });
      setIdeas(found.ideas);
    } catch {
      setProblem(navigator.onLine ? "The free map does not answer right now." : "You are offline.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place.town, place.lat, place.lng, day, memory.not, hour]);
  useEffect(() => void look(), [look]);
  useEffect(() => {
    if (db) void loadLearnState(db).then((state) => setSaved((state.studyPacks ?? []).filter((pack) => pack.kind === "place" && pack.state === "ready"))).catch(() => undefined);
  }, [db]);

  const change = (next: Memory) => {
    localStorage.setItem(MEMORY, JSON.stringify(next));
    setMemory(next);
  };
  const key = ideas?.map((idea) => idea.spot.id + idea.day).join("|") ?? "";
  useEffect(() => {
    if (!ask || !ideas?.length || memory.words?.key === key) return;
    let active = true;
    void outingWords(ask, ideas, place.town).then((text) => {
      if (active && text) change({ ...readMemory(), words: { key, text } });
    }).catch(() => undefined);
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, key]);

  if (onMore && !ideas?.length) return null;
  return (
    <section className="phone-card together" aria-label="Together">
      <Fold small={Boolean(onMore)} title={`Together in ${place.town}`} hint={ideas?.length ? `${Math.min(2, ideas.length)} ${ideas.length > 1 ? "ideas" : "idea"}` : ""}>
      {memory.words?.key === key && <p>{memory.words.text}</p>}
      {problem && (
        <p role="status">
          {problem} <button type="button" onClick={() => void look()}>Try again</button>
        </p>
      )}
      {!ideas && !problem && <p role="status">Looking for ideas…</p>}
      {ideas?.length === 0 && <p>No fitting idea for the next days.</p>}
      <ul className="together-list">
        {(onMore ? ideas?.slice(0, 2) : ideas)?.map((idea) => (
          <li key={idea.spot.id}>
            <b>{idea.spot.name}</b>
            <span>
              {OUTING_LABEL[idea.spot.kind] ?? "Place"} · {dayName(idea.day)}, {idea.part === "daytime" ? "daytime" : "evening"}
            </span>
            <small>
              {idea.reasons.join(", ")}
              {idea.checkHours ? ". Check the opening times first" : ""}
            </small>
            <div className="preview-actions">
              {added.includes(idea.spot.name) ? (
                <span role="status">In your calendar</span>
              ) : (
                <button type="button" aria-label={`Plan ${idea.spot.name}`} onClick={() => void onAdd(idea).then(() => setAdded((old) => [...old, idea.spot.name]))}>Plan it</button>
              )}
              <a className="button-link" aria-label={`${idea.spot.name} in Google Maps`} href={googleMapsUrl(idea.spot)} target="_blank" rel="noopener noreferrer">Maps</a>
              <button type="button" aria-label={`Not ${idea.spot.name}`} onClick={() => change({ ...memory, not: [...memory.not, idea.spot.id].slice(-200) })}>Not for us</button>
            </div>
          </li>
        ))}
      </ul>
      {!onMore && saved.length > 0 && (
        <>
          <h3>Saved from links</h3>
          <ul className="together-list">
            {saved.map((pack) => (
              <li key={pack.id}><b>{pack.title}</b><small>{pack.summary}</small><a href={pack.url} target="_blank" rel="noopener noreferrer">Open</a></li>
            ))}
          </ul>
        </>
      )}
      {onMore ? <button type="button" onClick={onMore}>More ideas</button> : <small className="note">Places: OpenStreetMap contributors. Weather: Open-Meteo.</small>}
      </Fold>
    </section>
  );
}

/** On Today it stays one line until you want it. */
function Fold({ small, title, hint, children }: { small: boolean; title: string; hint: string; children: ReactNode }) {
  if (!small) return <><h2>{title}</h2>{children}</>;
  return (
    <details className="fold">
      <summary>{title}{hint && <span> · {hint}</span>}</summary>
      {children}
    </details>
  );
}

const lastSeen = (ms: number) => new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" });

export function UsualPlacesPanel({ phone, places, payments, onSaveHome, onSave }: {
  phone: PhoneBridge;
  places: SavedPlace[];
  payments: { shop: string; at: number }[];
  onSaveHome: (haunt: Haunt) => Promise<void>;
  onSave: (haunt: Haunt) => Promise<void>;
}) {
  const [usual, setUsual] = useState<UsualPlaces>(readUsual);
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    void phone.readVisits?.({ sinceMs: Date.now(), photoLimit: 0 }).then((visits) => setOn(visits.on)).catch(() => undefined);
  }, [phone]);
  const look = async () => {
    setBusy(true);
    setNote("");
    try {
      const next = await learnUsual(phone, places, payments, 15);
      setUsual(next);
      if (!next.haunts.length) setNote("Nothing learned yet. This fills up over the next days.");
    } catch {
      setNote("Could not look that up. Try again.");
    } finally {
      setBusy(false);
    }
  };
  if (!phone.readVisits) return null;
  const named = usual.haunts.filter((haunt) => haunt.spot);
  const home = usual.haunts.find((haunt) => haunt.home);
  const known = (haunt: Haunt) => places.some((place) => place.id === `map-${haunt.spot?.id}`);
  return (
    <section className="phone-card" aria-label="Your usual places">
      <h2>Your usual places</h2>
      <p>
        Learned from where you stay, where you pay, your camera photos and, if you export it, your Google Maps Timeline. It stays on this phone. To name a shop, only its point is looked up on a free map.
      </p>
      <label className="check-row">
        <input
          type="checkbox"
          checked={on === true}
          disabled={on === null}
          onChange={(event) => void phone.setPlaceLearning?.({ on: event.target.checked }).then((next) => setOn(next.on))}
        />
        Keep learning my places
      </label>
      {home && !places.some((place) => /^home$/i.test(place.name)) && (
        <div className="phone-row">
          <p>You spend most nights at one place. Save it as Home?</p>
          <button type="button" onClick={() => void onSaveHome(home).then(() => setNote("Home is saved."))}>Save as Home</button>
        </div>
      )}
      <ul className="together-list">
        {named.slice(0, 20).map((haunt) => (
          <li key={haunt.key}>
            <b>{haunt.spot!.name}</b>
            <span>{[haunt.spot!.street, haunt.spot!.town].filter(Boolean).join(", ")}</span>
            <small>{haunt.visits === 1 ? "1 day" : `${haunt.visits} days`}, last on {lastSeen(haunt.last)}</small>
            <div className="preview-actions">
              {known(haunt) ? <span>Saved for reminders</span> : <button type="button" aria-label={`Use ${haunt.spot!.name} for reminders`} onClick={() => void onSave(haunt)}>Use for reminders</button>}
              <a className="button-link" href={googleMapsUrl(haunt.spot!)} target="_blank" rel="noopener noreferrer">Maps</a>
              <button type="button" aria-label={`${haunt.spot!.name} is wrong`} onClick={() => setUsual(wrongUsual(haunt))}>Wrong</button>
            </div>
          </li>
        ))}
      </ul>
      {note && <p role="status">{note}</p>}
      <div className="preview-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void look()}>{busy ? "Looking…" : "Look again now"}</button>
        {usual.photosAllowed === false && <button type="button" onClick={() => void phone.requestPhotoPlaces?.()}>Allow photo places</button>}
        <button type="button" onClick={() => void phone.clearVisits?.().then(() => { forgetUsual(); setUsual(readUsual()); setNote("Forgotten."); })}>Forget all places</button>
      </div>
      <details>
        <summary>Add your Google Maps history</summary>
        <p>On the phone: Settings › Location › Location Services › Timeline › Export Timeline data. Save the file in Downloads, then tap “Look again now”. {usual.timeline ? "A Timeline file was found and used." : ""}</p>
      </details>
    </section>
  );
}

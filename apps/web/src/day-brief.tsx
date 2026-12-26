import { useEffect, useState } from "react";
import { briefWords, dayNotes, hoursText, planDay, stepTime, type AskAi, type DayLife, type GeoPoint, type HourWeather } from "@daybook/core";
import { loadWeather } from "./outing-client.js";

const KEY = "daybook.brief.v1";
type Saved = { date: string; facts: string; words: string; at: number };
const SKY = "daybook.brief-weather.v1";

/** One line about the rest of today, or nothing when it is not known. */
export function weatherLine(hours: HourWeather[], now: Date): string | undefined {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 21).getTime();
  const left = hours.filter((hour) => hour.at + 3_600_000 > now.getTime() && hour.at < end);
  if (left.length < 2) return undefined;
  const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const wet = left.filter((hour) => hour.rainChance >= 50 && hour.rainMm >= 0.2);
  const wind = left.some((hour) => hour.gustKmh >= 60) ? ", with strong gusts" : "";
  if (wet.length === 0) return `Weather: dry until the evening${wind}`;
  if (wet.length >= left.length - 1) return `Weather: rain for most of the day${wind}`;
  return `Weather: rain likely around ${clock(wet[0].at)}${wind}`;
}

/** At most one look every two hours. */
export async function briefWeather(at: GeoPoint, now: Date): Promise<string | undefined> {
  try {
    const known = JSON.parse(localStorage.getItem(SKY) ?? "null") as { at: number; hours: HourWeather[] } | null;
    if (known && now.getTime() - known.at < 2 * 3_600_000) return weatherLine(known.hours, now);
    const hours = await loadWeather(at);
    localStorage.setItem(SKY, JSON.stringify({ at: now.getTime(), hours }));
    return weatherLine(hours, now);
  } catch {
    return undefined;
  }
}

function read(): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
  } catch {
    return null;
  }
}

/** "in 1 h 10 min", or nothing when it is far away or already going on. */
export function startsIn(at: number, now: number): string {
  const minutes = Math.ceil((at - now) / 60_000);
  return minutes > 0 && minutes < 12 * 60 ? `in ${hoursText(minutes)}` : "";
}

/** The day in a few true lines; the AI only adds a sentence or two on top. */
export function DayBrief({ life, today, ask, onAsk, onApply }: {
  life: DayLife;
  today: string;
  ask?: AskAi;
  onAsk: () => void;
  onApply: () => void;
}) {
  const [saved, setSaved] = useState(read);
  const steps = planDay(life);
  const notes = dayNotes(life);
  const fixed = steps.filter((step) => step.kind !== "free");
  // Free time shrinks every minute, so only its idea counts as a change.
  const facts = steps.length || notes.length
    ? [...steps.map((step) => (step.kind === "free" ? `Free time before ${stepTime({ ...step, at: step.end, kind: "event" }, new Date(0), life.zone)}: ${step.title}` : `${stepTime(step, new Date(0), life.zone)} ${step.title}`)), ...notes].join("\n")
    : "";
  const stale = saved?.date !== today || saved.facts !== facts;
  useEffect(() => {
    // Written again only for a new day or when the day itself changed, and not in a hurry.
    if (!ask || !facts || !stale || (saved?.date === today && Date.now() - saved.at < 2 * 3_600_000)) return;
    const timer = setTimeout(() => {
      void briefWords(ask, facts.split("\n"), new Date(), life.zone).then((words) => {
        const next = { date: today, facts, words: words ?? "", at: Date.now() };
        localStorage.setItem(KEY, JSON.stringify(next));
        setSaved(next);
      }).catch(() => undefined);
    }, 5000);
    return () => clearTimeout(timer);
  }, [ask, facts, stale, today, life.zone, saved]);
  if (steps.length === 0) return null;
  return (
    <section className="phone-card day-brief day-page" aria-label="Your day">
      <h2>Your day</h2>
      {!stale && saved?.words && <p>{saved.words}</p>}
      <ol className="day-steps">
        {fixed[0] && fixed[0].at > life.now.getTime() && (
          <li className="now-line" aria-hidden="true"><time>{stepTime({ ...fixed[0], at: life.now.getTime() + 1 }, life.now, life.zone)}</time><span>now</span></li>
        )}
        {steps.map((step) => (
          <li key={`${step.kind}${step.title}${step.end}`} className={step.kind === "free" ? "free" : step === fixed[0] ? "next" : ""}>
            <time>{stepTime(step, life.now, life.zone)}</time>
            <span>{step.title.startsWith("Apply: ") ? <button type="button" className="link" onClick={onApply}>{step.title}</button> : step.title}{step === fixed[0] && startsIn(step.at, life.now.getTime()) && <small className="starts-in"> {startsIn(step.at, life.now.getTime())}</small>}</span>
          </li>
        ))}
      </ol>
      {notes.length > 0 && <p className="note">{notes.join(" · ")}</p>}
      {ask && <button type="button" onClick={onAsk}>Ask about my day</button>}
    </section>
  );
}

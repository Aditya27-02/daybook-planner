import { useState } from "react";
import { addToHabit, habitProgress, habitSteps, type Completion, type Habit, type HabitProgress } from "@daybook/core";

const ICONS: [RegExp, string][] = [
  [/walk|step|run|jog|hike|spazier|lauf|schritt/i, "M13 4.5a1.5 1.5 0 1 1 0 .1M12 8l-3.5 3M12 8l1 5 3 3 1 4M13 13l-3 3-2 4M12 8l4 3h2.5"],
  [/water|drink|tea|trink|wasser|tee/i, "M12 3.5c3.5 4.2 5.5 7 5.5 10a5.5 5.5 0 0 1-11 0c0-3 2-5.8 5.5-10zM9.5 14a2.5 2.5 0 0 0 2.5 2.5"],
  [/read|book|learn|study|page|les|lern|buch/i, "M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5zM12 6.5v13"],
  [/sleep|bed|rest|schlaf|bett/i, "M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5z"],
  [/push|squat|sit-?up|gym|workout|train|exercise|stretch|yoga|plank|lieg|kniebeug|übung|sport|dehn/i, "M8.5 12h7M6 7.5v9M8.5 6v12M15.5 6v12M18 7.5v9M3.5 10v4M20.5 10v4"],
  [/pill|medic|vitamin|tablet|medizin/i, "M8 16 16 8M6 18a4.2 4.2 0 0 1 0-6l6-6a4.2 4.2 0 0 1 6 6l-6 6a4.2 4.2 0 0 1-6 0zM9 9l6 6"],
];
const OTHER = "M12 4l2.3 5 5.2.6-3.9 3.6 1.1 5.3L12 15.8l-4.7 2.7 1.1-5.3L4.5 9.6 9.7 9z";
function HabitIcon({ title }: { title: string }) {
  return <svg className="habit-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.find(([words]) => words.test(title))?.[1] ?? OTHER} /></svg>;
}

const SIZE = 300;
const RADIUS = 126;
function arc(from: number, to: number): string {
  const at = (part: number) => {
    const angle = (part - 0.25) * 2 * Math.PI;
    return `${(SIZE / 2 + RADIUS * Math.cos(angle)).toFixed(2)} ${(SIZE / 2 + RADIUS * Math.sin(angle)).toFixed(2)}`;
  };
  const middle = (from + to) / 2;
  return `M${at(from)}A${RADIUS} ${RADIUS} 0 0 1 ${at(middle)}A${RADIUS} ${RADIUS} 0 0 1 ${at(to)}`;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const number = (value: number) => value.toLocaleString("en-GB", { maximumFractionDigits: 2 });

/** All habits as one ring: a piece for each, filled as far as you are. */
export function HabitRings({ habits, now, zone, onChange, onDelete }: {
  habits: Habit[];
  now: Date;
  zone: string;
  onChange: (habit: Habit) => Promise<boolean>;
  onDelete: (habit: Habit) => void;
}) {
  const [chosen, setChosen] = useState("");
  const [before, setBefore] = useState<Habit | null>(null);
  const [busy, setBusy] = useState(false);
  // The first one that is still open, so the main button is always the next step.
  const state = new Map<string, HabitProgress>(habits.map((habit) => [habit.id, habitProgress(habit, now, zone)]));
  const habit = habits.find((one) => one.id === chosen) ?? habits.find((one) => !state.get(one.id)!.done && !state.get(one.id)!.skipped) ?? habits[0];
  const its = state.get(habit.id)!;
  const save = async (next: Habit, old: Habit | null) => {
    setBusy(true);
    setChosen(next.id);
    if (await onChange(next)) setBefore(old);
    setBusy(false);
  };
  const record = (outcome: "complete" | "skip") =>
    save({ ...habit, history: [...habit.history, { at: new Date().toISOString(), outcome, ...(outcome === "complete" && habit.target && habit.target > its.amount ? { amount: Math.round((habit.target - its.amount) * 100) / 100 } : {}) }] }, habit);

  const share = 1 / habits.length;
  const width = habits.length > 6 ? 20 : 30;
  const gap = habits.length === 1 ? 0 : (width + 8) / (2 * Math.PI * RADIUS);
  const count = (outcome: "complete" | "skip") => habit.history.filter((entry) => entry.outcome === outcome).length;
  const span = its.every === "day" ? "today" : its.every === "week" ? "this week" : "this month";
  const unit = habit.unit ? ` ${habit.unit}` : "";
  const tell = (entry: Completion) =>
    `${new Date(entry.at).toLocaleString("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}, ` +
    `${entry.outcome === "complete" ? "done" : entry.outcome === "skip" ? "left out" : "added"}${entry.amount ? ` +${number(entry.amount)}${unit}` : ""}`;
  return (
    <div className="habit-board">
      <div className="habit-top">
        <h2>{its.streak === 0 ? (its.skipped ? "A rest is fine" : "Start your row") : `${its.streak} ${its.every}${its.streak === 1 ? "" : "s"} in a row`}</h2>
        {before && (
          <button type="button" className="quiet" disabled={busy} onClick={() => void save(before, null)}>Undo</button>
        )}
      </div>
      <ol className="habit-week" aria-label={`This week: ${habit.title}`}>
        {its.week.map((day) => (
          <li key={day.date} className={`${day.done ? "done" : day.skipped ? "skipped" : ""}${day.today ? " today" : ""}${day.future ? " future" : ""}`}
            aria-label={`${DAY_NAMES[day.weekday]}: ${day.done ? "done" : day.skipped ? "left out" : day.today ? "open" : day.future ? "to come" : "not done"}`}>
            <span aria-hidden="true">{DAY_NAMES[day.weekday][0]}</span>
          </li>
        ))}
      </ol>
      <div className="habit-ring">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" style={{ strokeWidth: width }}>
          {habits.map((one, index) => {
            const from = index * share + gap / 2;
            // A whole circle would start and end in one point, which draws nothing.
            const way = arc(from, from + Math.min(share - gap, 0.9999));
            const { part } = state.get(one.id)!;
            return (
              <g key={one.id} data-hue={index % 6} className={one.id === habit.id ? "chosen" : ""} onClick={() => setChosen(one.id)}>
                <path className="habit-track" d={way} />
                <path className="habit-fill" d={way} pathLength={1} style={{ strokeDasharray: `${part} 2`, opacity: part > 0 ? 1 : 0 }} />
              </g>
            );
          })}
        </svg>
        <div className="habit-middle" role="status">
          {habit.target ? (
            <><b>{number(its.amount)}</b><strong>of {number(habit.target)}{unit}</strong></>
          ) : (
            <><b>{its.done ? "✓" : its.skipped ? "–" : "·"}</b><strong>{its.done ? "Done" : its.skipped ? "Left out" : "Open"} {span}</strong></>
          )}
          <span>{habit.title}</span>
        </div>
      </div>
      {habits.length > 1 && <div className="habit-tiles" role="group" aria-label="Your habits">
        {habits.map((one, index) => (
          <button key={one.id} type="button" data-hue={index % 6} aria-pressed={one.id === habit.id} onClick={() => setChosen(one.id)}>
            <HabitIcon title={one.title} />
            <span>{one.title}</span>
          </button>
        ))}
      </div>}
      <div className="habit-actions">
        {habit.target && habitSteps(habit.target).map((step) => (
          <button key={step} type="button" disabled={busy} aria-label={`Add ${step}${unit} to ${habit.title}`} onClick={() => void save(addToHabit(habit, step, new Date(), zone), habit)}>+{step}</button>
        ))}
        <button type="button" className="primary" disabled={busy || its.done} onClick={() => void record("complete")}>{its.done ? `Done ${span} ✓` : `Done ${span}`}</button>
      </div>
      <div className="habit-more">
        <button type="button" className="quiet" disabled={busy} onClick={() => void record("skip")}>Skip {span}</button>
        <button type="button" className="delete" disabled={busy} aria-label={`Delete habit ${habit.title}`} onClick={() => { setBefore(null); setChosen(""); onDelete(habit); }}>Delete</button>
      </div>
      <p className="note">
        {its.every === "day" ? "daily" : `${its.every}ly`} · {count("complete")} completed · {count("skip")} skipped
        {habit.history.length > 0 && <><br />Last time: {tell(habit.history.at(-1)!)}</>}
      </p>
      {habit.history.length > 1 && (
        <details>
          <summary>Last times</summary>
          <ol className="habit-times">
            {habit.history.slice(-8).reverse().map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                {tell(entry)}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import {
  findWeatherMoves,
  type GeoPoint,
  type HourWeather,
  type PlanResult,
  type WeatherMove,
} from "@daybook/core";
import { loadWeather } from "./outing-client.js";

/** Shown on Today only when an outdoor task is planned in bad weather. */
export function WeatherHint({
  planned,
  allowed,
  readPoint,
  onMove,
  localZone,
}: {
  planned: PlanResult;
  allowed: boolean;
  readPoint: () => Promise<GeoPoint | null>;
  onMove: (move: WeatherMove) => Promise<void>;
  localZone: string;
}) {
  const [hours, setHours] = useState<HourWeather[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Only when location was already allowed, so this never opens a prompt.
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    void readPoint()
      .then((point) => (point ? loadWeather(point) : []))
      .then((next) => live && setHours(next))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed]);

  const clock = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: localZone });
  const moves = findWeatherMoves(planned.scheduled, hours).filter(
    (move) => !dismissed.includes(move.taskId + move.from),
  );
  if (moves.length === 0) return null;
  return (
    <div className="weather-hint" role="region" aria-label="Weather">
      {moves.map((move) => (
        <div key={move.taskId + move.from}>
          <p>
            Expect {move.reason} at {clock(move.from)}, when “{move.title}” is planned.
            {!move.start && " There is no better time left that day."}
          </p>
          <div className="preview-actions">
            {move.start && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await onMove(move).finally(() => setBusy(false));
                }}
              >
                Move to {clock(move.start)}
              </button>
            )}
            <button type="button" onClick={() => setDismissed([...dismissed, move.taskId + move.from])}>
              Keep it
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

import { useState, type FormEvent } from "react";
import {
  DEFAULT_PLACE_RADIUS_METERS,
  LOCATION_API_LINKS,
  LOCATION_BACKGROUND_RATIONALE,
  LOCATION_FOREGROUND_RATIONALE,
  MAX_PLACE_NAME_LENGTH,
  MAX_PLACE_RADIUS_METERS,
  MIN_PLACE_RADIUS_METERS,
  computeTravelBuffersForTasks,
  formatDistance,
  formatPlaceLabel,
  haversineDistanceMeters,
  isValidCoordinate,
  type GeoPoint,
  type LocationDataState,
  type PlaceAlertTrigger,
  type SavedPlace,
  type Task,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";

export type PlaceArrivalAlertsProps = {
  alerts: PlaceAlertTrigger[];
  onDone: (alert: PlaceAlertTrigger) => void;
  onSnooze: (alert: PlaceAlertTrigger) => void;
};

export function PlaceArrivalAlerts({
  alerts,
  onDone,
  onSnooze,
}: PlaceArrivalAlertsProps) {
  if (alerts.length === 0) return null;
  return (
    <section className="preview" aria-label="Place arrival reminders">
      <div className="section-title">
        At a saved place <span>{alerts.length}</span>
      </div>
      {alerts.map((alert) => (
        <article
          key={`${alert.task.id}-${alert.visitId}`}
          className="place-alert-card"
        >
          <div className="task">
            <b>
              {alert.task.title} — {formatPlaceLabel(alert.place)}
            </b>
            <small>One reminder for this visit.</small>
          </div>
          <div className="task-actions">
            <button
              type="button"
              className="primary"
              onClick={() => onDone(alert)}
            >
              Done
            </button>
            <button type="button" onClick={() => onSnooze(alert)}>
              Snooze until next visit
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}

type PlacesPanelProps = {
  db: IDBDatabase | null;
  locationData: LocationDataState;
  tasks: Task[];
  bridge?: DaybookNativeBridge;
  onSavePlace: (place: SavedPlace) => Promise<void>;
  onDeletePlace: (placeId: string) => Promise<void>;
  onCheckLocation: () => Promise<string>;
  onReadCurrentPoint: () => Promise<GeoPoint | null>;
  onDeleteHistory: () => Promise<void>;
  onRequestAndroidForeground: () => Promise<string>;
  onRequestAndroidBackground: () => Promise<string>;
};

export function PlacesPanel({
  db,
  locationData,
  tasks,
  bridge,
  onSavePlace,
  onDeletePlace,
  onCheckLocation,
  onReadCurrentPoint,
  onDeleteHistory,
  onRequestAndroidForeground,
  onRequestAndroidBackground,
}: PlacesPanelProps) {
  const android = /Android/i.test(navigator.userAgent);
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [latText, setLatText] = useState("");
  const [lngText, setLngText] = useState("");
  const [radiusText, setRadiusText] = useState(
    String(DEFAULT_PLACE_RADIUS_METERS),
  );
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const buffers = computeTravelBuffersForTasks(
    tasks,
    locationData.places,
    locationData.lastPosition,
  );

  async function fillCurrentCoordinates() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const point = await onReadCurrentPoint();
      if (!point) {
        setError(
          "Could not read your current location. Check permission or enter coordinates.",
        );
        return;
      }
      setLatText(String(point.lat));
      setLngText(String(point.lng));
      setStatus("Filled coordinates from your current location.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePlace(event: FormEvent) {
    event.preventDefault();
    if (!db || busy) return;
    const trimmedName = name.trim();
    const trimmedBranch = branch.trim();
    const lat = Number(latText);
    const lng = Number(lngText);
    const radius = Number(radiusText);
    if (!trimmedName || trimmedName.length > MAX_PLACE_NAME_LENGTH) {
      setError("Enter a place name (1–120 characters).");
      return;
    }
    if (trimmedBranch.length > MAX_PLACE_NAME_LENGTH) {
      setError("Keep the branch name to 120 characters or fewer.");
      return;
    }
    if (!isValidCoordinate(lat, lng)) {
      setError("Enter valid latitude (-90 to 90) and longitude (-180 to 180).");
      return;
    }
    if (
      !Number.isFinite(radius) ||
      radius < MIN_PLACE_RADIUS_METERS ||
      radius > MAX_PLACE_RADIUS_METERS
    ) {
      setError(
        `Radius must be between ${MIN_PLACE_RADIUS_METERS} and ${MAX_PLACE_RADIUS_METERS} meters.`,
      );
      return;
    }
    const place: SavedPlace = {
      id: crypto.randomUUID(),
      name: trimmedName,
      ...(trimmedBranch ? { branch: trimmedBranch } : {}),
      lat,
      lng,
      radiusMeters: Math.round(radius),
      createdAt: new Date().toISOString(),
    };
    setBusy(true);
    setError("");
    try {
      await onSavePlace(place);
      setName("");
      setBranch("");
      setLatText("");
      setLngText("");
      setRadiusText(String(DEFAULT_PLACE_RADIUS_METERS));
      setStatus(`Saved place “${formatPlaceLabel(place)}”.`);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save place.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckNow() {
    if (!db || busy) return;
    setBusy(true);
    setError("");
    try {
      const msg = await onCheckLocation();
      setStatus(msg);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not check your location.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteHistory() {
    if (!db || busy) return;
    setBusy(true);
    setError("");
    try {
      await onDeleteHistory();
      setStatus("Location history deleted from this device.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not delete location history.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleForeground() {
    if (!bridge || busy) return;
    setBusy(true);
    setError("");
    try {
      setStatus(await onRequestAndroidForeground());
    } catch {
      setError("Could not request foreground location permission.");
    } finally {
      setBusy(false);
    }
  }

  async function handleBackground() {
    if (!bridge || busy) return;
    setBusy(true);
    setError("");
    try {
      setStatus(await onRequestAndroidBackground());
    } catch {
      setError("Could not request background location permission.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Places and location">
      <h2>Places &amp; location</h2>
      <p className="note">{LOCATION_FOREGROUND_RATIONALE}</p>
      {!android ? (
        <p className="note">
          iPhone web apps read location only while Daybook is open. There is no
          background geofencing on iPhone.
        </p>
      ) : (
        <p className="note">
          Android location permission: <strong>{locationData.permission}</strong>
          {" · "}Background geofences:{" "}
          <strong>{locationData.backgroundPermission}</strong>.{" "}
          {LOCATION_BACKGROUND_RATIONALE}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}

      <div className="preview-actions">
        <button
          type="button"
          className="primary"
          disabled={!db || busy}
          onClick={handleCheckNow}
        >
          Check location now
        </button>
        {bridge && (
          <button type="button" disabled={!db || busy} onClick={handleForeground}>
            Allow foreground location
          </button>
        )}
        {bridge && locationData.permission === "granted" && (
          <button type="button" disabled={!db || busy} onClick={handleBackground}>
            Allow background geofences
          </button>
        )}
      </div>

      <form className="preview" onSubmit={handleSavePlace} noValidate>
        <h3>Save a place or branch</h3>
        <label>
          Place name
          <input
            aria-label="Place name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Aldi"
          />
        </label>
        <label>
          Branch label (optional)
          <input
            aria-label="Branch label"
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
            placeholder="e.g. High Street"
          />
        </label>
        <label>
          Latitude
          <input
            aria-label="Place latitude"
            type="number"
            step="any"
            value={latText}
            onChange={(event) => setLatText(event.target.value)}
            placeholder="52.5200"
          />
        </label>
        <label>
          Longitude
          <input
            aria-label="Place longitude"
            type="number"
            step="any"
            value={lngText}
            onChange={(event) => setLngText(event.target.value)}
            placeholder="13.4050"
          />
        </label>
        <label>
          Arrival radius (meters)
          <input
            aria-label="Place radius meters"
            type="number"
            min={MIN_PLACE_RADIUS_METERS}
            max={MAX_PLACE_RADIUS_METERS}
            value={radiusText}
            onChange={(event) => setRadiusText(event.target.value)}
          />
        </label>
        <div className="preview-actions">
          <button
            type="button"
            disabled={busy}
            onClick={fillCurrentCoordinates}
          >
            Use current location
          </button>
          <button type="submit" className="primary" disabled={!db || busy}>
            Save place
          </button>
        </div>
      </form>

      <div className="section-title">
        Saved places <span>{locationData.places.length}</span>
      </div>
      {locationData.places.length === 0 ? (
        <p className="note">
          No places saved yet. Add a place above or say “remind me to buy eggs
          next time I am at Aldi” in Chat.
        </p>
      ) : (
        <ul>
          {locationData.places.map((place) => {
            const visit = locationData.visitStates[place.id];
            const dist = locationData.lastPosition
              ? formatDistance(
                  haversineDistanceMeters(locationData.lastPosition, place),
                )
              : "Distance unknown";
            return (
              <li key={place.id}>
                <strong>{formatPlaceLabel(place)}</strong> · {place.radiusMeters}
                m radius · {dist} · {visit?.inside ? "Here now" : "Away"}{" "}
                <button
                  type="button"
                  aria-label={`Delete place ${formatPlaceLabel(place)}`}
                  disabled={!db || busy}
                  onClick={async () => {
                    setBusy(true);
                    setError("");
                    try {
                      await onDeletePlace(place.id);
                      setStatus(`Removed “${formatPlaceLabel(place)}”.`);
                    } catch (reason) {
                      setError(
                        reason instanceof Error
                          ? reason.message
                          : "Could not remove place.",
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Delete
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {buffers.length > 0 && (
        <div className="preview" aria-label="Travel buffers">
          <div className="section-title">
            Straight-line travel buffers <span>{buffers.length}</span>
          </div>
          <ul>
            {buffers.map((entry) => (
              <li key={entry.taskId}>
                {entry.fromLabel} → {entry.placeName}:{" "}
                {formatDistance(entry.distanceMeters)} · about{" "}
                {entry.bufferMinutes} min buffer
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="section-title">
        Location history <span>{locationData.history.length}</span>
      </div>
      {locationData.history.length === 0 ? (
        <p className="note">No location history recorded.</p>
      ) : (
        <ul>
          {locationData.history
            .slice(-10)
            .reverse()
            .map((item) => (
              <li key={item.id}>
                {item.event === "enter"
                  ? `Arrived at ${item.placeName ?? "place"}${item.branch ? ` (${item.branch})` : ""}`
                  : item.event === "exit"
                    ? `Left ${item.placeName ?? "place"}${item.branch ? ` (${item.branch})` : ""}`
                    : "Checked location"}{" "}
                · {new Date(item.at).toLocaleString()}
              </li>
            ))}
        </ul>
      )}
      <button
        type="button"
        disabled={!db || busy || (locationData.history.length === 0 && !locationData.lastPosition)}
        onClick={handleDeleteHistory}
      >
        Delete location history
      </button>

      <p className="note">
        Official Android docs:{" "}
        <a href={LOCATION_API_LINKS.geofencing}>Geofencing</a> ·{" "}
        <a href={LOCATION_API_LINKS.backgroundLocation}>Background location</a>
      </p>
    </section>
  );
}

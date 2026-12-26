import { useEffect, useState, type CSSProperties } from "react";
import {
  ANDROID_API_LINKS,
  WATCH_PERMISSIONS_RATIONALE,
  computeWatchEnergyHint,
  emptyWatchHealthSnapshot,
  formatDataAge,
  sendsTooLittle,
  sleepText,
  sleepToday,
  stepsBefore,
  walkingText,
  whyMissing,
  mergeWatchHealthSnapshots,
  parseClockDurationMinutes,
  stepsText,
  stepsToday,
  type PhoneNight,
  type PhoneSteps,
  type WatchHealthSnapshot,
} from "@daybook/core";
import {
  getDaybookNativeBridge,
  safeReadWatchHealth,
  type KeystoreStatus,
  type NativeLlmStatus,
} from "./android-bridge.js";
import { phoneMaker } from "./phone-maker.js";
import type { DaybookSettings } from "./storage.js";

function formatMetric(
  metric: { value: number | null; recordedAt: string | null } | undefined,
  unit: string,
  nowMs: number,
): string {
  if (!metric || metric.value === null) {
    return "Unknown (no reading yet)";
  }
  const age = formatDataAge(metric.recordedAt, nowMs);
  return `${Math.round(metric.value)} ${unit} · ${age.label}`;
}

/** Steps start again every day, so an older number is not shown at all. */
export type StepsCard = {
  phoneSteps: PhoneSteps | null;
  /** When the phone was put down at night, for days the watch sends no sleep. */
  nights?: PhoneNight[];
  zone: string;
  onCount?: () => Promise<string>;
};

/** "Never read" and "nothing for today" are different things. */
function stepsLabel(watch: WatchHealthSnapshot["steps"] | undefined, card: StepsCard, nowMs: number): string {
  const today = stepsToday(watch, card.phoneSteps, nowMs);
  if (!today && watch?.value == null && card.phoneSteps?.state !== "on") return "Unknown (no reading yet)";
  return stepsText(today, card.zone);
}

/** One reading: the figure big, the rest small. A missing one takes a quiet line. */
function Reading({ name, text, why }: { name: string; text: string; why?: string | null }) {
  const [, about, figure, comma, rest] = /^(about )?([\d.,]*\d(?: (?:h(?: \d+ min)?|min|bpm|km|m))?)([,\s]*)(.*)$/s.exec(text) ?? [];
  return (
    <li className={figure ? "tile" : "missing"}>
      <b>{name}<span className="colon">:</span></b>{" "}
      {figure ? <><strong>{about && <em>{about}</em>}{figure}</strong><span className="sr-only">{comma}</span><span>{rest}</span></> : text}{" "}
      {why && <small>{why}</small>}
    </li>
  );
}

/** Everything known about today, and for what is missing the reason. */
function BodyRows({ health, card, nowMs }: { health: WatchHealthSnapshot | undefined; card: StepsCard; nowMs: number }) {
  const sleep = sleepToday(health?.sleep, card.nights ?? [], nowMs, card.zone);
  const walking = walkingText(card.phoneSteps, nowMs, card.zone);
  const steps = stepsToday(health?.steps, card.phoneSteps, nowMs);
  const measured = (metric: WatchHealthSnapshot["steps"] | undefined) =>
    metric?.value != null && nowMs - Date.parse(metric.recordedAt ?? "") < 24 * 3_600_000;
  const heart = measured(health?.heartRateBpm);
  const exercise = measured(health?.exerciseMinutes);
  const before = stepsBefore(card.phoneSteps, nowMs, card.zone);
  return (
    <>
      <ul className="body-tiles">
        <Reading name="Steps" text={stepsLabel(health?.steps, card, nowMs)} why={steps ? null : whyMissing("steps", health)} />
        {walking && <Reading name="Walking" text={walking} />}
        <Reading name="Sleep" text={sleep ? sleepText(sleep, card.zone) : "Unknown (no record for last night)"} why={sleep ? null : whyMissing("sleep", health)} />
        <Reading name="Heart rate" text={heart ? formatMetric(health?.heartRateBpm, "bpm", nowMs) : "Unknown (no reading today)"} why={heart ? null : whyMissing("heartRate", health)} />
        <Reading name="Exercise" text={exercise ? formatMetric(health?.exerciseMinutes, "min", nowMs) : "Unknown (no reading today)"} why={exercise ? null : whyMissing("exercise", health)} />
      </ul>
      {before.length > 0 && (
        <details>
          <summary>Steps on the days before</summary>
          <ul className="step-bars">{before.map(({ day, steps: count }) => (
            <li key={day} style={{ "--part": count / Math.max(...before.map((one) => one.steps)) } as CSSProperties}><span>{day}: </span><b>{count.toLocaleString("en-GB")}</b></li>
          ))}</ul>
        </details>
      )}
    </>
  );
}

/** Offered while the phone could count but was never asked to. */
function CountSteps({ card }: { card: StepsCard }) {
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  if (card.phoneSteps?.state !== "off" || !card.onCount) return null;
  return (
    <>
      <p className="note">
        No steps from the watch today? This phone can count them itself. The numbers stay on this phone.
      </p>
      <div className="preview-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void card.onCount!()
              .then(setSaid)
              .finally(() => setBusy(false));
          }}
        >
          Count steps with this phone
        </button>
      </div>
      {said && <p role="alert">{said}</p>}
    </>
  );
}

export function WatchTodaySummary({
  settings,
  nowMs,
  steps,
  onWhy,
}: {
  settings: DaybookSettings;
  nowMs: number;
  steps: StepsCard;
  onWhy?: () => void;
}) {
  const health = settings.watchHealth;
  const today = stepsToday(health?.steps, steps.phoneSteps, nowMs);
  if (!health) {
    return today || steps.phoneSteps?.state === "off" || sleepToday(null, steps.nights ?? [], nowMs, steps.zone) ? (
      <aside className="body-card" aria-label="Steps today">
        <div className="section-title">Your body today</div>
        <BodyRows health={undefined} card={steps} nowMs={nowMs} />
        <CountSteps card={steps} />
      </aside>
    ) : null;
  }
  const usualSleepMinutes = parseClockDurationMinutes(
    settings.usualBed,
    settings.usualWake,
  );
  const hint = computeWatchEnergyHint({
    health,
    usualSleepMinutes,
    nowMs,
  });
  return (
    <aside className="body-card" aria-label="Watch summary">
      <div className="section-title">
        Your body today {hint.energyLevel !== "unknown" && <span>energy: {hint.energyLevel}</span>}
      </div>
      <BodyRows health={health} card={steps} nowMs={nowMs} />
      {hint.energyLevel !== "unknown" && <p className="note" role="status">{hint.reason}</p>}
      {sendsTooLittle(health) && onWhy && (
        <button type="button" onClick={onWhy}>Get more from my watch</button>
      )}
      {!today && <CountSteps card={steps} />}
    </aside>
  );
}

type WatchPanelProps = {
  db: IDBDatabase | null;
  settings: DaybookSettings;
  nowMs: number;
  steps: StepsCard;
  onApplyWatchHealth: (next: WatchHealthSnapshot) => Promise<string>;
  onOpen?: (which: "samsungHealth" | "healthConnect") => void;
};

export function WatchPanel({
  db,
  settings,
  nowMs,
  steps,
  onApplyWatchHealth,
  onOpen,
}: WatchPanelProps) {
  const android = /Android/i.test(navigator.userAgent);
  const bridge = getDaybookNativeBridge(navigator.userAgent, window);
  const [availability, setAvailability] = useState<string>(
    bridge ? "checking" : "none",
  );
  const [exactAlarm, setExactAlarm] = useState<boolean | null>(null);
  const [keystore, setKeystore] = useState<KeystoreStatus | null>(null);
  const [llmStatus, setLlmStatus] = useState<NativeLlmStatus | null>(null);
  const [showRationale, setShowRationale] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void (async () => {
      try {
        const avail = await bridge.checkHealthConnectAvailability();
        if (!active) return;
        setAvailability(avail.status);
      } catch {
        if (active) setAvailability("unavailable");
      }
      if (typeof bridge.checkExactAlarmPermission === "function") {
        try {
          const alarm = await bridge.checkExactAlarmPermission();
          if (active) setExactAlarm(alarm.canScheduleExact);
        } catch {
          if (active) setExactAlarm(null);
        }
      }
      if (typeof bridge.getKeystoreStatus === "function") {
        try {
          const ks = await bridge.getKeystoreStatus();
          if (active) setKeystore(ks);
        } catch {
          if (active) setKeystore(null);
        }
      }
      if (typeof bridge.getLlmStatus === "function") {
        try {
          const llm = await bridge.getLlmStatus();
          if (active) setLlmStatus(llm);
        } catch {
          if (active) setLlmStatus(null);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [bridge]);

  const health = settings.watchHealth;
  const samsung = phoneMaker() === "samsung";
  const silent = (samsung && health?.samsungSends === false) || sendsTooLittle(health);
  const usualSleepMinutes = parseClockDurationMinutes(
    settings.usualBed,
    settings.usualWake,
  );
  const hint = computeWatchEnergyHint({
    health,
    usualSleepMinutes,
    nowMs,
  });

  async function refreshWatch() {
    if (!bridge || !db || busy) return;
    setBusy(true);
    setError("");
    try {
      const perms = await bridge.getHealthPermissions();
      if (perms.permission === "denied" || perms.permission === "unavailable") {
        const merged = mergeWatchHealthSnapshots(health, {
          ...emptyWatchHealthSnapshot(perms.permission),
          lastSyncAt: new Date(nowMs).toISOString(),
        });
        const note = await onApplyWatchHealth(merged);
        setStatus(
          perms.permission === "denied"
            ? "Health Connect access is denied or was revoked. " +
                "Planning continues with manual check-ins."
            : "Health Connect is unavailable on this device.",
        );
        if (note) setStatus((prev) => `${prev} ${note}`);
        return;
      }
      const incoming = await safeReadWatchHealth(bridge, {
        changesTokens: health?.lastChangesTokens,
      });
      const merged = mergeWatchHealthSnapshots(health, incoming);
      const note = await onApplyWatchHealth(merged);
      setStatus(
        note || "Watch readings refreshed from Health Connect.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not read Health Connect data.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function requestAccess() {
    if (!bridge || !db || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await bridge.requestHealthPermissions();
      setShowRationale(false);
      if (result.permission === "denied") {
        const deniedSnapshot = mergeWatchHealthSnapshots(health, {
          ...emptyWatchHealthSnapshot("denied"),
          lastSyncAt: new Date(nowMs).toISOString(),
        });
        await onApplyWatchHealth(deniedSnapshot);
        setStatus(
          "Health Connect permission was denied. You can still use the " +
            "morning sleep check-in or grant access later.",
        );
        return;
      }
      const incoming = await safeReadWatchHealth(bridge, {
        changesTokens: health?.lastChangesTokens,
      });
      const merged = mergeWatchHealthSnapshots(health, {
        ...incoming,
        permission: result.permission,
      });
      const note = await onApplyWatchHealth(merged);
      setStatus(
        note ||
          (result.permission === "partial"
            ? "Partial Health Connect access granted. Missing types stay unknown."
            : "Health Connect connected. Watch readings synced locally."),
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not request Health Connect permissions.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function openAlarms() {
    if (!bridge || typeof bridge.openExactAlarmSettings !== "function") return;
    try {
      await bridge.openExactAlarmSettings();
      const updated = await bridge.checkExactAlarmPermission();
      setExactAlarm(updated.canScheduleExact);
      setStatus(
        updated.canScheduleExact
          ? "Exact alarms enabled for Daybook reminders."
          : "Exact alarms remain off; inexact fallback stays active.",
      );
    } catch {
      setError("Could not open Android exact alarm settings.");
    }
  }

  return (
    <section aria-label="Watch and Android">
      <h2>Watch &amp; Android (Health Connect)</h2>
      {!android && (
        <p className="note">
          Your watch pairs only with your Android phone. On
          iPhone, watch readings appear here read-only after encrypted sync,
          with their age shown. Missing data is always unknown, never zero.
        </p>
      )}
      {android && !bridge && (
        <p className="note">
          Watch health, reliable reminders, secure keys, and optional on-device
          AI run inside the Daybook Android app.
        </p>
      )}
      <p className="note">
        Status:{" "}
        <strong>{health?.permission ?? "unknown"}</strong>
        {bridge ? ` · Health Connect: ${availability}` : ""}
        {health?.lastSyncAt
          ? ` · Last read ${formatDataAge(health.lastSyncAt, nowMs).label}`
          : " · Last read: Unknown (no reading yet)"}
      </p>
      <BodyRows health={health} card={steps} nowMs={nowMs} />
      <CountSteps card={steps} />
      <p className="note">{hint.reason}</p>
      {health?.error && <p role="alert" className="error">{health.error}</p>}
      {bridge && health?.permission === "granted" && silent && (
        samsung ? <div className="preview" role="group" aria-label="Samsung Health sends nothing">
          <h3>{health.samsungSends === false ? "Samsung Health is not sharing yet" : "Samsung Health shares only a part"}</h3>
          <p>
            {health.samsungSends === false
              ? "Daybook is allowed to read, but Samsung Health has put nothing into Health Connect in the last 30 days. Your watch data stays inside Samsung Health until this is on:"
              : "Some readings above never arrived in the last 30 days. To share them too:"}
          </p>
          <ol>
            <li>Open Samsung Health, then the three dots or your profile, then Settings.</li>
            <li>Tap Health Connect and switch everything on. If it is on already, switch it off and on again.</li>
            <li>Open Health Connect with the button below, tap App permissions, then Samsung Health, then Allow all.</li>
            <li>Go back to the first page of Samsung Health and pull down to sync your watch.</li>
            <li>Come back here and tap “Refresh watch data”.</li>
          </ol>
          <div className="preview-actions">
            {onOpen && <button type="button" onClick={() => onOpen("samsungHealth")}>Open Samsung Health</button>}
            {onOpen && <button type="button" onClick={() => onOpen("healthConnect")}>Open Health Connect</button>}
          </div>
          <p className="note">Until then, tell the chat: “slept 23:30 to 7:10”.</p>
        </div> : <div className="preview" role="group" aria-label="Your watch app sends too little">
          <h3>Your watch app is not sharing everything</h3>
          <ol>
            <li>Open the app of your watch or band, for example Google Fit, Fitbit, Zepp or Mi Fitness.</li>
            <li>In its settings, look for “Health Connect” and switch everything on. Not every app offers this.</li>
            <li>Open Health Connect with the button below, tap App permissions, then that app, then Allow all.</li>
            <li>Come back here and tap “Refresh watch data”.</li>
          </ol>
          {onOpen && <div className="preview-actions"><button type="button" onClick={() => onOpen("healthConnect")}>Open Health Connect</button></div>}
          <p className="note">Without a watch, this phone can still count steps and see when you put it down at night.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}
      {bridge && (
        <>
          <div className="preview-actions">
            <button
              type="button"
              className="primary"
              disabled={!db || busy}
              onClick={() => setShowRationale(true)}
            >
              Connect Health Connect
            </button>
            <button
              type="button"
              disabled={!db || busy}
              onClick={refreshWatch}
            >
              Refresh watch data
            </button>
          </div>
          {showRationale && (
            <div className="preview" role="region" aria-label="Permission rationale">
              <p>{WATCH_PERMISSIONS_RATIONALE}</p>
              <div className="preview-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!db || busy}
                  onClick={requestAccess}
                >
                  Allow Health Connect
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setShowRationale(false)}
                >
                  Not now
                </button>
              </div>
            </div>
          )}
          <div className="preview">
            <p className="note">
              Exact alarms:{" "}
              {exactAlarm === null
                ? "Unknown"
                : exactAlarm
                  ? "Allowed (precise reminder times)"
                  : "Denied — inexact fallback active so reminders still arrive"}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={openAlarms}
            >
              Open alarm settings
            </button>
            <p className="note">
              Secure storage:{" "}
              {keystore
                ? keystore.ready
                  ? `Ready (backup excluded: ${keystore.backupExcluded ? "yes" : "no"})`
                  : "Not ready"
                : "Unavailable"}
            </p>
            <p className="note">
              On-device AI:{" "}
              {llmStatus
                ? llmStatus.modelInstalled
                  ? `Installed (${llmStatus.modelName ?? "local model"}${llmStatus.modelSizeMb ? `, ${llmStatus.modelSizeMb} MB` : ""}, ${llmStatus.backend})`
                  : "Not downloaded (built-in rules active)."
                : "Built-in rules active."}
            </p>
          </div>
        </>
      )}
      <p className="note">
        Official Android docs:{" "}
        <a href={ANDROID_API_LINKS.healthConnectRead}>Health Connect</a> ·{" "}
        <a href={ANDROID_API_LINKS.scheduleAlarms}>Exact alarms</a> ·{" "}
        <a href={ANDROID_API_LINKS.keystore}>Secure storage</a>
      </p>
    </section>
  );
}

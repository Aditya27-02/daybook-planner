import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  MAX_DIGEST_ITEMS,
  MAX_LEARN_TOPICS,
  REVIEWED_LEARN_SOURCES,
  emptyLearnState,
  extractJobSkillGaps,
  isSafeHttpUrl,
  makeLearningTask,
  normalizeTopicKey,
  rankLearnCandidates,
  recordLearnFeedback,
  resetLearnFeedback,
  sanitizeFeedTopicQuery,
  summarizeLearnItem,
  type AskAi,
  type DigestItem,
  type Job,
  type LearnFeedbackAction,
  type LearnFeedItem,
  type LearnSourceId,
  type LearnState,
  type LearnSummarizer,
  type Task,
} from "@daybook/core";
import { fetchWeeklyDigest } from "./learn-client.js";
import { changeLearnState } from "./study-client.js";
import { StudyPanel } from "./study-panel.js";
import {
  loadJobs,
  loadLearnState,
  saveTasks,
} from "./storage.js";

type Props = {
  db: IDBDatabase | null;
  tasks: Task[];
  onTasks: (next: Task[]) => void;
  summarizer?: LearnSummarizer;
  ask?: AskAi;
  nowMs?: number;
};

function formatShortDate(iso?: string): string {
  if (!iso) return "Date unknown";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "Date unknown";
  return date.toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

const DAY_MS = 86_400_000;

/** Says plainly how old an item is, so new and old are easy to tell apart. */
export function ageLabel(
  iso: string | undefined,
  nowMs: number,
): { badge: "New" | "Older" | "Date unknown"; text: string } {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) {
    return { badge: "Date unknown", text: "Publication date unknown" };
  }
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.max(0, Math.round((midnight(nowMs) - midnight(at)) / DAY_MS));
  let age = `${Math.floor(days / 365)} years ago`;
  if (days === 0) age = "today";
  else if (days === 1) age = "yesterday";
  else if (days < 60) age = `${days} days ago`;
  else if (days < 730) age = `${Math.round(days / 30)} months ago`;
  return {
    badge: days <= 30 ? "New" : "Older",
    text: `Published ${age} (${formatShortDate(iso)})`,
  };
}

function AgeBadge({ iso }: { iso?: string }) {
  const { badge } = ageLabel(iso, Date.now());
  return (
    <span className={`learn-badge${badge === "New" ? " learn-new" : ""}`}>
      {badge}
    </span>
  );
}

function kindLabel(kind: DigestItem["kind"]): string {
  if (kind === "paper") return "Paper";
  if (kind === "course") return "Course";
  return "Tutorial";
}

function costLabel(cost: DigestItem["cost"]): string {
  if (cost === "free") return "Free";
  if (cost === "paid") return "Paid";
  return "Cost unknown";
}

export function LearnScreen({
  db,
  tasks,
  onTasks,
  summarizer,
  ask,
  nowMs,
}: Props) {
  const [state, setState] = useState<LearnState>(emptyLearnState);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [topicInput, setTopicInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [offlineBanner, setOfflineBanner] = useState(false);
  const cachedCandidatesRef = useRef<LearnFeedItem[]>([]);
  const activeDbRef = useRef<IDBDatabase | null>(db);
  const taskListRef = useRef(tasks);
  taskListRef.current = tasks;

  useEffect(() => {
    activeDbRef.current = db;
    if (!db) {
      setLoaded(false);
      return;
    }
    let active = true;
    Promise.all([loadLearnState(db), loadJobs(db)])
      .then(([savedState, savedJobs]) => {
        if (!active) return;
        setState(savedState);
        setJobs(savedJobs);
        setLoaded(true);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not load your Learn feed.",
        );
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [db]);

  const suggestedGaps = useMemo(() => extractJobSkillGaps(jobs), [jobs]);
  const chosenTopicKeys = useMemo(
    () => new Set(state.topics.map(normalizeTopicKey)),
    [state.topics],
  );
  const newSuggestedGaps = useMemo(
    () =>
      suggestedGaps.filter(
        (gap) => !chosenTopicKeys.has(normalizeTopicKey(gap.topic)),
      ),
    [suggestedGaps, chosenTopicKeys],
  );

  async function persistState(next: LearnState): Promise<boolean> {
    const targetDb = activeDbRef.current;
    if (!targetDb) {
      setError("Local storage is still opening. Try again in a moment.");
      return false;
    }
    try {
      // Study material is changed elsewhere, also while this screen is open.
      setState(await changeLearnState(targetDb, (saved) => ({ ...next, studyPacks: saved.studyPacks })));
      return true;
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not save Learn preferences.",
      );
      return false;
    }
  }

  async function addTopicRaw(raw: string) {
    const cleaned = sanitizeFeedTopicQuery(raw);
    if (!cleaned) {
      setError("Enter a topic keyword (letters and numbers only).");
      return;
    }
    if (state.topics.length >= MAX_LEARN_TOPICS) {
      setError(`You can track up to ${MAX_LEARN_TOPICS} topics.`);
      return;
    }
    const key = normalizeTopicKey(cleaned);
    if (state.topics.some((t) => normalizeTopicKey(t) === key)) {
      setTopicInput("");
      setMessage(`“${cleaned}” is already in your topics.`);
      return;
    }
    setBusy(true);
    setError("");
    const next: LearnState = {
      ...state,
      topics: [...state.topics, cleaned],
    };
    const ok = await persistState(next);
    if (ok) {
      setTopicInput("");
      setMessage(`Added topic “${cleaned}”.`);
    }
    setBusy(false);
  }

  async function handleAddTopic(event: FormEvent) {
    event.preventDefault();
    await addTopicRaw(topicInput);
  }

  async function removeTopic(topic: string) {
    const key = normalizeTopicKey(topic);
    setBusy(true);
    setError("");
    const next: LearnState = {
      ...state,
      topics: state.topics.filter((t) => normalizeTopicKey(t) !== key),
    };
    const ok = await persistState(next);
    if (ok) setMessage(`Removed topic “${topic}”.`);
    setBusy(false);
  }

  async function toggleSource(sourceId: LearnSourceId) {
    const exists = state.enabledSources.includes(sourceId);
    const enabledSources = exists
      ? state.enabledSources.filter((id) => id !== sourceId)
      : [...state.enabledSources, sourceId];
    setBusy(true);
    setError("");
    await persistState({ ...state, enabledSources });
    setBusy(false);
  }

  /** The list is there at once; the phone AI then rewrites one summary after another. */
  async function writeSummaries(items: DigestItem[]) {
    const targetDb = activeDbRef.current;
    if (!summarizer || !targetDb) return;
    for (const item of items) {
      // One line is its own best summary.
      if (item.abstract.length < 200) continue;
      const made = await summarizeLearnItem(item, summarizer);
      if (made.summaryKind !== "ai" || activeDbRef.current !== targetDb) continue;
      const put = (list: DigestItem[]) => list.map((old) => (old.id === item.id ? { ...old, ...made } : old));
      const change = (old: LearnState): LearnState => ({
        ...old,
        savedItems: put(old.savedItems),
        ...(old.lastDigest ? { lastDigest: { ...old.lastDigest, items: put(old.lastDigest.items) } } : {}),
      });
      await changeLearnState(targetDb, change).then(() => setState(change)).catch(() => undefined);
    }
  }

  // An old list renews itself when you open this screen.
  const renewed = useRef(false);
  useEffect(() => {
    if (!loaded || renewed.current || !state.lastFetchedAt || !navigator.onLine) return;
    if ((nowMs ?? Date.now()) - Date.parse(state.lastFetchedAt) < DAY_MS || state.enabledSources.length === 0) return;
    renewed.current = true;
    void handleRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, state.lastFetchedAt]);

  async function handleRefresh() {
    if (!db || !loaded) return;
    if (state.enabledSources.length === 0) {
      setError("Enable at least one source before refreshing.");
      return;
    }
    setBusy(true);
    setError("");
    const currentNow = nowMs ?? Date.now();
    try {
      const result = await fetchWeeklyDigest({
        state,
        suggestedGaps,
        nowMs: currentNow,
      });
      if (result.candidates.length > 0) {
        cachedCandidatesRef.current = result.candidates;
      }
      setOfflineBanner(result.usedOfflineFallback);
      const next: LearnState = {
        ...state,
        lastDigest: result.digest,
        lastFetchedAt: result.usedOfflineFallback
          ? state.lastFetchedAt
          : result.digest.generatedAt,
        sourceLastRequestAt: result.sourceLastRequestAt,
      };
      const ok = await persistState(next);
      if (ok) {
        setMessage(result.message);
        if (!result.usedOfflineFallback) void writeSummaries(result.digest.items);
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not refresh the weekly digest.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleFeedback(
    item: DigestItem,
    action: LearnFeedbackAction,
  ) {
    if (!db || !loaded) return;
    setBusy(true);
    setError("");
    const currentNow = nowMs ?? Date.now();
    const updatedBase = recordLearnFeedback(
      state,
      item,
      action,
      new Date(currentNow).toISOString(),
    );
    let nextDigest = updatedBase.lastDigest;
    if (nextDigest && (action === "dismiss" || action === "finish")) {
      const remaining = nextDigest.items.filter((entry) => entry.id !== item.id);
      if (cachedCandidatesRef.current.length > 0) {
        const reranked = rankLearnCandidates(
          cachedCandidatesRef.current,
          updatedBase,
          suggestedGaps,
          currentNow,
        );
        nextDigest = { ...nextDigest, items: reranked };
      } else {
        nextDigest = { ...nextDigest, items: remaining };
      }
    }
    const next: LearnState = { ...updatedBase, lastDigest: nextDigest };
    const ok = await persistState(next);
    if (ok) {
      if (action === "save") {
        setMessage(`Saved “${item.title}”.`);
      } else if (action === "finish") {
        setMessage(`Marked “${item.title}” finished. Future rankings updated.`);
      } else {
        setMessage(
          `Dismissed “${item.title}”. It will not return in the next digest.`,
        );
      }
    }
    setBusy(false);
  }

  async function handleAddToPlan(item: DigestItem) {
    const targetDb = activeDbRef.current;
    if (!targetDb) {
      setError("Local storage is still opening. Try again in a moment.");
      return;
    }
    setBusy(true);
    setError("");
    const task = makeLearningTask(item);
    const updatedTasks = [...taskListRef.current, task];
    try {
      await saveTasks(targetDb, updatedTasks);
      onTasks(updatedTasks);
      setMessage(
        `Added “${task.title}” (${task.minutes}m, Low priority) to your plan. ` +
          "It will not displace job application blocks.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not add learning task to your plan.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResetLearning() {
    if (!db || !loaded) return;
    setBusy(true);
    setError("");
    const next = resetLearnFeedback(state);
    const ok = await persistState(next);
    if (ok) {
      setMessage("Reset feed rankings, dismissals, and feedback history.");
    }
    setBusy(false);
  }

  const digestItems = state.lastDigest?.items ?? [];
  const sourceStatuses = state.lastDigest?.sourceStatuses ?? [];
  const learnedTopicEntries = Object.entries(state.topicWeights)
    .filter(([, weight]) => weight !== 0)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 6);

  return (
    <section
      className={`learn-screen${digestItems.length > 0 ? " has-digest" : ""}`}
      aria-label="Career growth feed">
      <div className="section-title">Learn · Weekly digest</div>
      <p className="note">
        At most {MAX_DIGEST_ITEMS} items per refresh — never an endless feed.
        Requests send topic words only, never personal data (no name, jobs,
        notes, health, location, or finances).
      </p>

      {error && (
        <p role="alert" className="error banner">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="chat-reply">
          {message}
        </p>
      )}
      {offlineBanner && (
        <p className="note">
          Showing your last saved digest while offline or when sources are
          unreachable.
        </p>
      )}

      <StudyPanel db={db} ask={ask} tasks={tasks} onTasks={onTasks} onTopic={(topic) => void addTopicRaw(topic)} />

      <div className="learn-block">
        <h2>Topics</h2>
        <form className="learn-topic-form" onSubmit={handleAddTopic} noValidate>
          <label>
            Add a topic
            <input
              aria-label="Add a topic"
              value={topicInput}
              onChange={(event) => setTopicInput(event.target.value)}
              placeholder="SQL, PyTorch, TypeScript"
              disabled={!db || busy}
            />
          </label>
          <button type="submit" className="primary" disabled={!db || busy}>
            Add topic
          </button>
        </form>

        {state.topics.length > 0 ? (
          <ul className="learn-chips" aria-label="Chosen topics">
            {state.topics.map((topic) => (
              <li key={topic}>
                <span>{topic}</span>
                <button
                  type="button"
                  aria-label={`Remove topic ${topic}`}
                  disabled={busy}
                  onClick={() => void removeTopic(topic)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="note">
            No topics chosen yet. Add a keyword or pick one suggested from your
            saved job gaps.
          </p>
        )}

        {newSuggestedGaps.length > 0 && (
          <div className="learn-suggestions">
            <div className="eyebrow">SUGGESTED FROM SAVED JOB GAPS</div>
            <div className="learn-chip-actions">
              {newSuggestedGaps.map((gap) => (
                <button
                  key={`${gap.source}:${gap.topic}`}
                  type="button"
                  disabled={!db || busy}
                  onClick={() => void addTopicRaw(gap.topic)}
                >
                  + {gap.topic} ({gap.count}{" "}
                  {gap.count === 1 ? "job" : "jobs"})
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <details className="learn-sources">
        <summary>
          Reviewed free sources ({state.enabledSources.length} of{" "}
          {REVIEWED_LEARN_SOURCES.length} enabled)
        </summary>
        <p className="note">
          Official APIs and RSS feeds only — no API keys, no scraping, and no
          invented ratings.
        </p>
        <ul className="learn-source-list">
          {REVIEWED_LEARN_SOURCES.map((source) => (
            <li key={source.id}>
              <label className="learn-source-toggle">
                <input
                  type="checkbox"
                  checked={state.enabledSources.includes(source.id)}
                  disabled={!db || busy}
                  onChange={() => void toggleSource(source.id)}
                />
                <span>
                  <b>{source.name}</b> ({kindLabel(source.kind)} ·{" "}
                  {costLabel(source.defaultCost)})
                </span>
              </label>
              <small>{source.termsNote}</small>
            </li>
          ))}
        </ul>
      </details>

      <div className="preview-actions">
        <button
          type="button"
          className="primary"
          disabled={!db || !loaded || busy}
          onClick={() => void handleRefresh()}
        >
          {busy ? "Updating…" : "Refresh digest"}
        </button>
      </div>

      {sourceStatuses.length > 0 && (
        <ul className="learn-status-list" aria-label="Source statuses">
          {sourceStatuses.map((status) => (
            <li key={status.sourceId}>
              <b>{status.sourceName}:</b>{" "}
              {status.status === "ok"
                ? `${status.itemCount} fetched`
                : status.status === "disabled"
                  ? "Off"
                  : status.status === "offline"
                    ? "Offline"
                    : status.status === "rate_limited"
                      ? (status.message ?? "Rate limited")
                      : (status.message ?? "Unavailable")}
            </li>
          ))}
        </ul>
      )}

      <div className="learn-block learn-digest">
        <h2>
          Weekly digest ({digestItems.length} of {MAX_DIGEST_ITEMS} max)
        </h2>
        {state.lastFetchedAt && (
          <p className="note">
            Last updated: {formatShortDate(state.lastFetchedAt)}
          </p>
        )}
        {digestItems.length === 0 ? (
          <p className="note">
            No digest items yet. Choose your topics and tap Refresh digest.
          </p>
        ) : (
          <div className="learn-cards">
            {digestItems.map((item) => (
              <article className="task-card learn-card" key={item.id}>
                <div className="learn-meta">
                  <AgeBadge iso={item.publishedAt} />
                  <span className="learn-badge">{kindLabel(item.kind)}</span>
                  <span className="learn-badge">{costLabel(item.cost)}</span>
                  <small>
                    {item.sourceName} · {ageLabel(item.publishedAt, Date.now()).text}
                  </small>
                </div>
                {isSafeHttpUrl(item.url) ? (
                  <a
                    className="learn-link"
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {item.title}
                  </a>
                ) : (
                  <b>{item.title}</b>
                )}
                {item.untrustedWarning && (
                  <p className="error" role="note">
                    Untrusted instructions were detected in this source text and
                    ignored.
                  </p>
                )}
                <p className="learn-summary">
                  <span className="learn-summary-kind">
                    {item.summaryKind === "ai"
                      ? "AI-written summary (from abstract only): "
                      : "Excerpt: "}
                  </span>
                  {item.summary}
                </p>
                <div className="learn-reasons">
                  <b>Why chosen:</b>{" "}
                  <span>{item.reasons.join(" · ")}</span>
                </div>
                <small className="note">{item.qualityNote}</small>
                <div className="task-actions learn-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void handleAddToPlan(item)}
                  >
                    Add to plan
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleFeedback(item, "save")}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleFeedback(item, "finish")}
                  >
                    Mark finished
                  </button>
                  <button
                    type="button"
                    className="delete"
                    disabled={busy}
                    onClick={() => void handleFeedback(item, "dismiss")}
                  >
                    Dismiss
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {state.savedItems.length > 0 && (
        <div className="learn-block">
          <h2>Saved for later ({state.savedItems.length})</h2>
          <div className="learn-cards">
            {state.savedItems.map((item) => (
              <article className="task-card learn-card" key={item.id}>
                <div className="learn-meta">
                  <AgeBadge iso={item.publishedAt} />
                  <span className="learn-badge">{kindLabel(item.kind)}</span>
                  <span className="learn-badge">{costLabel(item.cost)}</span>
                  <small>{item.sourceName}</small>
                </div>
                {isSafeHttpUrl(item.url) ? (
                  <a
                    className="learn-link"
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {item.title}
                  </a>
                ) : (
                  <b>{item.title}</b>
                )}
                <div className="task-actions learn-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAddToPlan(item)}
                  >
                    Add to plan
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleFeedback(item, "finish")}
                  >
                    Mark finished
                  </button>
                  <button
                    type="button"
                    className="delete"
                    disabled={busy}
                    onClick={() => void handleFeedback(item, "dismiss")}
                  >
                    Dismiss
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      <div className="learn-block">
        <h2>Ranking feedback</h2>
        {learnedTopicEntries.length > 0 ? (
          <p className="note">
            Learned topic nudges:{" "}
            {learnedTopicEntries
              .map(([t, w]) => `${t} (${w > 0 ? "+" : ""}${w})`)
              .join(", ")}
            .
          </p>
        ) : (
          <p className="note">
            Rankings adjust from what you save, finish, or dismiss. Dismissed
            items stay out of future digests.
          </p>
        )}
        <button
          type="button"
          disabled={!db || busy}
          onClick={() => void handleResetLearning()}
        >
          Reset feed learning
        </button>
      </div>
    </section>
  );
}

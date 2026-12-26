import {
  REVIEWED_LEARN_SOURCES,
  buildArxivQueryUrl,
  buildFreeCodeCampUrl,
  buildMitCourseUrl,
  canFetchSource,
  parseArxivAtom,
  parseMitCourses,
  parseRssFeed,
  parseHfPapers,
  parseDevTo,
  buildHfPapersUrl,
  buildDevToUrl,
  rankLearnCandidates,
  sanitizeFeedTopicQuery,
  summarizeLearnItem,
  type DigestItem,
  type LearnFeedItem,
  type LearnSourceId,
  type LearnState,
  type LearnSummarizer,
  type ReviewedLearnSource,
  type SourceFetchStatus,
  type SuggestedTopic,
  type WeeklyDigest,
} from "@daybook/core";

export type FetchDigestResult = {
  digest: WeeklyDigest;
  candidates: LearnFeedItem[];
  sourceLastRequestAt: Partial<Record<LearnSourceId, number>>;
  usedOfflineFallback: boolean;
  message: string;
};

const FETCH_LIMIT_MS = 15_000;

type NativeHttp = {
  get(options: {
    url: string;
    headers: Record<string, string>;
    responseType: "text";
    connectTimeout: number;
    readTimeout: number;
  }): Promise<{ status: number; data: unknown }>;
};

/** Most sources refuse requests made from inside a web page. The Android app
 *  asks through the phone itself instead, which they allow. */
export const learnFetch: typeof fetch = async (input, init) => {
  const host = globalThis as typeof globalThis & {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: { CapacitorHttp?: NativeHttp };
    };
  };
  const http = host.Capacitor?.isNativePlatform?.()
    ? host.Capacitor.Plugins?.CapacitorHttp
    : undefined;
  if (!http) {
    return fetch(input, { ...init, signal: AbortSignal.timeout(FETCH_LIMIT_MS) });
  }
  const { status, data } = await http.get({
    url: String(input),
    // Free services ask apps to say who they are. Nothing about the user is sent.
    headers: { "User-Agent": "Daybook/1.0", ...(init?.headers as Record<string, string>) },
    responseType: "text",
    connectTimeout: FETCH_LIMIT_MS,
    readTimeout: FETCH_LIMIT_MS,
  });
  const text = typeof data === "string" ? data : JSON.stringify(data);
  return new Response(text, { status });
};

function sourceUrls(id: LearnSourceId, endpoint: string, topics: string[]): string[] {
  if (id === "arxiv") return [buildArxivQueryUrl(topics.slice(0, 5), 10)];
  if (id === "mit-ocw") return (topics.length ? topics.slice(0, 3) : [""]).map(buildMitCourseUrl);
  if (id === "hf-papers" && topics.length) return topics.slice(0, 3).map(buildHfPapersUrl);
  if (id === "devto" && topics.length) return topics.slice(0, 3).map(buildDevToUrl);
  if (id === "freecodecamp" && topics.length) return topics.slice(0, 3).map(buildFreeCodeCampUrl);
  return [endpoint];
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** One page of one source. Busy or broken moments get two more chances. */
async function readSource(source: ReviewedLearnSource, url: string, fetchImpl: typeof fetch): Promise<{ items?: LearnFeedItem[]; problem?: string }> {
  const json = ["mit-ocw", "hf-papers", "devto"].includes(source.id);
  let problem = "";
  for (const wait of [0, 800, 2500]) {
    // arXiv asks for three seconds between requests.
    if (wait) await pause(source.id === "arxiv" ? 3000 : wait);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { Accept: json ? "application/json" : "application/rss+xml, application/atom+xml, text/xml" },
      });
      // A topic page that does not exist simply has nothing to offer.
      if (response.status === 404) return { items: [] };
      if (response.ok) {
        const body = await response.text();
        return {
          items:
            source.id === "arxiv" ? parseArxivAtom(body)
            : source.id === "mit-ocw" ? parseMitCourses(body, source)
            : source.id === "hf-papers" ? parseHfPapers(body, source)
            : source.id === "devto" ? parseDevTo(body, source)
            : parseRssFeed(body, source),
        };
      }
      problem = `HTTP ${response.status}`;
      if (response.status < 500 && response.status !== 429 && response.status !== 408) break;
    } catch {
      problem = "No answer from this source";
    }
  }
  return { problem };
}

const CANDIDATES = "daybook.learn-found.v1";
type SavedCandidates = Partial<Record<LearnSourceId, { at: number; items: LearnFeedItem[] }>>;
function readSavedCandidates(): SavedCandidates {
  try {
    return (JSON.parse(localStorage.getItem(CANDIDATES) ?? "{}") as SavedCandidates | null) ?? {};
  } catch {
    return {};
  }
}
function saveCandidates(saved: SavedCandidates) {
  try {
    localStorage.setItem(CANDIDATES, JSON.stringify(saved));
  } catch {
    // Only a spare copy.
  }
}

export async function fetchWeeklyDigest(options: {
  state: LearnState;
  suggestedGaps: SuggestedTopic[];
  fetchImpl?: typeof fetch;
  summarizer?: LearnSummarizer;
  isOnline?: boolean;
  nowMs?: number;
}): Promise<FetchDigestResult> {
  const {
    state,
    suggestedGaps,
    fetchImpl = learnFetch,
    summarizer,
    isOnline = typeof navigator === "undefined" ? true : navigator.onLine,
    nowMs = Date.now(),
  } = options;
  const enabled = new Set<LearnSourceId>(state.enabledSources);
  const cleanTopics = state.topics
    .map(sanitizeFeedTopicQuery)
    .filter(Boolean);
  const sourceLastRequestAt = { ...state.sourceLastRequestAt };
  const sourceStatuses: SourceFetchStatus[] = [];

  if (!isOnline) {
    for (const source of REVIEWED_LEARN_SOURCES) {
      sourceStatuses.push({
        sourceId: source.id,
        sourceName: source.name,
        status: enabled.has(source.id) ? "offline" : "disabled",
        itemCount: 0,
        ...(enabled.has(source.id) ? { message: "Offline" } : {}),
      });
    }
    const existing = state.lastDigest;
    return {
      digest: existing
        ? { ...existing, sourceStatuses }
        : {
            generatedAt: new Date(nowMs).toISOString(),
            items: [],
            sourceStatuses,
          },
      candidates: [],
      sourceLastRequestAt,
      usedOfflineFallback: Boolean(existing),
      message: existing
        ? "You are offline. Showing your last saved digest."
        : "You are offline and no previous digest is saved yet.",
    };
  }

  const allCandidates: LearnFeedItem[] = [];
  const asked: ReviewedLearnSource[] = [];
  const searchTopics = [
    ...new Set([
      ...cleanTopics,
      ...suggestedGaps.map((gap) => sanitizeFeedTopicQuery(gap.topic)).filter(Boolean),
    ]),
  ];

  for (const source of REVIEWED_LEARN_SOURCES) {
    if (!enabled.has(source.id)) {
      sourceStatuses.push({
        sourceId: source.id,
        sourceName: source.name,
        status: "disabled",
        itemCount: 0,
      });
      continue;
    }

    const rate = canFetchSource(
      source.id,
      { ...state, sourceLastRequestAt },
      nowMs,
    );
    if (!rate.allowed) {
      sourceStatuses.push({
        sourceId: source.id,
        sourceName: source.name,
        status: "rate_limited",
        itemCount: 0,
        message: `Please wait ${Math.ceil(rate.waitMs / 1000)}s before retrying.`,
      });
      continue;
    }

    sourceLastRequestAt[source.id] = nowMs;
    asked.push(source);
  }

  // Every source, and every page of it, succeeds or fails by itself.
  const answers = await Promise.all(asked.map(async (source) => {
    const urls = sourceUrls(source.id, source.endpoint, searchTopics);
    const results: { items?: LearnFeedItem[]; problem?: string }[] = [];
    for (const [index, url] of urls.entries()) {
      if (index > 0) await pause(source.id === "arxiv" ? 3000 : 250);
      results.push(await readSource(source, url, fetchImpl));
    }
    return { source, results };
  }));
  const saved = readSavedCandidates();
  for (const { source, results } of answers) {
    const items = results.flatMap((result) => result.items ?? []);
    const problem = results.find((result) => result.problem)?.problem;
    if (results.every((result) => result.problem)) {
      const earlier = nowMs - (saved[source.id]?.at ?? 0) < 14 * 86_400_000 ? saved[source.id]!.items : [];
      allCandidates.push(...earlier);
      sourceStatuses.push({
        sourceId: source.id,
        sourceName: source.name,
        status: "error",
        itemCount: earlier.length,
        message: `${problem}${earlier.length ? `; using ${earlier.length} found earlier` : ""}`,
      });
      continue;
    }
    allCandidates.push(...items);
    if (items.length) saved[source.id] = { at: nowMs, items: items.slice(0, 40) };
    sourceStatuses.push({ sourceId: source.id, sourceName: source.name, status: "ok", itemCount: items.length });
  }
  saveCandidates(saved);
  const order = REVIEWED_LEARN_SOURCES.map((source) => source.id);
  sourceStatuses.sort((a, b) => order.indexOf(a.sourceId) - order.indexOf(b.sourceId));

  const anyOk = sourceStatuses.some((s) => s.status === "ok") || allCandidates.length > 0;
  const errorCount = sourceStatuses.filter((s) => s.status === "error").length;

  if (!anyOk && state.lastDigest) {
    return {
      digest: { ...state.lastDigest, sourceStatuses },
      candidates: [],
      sourceLastRequestAt,
      usedOfflineFallback: true,
      message:
        "All sources are unreachable right now. Showing your last saved digest.",
    };
  }

  const ranked = rankLearnCandidates(
    allCandidates,
    state,
    suggestedGaps,
    nowMs,
  );
  const summarizedItems: DigestItem[] = [];
  for (const item of ranked) {
    const { summary, summaryKind } = await summarizeLearnItem(item, summarizer);
    summarizedItems.push({ ...item, summary, summaryKind });
  }

  const digest: WeeklyDigest = {
    generatedAt: new Date(nowMs).toISOString(),
    items: summarizedItems,
    sourceStatuses,
  };

  let message: string;
  if (summarizedItems.length === 0 && !anyOk) {
    message = "Could not reach any selected source. Try again later.";
  } else if (errorCount > 0) {
    message =
      `Updated digest with ${summarizedItems.length} ` +
      `${summarizedItems.length === 1 ? "item" : "items"} ` +
      `(${errorCount} ${errorCount === 1 ? "source" : "sources"} unavailable).`;
  } else {
    message =
      `Updated digest with ${summarizedItems.length} ` +
      `${summarizedItems.length === 1 ? "item" : "items"} (max 5).`;
  }

  return {
    digest,
    candidates: allCandidates,
    sourceLastRequestAt,
    usedOfflineFallback: false,
    message,
  };
}

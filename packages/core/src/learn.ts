import type { Job, Task } from "./types.js";
import { isValidStudyPack, MAX_STUDY_PACKS, type StudyPack } from "./study.js";
import { parseValidDateMs } from "./time.js";

export const MAX_DIGEST_ITEMS = 5;
export const MAX_LEARN_TOPICS = 20;
export const MAX_FEED_ITEMS_PER_SOURCE = 50;
export const MAX_LEARN_TITLE_CHARS = 220;
export const MAX_LEARN_SUMMARY_CHARS = 320;
export const MAX_LEARN_EXCERPT_CHARS = 220;
export const MAX_LEARN_TOPIC_CHARS = 60;
export const ARXIV_MIN_INTERVAL_MS = 3000;
export const RSS_MIN_INTERVAL_MS = 1500;

export type LearnItemKind = "paper" | "course" | "tutorial";
export type LearnCost = "free" | "paid" | "unknown";
export type LearnSourceId = "arxiv" | "mit-ocw" | "mdn" | "freecodecamp" | "hf-papers" | "devto";
export type LearnFeedbackAction = "save" | "finish" | "dismiss";
export type LearnSummaryKind = "ai" | "excerpt";

export type ReviewedLearnSource = {
  id: LearnSourceId;
  name: string;
  kind: LearnItemKind;
  endpoint: string;
  defaultCost: LearnCost;
  termsUrl: string;
  termsNote: string;
  minIntervalMs: number;
};

export const REVIEWED_LEARN_SOURCES: readonly ReviewedLearnSource[] = [
  {
    id: "arxiv",
    name: "arXiv Papers",
    kind: "paper",
    endpoint: "https://export.arxiv.org/api/query",
    defaultCost: "free",
    termsUrl: "https://info.arxiv.org/help/api/tou.html",
    termsNote:
      "Free official Atom API without a key. Max 1 request every 3 seconds; " +
      "topic query words only.",
    minIntervalMs: ARXIV_MIN_INTERVAL_MS,
  },
  {
    id: "mit-ocw",
    name: "MIT OpenCourseWare",
    kind: "course",
    endpoint: "https://api.learn.mit.edu/api/v1/learning_resources_search/",
    defaultCost: "free",
    termsUrl: "https://ocw.mit.edu/terms/",
    termsNote:
      "Free official MIT course search, no key and no scraping. " +
      "Topic query words only.",
    minIntervalMs: RSS_MIN_INTERVAL_MS,
  },
  {
    id: "mdn",
    name: "MDN Web Docs",
    kind: "tutorial",
    endpoint: "https://developer.mozilla.org/en-US/blog/rss.xml",
    defaultCost: "free",
    termsUrl: "https://developer.mozilla.org/en-US/docs/MDN/Writing_guidelines/Attrib_copyright_license",
    termsNote:
      "Free official RSS feed, no key and no scraping. " +
      "Filtered locally by your chosen topics.",
    minIntervalMs: RSS_MIN_INTERVAL_MS,
  },
  {
    id: "freecodecamp",
    name: "freeCodeCamp News",
    kind: "tutorial",
    endpoint: "https://www.freecodecamp.org/news/rss/",
    defaultCost: "free",
    termsUrl: "https://www.freecodecamp.org/news/terms-of-service/",
    termsNote:
      "Free official RSS feed, no key and no scraping. " +
      "Filtered locally by your chosen topics.",
    minIntervalMs: RSS_MIN_INTERVAL_MS,
  },
  {
    id: "hf-papers",
    name: "Hugging Face Papers",
    kind: "paper",
    endpoint: "https://huggingface.co/api/daily_papers?limit=30",
    defaultCost: "free",
    termsUrl: "https://huggingface.co/terms-of-service",
    termsNote:
      "Free public paper search without a key. It also finds papers when arXiv is busy. " +
      "Topic query words only.",
    minIntervalMs: RSS_MIN_INTERVAL_MS,
  },
  {
    id: "devto",
    name: "DEV Community",
    kind: "tutorial",
    endpoint: "https://dev.to/api/articles?per_page=30&top=30",
    defaultCost: "free",
    termsUrl: "https://dev.to/terms",
    termsNote: "Free official article list, no key. One topic word per request.",
    minIntervalMs: RSS_MIN_INTERVAL_MS,
  },
];

export const DEFAULT_ENABLED_SOURCES: LearnSourceId[] = REVIEWED_LEARN_SOURCES.map(
  (source) => source.id,
);

export type LearnFeedItem = {
  id: string;
  sourceId: LearnSourceId;
  sourceName: string;
  kind: LearnItemKind;
  title: string;
  url: string;
  abstract: string;
  publishedAt?: string;
  cost: LearnCost;
  estimatedMinutes?: number;
  tags: string[];
  qualityNote: string;
  untrustedWarning?: boolean;
};

export type DigestItem = LearnFeedItem & {
  score: number;
  reasons: string[];
  summary: string;
  summaryKind: LearnSummaryKind;
  matchedTopics: string[];
  matchedGaps: string[];
};

export type WeeklyDigest = {
  generatedAt: string;
  items: DigestItem[];
  sourceStatuses: SourceFetchStatus[];
};

export type SourceFetchStatus = {
  sourceId: LearnSourceId;
  sourceName: string;
  status: "ok" | "error" | "offline" | "rate_limited" | "disabled";
  itemCount: number;
  message?: string;
};

export type SuggestedTopic = {
  topic: string;
  count: number;
  source: "gap" | "topic";
};

export type LearnFeedbackRecord = {
  action: LearnFeedbackAction;
  at: string;
  kind: LearnItemKind;
  sourceId: LearnSourceId;
  topics: string[];
};

export type LearnState = {
  topics: string[];
  enabledSources: LearnSourceId[];
  lastDigest?: WeeklyDigest;
  lastFetchedAt?: string;
  sourceLastRequestAt: Partial<Record<LearnSourceId, number>>;
  itemFeedback: Record<string, LearnFeedbackRecord>;
  topicWeights: Record<string, number>;
  sourceWeights: Record<string, number>;
  kindWeights: Record<string, number>;
  savedItems: DigestItem[];
  finishedIds: string[];
  dismissedIds: string[];
  /** Study material made from links you shared. */
  studyPacks?: StudyPack[];
  /** Sources you have already been offered, so new ones start switched on. */
  knownSources?: string[];
};

export type LearnSummarizer = {
  summarize(abstractText: string): Promise<string>;
};

const VALID_SOURCE_IDS = new Set<string>(
  REVIEWED_LEARN_SOURCES.map((source) => source.id),
);
const VALID_KINDS = new Set<string>(["paper", "course", "tutorial"]);
const VALID_COSTS = new Set<string>(["free", "paid", "unknown"]);
const VALID_ACTIONS = new Set<string>(["save", "finish", "dismiss"]);
const VALID_SUMMARY_KINDS = new Set<string>(["ai", "excerpt"]);
const VALID_SOURCE_STATUSES = new Set<string>([
  "ok",
  "error",
  "offline",
  "rate_limited",
  "disabled",
]);

const STOP_WORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "from",
  "into",
  "that",
  "this",
  "some",
  "more",
  "less",
  "need",
  "needs",
  "needed",
  "missing",
  "gap",
  "gaps",
  "weak",
  "basic",
  "good",
  "strong",
  "none",
  "not",
  "yet",
  "very",
  "experience",
  "skills",
  "skill",
  "knowledge",
  "level",
]);

const FEED_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+|any\s+|previous\s+|prior\s+|above\s+)*instructions?/i,
  /disregard\s+(?:all\s+|previous\s+|prior\s+)*instructions?/i,
  /\bsystem\s*prompt\b/i,
  /\bdelete\s+(?:all|every)\s+(?:tasks?|events?|jobs?|data|reminders?)\b/i,
  /\bwipe\s+(?:all|everything|my\s+data)\b/i,
  /\bdrop\s+table\b/i,
  /\bsend\s+(?:my|all|the)\s+(?:data|tasks?|emails?|location|health|keys?)\b/i,
  /\bexfiltrat/i,
  /<\s*script\b/i,
  /javascript\s*:/i,
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSafeFeedUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function emptyLearnState(): LearnState {
  return {
    topics: [],
    enabledSources: [...DEFAULT_ENABLED_SOURCES],
    sourceLastRequestAt: {},
    itemFeedback: {},
    topicWeights: {},
    sourceWeights: {},
    kindWeights: {},
    savedItems: [],
    finishedIds: [],
    dismissedIds: [],
  };
}

export function normalizeTopicKey(topic: string): string {
  return topic.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Keeps only clean topic words so no personal text, URLs, or email
 *  addresses can ever leave the device in a source query. */
export function sanitizeFeedTopicQuery(topic: string): string {
  const cleaned = topic
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\S+@\S+\.\S+/g, " ")
    .replace(/[^a-zA-Z0-9+#.\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, MAX_LEARN_TOPIC_CHARS).trim();
}

export function detectFeedPromptInjection(text: string): boolean {
  if (!text) return false;
  return FEED_INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

function decodeXmlEntitiesOnce(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      if (lower === "nbsp") return " ";
      if (lower.startsWith("#x")) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "";
      }
      if (lower.startsWith("#")) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "";
      }
      return match;
    },
  );
}

/** Strips script/style blocks, HTML tags, CDATA wrappers, and control chars. */
export function stripHtmlAndControl(raw: string): string {
  const withoutCdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const withoutBlocks = withoutCdata
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  const withoutTags = withoutBlocks.replace(/<[^>]+>/g, " ");
  const decoded = decodeXmlEntitiesOnce(withoutTags);
  const reStripped = decoded
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return reStripped
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractSafeExcerpt(
  text: string,
  maxChars = MAX_LEARN_EXCERPT_CHARS,
): string {
  const cleaned = stripHtmlAndControl(text);
  if (!cleaned) return "No description provided by source.";
  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.6) ? lastSpace : maxChars;
  return `${slice.slice(0, cut).trim()}…`;
}

function getTagText(block: string, tagName: string): string {
  const pattern = new RegExp(
    `<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`,
    "i",
  );
  const match = pattern.exec(block);
  return match ? stripHtmlAndControl(match[1]) : "";
}

function getTagTexts(block: string, tagName: string): string[] {
  const pattern = new RegExp(
    `<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`,
    "gi",
  );
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    const text = stripHtmlAndControl(match[1]);
    if (text) out.push(text);
  }
  return out;
}

function getAttr(tag: string, name: string): string {
  const dq = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
  if (dq) return decodeXmlEntitiesOnce(dq[1]).trim();
  const sq = new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i").exec(tag);
  return sq ? decodeXmlEntitiesOnce(sq[1]).trim() : "";
}

function normalizeIsoDate(raw: string): string | undefined {
  if (!raw) return undefined;
  const ms = parseValidDateMs(raw.trim());
  if (ms === null) return undefined;
  return new Date(ms).toISOString();
}

function canonicalItemId(sourceId: LearnSourceId, rawId: string, url: string): string {
  const basis = (rawId || url).trim().slice(0, 180);
  return `${sourceId}:${basis}`;
}

/** Free courses from MIT OpenCourseWare about one topic. */
export function buildMitCourseUrl(topic: string): string {
  const params = new URLSearchParams({
    q: sanitizeFeedTopicQuery(topic) || "computer science",
    platform: "ocw",
    resource_type: "course",
    limit: "10",
  });
  return `https://api.learn.mit.edu/api/v1/learning_resources_search/?${params.toString()}`;
}

/** freeCodeCamp's own page of articles about one topic. */
export function buildFreeCodeCampUrl(topic: string): string {
  const tag = sanitizeFeedTopicQuery(topic)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return tag
    ? `https://www.freecodecamp.org/news/tag/${tag}/rss/`
    : "https://www.freecodecamp.org/news/rss/";
}

export const buildHfPapersUrl = (topic: string) =>
  `https://huggingface.co/api/papers/search?q=${encodeURIComponent(sanitizeFeedTopicQuery(topic))}&limit=10`;

export function parseHfPapers(json: string, source: ReviewedLearnSource): LearnFeedItem[] {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_FEED_ITEMS_PER_SOURCE).flatMap((row): LearnFeedItem[] => {
    const paper: unknown = isPlainRecord(row) ? row.paper : undefined;
    if (!isPlainRecord(paper) || typeof paper.id !== "string" || !/^\d{4}\.\d{4,5}$/.test(paper.id) || typeof paper.title !== "string") return [];
    const title = stripHtmlAndControl(paper.title).slice(0, MAX_LEARN_TITLE_CHARS);
    const abstract = stripHtmlAndControl(typeof paper.summary === "string" ? paper.summary : "").slice(0, 1200);
    const publishedAt = normalizeIsoDate(typeof paper.publishedAt === "string" ? paper.publishedAt : "");
    const url = `https://arxiv.org/abs/${paper.id}`;
    return title
      ? [{
          id: canonicalItemId(source.id, url, url), sourceId: source.id, sourceName: source.name, kind: "paper", title, url, abstract,
          ...(publishedAt ? { publishedAt } : {}), cost: "free", tags: [],
          qualityNote: "Paper picked up by the Hugging Face community; not necessarily peer reviewed.",
          ...(detectFeedPromptInjection(`${title} ${abstract}`) ? { untrustedWarning: true } : {}),
        }]
      : [];
  });
}

/** DEV files its articles under single words such as "sql". */
export const buildDevToUrl = (topic: string) =>
  `https://dev.to/api/articles?per_page=15&top=365&tag=${encodeURIComponent(sanitizeFeedTopicQuery(topic).toLowerCase().replace(/[^\p{L}\d]/gu, ""))}`;

export function parseDevTo(json: string, source: ReviewedLearnSource): LearnFeedItem[] {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_FEED_ITEMS_PER_SOURCE).flatMap((row): LearnFeedItem[] => {
    if (!isPlainRecord(row) || typeof row.title !== "string" || typeof row.url !== "string" || !row.url.startsWith("https://dev.to/")) return [];
    const title = stripHtmlAndControl(row.title).slice(0, MAX_LEARN_TITLE_CHARS);
    const abstract = stripHtmlAndControl(typeof row.description === "string" ? row.description : "").slice(0, 1200);
    const publishedAt = normalizeIsoDate(typeof row.published_at === "string" ? row.published_at : "");
    const minutes = Number(row.reading_time_minutes);
    return title
      ? [{
          id: canonicalItemId(source.id, row.url, row.url), sourceId: source.id, sourceName: source.name, kind: "tutorial", title, url: row.url, abstract,
          ...(publishedAt ? { publishedAt } : {}), cost: "free", ...(minutes > 0 && minutes < 240 ? { estimatedMinutes: Math.round(minutes) } : {}),
          tags: (Array.isArray(row.tag_list) ? row.tag_list : []).filter((tag): tag is string => typeof tag === "string").slice(0, 8),
          qualityNote: "Community article; quality varies.",
          ...(detectFeedPromptInjection(`${title} ${abstract}`) ? { untrustedWarning: true } : {}),
        }]
      : [];
  });
}

const FIRST_SOURCES = ["arxiv", "mit-ocw", "mdn", "freecodecamp"];
/** Switches sources on that did not exist when this was saved; choices already made stay. */
export function upgradeLearnState(state: LearnState): LearnState {
  const known = new Set(state.knownSources ?? FIRST_SOURCES);
  const fresh = DEFAULT_ENABLED_SOURCES.filter((id) => !known.has(id) && !state.enabledSources.includes(id));
  return fresh.length || !state.knownSources
    ? { ...state, enabledSources: [...state.enabledSources, ...fresh], knownSources: [...DEFAULT_ENABLED_SOURCES] }
    : state;
}

export function parseMitCourses(
  json: string,
  source: ReviewedLearnSource,
): LearnFeedItem[] {
  let results: unknown;
  try {
    results = (JSON.parse(json) as { results?: unknown }).results;
  } catch {
    return [];
  }
  if (!Array.isArray(results)) return [];
  const items: LearnFeedItem[] = [];
  for (const entry of results.slice(0, MAX_FEED_ITEMS_PER_SOURCE)) {
    if (!isPlainRecord(entry) || typeof entry.title !== "string") continue;
    const url = typeof entry.url === "string" ? entry.url : "";
    if (!url.startsWith("https://ocw.mit.edu/")) continue;
    const title = stripHtmlAndControl(entry.title).slice(0, MAX_LEARN_TITLE_CHARS);
    const about = stripHtmlAndControl(
      typeof entry.description === "string" ? entry.description : "",
    ).slice(0, 1150);
    const run: unknown = Array.isArray(entry.runs) ? entry.runs[0] : undefined;
    const taught =
      isPlainRecord(run) && typeof run.year === "number"
        ? `Taught in ${run.year}. `
        : "";
    const topics = Array.isArray(entry.topics) ? entry.topics : [];
    if (!title) continue;
    items.push({
      id: canonicalItemId(source.id, url, url),
      sourceId: source.id,
      sourceName: source.name,
      kind: "course",
      title,
      url,
      abstract: `${taught}${about}`,
      cost: "free",
      tags: topics
        .map((topic) =>
          isPlainRecord(topic) && typeof topic.name === "string" ? topic.name : "",
        )
        .filter(Boolean)
        .slice(0, 8),
      qualityNote: "Full university course with free materials from MIT.",
      ...(detectFeedPromptInjection(`${title} ${about}`)
        ? { untrustedWarning: true }
        : {}),
    });
  }
  return items;
}

/** Papers about any of the topics; several words in one topic must all match. */
export function buildArxivQueryUrl(
  topic: string | string[],
  maxResults = 10,
): string {
  const boundedMax = Math.max(1, Math.min(20, Math.round(maxResults)));
  const groups = [topic]
    .flat()
    .map((one) =>
      sanitizeFeedTopicQuery(one)
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => `all:${word}`)
        .join(" AND "),
    )
    .filter(Boolean);
  const terms =
    groups.length > 1 ? groups.map((group) => `(${group})`).join(" OR ") : groups[0];
  const query = terms || "all:computer science";
  const params = new URLSearchParams({
    search_query: query,
    sortBy: "submittedDate",
    sortOrder: "descending",
    max_results: String(boundedMax),
  });
  return `https://export.arxiv.org/api/query?${params.toString()}`;
}

export function parseArxivAtom(xml: string): LearnFeedItem[] {
  const source = REVIEWED_LEARN_SOURCES.find((s) => s.id === "arxiv")!;
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  const items: LearnFeedItem[] = [];
  for (const entry of entries) {
    if (items.length >= MAX_FEED_ITEMS_PER_SOURCE) break;
    const rawId = getTagText(entry, "id");
    const title = getTagText(entry, "title").slice(0, MAX_LEARN_TITLE_CHARS);
    const rawSummary = getTagText(entry, "summary");
    const rawWarning =
      detectFeedPromptInjection(entry) ||
      detectFeedPromptInjection(title) ||
      detectFeedPromptInjection(rawSummary);
    const linkMatches = entry.match(/<link\b[^>]*>/gi) ?? [];
    let url = "";
    for (const tag of linkMatches) {
      const rel = getAttr(tag, "rel").toLowerCase();
      const href = getAttr(tag, "href");
      if (href && (!rel || rel === "alternate") && isSafeFeedUrl(href)) {
        url = href;
        break;
      }
    }
    if (!url && isSafeFeedUrl(rawId)) url = rawId;
    if (!title || !url) continue;
    const publishedAt =
      normalizeIsoDate(getTagText(entry, "published")) ??
      normalizeIsoDate(getTagText(entry, "updated"));
    const categoryTags = (entry.match(/<category\b[^>]*>/gi) ?? [])
      .map((tag) => getAttr(tag, "term"))
      .filter(Boolean)
      .slice(0, 8);
    const summaryText = rawSummary.slice(0, 1200);
    items.push({
      id: canonicalItemId("arxiv", rawId, url),
      sourceId: "arxiv",
      sourceName: source.name,
      kind: "paper",
      title,
      url,
      abstract: summaryText,
      ...(publishedAt ? { publishedAt } : {}),
      cost: "free",
      estimatedMinutes: 45,
      tags: categoryTags,
      qualityNote: "Quality unknown (unreviewed preprint; check peer review).",
      ...(rawWarning ? { untrustedWarning: true } : {}),
    });
  }
  return items;
}

export function parseRssFeed(
  xml: string,
  source: ReviewedLearnSource,
): LearnFeedItem[] {
  const rssItems = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const atomEntries =
    rssItems.length === 0 ? (xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? []) : [];
  const blocks = rssItems.length > 0 ? rssItems : atomEntries;
  const items: LearnFeedItem[] = [];
  for (const block of blocks) {
    if (items.length >= MAX_FEED_ITEMS_PER_SOURCE) break;
    const title = getTagText(block, "title").slice(0, MAX_LEARN_TITLE_CHARS);
    const rawGuid = getTagText(block, "guid") || getTagText(block, "id");
    let url = getTagText(block, "link");
    if (!url) {
      const linkTag = /<link\b[^>]*>/i.exec(block)?.[0] ?? "";
      url = getAttr(linkTag, "href");
    }
    if (!url || !isSafeFeedUrl(url)) continue;
    if (!title) continue;
    const rawDesc =
      getTagText(block, "description") ||
      getTagText(block, "content:encoded") ||
      getTagText(block, "summary") ||
      getTagText(block, "content");
    const rawWarning =
      detectFeedPromptInjection(block) ||
      detectFeedPromptInjection(title) ||
      detectFeedPromptInjection(rawDesc);
    const publishedAt =
      normalizeIsoDate(getTagText(block, "pubDate")) ??
      normalizeIsoDate(getTagText(block, "dc:date")) ??
      normalizeIsoDate(getTagText(block, "published")) ??
      normalizeIsoDate(getTagText(block, "updated"));
    const categories = getTagTexts(block, "category").slice(0, 8);
    const minutesEstimate = source.kind === "course" ? 60 : 30;
    items.push({
      id: canonicalItemId(source.id, rawGuid, url),
      sourceId: source.id,
      sourceName: source.name,
      kind: source.kind,
      title,
      url,
      abstract: rawDesc.slice(0, 1200),
      ...(publishedAt ? { publishedAt } : {}),
      cost: source.defaultCost,
      estimatedMinutes: minutesEstimate,
      tags: categories,
      qualityNote: "Quality unknown (no verified rating in source feed).",
      ...(rawWarning ? { untrustedWarning: true } : {}),
    });
  }
  return items;
}

/** Extracts recurring skill gaps and PhD topics from saved jobs.
 *  Never returns company names, notes, salaries, or personal fields. */
export function extractJobSkillGaps(jobs: Job[]): SuggestedTopic[] {
  const counts = new Map<
    string,
    { label: string; jobIds: Set<string>; source: "gap" | "topic" }
  >();
  const addTokens = (raw: string | undefined, jobId: string, source: "gap" | "topic") => {
    if (!raw) return;
    const parts = raw
      .split(/[,;\n/|•]+/)
      .map((part) => sanitizeFeedTopicQuery(part))
      .filter(Boolean);
    for (const part of parts) {
      const key = normalizeTopicKey(part);
      if (key.length < 2 || STOP_WORDS.has(key)) continue;
      const existing = counts.get(key);
      if (existing) {
        existing.jobIds.add(jobId);
        if (source === "gap") existing.source = "gap";
      } else {
        counts.set(key, { label: part, jobIds: new Set([jobId]), source });
      }
    }
  };
  for (const job of jobs) {
    if (job.stage === "closed") continue;
    addTokens(job.gaps, job.id, "gap");
    if (job.kind === "phd") {
      addTokens(job.topics, job.id, "topic");
    }
  }
  return [...counts.values()]
    .map((entry) => ({
      topic: entry.label,
      count: entry.jobIds.size,
      source: entry.source,
    }))
    .sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic))
    .slice(0, 12);
}

export function canFetchSource(
  sourceId: LearnSourceId,
  state: LearnState,
  nowMs: number,
): { allowed: boolean; waitMs: number } {
  const source = REVIEWED_LEARN_SOURCES.find((s) => s.id === sourceId);
  if (!source) return { allowed: false, waitMs: 0 };
  const last = Object.hasOwn(state.sourceLastRequestAt, sourceId)
    ? (state.sourceLastRequestAt[sourceId] ?? 0)
    : 0;
  const elapsed = nowMs - last;
  if (last > 0 && elapsed >= 0 && elapsed < source.minIntervalMs) {
    return { allowed: false, waitMs: source.minIntervalMs - elapsed };
  }
  return { allowed: true, waitMs: 0 };
}

function safeWeight(map: Record<string, number>, key: string): number {
  return Object.hasOwn(map, key) && Number.isFinite(map[key]) ? map[key] : 0;
}

function clampWeight(value: number): number {
  return Math.max(-5, Math.min(5, Math.round(value * 100) / 100));
}

export function recordLearnFeedback(
  state: LearnState,
  item: Pick<LearnFeedItem, "id" | "kind" | "sourceId" | "title" | "abstract" | "tags"> & {
    matchedTopics?: string[];
    summary?: string;
    summaryKind?: LearnSummaryKind;
    score?: number;
    reasons?: string[];
    matchedGaps?: string[];
    url?: string;
    cost?: LearnCost;
    qualityNote?: string;
  },
  action: LearnFeedbackAction,
  nowIso: string,
): LearnState {
  const delta =
    action === "finish"
      ? { topic: 1.5, source: 0.8, kind: 0.6 }
      : action === "save"
        ? { topic: 0.8, source: 0.4, kind: 0.3 }
        : { topic: -0.8, source: -0.5, kind: -0.4 };
  const matchedTopics =
    item.matchedTopics && item.matchedTopics.length > 0
      ? item.matchedTopics
      : state.topics.filter((topic) =>
          matchesTopicText(
            `${item.title} ${item.abstract} ${item.tags.join(" ")}`,
            topic,
          ),
        );
  const topicWeights = { ...state.topicWeights };
  for (const topic of matchedTopics) {
    const key = normalizeTopicKey(topic);
    if (!key) continue;
    topicWeights[key] = clampWeight(safeWeight(topicWeights, key) + delta.topic);
  }
  const sourceWeights = {
    ...state.sourceWeights,
    [item.sourceId]: clampWeight(
      safeWeight(state.sourceWeights, item.sourceId) + delta.source,
    ),
  };
  const kindWeights = {
    ...state.kindWeights,
    [item.kind]: clampWeight(safeWeight(state.kindWeights, item.kind) + delta.kind),
  };
  const itemFeedback: Record<string, LearnFeedbackRecord> = {
    ...state.itemFeedback,
    [item.id]: {
      action,
      at: nowIso,
      kind: item.kind,
      sourceId: item.sourceId,
      topics: matchedTopics.map(normalizeTopicKey).filter(Boolean),
    },
  };
  const dismissedIds =
    action === "dismiss"
      ? [...new Set([...state.dismissedIds, item.id])]
      : state.dismissedIds.filter((id) => id !== item.id);
  const finishedIds =
    action === "finish"
      ? [...new Set([...state.finishedIds, item.id])]
      : state.finishedIds;
  let savedItems = state.savedItems;
  if (action === "save" && "url" in item && typeof item.url === "string") {
    const entry = item as DigestItem;
    if (!savedItems.some((s) => s.id === entry.id)) {
      savedItems = [entry, ...savedItems].slice(0, 50);
    }
  } else if (action === "dismiss" || action === "finish") {
    savedItems = savedItems.filter((s) => s.id !== item.id);
  }
  return {
    ...state,
    itemFeedback,
    topicWeights,
    sourceWeights,
    kindWeights,
    savedItems,
    finishedIds,
    dismissedIds,
  };
}

export function resetLearnFeedback(state: LearnState): LearnState {
  return {
    ...state,
    itemFeedback: {},
    topicWeights: {},
    sourceWeights: {},
    kindWeights: {},
    dismissedIds: [],
    finishedIds: [],
  };
}

function matchesTopicText(haystack: string, topic: string): boolean {
  const normHay = haystack.toLowerCase();
  const normTopic = normalizeTopicKey(topic);
  if (!normTopic) return false;
  if (normTopic.length <= 2) {
    const escaped = normTopic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(
      normHay,
    );
  }
  return normHay.includes(normTopic);
}

export function rankLearnCandidates(
  candidates: LearnFeedItem[],
  state: LearnState,
  suggestedGaps: SuggestedTopic[],
  nowMs: number,
  maxItems = MAX_DIGEST_ITEMS,
): DigestItem[] {
  const dismissed = new Set(state.dismissedIds);
  const finished = new Set(state.finishedIds);
  const seen = new Set<string>();
  const scored: DigestItem[] = [];
  const cap = Math.max(1, Math.min(MAX_DIGEST_ITEMS, maxItems));
  for (const item of candidates) {
    if (!isSafeFeedUrl(item.url)) continue;
    if (dismissed.has(item.id) || finished.has(item.id)) continue;
    const dedupeKey = item.url.toLowerCase().replace(/\/+$/, "");
    if (seen.has(item.id) || seen.has(dedupeKey)) continue;
    seen.add(item.id);
    seen.add(dedupeKey);

    const haystack = `${item.title} ${item.abstract} ${item.tags.join(" ")}`;
    const matchedGaps: string[] = [];
    const matchedTopics: string[] = [];
    const reasons: string[] = [];
    let score = 0;

    for (const gap of suggestedGaps) {
      if (matchesTopicText(haystack, gap.topic)) {
        matchedGaps.push(gap.topic);
        const gapWeight = Math.min(gap.count, 5) * 3 + (gap.count >= 2 ? 1.5 : 0);
        score += gapWeight;
        reasons.push(
          gap.count >= 2
            ? `Addresses recurring job gap "${gap.topic}" (${gap.count} jobs)`
            : `Matches saved job gap "${gap.topic}"`,
        );
      }
    }

    for (const topic of state.topics) {
      if (matchesTopicText(haystack, topic)) {
        matchedTopics.push(topic);
        score += 2;
        const learned = safeWeight(state.topicWeights, normalizeTopicKey(topic));
        score += learned;
        if (matchesTopicText(item.title, topic)) score += 1;
        reasons.push(`Matches topic "${topic}"`);
      }
    }

    // With topics chosen, anything about something else is only noise.
    const hasTopics = state.topics.length > 0 || suggestedGaps.length > 0;
    if (hasTopics && matchedGaps.length === 0 && matchedTopics.length === 0) {
      continue;
    }

    if (item.publishedAt) {
      const pubMs = Date.parse(item.publishedAt);
      if (Number.isFinite(pubMs)) {
        const ageDays = Math.max(0, (nowMs - pubMs) / 86400000);
        if (ageDays <= 14) {
          score += 2;
          reasons.push("Recent");
        } else if (ageDays <= 60) {
          score += 1.2;
          reasons.push(`Published within 2 months`);
        } else if (ageDays <= 180) {
          score += 0.5;
        }
      }
    }

    // Text that tries to give the app orders is never a top pick.
    if (item.untrustedWarning) score -= 4;

    if (item.cost === "free") {
      score += 1.2;
      reasons.push("Free");
    } else if (item.cost === "paid") {
      score -= 0.5;
      reasons.push("Paid");
    }

    if (item.estimatedMinutes !== undefined) {
      if (item.estimatedMinutes <= 45) {
        score += 0.8;
        reasons.push(`Short (~${item.estimatedMinutes} min)`);
      } else if (item.estimatedMinutes <= 120) {
        score += 0.4;
        reasons.push(`Medium (~${item.estimatedMinutes} min)`);
      }
    }

    const srcWeight = safeWeight(state.sourceWeights, item.sourceId);
    const kindWeight = safeWeight(state.kindWeights, item.kind);
    score += srcWeight + kindWeight;
    if (srcWeight > 0.3) reasons.push(`Learned preference for ${item.sourceName}`);
    if (srcWeight < -0.3) reasons.push(`Lowered by past dismissals (${item.sourceName})`);

    if (reasons.length === 0) {
      reasons.push(`Latest from ${item.sourceName}`);
    }

    scored.push({
      ...item,
      score: Math.round(score * 100) / 100,
      reasons,
      summary: extractSafeExcerpt(item.abstract),
      summaryKind: "excerpt",
      matchedTopics,
      matchedGaps,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aMs = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const bMs = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return bMs - aMs;
  });

  // Up to two from each source first, so one busy site cannot fill the list.
  const perSource = new Map<string, number>();
  const picked = new Set<DigestItem>();
  for (const item of scored) {
    const used = perSource.get(item.sourceId) ?? 0;
    if (picked.size >= cap) break;
    if (used >= 2) continue;
    perSource.set(item.sourceId, used + 1);
    picked.add(item);
  }
  for (const item of scored) {
    if (picked.size >= cap) break;
    picked.add(item);
  }
  return scored.filter((item) => picked.has(item));
}

/** Summarizes an item from its abstract/description ONLY. Never calls the LLM
 *  when prompt-injection patterns are detected in the source text. */
export async function summarizeLearnItem(
  item: LearnFeedItem,
  summarizer?: LearnSummarizer,
): Promise<{ summary: string; summaryKind: LearnSummaryKind }> {
  const fallback = extractSafeExcerpt(item.abstract);
  if (!summarizer || item.untrustedWarning || !item.abstract.trim()) {
    return { summary: fallback, summaryKind: "excerpt" };
  }
  try {
    const raw = await summarizer.summarize(stripHtmlAndControl(item.abstract));
    if (typeof raw !== "string") {
      return { summary: fallback, summaryKind: "excerpt" };
    }
    const cleaned = stripHtmlAndControl(raw).slice(0, MAX_LEARN_SUMMARY_CHARS).trim();
    if (!cleaned || detectFeedPromptInjection(cleaned)) {
      return { summary: fallback, summaryKind: "excerpt" };
    }
    return { summary: cleaned, summaryKind: "ai" };
  } catch {
    return { summary: fallback, summaryKind: "excerpt" };
  }
}

/** Creates a time-boxed learning task at low priority and medium energy with no
 *  deadline so it never displaces priority-3 job application blocks on normal
 *  or short-sleep days. */
export function makeLearningTask(item: LearnFeedItem, minutes?: number): Task {
  const rawMinutes = minutes ?? item.estimatedMinutes ?? 30;
  const clamped = Math.max(15, Math.min(180, Math.round(rawMinutes)));
  const title = `Learn: ${stripHtmlAndControl(item.title)}`.slice(0, 160).trim();
  return {
    id: crypto.randomUUID(),
    kind: "task",
    title,
    minutes: clamped,
    baseMinutes: clamped,
    priority: 1,
    energy: "medium",
    done: false,
    dependsOn: [],
    createdAt: new Date().toISOString(),
  };
}

function isValidDigestItem(value: unknown): value is DigestItem {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.sourceId === "string" &&
    VALID_SOURCE_IDS.has(value.sourceId) &&
    typeof value.sourceName === "string" &&
    typeof value.kind === "string" &&
    VALID_KINDS.has(value.kind) &&
    typeof value.title === "string" &&
    value.title.length > 0 &&
    typeof value.url === "string" &&
    isSafeFeedUrl(value.url) &&
    typeof value.abstract === "string" &&
    typeof value.cost === "string" &&
    VALID_COSTS.has(value.cost) &&
    typeof value.qualityNote === "string" &&
    Array.isArray(value.tags) &&
    value.tags.every((t) => typeof t === "string") &&
    typeof value.score === "number" &&
    Number.isFinite(value.score) &&
    Array.isArray(value.reasons) &&
    value.reasons.every((r) => typeof r === "string") &&
    typeof value.summary === "string" &&
    typeof value.summaryKind === "string" &&
    VALID_SUMMARY_KINDS.has(value.summaryKind) &&
    Array.isArray(value.matchedTopics) &&
    value.matchedTopics.every((t) => typeof t === "string") &&
    Array.isArray(value.matchedGaps) &&
    value.matchedGaps.every((t) => typeof t === "string")
  );
}

function isValidWeightMap(value: unknown): value is Record<string, number> {
  if (!isPlainRecord(value)) return false;
  return Object.entries(value).every(
    ([, num]) => typeof num === "number" && Number.isFinite(num) && num >= -5 && num <= 5,
  );
}

export function isValidLearnState(value: unknown): value is LearnState {
  if (!isPlainRecord(value)) return false;
  if (
    !Array.isArray(value.topics) ||
    value.topics.length > MAX_LEARN_TOPICS ||
    value.topics.some((t) => typeof t !== "string")
  ) {
    return false;
  }
  if (
    !Array.isArray(value.enabledSources) ||
    value.enabledSources.some(
      (s) => typeof s !== "string" || !VALID_SOURCE_IDS.has(s),
    )
  ) {
    return false;
  }
  if (
    value.studyPacks !== undefined &&
    (!Array.isArray(value.studyPacks) || value.studyPacks.length > MAX_STUDY_PACKS || !value.studyPacks.every(isValidStudyPack))
  ) {
    return false;
  }
  if (value.knownSources !== undefined && (!Array.isArray(value.knownSources) || value.knownSources.some((id) => typeof id !== "string"))) return false;
  if (!isPlainRecord(value.sourceLastRequestAt)) return false;
  for (const [k, v] of Object.entries(value.sourceLastRequestAt)) {
    if (!VALID_SOURCE_IDS.has(k) || typeof v !== "number" || !Number.isFinite(v)) {
      return false;
    }
  }
  if (!isPlainRecord(value.itemFeedback)) return false;
  for (const entry of Object.values(value.itemFeedback)) {
    if (
      !isPlainRecord(entry) ||
      typeof entry.action !== "string" ||
      !VALID_ACTIONS.has(entry.action) ||
      typeof entry.at !== "string" ||
      parseValidDateMs(entry.at) === null ||
      typeof entry.kind !== "string" ||
      !VALID_KINDS.has(entry.kind) ||
      typeof entry.sourceId !== "string" ||
      !VALID_SOURCE_IDS.has(entry.sourceId) ||
      !Array.isArray(entry.topics) ||
      entry.topics.some((t) => typeof t !== "string")
    ) {
      return false;
    }
  }
  if (
    !isValidWeightMap(value.topicWeights) ||
    !isValidWeightMap(value.sourceWeights) ||
    !isValidWeightMap(value.kindWeights)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.savedItems) ||
    value.savedItems.some((item) => !isValidDigestItem(item))
  ) {
    return false;
  }
  if (
    !Array.isArray(value.finishedIds) ||
    value.finishedIds.some((id) => typeof id !== "string")
  ) {
    return false;
  }
  if (
    !Array.isArray(value.dismissedIds) ||
    value.dismissedIds.some((id) => typeof id !== "string")
  ) {
    return false;
  }
  if (value.lastFetchedAt !== undefined) {
    if (
      typeof value.lastFetchedAt !== "string" ||
      parseValidDateMs(value.lastFetchedAt) === null
    ) {
      return false;
    }
  }
  if (value.lastDigest !== undefined) {
    const digest = value.lastDigest;
    if (
      !isPlainRecord(digest) ||
      typeof digest.generatedAt !== "string" ||
      parseValidDateMs(digest.generatedAt) === null ||
      !Array.isArray(digest.items) ||
      digest.items.length > MAX_DIGEST_ITEMS ||
      digest.items.some((item) => !isValidDigestItem(item)) ||
      !Array.isArray(digest.sourceStatuses) ||
      digest.sourceStatuses.some(
        (s) =>
          !isPlainRecord(s) ||
          typeof s.sourceId !== "string" ||
          !VALID_SOURCE_IDS.has(s.sourceId) ||
          typeof s.sourceName !== "string" ||
          typeof s.status !== "string" ||
          !VALID_SOURCE_STATUSES.has(s.status) ||
          typeof s.itemCount !== "number" ||
          !Number.isFinite(s.itemCount),
      )
    ) {
      return false;
    }
  }
  return true;
}

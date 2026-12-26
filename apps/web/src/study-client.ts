import {
  extractJobSkillGaps, instagramEmbedUrl, makeStudyPack, MAX_STUDY_PACKS, newStudyPack, plainPack, readInstagram, readWebPage, readYouTube,
  type AskAi, type LearnState, type LinkSource, type ReadLink, type StudyPack,
} from "@daybook/core";
import { learnFetch } from "./learn-client.js";
import { loadJobs, loadLearnState, saveLearnState } from "./storage.js";

/** Told to the open screens whenever a pack changes. */
export const STUDY_EVENT = "daybook-study";

let queue: Promise<unknown> = Promise.resolve();
/** One change at a time, always on top of what is saved right now. */
export function changeLearnState(db: IDBDatabase, change: (state: LearnState) => LearnState): Promise<LearnState> {
  const mine = queue.then(async () => {
    const next = change(await loadLearnState(db));
    await saveLearnState(db, next);
    return next;
  });
  queue = mine.catch(() => undefined);
  return mine;
}
export async function changePacks(db: IDBDatabase, change: (packs: StudyPack[]) => StudyPack[]): Promise<StudyPack[]> {
  const next = await changeLearnState(db, (state) => ({ ...state, studyPacks: change(state.studyPacks ?? []).slice(0, MAX_STUDY_PACKS) }));
  window.dispatchEvent(new Event(STUDY_EVENT));
  return next.studyPacks ?? [];
}
const putPack = (db: IDBDatabase, pack: StudyPack) =>
  // Deleted meanwhile: do not bring it back.
  changePacks(db, (packs) => packs.map((old) => (old.id === pack.id ? pack : old)));

const page = async (url: string, headers: Record<string, string> = {}) => {
  const response = await learnFetch(url, { headers });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
};

/** Reads what a public link says, without an account. Null when there is nothing to read. */
export async function readLink(link: { url: string; source: LinkSource }): Promise<ReadLink | null> {
  if (link.source === "instagram") {
    const url = instagramEmbedUrl(link.url);
    return url ? readInstagram(await page(url)) : null;
  }
  if (link.source === "youtube" || link.source === "tiktok") {
    const host = link.source === "youtube" ? "https://www.youtube.com/oembed?format=json&url=" : "https://www.tiktok.com/oembed?url=";
    const about = JSON.parse(await page(host + encodeURIComponent(link.url)).catch(() => "null")) as { title?: string; author_name?: string } | null;
    if (link.source === "youtube") return readYouTube(await page(link.url, { "Accept-Language": "en" }).catch(() => ""), about);
    return about?.title ? { title: about.title.split("\n")[0].slice(0, 90), ...(about.author_name ? { author: about.author_name } : {}), text: about.title.slice(0, 6000) } : null;
  }
  // The PDF of a paper is unreadable here; its page has the abstract.
  return readWebPage(await page(link.url.replace(/^(https:\/\/arxiv\.org)\/pdf\/([\d.v]+?)(?:\.pdf)?$/, "$1/abs/$2")));
}

export async function addLink(db: IDBDatabase, link: { url: string; source: LinkSource; rest?: string }): Promise<StudyPack> {
  const at = new Date().toISOString();
  const old = ((await loadLearnState(db)).studyPacks ?? []).find((pack) => pack.url === link.url);
  if (old) return old;
  // Some apps put the caption beside the link; that is kept in case the page says nothing.
  const said = (link.rest ?? "").length > 60 ? link.rest! : "";
  const pack = newStudyPack({ url: link.url, source: link.source }, at, said ? { text: said } : undefined);
  await changePacks(db, (packs) => [pack, ...packs]);
  return pack;
}

const working = new Set<string>();
/** Reads the link, then lets the phone AI write the material. Safe to call again at any time. */
export async function workOnPack(db: IDBDatabase, pack: StudyPack, ask: AskAi | undefined, typed?: string): Promise<void> {
  // Shared twice: keep the card and how far you are with its quiz.
  if (working.has(pack.id) || (pack.state === "ready" && pack.made === "ai" && !typed)) return;
  working.add(pack.id);
  try {
    let now: StudyPack = pack;
    let text = typed?.trim() || pack.text;
    if (!typed) {
      let read: ReadLink | null = null;
      for (const wait of [0, 1500, 4000]) {
        if (wait) await new Promise((done) => setTimeout(done, wait));
        read = await readLink(pack).catch(() => null);
        if (read) break;
      }
      if (read) {
        text = read.text;
        now = { ...now, title: read.title, ...(read.author ? { author: read.author } : {}), text: read.text.slice(0, 6000) };
      }
    }
    // A handful of hashtags is not enough to teach anything from.
    if (text.replace(/[#@]\S+|https?:\S+/g, "").trim().length < 25) {
      await putPack(db, { ...now, state: "needs-text" });
      return;
    }
    const at = new Date().toISOString();
    if (!ask) {
      await putPack(db, plainPack(now, text, at));
      return;
    }
    await putPack(db, { ...now, state: "waiting" });
    const goal = extractJobSkillGaps(await loadJobs(db)).slice(0, 4).map((gap) => gap.topic).join(", ");
    const ready = await makeStudyPack(ask, now, text, at, goal ? `find a job; wants to get better at ${goal}` : "").catch(() => plainPack(now, text, at));
    await putPack(db, ready);
  } finally {
    working.delete(pack.id);
  }
}

/** Picks up what was interrupted, for example because the app was closed. */
export async function resumePacks(db: IDBDatabase, ask: AskAi | undefined): Promise<void> {
  if (!navigator.onLine) return;
  for (const pack of ((await loadLearnState(db)).studyPacks ?? []).filter((item) => item.state === "waiting")) await workOnPack(db, pack, ask);
}

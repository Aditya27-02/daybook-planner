import { useCallback, useEffect, useState } from "react";
import { dueForReview, findSharedLink, googleMapsUrl, makeLearningTask, reviewed, type AskAi, type StudyPack } from "@daybook/core";
import { addLink, changePacks, STUDY_EVENT, workOnPack } from "./study-client.js";
import { loadLearnState, saveTasks } from "./storage.js";
import type { Task } from "@daybook/core";

const FROM = { instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", web: "Web page" } as const;

export function StudyPanel({ db, ask, tasks, onTasks, onTopic }: {
  db: IDBDatabase | null;
  ask?: AskAi;
  tasks: Task[];
  onTasks: (tasks: Task[]) => void;
  onTopic: (topic: string) => void;
}) {
  const [packs, setPacks] = useState<StudyPack[]>([]);
  const [link, setLink] = useState("");
  const [note, setNote] = useState("");
  const [quiz, setQuiz] = useState<{ id: string; at: number; shown: boolean; wrong: number } | null>(null);
  const [now, setNow] = useState(Date.now);

  const refresh = useCallback(() => {
    setNow(Date.now());
    if (db) void loadLearnState(db).then((state) => setPacks(state.studyPacks ?? [])).catch(() => undefined);
  }, [db]);
  useEffect(() => {
    refresh();
    window.addEventListener(STUDY_EVENT, refresh);
    return () => window.removeEventListener(STUDY_EVENT, refresh);
  }, [refresh]);

  const due = dueForReview(packs, now);
  const asked = quiz && packs.find((pack) => pack.id === quiz.id);
  const answer = (knew: boolean) => {
    if (!db || !quiz || !asked) return;
    const wrong = quiz.wrong + (knew ? 0 : 1);
    if (quiz.at + 1 < asked.quiz.length) {
      setQuiz({ ...quiz, at: quiz.at + 1, shown: false, wrong });
      return;
    }
    const good = wrong <= asked.quiz.length / 4;
    setQuiz(null);
    void changePacks(db, (all) => all.map((pack) => (pack.id === asked.id ? reviewed(pack, good, Date.now()) : pack)));
    const next = reviewed(asked, good, Date.now()).reviewAt;
    setNote(`${good ? "Well done." : "It comes back sooner."} ${next ? `Next time on ${new Date(next).toLocaleDateString()}.` : "You know this one now."}`);
  };

  return (
    <div className="learn-block study-block">
      <h2>Study from links</h2>
      <p className="note">
        Share a post, video or article to Daybook, or paste its link. {ask ? "The AI on your phone" : "Daybook"} turns what is written there into study material. It reads captions and descriptions, not the video itself.
      </p>
      <form
        className="learn-topic-form study-link"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const found = findSharedLink(link);
          if (!db || !found) {
            setNote("Paste a full link that starts with https://.");
            return;
          }
          setLink("");
          setNote("");
          void addLink(db, found).then((pack) => (pack.state === "ready" ? setNote("You already have this one.") : workOnPack(db, pack, ask))).catch(() => setNote("Could not save that link. Try again."));
        }}
      >
        <label>
          Link to learn from
          <input type="url" value={link} placeholder="https://www.instagram.com/reel/…" onChange={(event) => setLink(event.target.value)} />
        </label>
        <button type="submit" className="primary" disabled={!db}>Make study material</button>
      </form>
      {note && <p role="status" className="note">{note}</p>}

      {due.length > 0 && !quiz && (
        <div className="phone-row">
          <p>{due.length === 1 ? `Time to repeat “${due[0].title}”.` : `${due.length} things to repeat.`}</p>
          <button type="button" className="primary" onClick={() => setQuiz({ id: due[0].id, at: 0, shown: false, wrong: 0 })}>Start</button>
        </div>
      )}
      {quiz && asked && (
        <section className="phone-card" aria-label="Quiz">
          <small>{asked.title} · {quiz.at + 1} of {asked.quiz.length}</small>
          <h3>{asked.quiz[quiz.at].q}</h3>
          {quiz.shown ? (
            <>
              <p>{asked.quiz[quiz.at].a}</p>
              <div className="preview-actions">
                <button type="button" className="primary" onClick={() => answer(true)}>I knew it</button>
                <button type="button" onClick={() => answer(false)}>Not yet</button>
              </div>
            </>
          ) : (
            <button type="button" className="primary" onClick={() => setQuiz({ ...quiz, shown: true })}>Show answer</button>
          )}
          <button type="button" onClick={() => setQuiz(null)}>Stop</button>
        </section>
      )}

      <div className="study-list">
        {packs.map((pack) => (
          <PackCard
            key={pack.id}
            pack={pack}
            onQuiz={() => setQuiz({ id: pack.id, at: 0, shown: false, wrong: 0 })}
            onText={(text) => db && void workOnPack(db, pack, ask, text)}
            onDelete={() => db && void changePacks(db, (all) => all.filter((item) => item.id !== pack.id))}
            onTopic={onTopic}
            onPlan={async () => {
              if (!db) return;
              const task = makeLearningTask({ id: pack.id, sourceId: "devto", sourceName: FROM[pack.source], kind: "tutorial", title: pack.title, url: pack.url, abstract: "", cost: "free", tags: [], qualityNote: "" }, 30);
              await saveTasks(db, [...tasks, task]);
              onTasks([...tasks, task]);
              setNote(`Added “${task.title}” to your plan.`);
            }}
          />
        ))}
      </div>
    </div>
  );
}

function PackCard({ pack, onQuiz, onText, onDelete, onTopic, onPlan }: {
  pack: StudyPack;
  onQuiz: () => void;
  onText: (text: string) => void;
  onDelete: () => void;
  onTopic: (topic: string) => void;
  onPlan: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [sure, setSure] = useState(false);
  return (
    <article className="task-card study-card">
      <small>{FROM[pack.source]}{pack.author ? ` · ${pack.author}` : ""}</small>
      <a className="learn-link" href={pack.url} target="_blank" rel="noopener noreferrer">{pack.title}</a>
      {pack.state === "waiting" && <p role="status">Preparing your study material. You can use the app meanwhile.</p>}
      {pack.state === "needs-text" && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) onText(text);
          }}
        >
          <p>This link shows no readable text without signing in. Copy the caption, or write in a sentence what it is about.</p>
          <label>
            Caption or topic
            <textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} />
          </label>
          <button type="submit" className="primary">Use this text</button>
        </form>
      )}
      {pack.state === "ready" && (
        <>
          <p>{pack.summary}</p>
          {pack.points.length + pack.terms.length + pack.practice.length > 0 && (
            <details>
              <summary>Study it</summary>
              {pack.points.length > 0 && <><b>Key points</b><ul>{pack.points.map((point) => <li key={point}>{point}</li>)}</ul></>}
              {pack.terms.length > 0 && <><b>Words to know</b><ul>{pack.terms.map((term) => <li key={term.term}><b>{term.term}</b>: {term.meaning}</li>)}</ul></>}
              {pack.practice.length > 0 && <><b>Try it yourself</b><ul>{pack.practice.map((item) => <li key={item}>{item}</li>)}</ul></>}
              {pack.made === "ai" && <small className="note">Written by the AI on your phone; check anything important.</small>}
            </details>
          )}
          {pack.topics.length > 0 && pack.kind === "study" && (
            <div className="learn-chip-actions" aria-label="Follow these topics">
              {pack.topics.map((topic) => <button key={topic} type="button" onClick={() => onTopic(topic)}>+ {topic}</button>)}
            </div>
          )}
          {pack.kind === "place" && <a href={googleMapsUrl({ name: pack.title, lat: 0, lng: 0, town: "" })} target="_blank" rel="noopener noreferrer">Find it in Google Maps</a>}
          <div className="preview-actions">
            {pack.quiz.length > 0 && <button type="button" className="primary" onClick={onQuiz}>Quiz me</button>}
            {pack.kind === "study" && <button type="button" onClick={() => void onPlan()}>Plan 30 minutes</button>}
          </div>
        </>
      )}
      <button type="button" className="delete" onClick={() => (sure ? onDelete() : setSure(true))}>{sure ? "Really delete?" : "Delete"}</button>
    </article>
  );
}

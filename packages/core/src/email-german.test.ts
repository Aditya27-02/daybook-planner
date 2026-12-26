import { describe, expect, it } from "vitest";
import { detectJobEmailKind, extractEventWindowFromText, matchJobForEmail, parseEmailToProposals } from "./email.js";
import { readSignal } from "./phone.js";
import type { Job } from "./types.js";

const now = new Date("2026-12-23T12:00:00");
const job = (id: string, company: string, role: string, stage = "applied") => ({ id, kind: "career", company, role, stage, history: [] }) as Job;

describe("job mails as they arrive in Germany", () => {
  it.each([
    ["Einladung zum Vorstellungsgespräch", "Wir laden Sie herzlich ein.", "interview"],
    ["Ihre Bewerbung", "Gerne möchten wir Sie zu einem Kennenlerngespräch einladen.", "interview"],
    ["Ihre Bewerbung", "Leider können wir Ihnen keine positive Rückmeldung geben.", "rejected"],
    ["Ihre Bewerbung", "Wir haben uns für eine andere Kandidatin entschieden.", "rejected"],
    ["Eingangsbestätigung", "Vielen Dank für Ihre Bewerbung.", "applied"],
    ["Newsletter", "Neue Angebote im Januar", null],
  ])("%s", (subject, body, kind) => {
    expect(detectJobEmailKind(subject, body)).toBe(kind);
  });
  it.each([
    ["am 08.01.2027 um 14:00 Uhr", 2027, 0, 8, 14, 0], ["am 8.1. um 9 Uhr", 2027, 0, 8, 9, 0], ["am 8. Januar um 14:30 Uhr", 2027, 0, 8, 14, 30],
    ["8 January at 14:00", 2027, 0, 8, 14, 0], ["January 8 at 2:30pm", 2027, 0, 8, 14, 30], ["30 December at 10:00", 2026, 11, 30, 10, 0],
  ])("reads %s", (text, y, m, d, h, min) => {
    expect(extractEventWindowFromText(`Interview ${text}`, now)?.start).toBe(new Date(y as number, m as number, d as number, h as number, min as number).toISOString());
  });
  it("never picks a company by a part of a word, or by the role alone", () => {
    const jobs = [job("enz", "ENZ", "Analyst"), job("mira", "Mira GmbH", "Analyst"), job("zeta", "zeta SE", "Planner")];
    expect(matchJobForEmail(jobs, "Meeting about your application as Analyst", "Lea", "")).toBeUndefined();
    expect(matchJobForEmail(jobs, "Ihre Bewerbung bei zeta", "Karriere", "")?.id).toBe("zeta");
    expect(parseEmailToProposals({ subject: "Einladung zum Interview", from: "Muster Karriere", body: "am 08.01.2027 um 14:00 Uhr" }, jobs, now).proposals[0]).toMatchObject({ company: "Muster", stage: "interview", interviewAt: new Date(2027, 0, 8, 14).toISOString() });
  });
});

describe("Gmail notifications", () => {
  const mail = (title: string, text: string) => readSignal({ app: "com.google.android.gm", title, text, at: now.getTime() }, { "com.google.android.gm": "mail" });
  it("keeps only mails about applications", () => {
    expect(mail("Mira Recruiting", "Einladung zum Vorstellungsgespräch\nam 08.01.2027 um 14:00 Uhr")).toEqual({ type: "mail", about: "interview", from: "Mira Recruiting", subject: "Einladung zum Vorstellungsgespräch", body: "am 08.01.2027 um 14:00 Uhr" });
    expect(mail("Shop", "Ihre Rechnung\nSie haben 12,40 € bezahlt")).toBeNull();
    expect(mail("Paketdienst", "Ihr Paket\nLeider waren Sie nicht zu Hause.")).toBeNull();
  });
});

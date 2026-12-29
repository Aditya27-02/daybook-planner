import { describe, expect, it, vi } from "vitest";
import { parseWithFallback } from "./chat.js";
import { parseMoneyChatText } from "./money.js";

const now = new Date("2026-12-22T10:00:00Z");
const read = (text: string) => parseMoneyChatText(text, { now });
const chat = (text: string, model?: { parse: () => Promise<never> }) => parseWithFallback(text, model, now);

describe("money that comes in and money that goes out", () => {
  it.each([
    ["salary 2500 €", "salary"],
    ["received 2500 € salary", "salary"],
    ["2500 € salary", "salary"],
    ["my salary 2500 euros", "salary"],
    ["December salary 2500 €", "December salary"],
    ["salary for December 2500 €", "salary for December"],
    ["salary from Nordwerk 2500 €", "Nordwerk"],
    ["wage 100 €", "wage"],
    ["got my wages 100 €", "wages"],
    ["earned 50 euros", "earned"],
    ["earned 50 € for babysitting", "earned for babysitting"],
    ["received 20 € from mum", "mum"],
    ["got paid 2500 €", "got paid"],
    ["I got paid 2500 euros", "got paid"],
    ["refund 30 € for the shoes", "the shoes"],
    ["refund for the shoes 30 €", "the shoes"],
    ["got a refund of 30 € for the shoes", "the shoes"],
    ["30 € refund", "refund"],
    ["Gehalt 2500 €", "Gehalt"],
    ["2500 € Gehalt bekommen", "Gehalt"],
    ["Lohn erhalten 900 €", "Lohn"],
    ["Ich habe 20 € von Oma bekommen", "Oma"],
    ["bekommen 20 €", "bekommen"],
    ["50 € erhalten", "erhalten"],
  ])("reads %s as money in", async (text, shop) => {
    expect(read(text)).toMatchObject({ kind: "refund", shop, category: "Income / Refund" });
    expect(await chat(text)).toMatchObject({ type: "create-money-entry", kind: "refund", shop });
  });

  it.each([
    ["paid 2500 € salary", "salary"],
    ["salary for the cleaner 50 €", "salary for the cleaner"],
    ["50 € wage for the gardener", "wage for the gardener"],
    ["paid wages 80 €", "wages"],
    ["Lohn für die Putzfrau 50 €", "Lohn für die Putzfrau"],
    ["50 € Gehalt für die Reinigungskraft bezahlt", "Gehalt für die Reinigungskraft"],
    ["bezahlt 20 €", "bezahlt"],
    ["20 € bezahlt", "bezahlt"],
    ["Miete 500 € bezahlt", "Miete"],
    ["Ich habe 50 € Lohn bezahlt", "Lohn"],
    ["paid 12 € at Aldi", "Aldi"],
  ])("reads %s as money out", async (text, shop) => {
    expect(read(text)).toMatchObject({ kind: "expense", shop });
    expect(await chat(text)).toMatchObject({ type: "create-money-entry", kind: "expense", shop });
  });

  it("keeps the day", () => {
    for (const text of ["salary 2500 € yesterday", "gestern 2500 € Gehalt bekommen", "received 2500 € on 21.12."]) {
      expect(read(text)).toMatchObject({ kind: "refund", date: "2026-12-21" });
    }
  });

  it.each([
    "got 20 € from mum",
    "received invoice 50 €",
    "Paket bekommen 20 €",
    "salary not received 2500 €",
    "salary for Anna 500 €",
    "Rechnung erhalten 40 €",
    "Miete 500 € noch nicht bezahlt",
  ])("asks about %s", async (text) => {
    const model = { parse: vi.fn() };
    expect(read(text)).toBeNull();
    const action = await chat(text, model);
    expect(model.parse).not.toHaveBeenCalled();
    expect(action).toMatchObject({
      type: "clarify",
      question: "Did you get this or pay it?",
      choices: [
        { label: "I got it", action: { type: "create-money-entry", kind: "refund" } },
        { label: "I paid it", action: { type: "create-money-entry", kind: "expense" } },
      ],
    });
  });

  it.each(["remind me to ask about my salary 2500 € tomorrow", "call mum about salary", "did I get my salary of 2500 €?"])(
    "does not take %s for money that moved",
    async (text) => {
      expect(read(text)).toBeNull();
      const action = await chat(text);
      expect(action.type).not.toBe("create-money-entry");
      expect(action).not.toMatchObject({ question: "Did you get this or pay it?" });
    },
  );
});

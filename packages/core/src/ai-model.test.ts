import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCAL_AI_MODEL_ID,
  LOCAL_AI_MODELS,
  buildLocalAiPrompt,
  checkAiModel,
  modelFit,
  modelsFromHub,
  parseModelLink,
  recommendedModel,
  tidyModelAction,
  calculateDownloadPercent,
  containsSensitiveModelExcludedTopic,
  emptyLocalAiModelState,
  extractJsonObjectFromModelOutput,
  findCatalogModel,
  findCatalogModelByFileNameOrSize,
  formatBytesHuman,
  formatLocalAiErrorMessage,
  hasEnoughStorageForModel,
  isValidLocalAiModelState,
  selectPromptExamples,
} from "./ai-model.js";
import { parseWithFallback, parseWithFallbackDetailed } from "./chat.js";
import { makeTask } from "./index.js";

describe("local AI model catalog and helpers", () => {
  it("pins every listed model, with Gemma 4 E4B as the default", () => {
    expect(LOCAL_AI_MODELS).toHaveLength(3);
    expect(findCatalogModel(DEFAULT_LOCAL_AI_MODEL_ID)).toMatchObject({ name: "Gemma 4 E4B", isDefault: true });
    for (const model of LOCAL_AI_MODELS) {
      expect(model.url).toMatch(/^https:\/\/huggingface\.co\/[\w./-]+\/resolve\/[0-9a-f]{40}\//);
      expect(model.url.endsWith(model.fileName)).toBe(true);
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const gemma = findCatalogModel("gemma-4-e2b");
    expect(gemma).toMatchObject({
      id: "gemma-4-e2b",
      name: "Gemma 4 E2B",
      licence: "Apache-2.0",
      sizeBytes: 2481831936,
      sha256:
        "3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415",
      isDefault: false,
    });
    expect(gemma?.url).toContain(
      "c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm",
    );

    const qwen = findCatalogModel("qwen3-0.6b");
    expect(qwen).toMatchObject({
      id: "qwen3-0.6b",
      name: "Qwen3 0.6B",
      licence: "Apache-2.0",
      sizeBytes: 613722264,
      sha256:
        "c5f39b4191926786c3e6668b62af4d6eb15248dfc7a5348252a9b406f33f2108",
      isDefault: false,
    });
    expect(qwen?.url).toContain(
      "8d42ab5f1db14cad987fac57aeb17d070f9e180d/Qwen3-0.6B.litertlm",
    );

    expect(findCatalogModelByFileNameOrSize("Qwen3-0.6B.litertlm")?.id).toBe(
      "qwen3-0.6b",
    );
    expect(findCatalogModelByFileNameOrSize("renamed.litertlm", 2481831936)?.id).toBe(
      "gemma-4-e2b",
    );
  });

  it("checks free storage with headroom and formats sizes clearly", () => {
    expect(hasEnoughStorageForModel(200_000_000, 613_722_264)).toBe(false);
    expect(hasEnoughStorageForModel(613_722_264, 613_722_264)).toBe(false);
    expect(
      hasEnoughStorageForModel(613_722_264 + 256 * 1024 * 1024, 613_722_264),
    ).toBe(true);
    expect(hasEnoughStorageForModel(null, 613_722_264)).toBe(true);
    expect(formatBytesHuman(2481831936)).toBe("2.31 GB");
    expect(formatBytesHuman(613722264)).toBe("585 MB");
    expect(formatBytesHuman(null)).toBe("Unknown");
    expect(calculateDownloadPercent(300, 1000)).toBe(30);
    expect(calculateDownloadPercent(2000, 1000)).toBe(100);
    expect(calculateDownloadPercent(0, 0)).toBe(0);
  });

  it("validates model state and formats clear errors", () => {
    expect(isValidLocalAiModelState(emptyLocalAiModelState(5000))).toBe(true);
    expect(isValidLocalAiModelState({ phase: "bogus" })).toBe(false);
    expect(
      isValidLocalAiModelState({
        ...emptyLocalAiModelState(0),
        bytesDownloaded: -1,
      }),
    ).toBe(false);
    expect(formatLocalAiErrorMessage("hash_mismatch")).toContain("deleted");
    expect(formatLocalAiErrorMessage("no_space")).toContain("storage");
  });

  it("selects at most 5 relevant examples and excludes sensitive fields from prompts", () => {
    const memory = [
      { input: "alpha one", title: "Alpha task", minutes: 10 },
      { input: "beta two", title: "Beta task", minutes: 15 },
      { input: "water plants balcony", title: "Water plants", minutes: 15 },
      { input: "gamma three", title: "Gamma task", minutes: 20 },
      { input: "delta four", title: "Delta task", minutes: 25 },
      { input: "epsilon five", title: "Epsilon task", minutes: 30 },
      { input: "zeta six", title: "Zeta task", minutes: 35 },
    ];
    const picked = selectPromptExamples(memory, "please water the balcony");
    // Unrelated lessons are left out.
    expect(picked).toHaveLength(1);
    expect(selectPromptExamples(Array.from({ length: 9 }, (_, i) => ({ input: `water pot ${i}`, title: "Water", minutes: 5 })), "water")).toHaveLength(5);
    expect(picked[0].title).toBe("Water plants");

    const prompt = buildLocalAiPrompt("water balcony", {
      todayIso: "2026-12-22",
      timeZone: "Europe/Berlin",
      examples: picked,
      tasks: [
        { id: "t1", title: "Call mum", done: false, locked: true },
        { id: "t2", title: "Read", done: false },
      ],
    });
    expect(prompt).toContain("Today: 2026-12-22");
    expect(prompt).toContain("Time zone: Europe/Berlin");
    expect(prompt).toContain("Allowed actions schema:");
    expect(prompt).toContain("forbidden");
    expect(prompt).toContain("Water plants");
    expect(prompt).toContain("Call mum");
  });

  it("extracts JSON objects safely from raw text and fenced responses", () => {
    expect(
      extractJsonObjectFromModelOutput('{"type":"create-task","title":"X","minutes":10}'),
    ).toEqual({ type: "create-task", title: "X", minutes: 10 });
    expect(
      extractJsonObjectFromModelOutput(
        'Here is the JSON:\n```json\n{"type":"query-open"}\n```',
      ),
    ).toEqual({ type: "query-open" });
    expect(
      extractJsonObjectFromModelOutput(
        'Result: {"type":"create-task","title":"A {b}","minutes":15} done.',
      ),
    ).toEqual({ type: "create-task", title: "A {b}", minutes: 15 });
    expect(extractJsonObjectFromModelOutput("not json")).toBeNull();
  });

  it("uses rules first and calls the model ONLY on unrecognized safe sentences", async () => {
    const calls: { input: string; examples?: unknown; context?: unknown }[] = [];
    const model = {
      parse: async (input: string, examples?: unknown, context?: unknown) => {
        calls.push({ input, examples, context });
        if (/balcony greens/i.test(input)) {
          return JSON.stringify({
            type: "create-task",
            title: "Water balcony plants",
            minutes: 15,
          });
        }
        if (/sneaky action/i.test(input)) {
          return { type: "delete-task", taskId: "t1" };
        }
        if (/sneaky cashflow/i.test(input)) {
          return {
            type: "create-money-entry",
            kind: "expense",
            amountMinor: 500,
            currency: "EUR",
            date: "2026-12-22",
            shop: "Shop",
            category: "Other",
            confidence: "high",
            confidenceReasons: [],
          };
        }
        return "garbled output";
      },
    };
    const now = new Date("2026-12-22T10:55:00Z");
    const task = makeTask("Call mum", 20);
    const memory = [
      { input: "prep", title: "Review CV", minutes: 25 },
    ];

    // Rules handle these — model MUST NOT be called.
    const ruleRes = await parseWithFallbackDetailed(
      "add Gym 45m",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(ruleRes.source).toBe("rules");
    expect(ruleRes.action.type).toBe("create-task");
    expect(calls).toHaveLength(0);

    // Memory handles this — model MUST NOT be called.
    const memRes = await parseWithFallbackDetailed(
      "prep",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(memRes.source).toBe("memory");
    expect(memRes.action).toMatchObject({
      type: "create-task",
      title: "Review CV",
      minutes: 25,
    });
    expect(calls).toHaveLength(0);

    // Sensitive topics (money, health, location) never reach the model.
    expect(containsSensitiveModelExcludedTopic("how much did I spend?")).toBe(true);
    expect(containsSensitiveModelExcludedTopic("my heart rate today")).toBe(true);
    expect(containsSensitiveModelExcludedTopic("check my GPS location")).toBe(true);
    await parseWithFallback(
      "check my heart rate reading",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    await parseWithFallback(
      "what is my account balance in EUR",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    await parseWithFallback(
      "tell me my current location coordinates",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(calls).toHaveLength(0);

    // Unrecognized safe sentence goes to the model with date/zone/examples.
    const modelRes = await parseWithFallbackDetailed(
      "balcony greens need tending",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(modelRes.source).toBe("model");
    expect(modelRes.action).toEqual({
      type: "create-task",
      title: "Water balcony plants",
      minutes: 15,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].examples).toEqual([]); // "prep" has nothing to do with balcony greens
    expect(calls[0].context).toEqual({
      todayIso: "2026-12-22",
      timeZone: "Europe/Berlin",
    });

    // Forbidden action types from model fall back to the buttons.
    const delFallback = await parseWithFallbackDetailed(
      "sneaky action phrase",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(delFallback.source).toBe("rules");
    expect(delFallback.action).toMatchObject({
      type: "clarify",
      offerFallback: "sneaky action phrase",
    });

    const moneyFallback = await parseWithFallbackDetailed(
      "sneaky cashflow phrase",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(moneyFallback.source).toBe("rules");
    expect(moneyFallback.action).toMatchObject({
      type: "clarify",
      offerFallback: "sneaky cashflow phrase",
    });

    // Bad output falls back to the buttons.
    const badFallback = await parseWithFallbackDetailed(
      "totally unknown words",
      model,
      now,
      memory,
      [task],
      "Europe/Berlin",
    );
    expect(badFallback.source).toBe("rules");
    expect(badFallback.action).toMatchObject({
      type: "clarify",
      offerFallback: "totally unknown words",
    });
  });
});

describe("changing the model", () => {
  const GB = 1024 ** 3;
  it("recommends the strongest model the phone's memory can hold", () => {
    expect(recommendedModel(10.8 * GB).id).toBe("gemma-4-e4b"); // S26 Ultra with 12 GB
    expect(recommendedModel(7.2 * GB).id).toBe("gemma-4-e2b");
    expect(recommendedModel(3 * GB).id).toBe("qwen3-0.6b");
    expect(modelFit(12.1e9, 10.8 * GB)).toBe("too-big"); // gpt-oss-20b
    expect(modelFit(6.88e9, 10.8 * GB)).toBe("too-big"); // Gemma 4 12B
  });

  it("reads model links and builds checked downloads from the public listing", () => {
    expect(parseModelLink("https://huggingface.co/litert-community/Qwen3.5-4B")).toEqual({ repo: "litert-community/Qwen3.5-4B" });
    expect(parseModelLink("https://huggingface.co/a/b/blob/main/m.litertlm?x=1")).toEqual({ repo: "a/b", file: "m.litertlm" });
    for (const bad of ["https://example.com/a/b", "http://huggingface.co/a/b", "https://huggingface.co.evil.com/a/b", "https://huggingface.co/../b", "hello"]) {
      expect(parseModelLink(bad)).toBeNull();
    }
    const sha = "a".repeat(40);
    const file = (rfilename: string, size: number) => ({ rfilename, size, lfs: { sha256: "b".repeat(64) } });
    const listing = { sha, cardData: { license: "apache-2.0" }, siblings: [file("big.litertlm", 9), file("m_NPU.litertlm", 2), file("m-web.litertlm", 2), file("small.litertlm", 5), file("../up.litertlm", 5), { rfilename: "README.md" }] };
    const found = modelsFromHub("a/b", listing);
    expect(found.map((model) => model.fileName)).toEqual(["small.litertlm", "big.litertlm"]);
    expect(found[0]).toMatchObject({ url: `https://huggingface.co/a/b/resolve/${sha}/small.litertlm`, licence: "apache-2.0" });
    expect(modelsFromHub("a/b", { ...listing, gated: "auto" })).toEqual([]);
  });

  it("turns the model's local times into exact ones and refuses nonsense", () => {
    const context = { timeZone: "Europe/Berlin", now: new Date("2026-12-22T09:00:00Z"), taskIds: ["t1"] };
    expect(tidyModelAction({ type: "create-task", title: "Plants", minutes: 20, fixedStart: "2026-12-23T18:00Z", deadline: null }, context)).toEqual({
      type: "create-task", title: "Plants", minutes: 20, fixedStart: "2026-12-23T17:00:00.000Z", fixedEnd: "2026-12-23T17:20:00.000Z",
      scheduledDate: "2026-12-23", locked: true, createReminder: true,
    });
    expect(tidyModelAction({ type: "create-event", title: "Coffee", start: "2026-12-24T15:30" }, context)).toMatchObject({ end: "2026-12-24T15:30:00.000Z" });
    expect(tidyModelAction({ type: "move-task", taskId: "t1", scheduledDate: "2026-12-26" }, context)).toMatchObject({ deadline: "2026-12-26T22:59:00.000Z" });
    expect(tidyModelAction({ type: "complete-task", taskId: "invented" }, context)).toBeNull();
    expect(tidyModelAction({ type: "create-task", title: "Old", fixedStart: "2020-01-01T10:00" }, context)).toBeNull();
    expect(tidyModelAction({ type: "create-task", title: "No day", fixedStart: "2027-02-30T10:00" }, context)).toBeNull();
  });

  it("scores a model on the same made-up sentences", async () => {
    const answers: Record<string, unknown> = {
      plants: { type: "create-task", title: "Water plants", fixedStart: "2026-12-23T18:00" },
      Lena: { type: "create-event", title: "Coffee with Lena", start: "2026-12-24T15:30" },
      passport: { type: "create-task", title: "Renew passport", deadline: "2026-12-24" },
      laundry: { type: "complete-task", taskId: "t1" },
      gym: { type: "move-task", taskId: "t2", scheduledDate: "2026-12-26" },
      anything: { type: "query-day", date: "2026-12-26" },
      Krankenkasse: { type: "create-task", title: "Krankenkasse anrufen", scheduledDate: "2026-12-24" },
      purple: { type: "clarify", question: "What do you mean?" },
    };
    const good = await checkAiModel(async (_prompt, text) => JSON.stringify(Object.entries(answers).find(([key]) => text.includes(key))?.[1] ?? {}));
    expect(good).toMatchObject({ right: 8, total: 8 });
    expect(await checkAiModel(async () => "sorry")).toMatchObject({ right: 0, total: 8 });
  });

  it("keeps learned wordings, with the new day, whatever the model is", async () => {
    const memory = [{ input: "balcony greens tomorrow at 5pm", title: "Water plants", minutes: 15 }, { input: "sam sync monday 10:00", title: "Meeting with Sam", minutes: 45, event: true }];
    const now = new Date("2026-12-22T10:00:00Z");
    const said = (text: string) => parseWithFallbackDetailed(text, undefined, now, memory, [], "Europe/Berlin");
    expect(await said("balcony greens tomorrow at 5pm")).toMatchObject({ source: "memory", action: { title: "Water plants", fixedStart: "2026-12-23T16:00:00.000Z", fixedEnd: "2026-12-23T16:15:00.000Z" } });
    expect(await said("balcony greens friday at 3pm")).toMatchObject({ source: "memory", action: { title: "Water plants", fixedStart: "2026-12-25T14:00:00.000Z" } });
    expect(await said("sam sync thursday 10:00")).toMatchObject({ source: "memory", action: { type: "create-event", title: "Meeting with Sam", start: "2026-12-24T09:00:00.000Z", end: "2026-12-24T09:45:00.000Z" } });
  });
});

describe("learning by example", () => {
  it("shows only related lessons and keeps the taught length", async () => {
    const memory = [{ input: "greens on the balcony look sad", title: "Water plants", minutes: 15 }, { input: "sync with the boss man", title: "Meeting with Karim", minutes: 45, event: true }];
    const ask = async (text: string, answer: object) => {
      let seen: unknown;
      const model = { parse: async (_text: string, examples?: unknown) => ((seen = examples), JSON.stringify(answer)) };
      return { ...(await parseWithFallbackDetailed(text, model, new Date("2026-12-22T10:00:00Z"), memory, [], "Europe/Berlin")), seen };
    };
    expect(await ask("those balcony greens are sad again, wednesday", { type: "create-task", title: "Water plants", minutes: 30, scheduledDate: "2026-12-23" })).toMatchObject({ seen: [memory[0]], action: { minutes: 15 } });
    expect(await ask("boss man wants to sync monday at 11", { type: "create-event", title: "Meeting with Karim", start: "2026-12-28T11:00" })).toMatchObject({ seen: [memory[1]], action: { end: "2026-12-28T10:45:00.000Z" } });
  });
});

import { categoryFromAi, type AskAi } from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";

/**
 * Asks the AI on the phone. It has no internet access of its own, so it may see
 * your own data. Background work waits for its turn; the chat always goes first.
 */
export function createPhoneAi(bridge: DaybookNativeBridge | undefined, userAgent: string): AskAi | undefined {
  if (!/Android/i.test(userAgent) || typeof bridge?.parseWithLlm !== "function") return undefined;
  let background: Promise<unknown> = Promise.resolve();
  return (question, onText) => {
    const run = async () => {
      const stream = onText && bridge.addListener ? crypto.randomUUID() : undefined;
      const ear = stream ? await bridge.addListener!("aiText", (event) => { if (event.id === stream) onText!(event.text); }) : undefined;
      try {
        const { output } = await bridge.parseWithLlm({ ...question, ...(stream ? { stream } : {}), patient: true, text: "", memory: [], tasks: [] });
        return output;
      } finally {
        void ear?.remove();
      }
    };
    if (!question.patient) return run();
    const mine = background.then(run, run);
    background = mine.catch(() => undefined);
    return mine;
  };
}

export async function phoneAiReady(bridge: DaybookNativeBridge | undefined): Promise<boolean> {
  try {
    const status = await bridge?.getLlmStatus();
    return Boolean(status?.available && status.modelInstalled);
  } catch {
    return false;
  }
}

const KNOWN = "daybook.shop-categories.v1";
/** Asked once per shop, then remembered. */
export async function askShopCategory(ask: AskAi | undefined, shop: string, categories: readonly string[]): Promise<string | undefined> {
  const key = shop.trim().toLowerCase();
  if (!ask || !key) return undefined;
  let known: Record<string, string> = {};
  try {
    known = JSON.parse(localStorage.getItem(KNOWN) ?? "{}") as Record<string, string>;
  } catch {
    // Start again with an empty list.
  }
  if (Object.hasOwn(known, key)) return categories.includes(known[key]) ? known[key] : undefined;
  try {
    const found = (await categoryFromAi(ask, shop, categories)) ?? "";
    localStorage.setItem(KNOWN, JSON.stringify(Object.fromEntries([...Object.entries(known).slice(-199), [key, found]])));
    return found || undefined;
  } catch {
    return undefined;
  }
}

import { moneyCodes, plainRupees } from "./region.js";

/** A sentence about money that may have come in. `amount` and `day` are as written. */
export type IncomeSentence = {
  direction: "in" | "out" | "unclear";
  amount: string;
  /** Who or what it was from or for. */
  about: string;
  day: string;
};

const INCOME_WORD = /\b(?:salary|wages?|earned|received|got paid|refund|gehalt|lohn|erstattung|bekommen|erhalten|bezahlt|gezahlt)\b/i;
const NEGATED = /\b(?:not|never|nicht|noch|kein\w*)\b|n['’]t\b/i;
const GOT_FROM = /^(?:i )?(?:just )?got #.* from /i;
// To-dos, questions and plans are not money that has already moved.
const NOT_A_PAYMENT =
  /^(?:remind|remember|call|send|ask|note|add|pay|check|buy|email|how|what|when|did|do|does|is)\b|\b(?:tomorrow|morgen|next|meeting|termin)\b|\?$/i;
const WEEKDAY = "(?:on |last )(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const DATE = "(?:on|am) (?:\\d{1,2}\\.\\d{1,2}\\.(?:\\d{2,4})?|\\d{4}-\\d{2}-\\d{2})";
const DAY = new RegExp(`(?:^| )(today|yesterday|heute|gestern|${WEEKDAY}|${DATE})(?= |$)`, "i");

// The money rules already read these.
const SHORT_FORM = /^(?:spent|paid|refund) # (?:at|from|for|on|to|bei|von|in|für) /i;

// In the shapes below, # stands for the amount.
const NOUN = "(?:salary|wages?|gehalt|lohn|erstattung|refund)";
const MY = "(?:(?:my|a|an|the|mein|meine|meinen) )?";
const MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december|januar|februar|märz|mai|juni|juli|oktober|dezember)";
const FROM = "(?: (?:from|von) [^#]+)?";
const shapes = (...list: string[]) => list.map((shape) => new RegExp(`^(?:(?:i(?:'ve|’ve| have)?|ich(?: habe)?|habe|hab) )?(?:just )?${shape}$`, "i"));

const MONEY_IN = shapes(
  `${MY}(?:${MONTH} )?${NOUN}(?: of)? #${FROM}`,
  `# (?:${MONTH} )?${NOUN}${FROM}`,
  `${MY}${NOUN}${FROM} #`,
  `(?:# )?${MY}${NOUN} (?:for|für) ${MONTH}(?: #)?`,
  `${MY}${NOUN} # (?:for|für) ${MONTH}`,
  `(?:received|earned|got paid)(?: my| a)?(?: ${NOUN}(?: of)?)? #(?: ${NOUN})?(?: (?:from|for|as) [^#]+)?`,
  `got ${MY}(?:${NOUN}(?: of)? #|# ${NOUN})(?: (?:from|for) [^#]+)?`,
  `(?:# (?:received|earned)|${MY}${NOUN} (?:received|earned) #)`,
  `${MY}refund (?:# (?:for|on) [^#]+|(?:for|on) [^#]+ #)`,
  `# refund (?:for|on) [^#]+`,
  `(?:${MY}(?:gehalt|lohn|erstattung) )?(?:von [^#]+ )?# (?:(?:gehalt|lohn|erstattung) )?(?:von [^#]+ )?(?:bekommen|erhalten)`,
  `(?:gehalt|lohn) (?:bekommen|erhalten) #`,
  `(?:bekommen|erhalten) #(?: (?:gehalt|lohn))?${FROM}`,
);

const HELPER =
  "(?:cleaner|babysitter|babysitterin|nanny|gardener|tutor|maid|cook|driver|putzfrau|putzhilfe|reinigungskraft|haushaltshilfe|gärtner|nachhilfe|handwerker)";
const WAGE = "(?:salary|wages?|gehalt|lohn)";
const FOR_HELPER = `(?:for|to|für|an) (?:(?:the|my|our|a|die|den|der|unsere?|meine?n?) )?${HELPER}`;

const MONEY_OUT = shapes(
  "(?:paid|spent|bezahlt|gezahlt) (?:(?!(?:back|received|refund)\\b)[^#]+ )?#(?: (?!(?:back|received)\\b)[^#]+)?",
  "(?:(?!.*\\b(?:bekommen|erhalten|received|got)\\b)[^#]+ )?# (?:(?:salary|wages?|gehalt|lohn) )?(?:bezahlt|gezahlt|ausgegeben)",
  `(?:# )?${WAGE} ${FOR_HELPER}(?: #)?(?: (?:bezahlt|gezahlt))?`,
  `${WAGE} # ${FOR_HELPER}`,
);

/** What the sentence is from or for: "from Acme", a refunded thing, or else all its words. */
function subject(body: string): string {
  const from = /\b(?:from|von) ([^#]+?)(?= #| bekommen| erhalten|$)/i.exec(body);
  const refunded = /\brefund\b.*?\b(?:for|on) ([^#]+?)(?= #|$)/i.exec(body);
  const words = from?.[1] ?? refunded?.[1] ?? body.replace("#", " ");
  // "received salary" is about the salary; a bare "bezahlt" stays as it is.
  const aboutPay = new RegExp(`\\b${NOUN}\\b`, "i").test(words);
  const named = aboutPay ? words.replace(/(?<!\p{L})(?:received|earned|got|paid|spent|bekommen|erhalten|bezahlt|gezahlt)(?!\p{L})/giu, "") : words;
  return named
    .trim()
    .replace(/ (?:bezahlt|gezahlt)$/i, "")
    .replace(/^\s*(?:(?:i(?:'ve|’ve| have)?|ich(?: habe)?|habe|hab) )?(?:just )?(?:(?:my|a) )?/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Reads which way money went, without guessing. Null for every other sentence. */
export function readIncome(input: string): IncomeSentence | null {
  const text = plainRupees(input.trim()).replace(/\beuros?\b/gi, "EUR").replace(/\s+/g, " ").replace(/(?<!\d\.\d{1,2})[.!]+$/, "");
  if (text.length > 300) return null;
  const codes = `(?:€|\\$|£|₹|${moneyCodes()})`;
  const amounts = text.match(new RegExp(`${codes} ?\\d(?:[\\d.,]*\\d)?|\\d(?:[\\d.,]*\\d)? ?${codes}(?!\\p{L})`, "giu"));
  if (amounts?.length !== 1) return null;
  const day = DAY.exec(text)?.[1] ?? "";
  const body = text.replace(amounts[0], "#").replace(DAY, "").trim();
  if (SHORT_FORM.test(body)) return null;
  if (!(INCOME_WORD.test(body) || GOT_FROM.test(body)) || NOT_A_PAYMENT.test(body)) return null;
  const clear = (list: RegExp[]) => !NEGATED.test(body) && list.some((shape) => shape.test(body));
  const direction = clear(MONEY_OUT) ? "out" : clear(MONEY_IN) ? "in" : "unclear";
  return { direction, amount: amounts[0], about: subject(body), day };
}

/** The sentence in the short form that the money rules read. */
export function moneySentence({ amount, about, day }: IncomeSentence, direction: "in" | "out"): string {
  return [direction === "in" ? "refund" : "spent", amount, direction === "in" ? "from" : "on", about, day].filter(Boolean).join(" ");
}

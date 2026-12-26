/** Reads the parts of a letter or a picture of a mail that a person looks for:
 *  who wrote, where it is, which job it is about. Text is data, never an instruction. */

/** Words an app draws around a mail; they end up in a screenshot's text. */
const SCREEN =
  /^(?:.{0,3}\s*)?(?:to me|an mich)(?:\s*[v˅⌄>⯆]?)$|^(?:translat(?:e|ing|ed)\b.{0,30}|übersetz\w*.{0,30}|show original|reply(?: all)?|forward|antworten|allen antworten|weiterleiten|inbox|posteingang)$/i;

/** A screenshot's text without the buttons and stray letters around the mail. */
export function tidyScreenText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !SCREEN.test(line) && !/^(?:[^\p{L}\d]*[\p{L}\d]?[^\p{L}\d]*)$/u.test(line.replace(/\s/g, "")) )
    .join("\n")
    .trim();
}

export type Address = { street: string; postcode: string; town: string; text: string; /** Where it stood, for cutting it out. */ index: number; length: number; companyOnly: boolean };

const ADDRESS =
  /(\p{Lu}[\p{L}.'’-]*(?:[ ][\p{L}.'’-]+){0,4}[ ]\d{1,4}(?:[ ]?[a-zA-Z](?!\p{L}))?(?:[-/]\d{1,4})?)[ ]*(?:,|\n|[ ][-–|·])\s*(?:D-)?(\d{5})[ ]+(\p{Lu}[\p{L}.-]*(?:[ ](?:am|an der|im|in|bei|ob der|vor der|\(?[A-Z]\p{Ll}[\p{L}.-]*\)?)){0,3})/gu;

const STATES =
  "Andhra Pradesh|Arunachal Pradesh|Assam|Bihar|Chhattisgarh|Goa|Gujarat|Haryana|Himachal Pradesh|Jharkhand|Karnataka|Kerala|Madhya Pradesh|Maharashtra|Manipur|Meghalaya|Mizoram|Nagaland|Odisha|Punjab|Rajasthan|Sikkim|Tamil Nadu|Telangana|Tripura|Uttar Pradesh|Uttarakhand|West Bengal|MH|KA|TN|WB|UP|TS|AP|GJ|RJ|DL|HR|KL";
/** "12, Muster Road, Kothrud, Pune 411038": India's PIN comes last and has six digits. */
const INDIAN = new RegExp(
  String.raw`((?:(?:no\.?|plot(?: no\.?)?|flat(?: no\.?)?|shop(?: no\.?)?|h\.? ?no\.?|#)\s*)?\d{1,4}[a-z]?(?:[/-]\d{1,4}[a-z]?)?,?[ ]+(?=\p{L})[^\n,\d]{3,60}(?:\s*[,\n]\s*[^\n,]{2,40}){0,3}?)\s*[,\n]\s*(\p{L}[\p{L} ]{2,30}?)(?:\s*,\s*(?:${STATES}))?\s*[-–,]?\s*(?:pin(?:code)?:?\s*)?([1-8]\d{2}\s?\d{3})(?!\d)`,
  "giu",
);

/** German postal addresses. One under "Hotelanschrift" or "Arbeitsort" beats the company's own. */
export function findAddress(text: string): Address | null {
  const found = [...text.matchAll(ADDRESS)].map((match): Address => {
    const before = text.slice(Math.max(0, match.index - 160), match.index);
    const label = [...before.matchAll(/\b(\p{L}*(?:anschrift|adresse|sitz)|arbeitsort|standort|treffpunkt|ort|address|location|office)\b/giu)].at(-1)?.[1] ?? "";
    const town = match[3].replace(/\s+(?:Germany|Deutschland)$/i, "").trim();
    const street = match[1].trim();
    return {
      street, postcode: match[2], town, text: `${street}, ${match[2]} ${town}`,
      index: match.index, length: match[0].length,
      companyOnly: /^(?:firmen|rechnungs|post|gesch[äa]fts)|sitz$/i.test(label),
    };
  });
  for (const match of text.matchAll(INDIAN)) {
    const [street, town, postcode] = [match[1].replace(/\s*[,\n]\s*/g, ", ").trim(), match[2].trim(), match[3].replace(/\s/g, "")];
    found.push({ street, postcode, town, text: `${street}, ${town} ${postcode}`, index: match.index, length: match[0].length, companyOnly: false });
  }
  return found.find((address) => !address.companyOnly) ?? found[0] ?? null;
}

const LEGAL = /\b(?:gmbh|mbh|ag|kg|kgaa|ohg|ug|e\.\s?v\.|e\.\s?k\.|ltd|inc|gbr)(?!\p{L})/iu;
const HOUSE =
  /\b(?:hotel|hostel|restaurant|caf[eé]|bistro|bar|klinik\w*|krankenhaus|praxis|apotheke|universit[äa]t|university|hochschule|institut\w*|b[äa]ckerei|verlag|museum|schule|kita|agentur|studio|group|gruppe|markt)(?!\p{L})|\p{L}{3,}(?:hotel|restaurant|klinik|praxis|b[äa]ckerei|markt)(?!\p{L})/iu;
const GREETING = /(?:mit (?:freundlichen|besten|herzlichen) gr[üu](?:ß|ss)en|(?:viele|beste|liebe|herzliche|freundliche) gr[üu](?:ß|ss)e|(?:kind|best|warm) regards|yours sincerely|sincerely)/iu;

/** The company in the signature: its everyday name before its legal one. */
export function findSender(text: string): string | null {
  const greeting = GREETING.exec(text);
  if (!greeting) return null;
  const lines = text
    .slice(greeting.index + greeting[0].length)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 2 && line.length < 80 && !/@|www\.|https?:|\+?\d[\d /-]{6,}|\d{5}|(?:anschrift|adresse)\b/i.test(line) && !/^(?:herr|frau|mr|mrs|ms)\b/i.test(line))
    .slice(0, 20);
  const named = lines.find((line) => HOUSE.test(line) && !LEGAL.test(line)) ?? lines.find((line) => LEGAL.test(line));
  return named ? named.replace(/^[^\p{L}\d]+|[^\p{L}\d.)]+$/gu, "") : null;
}

/** The words left when the address and the legal name are taken out of a message. */
export function withoutAddress(text: string, address: Address): string {
  const rest = text.slice(0, address.index) + text.slice(address.index + address.length).replace(/^[\s,–|-]*(?:germany|deutschland|india)\b/i, "");
  const lines = rest.split("\n").map((line) => line.trim().replace(/[\s,–-]+$/, "").replace(/\s+(?:in|at|on|an der|in der)$/i, "")).filter(Boolean);
  return lines.filter((line, i) => i === 0 || !LEGAL.test(line)).join(" ");
}

const CASUAL = /\b(?:housekeeping|reinigung\w*|cleaning|cleaner|kellner\w*|waiter|waitress|k[üu]che\w*|kitchen|barista|kasse|kassierer\w*|lager\w*|warehouse|aushilf\w*|minijob\w*|mini-job|nebenjob|servicekraft|verk[äa]ufer\w*|regal\w*)(?!\p{L})/iu;
export const jobKindFor = (role: string): "casual" | "phd" | "career" => (CASUAL.test(role) ? "casual" : /\b(?:phd|promotion|doktorand\w*)\b/i.test(role) ? "phd" : "career");

/** "eine Tätigkeit in unserem Housekeeping-Team" is about Housekeeping. */
export function findRole(text: string): string | null {
  const flat = text.replace(/\s+/g, " ");
  const match =
    /\b(?:stelle|position|t[äa]tigkeit|bewerbung|job|role|ausbildung|praktikum)\s+(?:als|as(?: an?)?|zum|zur|zur\/zum)\s+(\p{L}[\p{L}/ -]{2,50}?)(?=\s*(?:\(|[.,;:!?]|\b(?:in|bei|at|an|und|and|im|für|for|ist|is|haben|eingegangen|erhalten)\b)|$)/iu.exec(flat) ??
    /\b(?:in|im|for)\s+(?:unserem|unserer|dem|der|our|the)?\s*(\p{Lu}[\p{L}]{2,30})[ -]?team\b/iu.exec(flat);
  return match ? match[1].trim().slice(0, 60) : null;
}

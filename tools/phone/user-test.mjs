/**
 * Uses the installed app the way a person does: real taps, the real keyboard, the real back
 * button, closing and opening, turning the phone. Looks at what is on the screen afterwards.
 *
 *   node tools/phone/user-test.mjs <adb> <folder for pictures>      a phone or a pretend phone
 *   node tools/phone/user-test.mjs browser <folder> [address]       the same story in a browser
 *
 * It types made-up data, so never run it on a phone somebody really uses.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [adb, folder, address = "http://127.0.0.1:4179"] = process.argv.slice(2);
if (!adb || !folder) throw new Error("Say which adb and which folder.");
mkdirSync(folder, { recursive: true });
const APP = "app.daybook.personal";
const inBrowser = adb === "browser";
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (...args) => execFileSync(adb, args, { encoding: "utf8", maxBuffer: 64e6, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
const shell = (command) => run("shell", command);
const calm = (work, otherwise = "") => {
  try {
    return work();
  } catch {
    return otherwise;
  }
};
if (!inBrowser && calm(() => shell("getprop ro.kernel.qemu")).trim() !== "1" && calm(() => shell("getprop ro.boot.qemu")).trim() !== "1") {
  throw new Error("This is a real phone. The test writes made-up data, so it only runs on a pretend one.");
}

// ---------- Looking into the app ----------
let socket;
let number = 0;
const open = new Map();
const pageErrors = [];
let where = "start";
let browser;

async function attach() {
  socket?.close();
  let url;
  for (let turn = 0; turn < 60 && !url; turn += 1) {
    try {
      if (!inBrowser) {
        const pid = shell(`pidof ${APP}`).trim();
        run("forward", "tcp:9444", `localabstract:webview_devtools_remote_${pid}`);
      }
      const pages = await (await fetch(`http://127.0.0.1:${inBrowser ? 9445 : 9444}/json`)).json();
      url = pages.find((page) => page.type === "page")?.webSocketDebuggerUrl;
    } catch {
      // Still starting.
    }
    if (!url) await wait(1000);
  }
  if (!url) throw new Error("The app did not start.");
  socket = new WebSocket(url);
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)));
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    // Capacitor says "the app is in front" before the page is there; nobody misses it (Bridge.java, triggerJSEvent).
    const tooEarly = /reading 'triggerEvent'|property 'triggerEvent' of undefined/.test(message.params?.exceptionDetails?.exception?.description ?? "");
    if (message.method === "Runtime.exceptionThrown" && !tooEarly) pageErrors.push(`${where}: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`.slice(0, 400));
    open.get(message.id)?.(message);
    open.delete(message.id);
  };
  await send("Runtime.enable");
}
const send = (method, params = {}) =>
  new Promise((done, fail) => {
    number += 1;
    const id = number;
    const late = setTimeout(() => (open.delete(id), fail(new Error(`No answer to ${method}`))), 20_000);
    open.set(id, (message) => (clearTimeout(late), done(message.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
async function look(work, ...args) {
  // Android starts a screen again when its colours or letters change; a person just goes on.
  if (socket.readyState !== WebSocket.OPEN) await attach();
  const answer = await send("Runtime.evaluate", { expression: `(${work})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
  if (answer?.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? "could not look");
  return answer?.result?.value;
}
const until = async (what, check, seconds = 15) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
    const value = await check();
    if (value) return value;
    await wait(300);
  }
  throw new Error(`Waited ${seconds} seconds for: ${what}`);
};

/** Where a button, field or link is, once it is scrolled into view and nothing covers it. */
const find = (name, kind) =>
  look(
    async (name, kind) => {
      const seen = (one) => one.getClientRects().length > 0 && getComputedStyle(one).visibility !== "hidden";
      const said = (one) => (one.getAttribute("aria-label") || one.labels?.[0]?.innerText || one.innerText || "").replace(/\s+/g, " ").trim();
      const all = [...document.querySelectorAll(kind || "button, a, input, textarea, select, summary")].filter(seen);
      const hit = all.find((one) => said(one) === name) ?? all.find((one) => said(one).startsWith(name));
      if (!hit) return null;
      const inside = () => {
        const box = hit.getBoundingClientRect();
        return box.top >= 60 && box.bottom <= (window.visualViewport?.height ?? innerHeight) - 90;
      };
      if (!hit.closest("nav, form.chat-form, .chat-screen > form") && !inside()) hit.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise((done) => setTimeout(done, 120));
      const box = hit.getBoundingClientRect();
      const [x, y] = [box.left + Math.min(box.width / 2, 200), box.top + box.height / 2];
      const top = document.elementFromPoint(x, y);
      return { x, y, height: box.height, width: box.width, off: hit.disabled === true, covered: !(top && (hit === top || hit.contains(top) || top.contains(hit) || top.closest("label")?.contains(hit))) ? (top?.outerHTML ?? "nothing").slice(0, 120) : "" };
    },
    name,
    kind,
  );

// ---------- Fingers ----------
let frame;
function view() {
  if (inBrowser) return { left: 0, top: 0 };
  if (frame) return frame;
  const box = /class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(screenText());
  if (!box) throw new Error("No web page on the screen.");
  return (frame = { left: Number(box[1]), top: Number(box[2]), right: Number(box[3]), bottom: Number(box[4]) });
}
function screenText() {
  for (let turn = 0; turn < 4; turn += 1) {
    const text = calm(() => shell("uiautomator dump /sdcard/look.xml >/dev/null 2>&1; cat /sdcard/look.xml"));
    if (text.includes("<hierarchy")) return text;
  }
  return "";
}
async function press(x, y) {
  if (inBrowser) {
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  } else {
    const scale = await look(() => devicePixelRatio);
    const at = view();
    shell(`input tap ${Math.round(at.left + x * scale)} ${Math.round(at.top + y * scale)}`);
  }
  await wait(inBrowser ? 150 : 700);
}
async function tap(name, kind) {
  let looks = 0;
  const spot = await until(`“${name}” that can be tapped`, async () => {
    // Behind one of Android's own questions the page is there but cannot be tapped.
    if (looks++ % 8 === 4) await answerAndroid();
    const one = await find(name, kind);
    return one && !one.off ? one : null;
  }, 25);
  if (spot.covered) throw new Error(`“${name}” is covered by ${spot.covered}`);
  await press(spot.x, spot.y);
}
/** The menu at the bottom. A person closes the keyboard first, with the back button. */
async function tab(name) {
  if (!inBrowser && keyboardUp()) await back();
  await tap(name, "nav button");
}
async function type(text) {
  if (inBrowser) await send("Input.insertText", { text });
  else shell(`input text '${text.replaceAll(" ", "%s").replaceAll("'", "'\\''")}'`);
  await wait(inBrowser ? 80 : 500);
}
async function back() {
  if (inBrowser) await look(() => void window.daybookBack?.());
  else shell("input keyevent BACK");
  await wait(inBrowser ? 150 : 900);
}
/** Android's own questions, such as "Allow notifications?". */
async function answerAndroid(words = /^(?:Allow|While using the app|OK|Got it)$/i) {
  if (inBrowser) return "";
  for (let turn = 0; turn < 3; turn += 1) {
    const text = screenText();
    if (text.includes("android.webkit.WebView")) return "";
    for (const one of text.matchAll(/text="([^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)) {
      if (!words.test(one[1])) continue;
      shell(`input tap ${(Number(one[2]) + Number(one[4])) / 2} ${(Number(one[3]) + Number(one[5])) / 2}`);
      await wait(1200);
      return one[1];
    }
    await wait(800);
  }
  return "";
}
let picture = 0;
async function shot(name) {
  picture += 1;
  const file = join(folder, `${String(picture).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`);
  if (inBrowser) writeFileSync(file, Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  else writeFileSync(file, execFileSync(adb, ["exec-out", "screencap", "-p"], { maxBuffer: 64e6 }));
}

// ---------- What a person would notice ----------
const looksRight = () =>
  look(() => {
    const wrong = [];
    const wide = document.documentElement.scrollWidth - innerWidth;
    if (wide > 1) wrong.push(`the page is ${wide} px too wide`);
    const safe = document.createElement("div");
    safe.style.cssText = "position:fixed;visibility:hidden;top:env(safe-area-inset-top);bottom:env(safe-area-inset-bottom)";
    document.body.append(safe);
    const box = safe.getBoundingClientRect();
    safe.remove();
    const title = document.querySelector("h1")?.getBoundingClientRect();
    if (title && scrollY < 2 && document.querySelector("main").scrollTop < 2 && title.top < box.top - 1) wrong.push("the title is under the status bar");
    for (const button of document.querySelectorAll("nav button")) {
      const place = button.getBoundingClientRect();
      if (place.height && (place.bottom > box.bottom + 1 || place.right > innerWidth + 1)) wrong.push(`the menu button ${button.innerText} is cut off`);
    }
    for (const one of document.querySelectorAll("main button, main input:not([type=checkbox]):not([type=radio]), main select")) {
      const place = one.getBoundingClientRect();
      if (place.width && (place.left < -1 || place.right > innerWidth + 1) && !one.closest("[class*=scroll], .week-strip")) wrong.push(`“${(one.getAttribute("aria-label") || one.innerText || one.type).slice(0, 40)}” leaves the screen`);
    }
    return wrong;
  });
const words = () => look(() => document.querySelector("main")?.innerText ?? "");
const sees = (text, seconds = 15) => until(`“${text}” on the screen`, async () => (await words()).includes(text), seconds);
async function check() {
  const wrong = await looksRight();
  if (wrong.length) throw new Error(wrong.join("; "));
}
const keyboardUp = () => /mInputShown=true|mImeWindowVis=0x[1-9]/.test(calm(() => shell("dumpsys input_method")));

async function say(text, answer) {
  const count = await look(() => document.querySelectorAll(".chat-assistant").length);
  await tap("Message Daybook");
  await type(text);
  await tap("Send");
  const last = await until(`an answer to “${text}”`, () => look((count) => [...document.querySelectorAll(".chat-assistant")].slice(count).map((one) => one.innerText).join("\n"), count), 20);
  if (!last.includes(answer)) throw new Error(`I said “${text}” and Daybook answered “${last.replace(/\s+/g, " ").slice(0, 200)}”, without “${answer}”`);
}

// ---------- The story ----------
const results = [];
let gone = 0;
let tooOld = false;
async function step(name, work, picture = true) {
  where = name;
  const begin = Date.now();
  if (!inBrowser && !calm(() => shell(`pidof ${APP}`)).trim() && results.length && picture) {
    console.log("     The app was gone; it is opened again.");
    gone += 1;
    shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1`);
    frame = undefined;
    await attach().catch(() => {});
  }
  try {
    const note = await work();
    if (picture) await shot(name);
    results.push([true, name, note ?? "", Date.now() - begin]);
  } catch (reason) {
    results.push([false, name, String(reason?.message ?? reason), Date.now() - begin]);
    try {
      await shot(`FAILED ${name}`);
    } catch {
      // The picture is only a help.
    }
  }
  const [good, , note, took] = results.at(-1);
  console.log(`${good ? "ok  " : "FAIL"} ${name}${note ? `: ${note}` : ""} (${Math.round(took / 1000)} s)`);
}
const TABS = ["Today", "Chat", "Week", "Jobs", "Money", "More"];

if (inBrowser) {
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ ...(process.platform === "win32" ? { channel: process.env.E2E_BROWSER ?? "msedge" } : {}), args: ["--remote-debugging-port=9445"] });
  const page = await browser.newPage({ viewport: { width: 412, height: 900 }, timezoneId: "Europe/Berlin" });
  page.on("dialog", (dialog) => void dialog.accept(dialog.defaultValue()));
  await page.goto(address);
} else {
  calm(() => shell("settings put global hide_error_dialogs 1"));
  calm(() => shell("settings put secure show_ime_with_hard_keyboard 1"));
  // A new phone is busy with itself for a while: Google's own services update and restart.
  for (let turn = 0, calmFor = 0; turn < 40 && calmFor < 3; turn += 1) {
    const load = Number(calm(() => shell("cat /proc/loadavg"), "9").split(" ")[0]);
    calmFor = load < 4 ? calmFor + 1 : 0;
    await wait(6000);
  }
  calm(() => run("logcat", "-c"));
  shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1`);
}

await step("The app opens", async () => {
  await attach();
  const help = () => look(() => document.querySelector("#root > [role=alert]")?.innerText ?? "");
  await until("the menu", async () => (await look(() => Boolean(document.querySelector("nav button")))) || (await help()), 90);
  if (await help()) {
    tooOld = true;
    if (!(await help()).includes("Android System WebView")) throw new Error(await help());
    return `too old, and Daybook says so: ${await look(() => /Chrome\/[\d.]+/.exec(navigator.userAgent)?.[0])}`;
  }
  const asked = await answerAndroid();
  await check();
  return `${asked ? `Android asked, answered “${asked}”. ` : ""}${await look(() => `${innerWidth}×${innerHeight} points, ${devicePixelRatio}x, ${/Chrome\/[\d.]+/.exec(navigator.userAgent)?.[0]}, ${Intl.DateTimeFormat().resolvedOptions().timeZone}`)}`;
});
if (tooOld) finish();
for (const name of TABS) await step(`Screen ${name}`, async () => (await tab(name), await wait(300), await check()));
const more = await look(() => [...document.querySelectorAll("main button")].map((one) => (one.innerText || "").split("\n")[0].trim()).filter(Boolean));
for (const name of more) {
  await step(`Screen ${name}`, async () => {
    await tab("More");
    await tap(name, "main button");
    await until(`the title ${name}`, () => look((name) => document.querySelector("h1")?.innerText.trim() === name, name), 8);
    await check();
    if (inBrowser) return;
    await wait(1200);
    if (!screenText().includes("android.webkit.WebView")) {
      await shot(`asked on ${name}`);
      await answerAndroid();
      throw new Error("Android asks for something although nobody tapped anything.");
    }
  });
}
await step("Back button: one screen at a time", async () => {
  await tab("Today");
  await tab("Money");
  await tab("Week");
  const title = () => look(() => document.querySelector("nav [aria-current]")?.textContent?.trim());
  await back();
  if ((await title()) !== "Today") throw new Error(`Back from Week went to ${await title()}`);
  await tab("More");
  await tap("Settings", "main button");
  await back();
  const first = await look(() => document.querySelector("h1")?.innerText.trim());
  await back();
  if (first !== "More" || (await title()) !== "Today") throw new Error(`Back from Settings went to ${first}, then ${await title()}`);
}, false);

await step("Type with the keyboard", async () => {
  await tab("Chat");
  await tap("Message Daybook");
  await wait(inBrowser ? 300 : 1500);
  const up = inBrowser || keyboardUp();
  const field = await look(() => {
    const box = document.querySelector("#chat-input").getBoundingClientRect();
    return { bottom: box.bottom, room: window.visualViewport.height, full: screen.height };
  });
  if (field.bottom > field.room + 1) throw new Error("The keyboard covers the message field.");
  if (!inBrowser && up && field.room > field.full * 0.8) throw new Error(`The page did not make room for the keyboard (${Math.round(field.room)} of ${field.full}).`);
  return up ? `keyboard up, field at ${Math.round(field.bottom)} of ${Math.round(field.room)}` : "this pretend phone shows no keyboard";
});
await step("Chat follows the conversation", async () => {
  await say("Dentist tomorrow at 10", "10:00");
  await say("make it 11", "11:00");
  await say("remind me 2 hours before", "09:00");
  await say("where is it?", "Tell me the town");
  await say("in Musterstadt", "Musterstadt");
});
await step("Chat to-do", async () => {
  await say("buy milk", "buy milk");
  await say("also eggs", "buy milk and eggs");
  await say("what do I have tomorrow?", "Dentist");
});
await step("An expense, checked and saved", async () => {
  await say("spent 12 euro at Musterladen", "Check this expense");
  await say("no, it was 14", "14.00");
  await tap("Save expense");
  await sees("Saved expense");
  await tab("Money");
  await sees("Musterladen");
  await check();
});
let ringAt = 0;
await step("A reminder for in 3 minutes", async () => {
  await tab("Chat");
  await say("remind me to drink water in 3 minutes", "drink water");
  ringAt = Date.now() + 3 * 60_000;
  // The first reminder is the moment Daybook may ask for this, and not before.
  await wait(inBrowser ? 0 : 2500);
  const answered = await answerAndroid();
  if (!inBrowser && Number(shell("getprop ro.build.version.sdk")) >= 33 && !answered) throw new Error("Android did not ask whether reminders may ring.");
});
await step("Tick off and undo", async () => {
  await tab("Today");
  await tap("Complete buy milk and eggs");
  if (!inBrowser && !(await answerAndroid(/^OK$/))) throw new Error("Daybook did not ask how long it took.");
  await tap("Undo");
  await sees("buy milk and eggs");
});
await step("A habit in the ring, and up the mountain", async () => {
  await tab("More");
  await tap("Habits", "main button");
  await tap("Push-ups, 20 reps");
  await tap("Add 10 reps to Push-ups");
  await sees("of 20 reps");
  await tap("Done today");
  await sees("1 day in a row");
  await tab("Today");
  await sees("Climb to the hut");
});
await step("Choose a country", async () => {
  await tab("More");
  await tap("Settings", "main button");
  await tap("Country");
  if (inBrowser) await look(() => { const select = document.querySelector('[aria-label="Country"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, "IN"); select.dispatchEvent(new Event("change", { bubbles: true })); });
  else {
    // The list is Android's own.
    let picked = "";
    for (let turn = 0; turn < 25 && !picked; turn += 1) {
      const text = screenText();
      const one = /text="India"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(text);
      if (one) {
        shell(`input tap ${(Number(one[1]) + Number(one[3])) / 2} ${(Number(one[2]) + Number(one[4])) / 2}`);
        picked = "India";
        await wait(1200);
      } else {
        const [, width, height] = /(\d+)x(\d+)/.exec(shell("wm size")).map(Number);
        shell(`input swipe ${width / 2} ${Math.round(height * 0.68)} ${width / 2} ${Math.round(height * 0.38)} 250`);
        await wait(500);
      }
    }
    if (!picked) throw new Error("India was not in the list.");
  }
  await sees("Sets your money (INR)");
  await tab("Chat");
  await say("spent 250 at Musterdukan", "₹250.00");
  await tap("Save expense");
  await sees("Saved expense ₹250.00");
});
if (!inBrowser) {
  await step("Close it, let Android remove it, open it again", async () => {
    shell("input keyevent HOME");
    await wait(1500);
    const old = shell(`pidof ${APP}`).trim();
    shell(`am kill ${APP}`);
    await wait(1500);
    const now = calm(() => shell(`pidof ${APP}`)).trim();
    shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1`);
    await wait(3000);
    await attach();
    await until("the menu", () => look(() => Boolean(document.querySelector("nav button"))), 60);
    frame = undefined;
    await tab("Chat");
    await sees("Musterdukan");
    await say("what do I have tomorrow?", "11:00");
    await say("where is it?", "Musterstadt");
    return old === now ? "Android kept it running" : "started fresh, everything was still there";
  });
  await step("Turned sideways", async () => {
    shell("settings put system accelerometer_rotation 0; settings put system user_rotation 1");
    await wait(3500);
    frame = undefined;
    await tab("Today");
    await check();
  });
  await step("Sideways chat", async () => {
    await tab("Chat");
    await check();
    await say("thanks", "welcome");
  });
  await step("Upright again, large letters and dark", async () => {
    shell("settings put system user_rotation 0; settings put system font_scale 1.3; cmd uimode night yes");
    await wait(4000);
    await attach();
    frame = undefined;
    await tab("Today");
    await check();
  });
  for (const name of ["Chat", "Money", "Jobs"]) await step(`Large and dark ${name}`, async () => (await tab(name), await check()));
  await step("Large and dark Settings", async () => (await tab("More"), await tap("Settings", "main button"), await check()));
  shell("settings put system font_scale 1.0; cmd uimode night no");
  await wait(8000);
  await step("The reminder rings while Daybook is closed", async () => {
    shell("input keyevent HOME");
    const list = () => calm(() => shell("dumpsys notification --noredact"));
    const early = /android\.title=String \(In \d minutes: drink water\)/;
    await until("the early alert", async () => early.test(list()), Math.max(20, (ringAt - Date.now()) / 1000));
    await until("the alert on time", async () => /android\.title=String \((?:Now: )?drink water\)/.test(list()), Math.max(20, (ringAt - Date.now()) / 1000 + 90));
    const late = Math.round((Date.now() - ringAt) / 1000);
    shell("cmd statusbar expand-notifications");
    await wait(4000);
    return `the early alert, and the one on time ${late} seconds after I had said 3 minutes`;
  });
  calm(() => shell("cmd statusbar collapse"));
  await step("No crash", async () => {
    if (gone) throw new Error(`The app was gone ${gone} times.`);
    const log = run("logcat", "-d");
    const crash = [...log.matchAll(/FATAL EXCEPTION[\s\S]{0,1500}/g)].map((one) => one[0]).find((text) => text.includes(APP));
    if (crash) throw new Error(crash.slice(0, 900));
  }, false);
}
await step("No error inside the page", async () => {
  if (pageErrors.length) throw new Error([...new Set(pageErrors)].join("\n"));
}, false);

finish();
function finish() {
  const bad = results.filter(([good]) => !good);
  const phone = inBrowser ? "browser" : `${calm(() => shell("getprop ro.build.version.release")).trim()} (Android), ${calm(() => shell("wm size; wm density")).replace(/\s+/g, " ").trim()}`;
  writeFileSync(join(folder, "result.md"), `### ${process.env.PHONE ?? "Test"}: ${results.length - bad.length} of ${results.length} good\n${phone}\n\n${results.map(([good, name, note]) => `- ${good ? "✅" : "❌"} ${name}${note ? `: ${note.replace(/\n/g, " ")}` : ""}`).join("\n")}\n`);
  process.exit(bad.length ? 1 : 0);
}

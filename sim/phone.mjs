// Drives the real Android app on an emulator over adb. usage: node sim/phone.mjs core|ai <apk> <out>
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";

const [mode, apk, out] = process.argv.slice(2);
const pkg = "app.daybook.personal";
mkdirSync(out, { recursive: true });
const results = [];
const adb = (...args) => {
  try {
    return execFileSync("adb", args, { encoding: "utf8", timeout: 120_000, maxBuffer: 64e6, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
};
const sh = (command) => adb("shell", command);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...parts) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${parts.join(" ")}`;
  console.log(line);
  appendFileSync(`${out}/log.txt`, `${line}\n`);
};
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  log(ok ? "PASS" : "FAIL", name, String(detail).replace(/\s+/g, " ").slice(0, 400));
};
const shot = (name) => {
  try {
    writeFileSync(`${out}/${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64e6, timeout: 30_000 }));
  } catch { log("no screenshot", name); }
};

let socket, sequence = 0;
const waiting = new Map();
async function attach() {
  socket?.close();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const pid = sh(`pidof ${pkg}`).trim();
    if (pid) {
      adb("forward", "tcp:9333", `localabstract:webview_devtools_remote_${pid}`);
      try {
        const pages = await (await fetch("http://127.0.0.1:9333/json")).json();
        const page = pages.find((item) => item.type === "page");
        if (page) {
          socket = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((ok, bad) => { socket.onopen = ok; socket.onerror = bad; });
          socket.onmessage = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
            else if (message.method === "Runtime.exceptionThrown") log("PAGE ERROR", JSON.stringify(message.params.exceptionDetails).slice(0, 500));
            else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") log("CONSOLE", JSON.stringify(message.params.args).slice(0, 400));
          };
          await send("Runtime.enable");
          for (let i = 0; i < 30; i += 1) {
            if (await js("document.querySelectorAll('button').length > 3")) return true;
            await sleep(500);
          }
        }
      } catch { /* not ready yet */ }
    }
    await sleep(1000);
  }
  return false;
}
const send = (method, params = {}) => new Promise((done) => {
  const id = ++sequence;
  const timer = setTimeout(() => { waiting.delete(id); done({ timeout: true }); }, 200_000);
  waiting.set(id, (message) => { clearTimeout(timer); done(message); });
  socket.send(JSON.stringify({ id, method, params }));
});
async function js(expression) {
  const reply = await send("Runtime.evaluate", { expression: `(async()=>(${expression}))()`, awaitPromise: true, returnByValue: true });
  if (reply.timeout) return "TIMEOUT";
  if (reply.result?.exceptionDetails) return `ERROR ${reply.result.exceptionDetails.exception?.description ?? ""}`.slice(0, 400);
  return reply.result?.result?.value;
}
const click = (text) => js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()===${JSON.stringify(text)}||x.getAttribute('aria-label')===${JSON.stringify(text)});if(!b)return 'no button';b.scrollIntoView({block:'center'});b.click();return 'ok'})()`);
const main = () => js("document.querySelector('main').innerText.replace(/\\n+/g,' / ')");
async function say(text, wait = 1200) {
  await click("Chat"); await sleep(300);
  const before = await js("document.querySelector('[role=log]').innerText.length");
  await js(`(()=>{const e=document.querySelector('[aria-label="Message Daybook"]');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));return 1})()`);
  await sleep(150); await click("Send"); await sleep(wait);
  const reply = await js(`document.querySelector('[role=log]').innerText.slice(${before}).replace(/\\n+/g,' / ')`);
  log(">>", reply);
  return String(reply);
}
const notes = () => sh("dumpsys notification --noredact").split("NotificationRecord(").slice(1)
  .filter((block) => block.startsWith("0x") || block.includes(`pkg=${pkg}`)).filter((block) => block.includes(pkg))
  .map((block) => /android\.title=String \(([^\n]*)\)/.exec(block)?.[1] ?? "").filter(Boolean);
async function until(probe, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(3000)) { const value = await probe(); if (value) return value; }
  return false;
}
const front = () => sh("dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity'").trim();
const start = async () => { sh(`am start -W -n ${pkg}/.MainActivity`); return attach(); };
const grant = (name) => sh(`pm grant ${pkg} android.permission.${name}`);

log(adb("install", "-r", apk).trim().slice(-200));
sh("settings put global window_animation_scale 0");
sh("input keyevent 82");
check("app opens", await start());
await sleep(1500); shot("01-open");
log("bridge", await js("typeof Capacitor?.Plugins?.DaybookNative?.syncScheduledReminders"));
log("layout", await js("JSON.stringify({w:innerWidth,h:innerHeight,scroll:document.documentElement.scrollWidth,top:getComputedStyle(document.body).paddingTop,safe:getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top')})"));

if (mode === "core") {
  // 1. reminder while the app is open
  await say("remind me in 1 minute to stretch"); await sleep(2500);
  shot("02-after-reminder");
  const asked = /GrantPermissions/.test(front());
  check("asks for notification permission", asked, front());
  if (asked) { sh("input keyevent 4"); await sleep(800); }
  grant("POST_NOTIFICATIONS");
  log("exact", await js("Capacitor.Plugins.DaybookNative.checkExactAlarmPermission().then(JSON.stringify)"));
  check("exact alarms allowed", /true/.test(await js("Capacitor.Plugins.DaybookNative.checkExactAlarmPermission().then(JSON.stringify)")));
  check("alert while the app is open", await until(() => notes().some((t) => /stretch/i.test(t)), 150));
  await sleep(75_000);
  const doubled = notes().filter((t) => /stretch/i.test(t)).length;
  check("only one alert", doubled === 1, `count ${doubled}`);

  // 2. app closed, then tap the alert
  sh("cmd notification cancel_all"); 
  await say("remind me in 1 minute to drink water"); await sleep(1500);
  sh("input keyevent 3"); await sleep(1500); sh(`am kill ${pkg}`);
  log("process after kill:", sh(`pidof ${pkg}`).trim() || "gone");
  check("alert with the app closed", await until(() => notes().some((t) => /drink water/i.test(t)), 170));
  const record = sh("dumpsys notification --noredact").split("NotificationRecord(").find((b) => /drink water/.test(b)) ?? "";
  check("tapping an alert opens the app", /contentIntent=PendingIntent/.test(record), /contentIntent=[^\n]*/.exec(record)?.[0]);
  sh("cmd statusbar expand-notifications"); await sleep(1500); shot("03-alert"); sh("cmd statusbar collapse");
  await start(); await sleep(70_000);
  check("no repeat alert on reopening", notes().filter((t) => /drink water/i.test(t)).length <= 1, notes());

  // 3. finishing a task silences it
  await say("remind me in 2 minutes to call bank"); await say("mark call bank as done"); await sleep(1500);
  check("finished task leaves no alarm", !/call bank/.test(sh(`run-as ${pkg} cat shared_prefs/daybook_reminders.xml`)), sh(`run-as ${pkg} cat shared_prefs/daybook_reminders.xml`));

  // 4. repeats are scheduled ahead
  await say("remind me every day at 8pm to read a paper"); await sleep(1500);
  const prefs = sh(`run-as ${pkg} cat shared_prefs/daybook_reminders.xml`);
  check("repeats scheduled ahead", (prefs.match(/read a paper/g) ?? []).length > 10, (prefs.match(/read a paper/g) ?? []).length);

  // 5. share an email into the app
  sh(`am start -W -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'Subject: Interview. Please join us on 5 January at 10:00' -n ${pkg}/.MainActivity`);
  await attach();
  const shared = await until(async () => /Interview/.test(await js("document.body.innerText + [...document.querySelectorAll('textarea')].map(x=>x.value).join(' ')")), 12);
  check("shared email arrives quickly", shared); shot("04-shared");

  // 6. location: save Aldi, leave, come back
  for (const name of ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION", "ACCESS_BACKGROUND_LOCATION"]) grant(name);
  sh("settings put secure location_mode 3"); adb("emu", "geo", "fix", "13.40", "52.52"); 
  await start(); await say("remind me to buy eggs next time I am at Aldi"); shot("05-aldi");
  const keepFix = setInterval(() => adb("emu", "geo", "fix", ...spot), 4000); let spot = ["13.40", "52.52"];
  log("save place", await click("Save current location as Aldi")); await sleep(9000); shot("06-aldi-saved");
  log("chat tail", String(await main()).slice(-300));
  const places = sh(`run-as ${pkg} cat shared_prefs/daybook_geofences.xml`); 
  check("shop location saved on phone", /52\.5/.test(places), places);
  spot = ["13.60", "52.60"]; await sleep(60_000); sh("cmd notification cancel_all");
  spot = ["13.40", "52.52"];
  const arrived = await until(() => notes().find((t) => /aldi|eggs/i.test(t)), 150);
  check("arriving alert (emulator location can be slow)", Boolean(arrived), arrived || notes());
  if (arrived) check("arriving alert says what to buy", /eggs/i.test(sh("dumpsys notification --noredact").split("NotificationRecord(").find((b) => /aldi/i.test(b)) ?? ""));
  clearInterval(keepFix);

  // 7. lights signal, health screen, back button, dark mode, big text
  await start(); await say("turn off all lights at bedtime"); await say("good night"); await sleep(1500);
  check("lights signal sent", notes().some((t) => /lights/i.test(t)), notes());
  log("health", await js("Capacitor.Plugins.DaybookNative.checkHealthConnectAvailability().then(JSON.stringify)"), await js("Capacitor.Plugins.DaybookNative.getHealthPermissions().then(JSON.stringify)"));
  js("Capacitor.Plugins.DaybookNative.requestHealthPermissions()"); await sleep(5000); shot("07-health");
  check("watch data permission screen opens", /health|permission/i.test(front()), front()); sh("input keyevent 4"); await sleep(1000);
  await start(); await click("Chat"); await sleep(400); sh("input keyevent 4"); await sleep(1200);
  check("back from Chat stays in the app", front().includes(pkg), front());
  await start(); sh("cmd uimode night yes"); sh("settings put system font_scale 1.3"); await sleep(2500);
  for (const tab of ["Today", "Chat", "Week", "Jobs", "More"]) { await click(tab); await sleep(700); shot(`08-${tab.toLowerCase()}`); 
    const wide = await js("document.documentElement.scrollWidth - innerWidth"); check(`${tab} fits the screen`, wide <= 0, wide); }
  sh("cmd uimode night no"); sh("settings put system font_scale 1.0");

  // 8. switched off when a reminder was due, and data after a restart
  await start(); await say("remind me in 1 minute to feed cat"); await say("remind me in 5 minutes to water plants"); await sleep(1500);
  adb("reboot"); await sleep(20_000); adb("wait-for-device");
  await until(() => sh("getprop sys.boot_completed").trim() === "1", 180); await sleep(5000); sh("input keyevent 82");
  check("reminder survives a restart", await until(() => notes().some((t) => /water plants/i.test(t)), 330), notes());
  check("missed reminder shown after restart", notes().some((t) => /feed cat/i.test(t)), notes());
  await start(); await click("Today"); await sleep(1000);
  check("data survives a restart", /read a paper/.test(await main()), String(await main()).slice(0, 300)); shot("09-restart");
  log(adb("install", "-r", apk).trim().slice(-60)); await start(); await sleep(800);
  check("data survives an update", /read a paper/.test(await main()));
} else {
  const plugin = "Capacitor.Plugins.DaybookNative";
  log("state", await js(`${plugin}.getLocalAiState().then(JSON.stringify)`));
  grant("POST_NOTIFICATIONS");
  await click("More"); await sleep(400); await click("Settings"); await sleep(1000);
  log("ids", await js(`${plugin}.startModelDownload({modelId:'qwen3-0.6b',wifiOnly:false}).then(JSON.stringify)`));
  let last = "";
  const ready = await until(async () => {
    const now = String(await js(`${plugin}.getLocalAiState().then(JSON.stringify)`));
    if (now !== last) log("ai", now.slice(0, 300)); last = now;
    return /"phase":"installed"/.test(now) || (/"phase":"failed"/.test(now) && "failed");
  }, 600);
  check("AI model downloads and verifies", ready === true, last); shot("ai-1");
  if (ready === true) {
    const began = Date.now();
    const answer = await say("could you maybe pencil in a chat with Priya about the robot project sometime tomorrow afternoon", 1000);
    const done = await until(async () => { const text = String(await js("document.querySelector('[role=log]').innerText.slice(-600)")); return /think|working|…$/i.test(text.slice(-40)) ? false : text; }, 200);
    log("ai chat", String(done).replace(/\n+/g, " / "), `${Math.round((Date.now() - began) / 1000)}s`); shot("ai-2");
    const raw = await js(`${plugin}.parseWithLlm({prompt:'Reply with JSON only: {"ok":true}',text:'x',memory:[],tasks:[]}).then(JSON.stringify)`);
    check("AI model answers", !/ERROR|TIMEOUT/.test(String(raw)), raw);
    check("app still running", sh(`pidof ${pkg}`).trim() !== "");
  }
}
const crash = sh("logcat -d -b crash"); check("no crashes", !crash.includes(pkg), crash.slice(0, 1500));
writeFileSync(`${out}/logcat.txt`, sh(`logcat -d -t 4000`));
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 1));
log(`SUMMARY ${results.filter((r) => r.ok).length} ok, ${results.filter((r) => !r.ok).length} failed`);
socket?.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);

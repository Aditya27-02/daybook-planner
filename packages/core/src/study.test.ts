import { describe, expect, it } from "vitest";
import { dueForReview, findSharedLink, instagramEmbedUrl, isLinkShare, isValidStudyPack, makeStudyPack, newStudyPack, plainPack, readInstagram, readWebPage, readYouTube, reviewed } from "./study.js";

const at = "2026-12-23T09:00:00.000Z";
describe("study material from a shared link", () => {
  it("finds the link and drops tracking", () => {
    expect(findSharedLink("Look! https://www.instagram.com/reel/AbC_123-x/?igsh=zzz&utm_source=qr")).toEqual({ url: "https://www.instagram.com/reel/AbC_123-x/", source: "instagram", rest: "Look!" });
    expect(findSharedLink("https://youtu.be/abc?si=xx&t=30")?.url).toBe("https://youtu.be/abc?t=30");
    expect(findSharedLink("https://evilinstagram.com/p/abcdef")?.source).toBe("web");
    for (const bad of ["no link", "http://localhost/x", "http://192.168.0.1/x", "https://a:b@site.com"]) expect(findSharedLink(bad), bad).toBeNull();
    expect(isLinkShare("https://www.instagram.com/p/abcdef/")).toBe(true);
    expect(isLinkShare(`Dear applicant, ${"please confirm the meeting. ".repeat(12)} https://site.com/x`)).toBe(false);
    expect(instagramEmbedUrl("https://www.instagram.com/some.one/reel/AbCdEf/")).toBe("https://www.instagram.com/reel/AbCdEf/embed/captioned/");
    expect(instagramEmbedUrl("https://www.instagram.com/some.one/")).toBeNull();
  });
  it("reads posts, videos and pages", () => {
    const post = readInstagram('<div class="Caption"><a class="CaptionUsername" href="#">sql.tips</a><br/><br/>Window functions<br/>Use ROW_NUMBER() &amp; RANK()<div class="CaptionComments">9 comments</div></div>');
    expect(post).toEqual({ title: "Window functions", author: "sql.tips", text: "Window functions\nUse ROW_NUMBER() & RANK()" });
    expect(readInstagram("<div class='EmbedBrokenMedia'></div>")).toBeNull();
    expect(readYouTube('x"shortDescription":"Line \\"one\\"\\nTwo","y"', { title: "T", author_name: "A" })).toEqual({ title: "T", author: "A", text: 'T\nLine "one"\nTwo' });
    const page = readWebPage(`<title>Forecasting</title><nav>Home About</nav><script>alert(1)</script><article><p>${"Croston’s method splits demand into size and interval. ".repeat(6)}</p><p>Menu</p></article>`);
    expect(page?.title).toBe("Forecasting");
    expect(page?.text).toContain("Croston");
    expect(page?.text).not.toMatch(/alert|Menu|Home/);
  });
  it("makes a checked pack and falls back to the text", async () => {
    const pack = newStudyPack({ url: "https://site.com/a", source: "web" }, at, { title: "SQL" });
    const text = "Window functions compute over rows. They keep every row in the result. #sql #dataanalytics";
    const good = await makeStudyPack(async () => "Sure!\nKIND: study\n**TITLE:** Window functions\nSUMMARY: They compute\nover rows.\nPOINT: Keep rows\nTERM: OVER = the window\nTERM: broken\n- PRACTICE: Rank sales\nQ1: What is OVER?\nA1: The window.\nTOPIC: SQL window functions", pack, text, at);
    expect(good).toMatchObject({ made: "ai", state: "ready", title: "Window functions", summary: "They compute over rows.", quiz: [{ q: "What is OVER?", a: "The window." }], topics: ["SQL window functions"], terms: [{ term: "OVER", meaning: "the window" }] });
    expect(isValidStudyPack(JSON.parse(JSON.stringify(good)))).toBe(true);
    const joke = await makeStudyPack(async () => "KIND: other\nTITLE: Wheel\nSUMMARY: A circus joke.", pack, text, at);
    expect(joke).toMatchObject({ kind: "other", quiz: [], points: [], topics: [] });
    const bad = await makeStudyPack(async () => "cannot", pack, text, at);
    expect(bad.made).toBe("plain");
    expect(bad.summary).toContain("Window functions");
    expect(isValidStudyPack({ ...good, url: "javascript:alert(1)" })).toBe(false);
  });
  it("repeats after longer and longer gaps", () => {
    const pack = { ...plainPack(newStudyPack({ url: "https://site.com/a", source: "web" }, at), "Something worth knowing about demand forecasting.", at), quiz: [{ q: "Q", a: "A" }] };
    const now = Date.parse(at) + 86_400_000;
    expect(dueForReview([pack], now)).toHaveLength(1);
    const once = reviewed(pack, true, now);
    expect(dueForReview([once], now + 2 * 86_400_000)).toHaveLength(0);
    expect(dueForReview([once], now + 3 * 86_400_000)).toHaveLength(1);
    expect(reviewed(once, false, now).step).toBe(0);
    expect(reviewed({ ...pack, step: 4 }, true, now).reviewAt).toBeUndefined();
  });
});

// The publisher's scheduling rules, tested without touching Instagram.
//
//     node tools/test-publisher.mjs
//
// Born 2026-09-08. The cron asks for every 15 minutes and GitHub does not
// oblige: measured over 30 real runs the gap ran 1.7 to 5.8 hours, median
// 3.3. The loop published every due entry back to back, so two slots four
// hours apart landed in one run and went out seconds apart. Posts arriving
// late is a schedule slipping. Posts arriving together is a feed looking
// broken.
//
// It runs the REAL publish.mjs with fetch stubbed, so it tests the shipped
// file rather than a copy of its logic. Point it at the pre-fix version and
// the first case fails, which is the only reason to trust it.

import { writeFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const RUNNER = `
let n = 0;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (opts && opts.method === "POST" && u.includes("/media")) { const parts = u.split("?")[0].split("/"); console.log("IGACCOUNT " + parts[parts.length - 2]); if (!u.includes("/media_publish")) globalThis.lastIg = parts[parts.length - 2]; }
  if (opts && opts.method === "POST" && ["/photos", "/videos", "/feed"].some((s) => u.includes(s))) console.log("FBCALL " + u);
  // The words each platform received, so the caption cases read what actually went out.
  if (opts && opts.method === "POST" && ["/photos", "/videos", "/feed"].some((s) => u.includes(s))) { const b = new URLSearchParams(String(opts.body)); const t = b.get("caption") ?? b.get("message") ?? b.get("description"); if (t !== null) console.log("FBTEXT " + JSON.stringify(t)); }
  if (opts && opts.method === "POST" && u.includes("/media") && !u.includes("/media_publish")) { const b = new URLSearchParams(String(opts.body)); if (b.has("caption")) console.log("IGTEXT " + JSON.stringify(b.get("caption"))); }
  if (opts && opts.method === "POST" && u.includes("/media") && !u.includes("/media_publish")) { const b = new URLSearchParams(String(opts.body)); const mt = b.get("media_type"); if (mt) console.log("MEDIATYPE " + mt); if (b.has("cover_url")) console.log("COVERURL " + b.get("cover_url")); }
  if (opts && opts.method === "POST" && u.includes("/media") && !u.includes("/media_publish") && String(opts.body).includes("is_ai_generated=true")) console.log("AIFLAG " + (new URLSearchParams(String(opts.body)).get("media_type") || "IMAGE"));
  if (opts && opts.method === "POST" && u.includes("/v27.0/")) {
    console.log("FBAI " + u.split("/v27.0/")[1].split("?")[0]);
    if (process.env.FB_AI_BOOM) return { json: async () => ({ error: { message: "simulated label failure" } }) };
    return { json: async () => ({ success: true }) };
  }
  if (opts && opts.method === "POST" && u.includes("/media_publish"))
    return { json: async () => ({ id: "MEDIA_" + ++n }) };
  if (opts && opts.method === "POST" && u.includes("/media")) {
    if (String(opts.body).includes("BOOM"))
      return { json: async () => ({ error: { message: "simulated Graph API failure" } }) };
    return { json: async () => ({ id: "CONTAINER_" + Math.random().toString(36).slice(2, 7) }) };
  }
  if (u.includes("fields=username")) {
    const names = { "17841459350887730": "lapphunddesigns", "17841446312533398": "kootenaymadedigital", "17841474928481362": "gsuw_official", "17841442960494232": "kootenaylist" };
    return { json: async () => ({ username: process.env.WRONG_OWNER ? "someoneelse" : names[globalThis.lastIg] }) };
  }
  // The live check reads what each account already shows. LIVE_IG and LIVE_FB hold those posts.
  if (!(opts && opts.method === "POST") && u.includes("/media?fields=id,caption"))
    return { json: async () => (process.env.LIVE_BOOM ? { error: { message: "simulated live check failure" } } : { data: JSON.parse(process.env.LIVE_IG || "[]") }) };
  if (!(opts && opts.method === "POST") && u.includes("/published_posts"))
    return { json: async () => ({ data: JSON.parse(process.env.LIVE_FB || "[]") }) };
  if (u.includes("fields=status_code"))
    return { json: async () => ({ status_code: "FINISHED" }) };
  if (u.includes("/me/accounts"))
    return { json: async () => ({ data: [{ id: "1001276889744302", access_token: "PAGE_TOKEN" }] }) };
  if (opts && opts.method === "POST" && (u.includes("/photos") || u.includes("/videos") || u.includes("/feed"))) {
    if (process.env.FB_BOOM) return { json: async () => ({ error: { message: "simulated facebook failure" } }) };
    return { json: async () => ({ id: "FB_" + ++n }) };
  }
  return { json: async () => ({ error: { message: "unstubbed " + u } }) };
};
await import("./publish.mjs");
`;

const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const minsAgo = (m) => new Date(Date.now() - m * 60e3).toISOString();

const due = [
  { id: "a", publish_at: hoursAgo(6), image: "x.jpg", caption: "a #KootenayMade", status: "pending" },
  { id: "b", publish_at: hoursAgo(4), image: "x.jpg", caption: "b #KootenayMade", status: "pending" },
  { id: "c", publish_at: hoursAgo(2), image: "x.jpg", caption: "c #KootenayMade", status: "pending" },
];
const alreadyPosted = (m) => ({
  id: "z", publish_at: hoursAgo(8), image: "x.jpg", caption: "z #KootenayMade",
  status: "published", published_at: minsAgo(m),
});

const failing = (o = {}) => ({
  id: "bad", publish_at: hoursAgo(o.overdue ?? 9), image: "x.jpg", caption: "BOOM #KootenayMade",
  status: "pending",
  ...(o.attempts ? { attempts: o.attempts } : {}),
  ...(o.alerted ? { alerted: true } : {}),
  ...(o.nextTry !== undefined ? { next_try: new Date(Date.now() + o.nextTry * 60e3).toISOString() } : {}),
});
const byId = (q, id) => q.find((e) => e.id === id);

const CASES = [
  { name: "three due at once publishes exactly one", queue: due, expect: 1 },
  { name: "a post ten minutes old holds the next one", queue: [alreadyPosted(10), ...due], expect: 0 },
  { name: "a post ninety minutes old lets one through", queue: [alreadyPosted(90), ...due], expect: 1 },
  { name: "nothing due publishes nothing", expect: 0,
    queue: [{ id: "f", publish_at: new Date(Date.now() + 6 * 3600e3).toISOString(),
              image: "x.jpg", caption: "f #KootenayMade", status: "pending" }] },

  // The duplicate-post trap. A run that hits trouble goes red ONCE. Every run
  // after that must be green, or the workflow stops committing queue.json and
  // republishes everything that succeeded.
  { name: "the third attempt shouts, once", queue: [failing({ attempts: 2 })], expect: 0, exit: 1,
    check: (q) => byId(q, "bad").alerted === true || "alerted flag was not set" },
  { name: "the fourth attempt stays quiet", queue: [failing({ attempts: 3, alerted: true })], expect: 0, exit: 0 },

  // Never skip a post. A failure schedules a retry rather than ending it.
  { name: "a failure keeps the post pending and books a retry",
    queue: [failing()], expect: 0, exit: 0,
    check: (q) => {
      const b = byId(q, "bad");
      if (b.status !== "pending") return `status became ${b.status}, expected pending`;
      if (b.attempts !== 1) return `attempts ${b.attempts}, expected 1`;
      if (!b.next_try) return "no next_try was booked";
      const mins = (new Date(b.next_try) - Date.now()) / 60e3;
      if (mins < 10 || mins > 20) return `next_try is ${mins.toFixed(0)} min out, expected about 15`;
      return true;
    } },
  { name: "a post inside its backoff is left alone this run",
    queue: [failing({ attempts: 1, nextTry: 30 }), ...due], expect: 1, exit: 0,
    check: (q) => byId(q, "bad").attempts === 1 || "it retried while still in backoff" },
  { name: "a tenth attempt still retries instead of giving up",
    queue: [failing({ attempts: 9, alerted: true })], expect: 0, exit: 0,
    check: (q) => {
      const b = byId(q, "bad");
      if (b.status !== "pending") return `status became ${b.status}, expected pending`;
      return b.attempts === 10 || `attempts ${b.attempts}, expected 10`;
    } },
  { name: "a post two days past its slot is finally given up",
    queue: [failing({ attempts: 12, alerted: true, overdue: 50 })], expect: 0, exit: 1,
    check: (q) => byId(q, "bad").status === "missed" || `status is ${byId(q, "bad").status}, expected missed` },
  { name: "a post just inside the horizon is not given up",
    queue: [failing({ attempts: 12, alerted: true, overdue: 47 })], expect: 0, exit: 0,
    check: (q) => byId(q, "bad").status === "pending" || `status is ${byId(q, "bad").status}, expected pending` },
  { name: "success clears the retry bookkeeping", expect: 1, exit: 0,
    queue: [{ id: "recovered", publish_at: hoursAgo(5), image: "x.jpg", caption: "fine now #KootenayMade",
              status: "pending", attempts: 4, alerted: true, error: "old error",
              next_try: new Date(Date.now() - 60e3).toISOString() }],
    check: (q) => {
      const r = byId(q, "recovered");
      const left = ["next_try", "alerted", "error"].filter((k) => k in r);
      return left.length === 0 || `stale fields survived: ${left.join(", ")}`;
    } },
  // The AI label (2026-12-02). Only ai: true carries it, on Instagram's container and as a v27 edit on Facebook.
  {
    name: "an ai post carries the label on instagram and facebook",
    queue: [{ id: "ai1", publish_at: hoursAgo(3), image: "x.jpg", caption: "ai #KootenayMade", status: "pending", ai: true }],
    expect: 1, exit: 0,
    check: (q, out) => (/AIFLAG IMAGE/.test(out) && /FBAI FB_/.test(out) && q[0].fb_ai_labeled === true)
      ? true : `label missing: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a post without ai: true carries no label anywhere",
    queue: [{ id: "ai0", publish_at: hoursAgo(3), image: "x.jpg", caption: "real #KootenayMade", status: "pending" }],
    expect: 1, exit: 0,
    check: (q, out) => (!/AIFLAG/.test(out) && !/FBAI/.test(out) && !("fb_ai_labeled" in q[0]))
      ? true : "a label was applied to a post that is not AI",
  },
  {
    name: "an ai carousel labels the carousel container only",
    queue: [{ id: "ai2", publish_at: hoursAgo(3), images: ["x.jpg", "y.jpg", "z.jpg"], caption: "ai set #KootenayMade", status: "pending", ai: true }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const flags = out.match(/AIFLAG \w+/g) || [];
      return (flags.length === 1 && flags[0] === "AIFLAG CAROUSEL") ? true : `expected one AIFLAG CAROUSEL, got ${JSON.stringify(flags)}`;
    },
  },
  {
    name: "a failed facebook label keeps the post and records the error",
    env: { FB_AI_BOOM: "1" },
    queue: [{ id: "ai3", publish_at: hoursAgo(3), image: "x.jpg", caption: "ai fb #KootenayMade", status: "pending", ai: true }],
    expect: 1, exit: 0,
    check: (q) => (/^FB_/.test(q[0].fb_post_id || "") && /simulated label failure/.test(q[0].fb_ai_error || "") && q[0].status === "published")
      ? true : `post or error lost: ${JSON.stringify(q[0])}`,
  },
  {
    name: "facebook goes out with instagram",
    queue: [{ id: "fb1", publish_at: hoursAgo(3), image: "x.jpg", caption: "c #KootenayMade", status: "pending" }],
    expect: 1, exit: 0,
    check: (q) => /^FB_/.test(q[0].fb_post_id || "") || `no fb_post_id: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a facebook failure leaves the post published and the run green",
    queue: [{ id: "fb2", publish_at: hoursAgo(3), image: "x.jpg", caption: "c #KootenayMade", status: "pending" }],
    expect: 1, exit: 0, env: { FB_BOOM: "1" },
    // Explicit ternary: `a && b` returns b, and a truthy fb_error string is
    // not `true`, so the runner read a passing case as a failing one.
    check: (q) => (q[0].status === "published" && !q[0].fb_post_id && Boolean(q[0].fb_error))
      ? true
      : `expected published with fb_error and no fb_post_id: ${JSON.stringify(q[0])}`,
  },
  {
    name: "posts from before facebook started are skipped, never backfilled",
    queue: [{ id: "old", publish_at: "2026-08-01T15:00:00Z", image: "x.jpg", caption: "c #KootenayMade", status: "published", published_at: "2026-08-01T15:01:00Z" }],
    expect: 1, exit: 0,
    check: (q) => (q[0].fb_skipped && !q[0].fb_post_id) || `expected fb_skipped, got ${JSON.stringify(q[0])}`,
  },
  {
    name: "two waiting on facebook go one per run, not together",
    queue: [
      { id: "c1", publish_at: hoursAgo(20), image: "x.jpg", caption: "c #KootenayMade", status: "published", published_at: hoursAgo(20) },
      { id: "c2", publish_at: hoursAgo(19), image: "x.jpg", caption: "c #KootenayMade", status: "published", published_at: hoursAgo(19) },
    ],
    expect: 2, exit: 0,
    check: (q) => (q.filter((e) => e.fb_post_id).length === 1)
      ? true
      : `expected exactly one facebook post this run, got ${q.filter((e) => e.fb_post_id).length}`,
  },
  {
    name: "a catch-up waits when facebook posted recently",
    queue: [
      { id: "recent", publish_at: hoursAgo(20), image: "x.jpg", caption: "c #KootenayMade", status: "published", published_at: hoursAgo(20), fb_post_id: "FB_OLD", fb_posted_at: minsAgo(20) },
      { id: "waiting", publish_at: hoursAgo(19), image: "x.jpg", caption: "c #KootenayMade", status: "published", published_at: hoursAgo(19) },
    ],
    expect: 2, exit: 0,
    check: (q) => (!q.find((e) => e.id === "waiting").fb_post_id)
      ? true
      : "posted to facebook 20 minutes after the last one, ignoring the gap",
  },
  // Lapphund Designs shares the token, so the account lookup is the only thing between its posts and
  // KMD's feed. Both halves are checked by where the calls actually went, not by what the entry claims.
  {
    name: "a lapphund post goes to lapphund's instagram and nowhere else",
    queue: [{ id: "ld1", account: "lapphund", publish_at: hoursAgo(1), image: "images/ld-x.jpg", caption: "c lapphunddesigns.com", status: "pending" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const ig = [...new Set((out.match(/IGACCOUNT (\d+)/g) || []).map((l) => l.split(" ")[1]))];
      if (ig.length !== 1 || ig[0] !== "17841459350887730") return `instagram calls went to ${ig.join(",") || "nothing"}`;
      if (/FBCALL/.test(out)) return "it posted to KMD's facebook";
      return q[0].fb_skipped ? true : "fb_skipped was not recorded";
    },
  },
  // Global Symphony for a United World, the first client (2026-10-04). Brett's law for it: its posts must
  // never interfere with any other account's, so its own feed, its own refusals and its own failures are
  // each proven here by where the calls actually went.
  {
    name: "a gsuw post goes to gsuw's instagram and nowhere else",
    queue: [{ id: "gs1", account: "gsuw", publish_at: hoursAgo(1), image: "media/gsuw-x.jpg", caption: "c gsuw.org #ArtEmbracingAwareness", status: "pending", fb_skipped: "x" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const ig = [...new Set((out.match(/IGACCOUNT (\d+)/g) || []).map((l) => l.split(" ")[1]))];
      if (ig.length !== 1 || ig[0] !== "17841474928481362") return `instagram calls went to ${ig.join(",") || "nothing"}`;
      if (/FBCALL/.test(out)) return "it posted to KMD's facebook";
      return q[0].verified_account === "gsuw_official" ? true : `owner check read ${q[0].verified_account}`;
    },
  },
  {
    name: "a failing gsuw post leaves every other brand's post in the same run untouched",
    queue: [
      { id: "k1", publish_at: hoursAgo(1), image: "x.jpg", caption: "k #KootenayMade", status: "pending" },
      { id: "l1", account: "lapphund", publish_at: hoursAgo(1), image: "images/ld-x.jpg", caption: "l lapphunddesigns.com", status: "pending", fb_skipped: "x" },
      { id: "gsfail", account: "gsuw", publish_at: hoursAgo(1), image: "media/gsuw-x.jpg", caption: "BOOM gsuw.org", status: "pending", fb_skipped: "x" },
      { id: "kl1", account: "list", publish_at: hoursAgo(1), image: "media/kl-x.jpg", caption: "kl kootenaylist.ca", status: "pending", fb_skipped: "x" },
    ],
    expect: 3, exit: 0,
    check: (q) => {
      const by = Object.fromEntries(q.map((e) => [e.id, e]));
      if (["k1", "l1", "kl1"].some((id) => by[id].status !== "published")) return `another brand did not publish: ${JSON.stringify(q.map((e) => [e.id, e.status]))}`;
      return (by.gsfail.status === "pending" && by.gsfail.attempts === 1 && by.gsfail.next_try) ? true : `gsuw failure not booked as a retry: ${JSON.stringify(by.gsfail)}`;
    },
  },
  {
    name: "a gsuw story publishes as an instagram story on gsuw only, with no caption and nothing on facebook",
    queue: [{ id: "gsst", account: "gsuw", publish_at: hoursAgo(1), story: "media/gsuw-story.jpg", caption: "story gsuw.org", status: "pending", fb_skipped: "x" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const ig = [...new Set((out.match(/IGACCOUNT (\d+)/g) || []).map((l) => l.split(" ")[1]))];
      if (ig.length !== 1 || ig[0] !== "17841474928481362") return `instagram calls went to ${ig.join(",") || "nothing"}`;
      if (!/MEDIATYPE STORIES/.test(out)) return "it was not published as a story";
      if (/FBCALL/.test(out)) return "it went to facebook";
      return true;
    },
  },
  {
    name: "a KMD story never reaches KMD's facebook",
    queue: [{ id: "kst", publish_at: hoursAgo(1), story: "images/story.jpg", caption: "story #KootenayMade", status: "pending" }],
    expect: 1, exit: 0,
    check: (q, out) => (!/FBCALL/.test(out) && /MEDIATYPE STORIES/.test(out) && /story/.test(q[0].fb_skipped || "")) ? true : `facebook touched or not a story: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a gsuw post carrying KMD markers is refused before any call",
    queue: [{ id: "gsmix", account: "gsuw", publish_at: hoursAgo(1), image: "media/gsuw-x.jpg", caption: "c gsuw.org #KootenayMade", status: "pending", fb_skipped: "x" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /brand check/.test(q[0].error || "")) ? true : `not refused: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a KMD post carrying a gsuw image is refused before any call",
    queue: [{ id: "kmix", publish_at: hoursAgo(1), image: "media/gsuw-x.jpg", caption: "c #KootenayMade", status: "pending" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /brand check/.test(q[0].error || "")) ? true : `not refused: ${JSON.stringify(q[0])}`,
  },
  {
    name: "an unknown account fails instead of falling back to KMD",
    queue: [{ id: "typo", account: "lapphnd", publish_at: hoursAgo(1), image: "x.jpg", caption: "c #KootenayMade", status: "pending" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /unknown account/.test(q[0].error || ""))
      ? true
      : `expected no instagram call and an unknown account error, got ${JSON.stringify(q[0])}`,
  },
  {
    name: "a KMD post carrying lapphund markers is refused before any call",
    queue: [{ id: "mix1", publish_at: hoursAgo(1), image: "x.jpg", caption: "c #KootenayMade lapphunddesigns.com", status: "pending" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /brand check/.test(q[0].error || "")) ? true : `not refused: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a lapphund post with a KMD image is refused before any call",
    queue: [{ id: "mix2", account: "lapphund", publish_at: hoursAgo(1), image: "images/down-1.jpg", caption: "c lapphunddesigns.com", status: "pending", fb_skipped: "x" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /brand check/.test(q[0].error || "")) ? true : `not refused: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a lapphund post with no lapphund marker is refused",
    queue: [{ id: "mix3", account: "lapphund", publish_at: hoursAgo(1), image: "images/ld-x.jpg", caption: "just words", status: "pending", fb_skipped: "x" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /brand check/.test(q[0].error || "")) ? true : `not refused: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a post that lands on the wrong feed turns the run red and is never reposted",
    queue: [{ id: "owner", account: "lapphund", publish_at: hoursAgo(1), image: "images/ld-x.jpg", caption: "c lapphunddesigns.com", status: "pending", fb_skipped: "x" }],
    expect: 1, exit: 1, env: { WRONG_OWNER: "1" },
    check: (q) => (q[0].wrong_account === "someoneelse" && q[0].status === "published") ? true : `expected published with wrong_account: ${JSON.stringify(q[0])}`,
  },
  {
    name: "the owner check records the right feed on a normal post",
    queue: [{ id: "owner2", account: "lapphund", publish_at: hoursAgo(1), image: "images/ld-x.jpg", caption: "c lapphunddesigns.com", status: "pending", fb_skipped: "x" }],
    expect: 1, exit: 0,
    check: (q) => q[0].verified_account === "lapphunddesigns" || `verified_account is ${q[0].verified_account}`,
  },
  // Two brands share this queue and post twice a day, forty minutes apart. The pacing rules are per brand
  // so neither can delay the other, while each feed still gets at most one post per run.
  {
    name: "two brands both due publish one each in the same run",
    queue: [
      { id: "k1", publish_at: hoursAgo(3), image: "x.jpg", caption: "k #KootenayMade", status: "pending" },
      { id: "l1", account: "lapphund", publish_at: hoursAgo(3), image: "images/ld-x.jpg", caption: "l lapphunddesigns.com", status: "pending", fb_skipped: "x" },
    ],
    expect: 2, exit: 0,
    check: (q, out) => {
      const ig = (out.match(/IGACCOUNT (\d+)/g) || []).map((l) => l.split(" ")[1]);
      return (ig.includes("17841446312533398") && ig.includes("17841459350887730")) ? true : `accounts posted to: ${ig.join(",")}`;
    },
  },
  {
    name: "one brand with two due still publishes only one",
    queue: [
      { id: "l1", account: "lapphund", publish_at: hoursAgo(4), image: "images/ld-x.jpg", caption: "l lapphunddesigns.com", status: "pending", fb_skipped: "x" },
      { id: "l2", account: "lapphund", publish_at: hoursAgo(3), image: "images/ld-y.jpg", caption: "l2 lapphunddesigns.com", status: "pending", fb_skipped: "x" },
    ],
    expect: 1, exit: 0,
  },
  {
    name: "a brand that just posted does not hold the other brand back",
    queue: [
      { id: "krecent", publish_at: hoursAgo(5), image: "x.jpg", caption: "k #KootenayMade", status: "published", published_at: minsAgo(10) },
      { id: "kdue", publish_at: hoursAgo(3), image: "x.jpg", caption: "k2 #KootenayMade", status: "pending" },
      { id: "ldue", account: "lapphund", publish_at: hoursAgo(3), image: "images/ld-x.jpg", caption: "l lapphunddesigns.com", status: "pending", fb_skipped: "x" },
    ],
    expect: 2, exit: 0,   // krecent was already published in the fixture; the run itself publishes only ldue
    check: (q) => {
      const l = q.find((e) => e.id === "ldue"), k = q.find((e) => e.id === "kdue");
      if (l.status !== "published") return "the lapphund post was held by KMD's recent post";
      return k.status === "pending" || "KMD posted again inside its own 45 minute floor";
    },
  },
  // Designed Reel covers (kmd-social Law 11, 2026-10-24). The cover rides as cover_url on the REELS container,
  // from the same raw base as the video. The no-cover case is the control that proves the check reads the entry.
  {
    name: "a reel with a cover sends cover_url from the raw base",
    queue: [{ id: "rc1", publish_at: hoursAgo(1), video: "media/r.mp4", cover: "media/r-cover.jpg", caption: "c #KootenayMade", status: "pending" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const urls = (out.match(/COVERURL \S+/g) || []).map((l) => l.slice(9));
      if (!/MEDIATYPE REELS/.test(out)) return "it was not published as a reel";
      return (urls.length === 1 && urls[0] === "https://raw.githubusercontent.com/AgentWarhead/kmd-social-queue/main/media/r-cover.jpg")
        ? true : `cover_url sent: ${urls.join(",") || "none"}`;
    },
  },
  {
    name: "a reel without a cover sends no cover_url",
    queue: [{ id: "rc2", publish_at: hoursAgo(1), video: "media/r.mp4", caption: "c #KootenayMade", status: "pending" }],
    expect: 1, exit: 0,
    check: (q, out) => (/MEDIATYPE REELS/.test(out) && !/COVERURL/.test(out)) ? true : "a cover_url went out with no cover set",
  },
  {
    name: "a lapphund reel with a KMD cover is refused before any call",
    queue: [{ id: "rc3", account: "lapphund", publish_at: hoursAgo(1), video: "images/ld-r.mp4", cover: "media/r-cover.jpg", caption: "c lapphunddesigns.com", status: "pending", fb_skipped: "x" }],
    expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && /brand check/.test(q[0].error || "")) ? true : `not refused: ${JSON.stringify(q[0])}`,
  },
  {
    name: "a post instagram carried earlier gets caught up on facebook",
    queue: [{ id: "catch", publish_at: hoursAgo(20), image: "x.jpg", caption: "c #KootenayMade", status: "published", published_at: hoursAgo(20) }],
    expect: 1, exit: 0,
    check: (q) => /^FB_/.test(q[0].fb_post_id || "") || `not caught up: ${JSON.stringify(q[0])}`,
  },

  // The double-post trap (2026-11-24). A run posted to Instagram and Facebook, then GitHub refused its push
  // of queue.json, so the next run saw the post still pending and posted it again. Before posting, the
  // publisher now reads the account: the same caption already live since the slot means the record was
  // lost, so it adopts that post instead of making a second.
  {
    name: "a post already live on instagram and facebook is adopted, not posted twice",
    queue: [{ id: "twin", publish_at: hoursAgo(1), image: "x.jpg", caption: "twin #KootenayMade", status: "pending" }],
    env: { LIVE_IG: JSON.stringify([{ id: "LIVE_IG_1", caption: "twin #KootenayMade", timestamp: minsAgo(50) }]),
           LIVE_FB: JSON.stringify([{ id: "LIVE_FB_1", message: "twin #KootenayMade", created_time: minsAgo(50) }]) },
    expect: 1, exit: 0,
    check: (q, out) => {
      if (/IGACCOUNT|FBCALL/.test(out)) return "it posted again";
      if (q[0].media_id !== "LIVE_IG_1") return `instagram not adopted: ${q[0].media_id}`;
      return q[0].fb_post_id === "LIVE_FB_1" || `facebook not adopted: ${q[0].fb_post_id}`;
    },
  },
  {
    name: "the same caption from an older slot does not block a new post",
    queue: [{ id: "again", publish_at: hoursAgo(1), image: "x.jpg", caption: "again #KootenayMade", status: "pending" }],
    env: { LIVE_IG: JSON.stringify([{ id: "OLD_IG", caption: "again #KootenayMade", timestamp: hoursAgo(30) }]) },
    expect: 1, exit: 0,
    check: (q, out) => (/IGACCOUNT/.test(out) && q[0].media_id !== "OLD_IG") ? true : "a weeks-old twin stopped a real post",
  },
  {
    name: "if the account cannot be read, nothing is posted blind",
    queue: [{ id: "blind", publish_at: hoursAgo(1), image: "x.jpg", caption: "blind #KootenayMade", status: "pending" }],
    env: { LIVE_BOOM: "1" }, expect: 0, exit: 0,
    check: (q, out) => (!/IGACCOUNT/.test(out) && q[0].status === "pending" && q[0].next_try) ? true : `posted or dropped: ${JSON.stringify(q[0])}`,
  },
  // Facebook takes 0 to 2 hashtags, Instagram takes the five (kmd-social, 2026-12-17). The queue holds one
  // caption, so the publisher trims it for Facebook only. Read from the calls that went out on each side.
  {
    name: "a five-tag caption goes to instagram with 5 tags and to facebook with the brand tag and the first topic tag",
    queue: [{ id: "tags5", publish_at: hoursAgo(1), image: "x.jpg", status: "pending",
              caption: "Built in Nelson.\n\nkootenaymade.ca\n\n#Kootenays #NelsonBC #ShopLocalBC #WebDesign #KootenayMade" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const texts = (tag) => (out.match(new RegExp(`^${tag} .*$`, "gm")) || []).map((l) => JSON.parse(l.slice(tag.length + 1)));
      const ig = texts("IGTEXT"), fb = texts("FBTEXT");
      const n = (s) => (s.match(/#\w+/g) || []).length;
      if (ig.length !== 1 || n(ig[0]) !== 5) return `instagram got ${JSON.stringify(ig)}`;
      if (fb.length !== 1 || n(fb[0]) !== 2) return `facebook got ${JSON.stringify(fb)}`;
      if (fb[0] !== "Built in Nelson.\n\nkootenaymade.ca\n\n#Kootenays #KootenayMade") return `facebook text not clean: ${JSON.stringify(fb[0])}`;
      return true;
    },
  },
  {
    name: "tags on their own lines leave no blank lines behind on facebook",
    queue: [{ id: "tagslines", publish_at: hoursAgo(1), images: ["x.jpg", "y.jpg"], status: "pending",
              caption: "Two #Kootenays words #NelsonBC here.\n#ShopLocalBC\n#WebDesign\n\nLast line.\n#KootenayMade" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const fb = (out.match(/^FBTEXT .*$/gm) || []).map((l) => JSON.parse(l.slice(7)));
      const ig = (out.match(/^IGTEXT .*$/gm) || []).map((l) => JSON.parse(l.slice(7)));
      if (ig.length !== 1 || (ig[0].match(/#\w+/g) || []).length !== 5) return `instagram got ${JSON.stringify(ig)}`;
      return (fb.length === 1 && fb[0] === "Two #Kootenays words here.\n\nLast line.\n#KootenayMade") ? true : `facebook got ${JSON.stringify(fb)}`;
    },
  },
  {
    name: "a caption with two tags or fewer reaches facebook unchanged",
    queue: [{ id: "tags2", publish_at: hoursAgo(1), video: "media/r.mp4", status: "pending", caption: "Short one.  Kept as written.\n\n#Kootenays #KootenayMade" }],
    expect: 1, exit: 0,
    check: (q, out) => {
      const fb = (out.match(/^FBTEXT .*$/gm) || []).map((l) => JSON.parse(l.slice(7)));
      return (fb.length === 1 && fb[0] === "Short one.  Kept as written.\n\n#Kootenays #KootenayMade") ? true : `facebook got ${JSON.stringify(fb)}`;
    },
  },
  {
    name: "a five-tag post already live on facebook in its trimmed form is adopted, not posted twice",
    queue: [{ id: "twin5", publish_at: hoursAgo(1), image: "x.jpg", status: "published", published_at: minsAgo(50), media_id: "IG_X",
              caption: "Twin. #Kootenays #NelsonBC #ShopLocalBC #WebDesign #KootenayMade" }],
    env: { LIVE_FB: JSON.stringify([{ id: "LIVE_FB_5", message: "Twin. #Kootenays #KootenayMade", created_time: minsAgo(50) }]) },
    expect: 1, exit: 0,
    check: (q, out) => (!/FBCALL/.test(out) && q[0].fb_post_id === "LIVE_FB_5") ? true : `posted again or not adopted: ${JSON.stringify(q[0])}`,
  },
  // The late alarm (2026-11-18): a post 20 minutes past its slot turns the run red once, and only once.
  { name: "a late post turns the run red once", lateAlarm: true, queue: [failing({ overdue: 1 })], expect: 0, exit: 1,
    check: (q) => byId(q, "bad").late_alarmed === true || "late_alarmed was not set" },
  { name: "a late post already alarmed stays quiet", lateAlarm: true,
    queue: [{ ...failing({ overdue: 1 }), late_alarmed: true }], expect: 0, exit: 0 },
];

let failed = 0;
for (const c of CASES) {
  const dir = mkdtempSync(path.join(tmpdir(), "kmdpub-"));
  try {
    copyFileSync(path.join(ROOT, "publish.mjs"), path.join(dir, "publish.mjs"));
    writeFileSync(path.join(dir, "runner.mjs"), RUNNER);
    // Most fixtures sit hours past their slot on purpose. The late alarm has its own cases (lateAlarm: true),
    // so everywhere else it is marked as already raised, or it turns every one of those runs red.
    const fixture = c.lateAlarm ? c.queue : c.queue.map((e) => ({ late_alarmed: true, ...e }));
    writeFileSync(path.join(dir, "queue.json"), JSON.stringify(fixture, null, 2));
    let out = "", code = 0;
    try {
      out = execFileSync(process.execPath, ["runner.mjs"],
        { cwd: dir, encoding: "utf8", env: { ...process.env, META_GRAPH_TOKEN: "test-token", ...(c.env || {}) } });
    } catch (e) {
      out = (e.stdout || "") + (e.stderr || ""); code = e.status;
    }
    const q = JSON.parse(readFileSync(path.join(dir, "queue.json"), "utf8"));
    const posted = q.filter((e) => e.status === "published" && e.id !== "z").map((e) => e.id);
    const exitOk = c.exit === undefined || code === c.exit;
    const extra = c.check ? c.check(q, out) : true;
    const ok = posted.length === c.expect && exitOk && extra === true;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"}  ${c.name}`);
    console.log(`        expected ${c.expect} published, got ${posted.length}${posted.length ? " (" + posted.join(",") + ")" : ""}` +
      (c.exit === undefined ? "" : `; expected exit ${c.exit}, got ${code}`) +
      (extra === true ? "" : `; ${extra}`));
    if (!ok) console.log(out.split("\n").map((l) => "        | " + l).join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The enqueue gate's cover check, run as the real validator against a one-entry queue (--queue). The missing
// file is the red control; the real stamped cover is the control that proves the failure comes from the path.
// The second case asks raw.githubusercontent for the cover, so it needs the network.
const PY = process.platform === "win32" ? "py" : "python3";
const reelWith = (cover) => [{
  id: "vc", publish_at: "2027-01-15T16:00:00Z", status: "pending",
  video: "media/fullcoverage-20261005.mp4", cover,
  caption: "c kootenaymade.ca #Kootenays #ShopLocalBC #ContractorLife #WebDesign #KootenayMade",
}];
// A KMD feed post on a January day for the dupe sweep cases, with the five tags the gate asks for.
const post = (id, day, image, words, tags = "#Kootenays #ShopLocalBC") => ({
  id, publish_at: `2027-01-${day}T16:00:00Z`, status: "pending", image,
  caption: `${words}\n\nkootenaymade.ca\n\n${tags} #SmallBusiness #WebDesign #KootenayMade`,
});
const DUPE_DIR = mkdtempSync(path.join(tmpdir(), "kmddupe-"));
const DUPE_COPY = path.join(DUPE_DIR, "renamed-copy.jpg").replace(/\\/g, "/");
copyFileSync(path.join(ROOT, "images", "ask-post-20260812.jpg"), DUPE_COPY);
const VALIDATOR_CASES = [
  { name: "validator: a missing cover file fails the gate", queue: reelWith("media/no-such-cover.jpg"), exit: 1,
    check: (out) => /vc: cover file missing: media\/no-such-cover\.jpg/.test(out) ? true : "no cover-missing failure named" },
  { name: "validator: the stamped cover passes the gate, served 200", queue: reelWith("media/builthere-scotties-20261029-cover.jpg"), exit: 0,
    check: (out) => (/^PASS/m.test(out) && !/cover/.test(out)) ? true : "cover check fired on a real cover" },
  // The dupe sweep (2026-12-17). The planted copy is a real image saved under a new name, so only the hash can
  // catch it; the second post using a different real image is the control that proves the hash reads content.
  { name: "validator: the same picture under a new name fails the dupe sweep",
    queue: [post("d1", 15, "images/ask-post-20260812.jpg", "One picture."), post("d2", 16, DUPE_COPY, "Another post.")], exit: 1,
    check: (out) => /d2: media is byte-identical to images\/ask-post-20260812\.jpg in d1 \(dupe sweep\)/.test(out) ? true : "no dupe failure named" },
  { name: "validator: two different pictures pass the dupe sweep",
    queue: [post("d1", 15, "images/ask-post-20260812.jpg", "One picture."), post("d2", 16, "images/ask-post-20260819.jpg", "Another post.")], exit: 0,
    check: (out) => (/^PASS/m.test(out) && !/dupe sweep|alike/.test(out)) ? true : "the sweep fired on two different pictures" },
  // Captions above half alike, hashtags set aside, are a warning: the near copy is the red control, two
  // unrelated captions the green one.
  { name: "validator: a near-duplicate caption is named",
    queue: [post("c1", 15, "images/ask-post-20260812.jpg", "Winter is slow for most trades in the Kootenays, so it is the month to get your website fixed before spring.", "#Nelson #Trades"),
            post("c2", 16, "images/ask-post-20260819.jpg", "Winter is slow for most trades around the Kootenays, so this is the month to get the website fixed before the spring rush.", "#Trail #Builders")], exit: 0,
    check: (out) => /WARNING: c1 and c2 \(kmd\) captions are \d+% alike/.test(out) ? true : "no near-duplicate warning" },
  { name: "validator: two unrelated captions raise no near-duplicate warning",
    queue: [post("c1", 15, "images/ask-post-20260812.jpg", "Winter is slow for most trades in the Kootenays, so it is the month to get your website fixed before spring."),
            post("c2", 16, "images/ask-post-20260819.jpg", "A bakery in Rossland asked why their hours were wrong on Google. Here is the ten minute fix.")], exit: 0,
    check: (out) => (/^PASS/m.test(out) && !/alike/.test(out)) ? true : "a warning fired on unrelated captions" },
];
for (const c of VALIDATOR_CASES) {
  const dir = mkdtempSync(path.join(tmpdir(), "kmdval-"));
  try {
    const file = path.join(dir, "queue.json");
    writeFileSync(file, JSON.stringify(c.queue, null, 2));
    let out = "", code = 0;
    try {
      out = execFileSync(PY, [path.join(ROOT, "tools", "validate_queue.py"), "--queue", file], { encoding: "utf8" });
    } catch (e) {
      out = (e.stdout || "") + (e.stderr || ""); code = e.status;
    }
    const extra = c.check(out);
    const ok = code === c.exit && extra === true;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"}  ${c.name}`);
    console.log(`        expected exit ${c.exit}, got ${code}` + (extra === true ? "" : `; ${extra}`));
    if (!ok) console.log(out.split("\n").map((l) => "        | " + l).join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

rmSync(DUPE_DIR, { recursive: true, force: true });
const total = CASES.length + VALIDATOR_CASES.length;
console.log(failed ? `\n${failed} of ${total} FAILED` : `\nPASS: ${total} cases`);
process.exit(failed ? 1 : 0);

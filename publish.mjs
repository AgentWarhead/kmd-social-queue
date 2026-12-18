// KMD Instagram cloud publisher. Runs on GitHub Actions cron; publishes
// due queue entries via the Instagram Graph API. The laptop is not the
// clock; this is. Token comes from the META_GRAPH_TOKEN repo secret.
import { readFileSync, writeFileSync } from "node:fs";

const IG_ID = "17841446312533398";               // Kootenay Made Digital
// Every entry belongs to one brand, KMD unless it says otherwise. Added 2026-09-17 when Lapphund Designs
// joined: its Page and Instagram were assigned to the kmd-shade system user, so one token reaches both
// brands and the only thing keeping a Lapphund post off KMD's feed is this lookup. An unknown account
// throws rather than falling back, because a fallback here would publish to the wrong brand.
// Mirrors tools/brands.py, which the pre-push gate reads. Change both together.
const ACCOUNTS = {
  kmd: { ig: IG_ID, username: "kootenaymadedigital", markers: ["#kootenaymade", "kootenaymade.ca"], imagePrefix: null },
  lapphund: { ig: "17841459350887730", username: "lapphunddesigns", markers: ["lapphunddesigns.com", "#lapphunddesigns"], imagePrefix: "images/ld-" },
  list: { ig: "17841442960494232", username: "kootenaylist", markers: ["kootenaylist.ca"], imagePrefix: "media/kl-" },
  // Global Symphony for a United World (client, 2026-10-04). Instagram reached through its Page link.
  gsuw: { ig: "17841474928481362", username: "gsuw_official", markers: ["gsuw.org", "#globalsymphonyforaunitedworld", "#artembracingawareness", "#kindnessprints", "#frantisekstrouhal"], imagePrefix: "media/gsuw-" },
  // The Kootenay Slate (2026-10-13). Its marker is its hashtag, not its domain: KMD and List posts link
  // kootenayslate.ca on purpose. Facebook is scheduled natively on its own Page, like the List's.
  slate: { ig: "17841455973071151", username: "kootenayslate", markers: ["#kootenayslate"], imagePrefix: "media/ks-" },
  // Kootenay Helpers (2026-11-18). Page and Instagram moved into the KMD portfolio and assigned to kmd-shade.
  // Marker is its hashtag, not its domain: List and Slate posts link kootenayhelpers.ca on purpose.
  helpers: { ig: "17841462409969574", username: "kootenayhelpers", markers: ["#kootenayhelpers"], imagePrefix: "media/kh-" },
};
// Brett's law, 2026-09-17: a post on the wrong account is never acceptable. The pre-push gate already
// refuses one; this is the last check before the API call, so a queue edited by hand after the gate
// still cannot put a post on the wrong feed. It reads the post itself, not just the label on it.
function assertBrand(entry) {
  const account = entry.account || "kmd";
  const mine = ACCOUNTS[account];
  if (!mine) throw new Error(`unknown account "${entry.account}"`);
  const text = String(entry.caption || "").toLowerCase();
  const media = [...(entry.images || [entry.image || entry.video || entry.story]), entry.cover].filter(Boolean);
  if (!mine.markers.some(m => text.includes(m))) throw new Error(`brand check: no ${account} marker in the caption`);
  for (const [other, b] of Object.entries(ACCOUNTS)) {
    if (other === account) continue;
    const hit = b.markers.filter(m => text.includes(m));
    if (hit.length) throw new Error(`brand check: ${account} post carries ${other} markers (${hit.join(", ")})`);
    if (b.imagePrefix && media.some(m => m.startsWith(b.imagePrefix))) throw new Error(`brand check: ${account} post uses a ${other} image`);
  }
  if (mine.imagePrefix && media.some(m => !m.startsWith(mine.imagePrefix))) throw new Error(`brand check: ${account} post uses an image outside ${mine.imagePrefix}`);
}
function igOf(entry) {
  assertBrand(entry);
  return ACCOUNTS[entry.account || "kmd"].ig;
}

// After publishing, ask Instagram whose feed the post is actually on. A mismatch cannot be undone from
// here (the API has no delete), so it screams: the run goes red and the entry names the account it hit.
async function verifyOwner(entry, mediaId) {
  const want = ACCOUNTS[entry.account || "kmd"].username;
  try {
    const res = await fetch(`${API}/${mediaId}?fields=username&access_token=${TOKEN}`);
    const json = await res.json();
    if (json.error) { console.error(`owner check could not run for ${entry.id}: ${json.error.message}`); return; }
    entry.verified_account = json.username;
    if (json.username !== want) {
      entry.wrong_account = json.username;
      newFailure = true;
      console.error(`WRONG ACCOUNT: ${entry.id} was meant for @${want} and is on @${json.username}. Remove it by hand now.`);
    }
  } catch (e) {
    console.error(`owner check could not run for ${entry.id}: ${e.message}`);
  }
}
const FB_PAGE_ID = "1001276889744302";          // Kootenay Made Digital
// Facebook publishing started here. Anything scheduled before this date was
// an Instagram-only post and stays that way; without this line, switching the
// channel on would push the whole back catalogue onto the page in one run.
const FB_FROM = "2026-09-08T00:00:00Z";
// Catch-ups are extra posts landing beside a schedule that is already
// running, so they spread across the day rather than arriving in a clump.
// Runs land every 3.3 hours on average, so in practice this is at most one
// extra Facebook post per run.
const FB_CATCHUP_GAP_MIN = 150;
const TOKEN = process.env.META_GRAPH_TOKEN;
const REPO = process.env.GITHUB_REPOSITORY || "AgentWarhead/kmd-social-queue";
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const API = "https://graph.facebook.com/v21.0";

if (!TOKEN) { console.error("no META_GRAPH_TOKEN"); process.exit(1); }

const queue = JSON.parse(readFileSync("queue.json", "utf8"));
const now = new Date();
let changed = false;
let newFailure = false;

// The cron asks for every 15 minutes and GitHub does not oblige. Measured
// over 30 real runs the gap ran 1.7 to 5.8 hours, median 3.3. Slots four
// hours apart therefore land in the SAME run, and the loop below would
// fire them seconds apart. So a run publishes at most one post, and only
// if the last one has had time to breathe. A backlog drains one per run;
// posts arriving late is a schedule slipping, posts arriving together is
// a feed looking broken.
const MIN_GAP_MIN = 45;

// Retry policy, Brett's call 2026-09-08: a post is never abandoned for a
// transient failure. It keeps trying on a widening backoff until it either
// publishes or goes so far past its slot that publishing it would be worse
// than not. The old code gave up after three attempts, which meant one bad
// afternoon silently cost a post.
//
// The horizon exists because late is not free. A caption that opens with
// "Saturday." is wrong on Monday, and a scan finding described as "this
// week" stops being true. Two days is the point where the content starts
// lying, so that is where a human gets asked instead of a robot deciding.
const RETRY_BACKOFF_MIN = [15, 30, 60, 120, 240];
const GIVE_UP_HOURS = 48;
const backoffFor = (n) => RETRY_BACKOFF_MIN[Math.min(n, RETRY_BACKOFF_MIN.length) - 1];
// Both rules are PER BRAND, since 2026-09-27. They exist so one feed does not receive two posts seconds
// apart; they were never meant to let one brand's schedule delay another's. With two brands posting twice
// a day, forty minutes apart, a shared floor would have pushed a post into the next run every day.
const accountOf = (e) => e.account || "kmd";
const lastPublishedFor = (account) => queue
  .filter(e => e.status === "published" && e.published_at && accountOf(e) === account)
  .map(e => new Date(e.published_at))
  .sort((a, b) => b - a)[0];
function breathingRoom(account) {
  const last = lastPublishedFor(account);
  if (!last) return true;
  const mins = (now - last) / 60000;
  if (mins < MIN_GAP_MIN) {
    console.log(`${account}: last post was ${Math.round(mins)} min ago, under the ${MIN_GAP_MIN} min floor; holding this brand`);
    return false;
  }
  return true;
}

async function api(path, params) {
  const body = new URLSearchParams({ ...params, access_token: TOKEN });
  const res = await fetch(`${API}/${path}`, { method: "POST", body });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  return json;
}

// The page token is fetched at run time rather than stored: page tokens
// derived from the user token inherit its expiry, so a second secret to
// rotate buys nothing.
let pageTokenCache;
async function pageToken() {
  if (pageTokenCache) return pageTokenCache;
  const res = await fetch(`${API}/me/accounts?fields=id,access_token&access_token=${TOKEN}`);
  const json = await res.json();
  if (json.error) throw new Error(`page token: ${json.error.message}`);
  const page = (json.data || []).find(p => p.id === FB_PAGE_ID);
  if (!page?.access_token) throw new Error(`page ${FB_PAGE_ID} not reachable with this token`);
  pageTokenCache = page.access_token;
  return pageTokenCache;
}

// The live check (2026-11-26). On 2026-11-24 a run posted to Instagram and Facebook, then GitHub refused its
// push of queue.json ("fatal error in commit_refs_rules"), so the record of those posts was lost and the next
// run posted both again, on KMD and on Kootenay Helpers. The queue file alone cannot be trusted to know what
// is live, so before posting we read the account itself. A post carrying the same caption, made no earlier
// than an hour before the slot, means a run already did this one: adopt it instead of making a second.
// If the account cannot be read, the post waits for a retry rather than going out blind.
const sameText = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 300);
const sinceSlot = (entry) => new Date(entry.publish_at).getTime() - 3600e3;
async function liveIgTwin(entry) {
  if (entry.story || !entry.caption) return null;
  const ig = ACCOUNTS[entry.account || "kmd"].ig;
  const res = await fetch(`${API}/${ig}/media?fields=id,caption,timestamp&limit=25&access_token=${TOKEN}`);
  const json = await res.json();
  if (json.error) throw new Error(`live check could not read the account: ${json.error.message}`);
  const want = sameText(entry.caption);
  return (json.data || []).find(m => sameText(m.caption) === want && new Date(m.timestamp).getTime() >= sinceSlot(entry)) || null;
}
async function liveFbTwin(entry) {
  const token = await pageToken();
  const res = await fetch(`${API}/${FB_PAGE_ID}/published_posts?fields=id,message,created_time&limit=25&access_token=${token}`);
  const json = await res.json();
  if (json.error) throw new Error(`live check could not read the page: ${json.error.message}`);
  // The page shows the trimmed caption; a post made before the trim shows the full one. Either is a twin.
  const want = new Set([sameText(facebookCaption(entry.caption)), sameText(entry.caption)]);
  return (json.data || []).find(p => want.has(sameText(p.message)) && new Date(p.created_time).getTime() >= sinceSlot(entry)) || null;
}

// Facebook takes 0 to 2 hashtags; Instagram keeps its five (kmd-social, 2026-12-17). The queue holds one
// caption for both, so Facebook gets it with every tag after the first two taken out. A line left holding
// nothing but removed tags goes with them, spacing closes where a tag left, and a caption with two tags or
// fewer goes out exactly as written. A tag is a # at the start of a word, so a link's #anchor stays.
// The account's own brand tag (#KootenayMade and the like, read from ACCOUNTS) is kept first, so a brand
// tag that sits last is never the one dropped; the first topic tags fill what is left (chair, 2026-12-17).
const FB_MAX_TAGS = 2;
const TAG = /(?<!\S)#[\p{L}\p{N}_]+/gu;
const BRAND_TAGS = new Set(Object.values(ACCOUNTS).flatMap((a) => a.markers).filter((m) => m.startsWith("#")).map((m) => m.toLowerCase()));
function facebookCaption(caption) {
  const text = String(caption || "");
  const tags = text.match(TAG) || [];
  if (tags.length <= FB_MAX_TAGS) return text;
  const keep = new Set();
  tags.forEach((t, i) => { if (keep.size < FB_MAX_TAGS && BRAND_TAGS.has(t.toLowerCase())) keep.add(i); });
  tags.forEach((t, i) => { if (keep.size < FB_MAX_TAGS && !BRAND_TAGS.has(t.toLowerCase())) keep.add(i); });
  let seen = -1;
  const lines = text.split("\n").flatMap((line) => {
    let cut = false;
    const kept = line.replace(TAG, (tag) => (keep.has(++seen) ? tag : ((cut = true), "")));
    if (!cut) return [line];
    const tidy = kept.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,!?;:])/g, "$1").trim();
    return tidy ? [tidy] : [];
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function fbPost(path, params) {
  const token = await pageToken();
  const body = new URLSearchParams({ ...params, access_token: token });
  const res = await fetch(`${API}/${path}`, { method: "POST", body });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  return json;
}

// The AI label (Meta, 2026-12-02: realistic AI content posted without a label is cut from recommendations,
// and a profile that keeps doing it loses recommendations on every post). A label does not cut reach; leaving
// it off realistic AI does. So an entry carries ai: true only when a viewer could mistake it for a real photo,
// video or recording (generated photoreal scenes, generated film). Designed cards, real captures and
// illustration stay unlabelled, because a label on a real screenshot tells people real work is AI.
// Instagram takes the label on the container at publish time, on every API version (changelog 2026-06-22;
// on a carousel only the carousel container). Facebook takes it by editing the post after it exists, from
// Graph API v27.0 (2026-11-04), so that one call goes to v27 whatever API says.
const aiFlag = (entry) => (entry.ai === true ? { is_ai_generated: "true" } : {});
const API_AI_EDIT = "https://graph.facebook.com/v27.0";
async function labelFacebookAi(entry, postId) {
  if (entry.ai !== true) return;
  try {
    const token = await pageToken();
    const body = new URLSearchParams({ is_ai_generated: "true", access_token: token });
    const res = await fetch(`${API_AI_EDIT}/${postId}`, { method: "POST", body });
    const json = await res.json();
    if (json.error) throw new Error(json.error.message);
    entry.fb_ai_labeled = true;
    delete entry.fb_ai_error;
  } catch (e) {
    // The post itself is live; a missing label is reported, never a reason to post again.
    entry.fb_ai_error = String(e.message).slice(0, 300);
    console.error(`facebook AI label FAILED ${entry.id}: ${entry.fb_ai_error}`);
  }
}

// Video posts as a video, one image as a photo, and a set of images as a
// single post with several photos attached, which is Facebook's shape for
// what Instagram calls a carousel.
async function publishToFacebook(entry) {
  if (entry.video) {
    const r = await fbPost(`${FB_PAGE_ID}/videos`, {
      file_url: RAW + entry.video,
      description: facebookCaption(entry.caption),
    });
    await labelFacebookAi(entry, r.post_id || r.id);
    return r.id;
  }
  if (entry.images?.length) {
    const ids = [];
    for (const img of entry.images) {
      const r = await fbPost(`${FB_PAGE_ID}/photos`, { url: RAW + img, published: "false" });
      ids.push(r.id);
    }
    const r = await fbPost(`${FB_PAGE_ID}/feed`, {
      message: facebookCaption(entry.caption),
      ...Object.fromEntries(ids.map((id, i) => [`attached_media[${i}]`, JSON.stringify({ media_fbid: id })])),
    });
    await labelFacebookAi(entry, r.id);
    return r.id;
  }
  const r = await fbPost(`${FB_PAGE_ID}/photos`, { url: RAW + entry.image, caption: facebookCaption(entry.caption) });
  await labelFacebookAi(entry, r.post_id || r.id);
  return r.id;
}

// Runs after Instagram, and for entries Instagram already carried on an
// earlier run. Never touches entry.status, so it cannot trigger an Instagram
// republish.
const fbHandled = new Set();
async function catchUpFacebook(entry) {
  if (entry.fb_post_id || entry.fb_skipped || fbHandled.has(entry.id)) return;
  fbHandled.add(entry.id);
  // FB_PAGE_ID is KMD's page. Any other brand's post stops here, whatever else the entry says: its
  // Facebook copy is scheduled natively on that brand's own page when the slate is enqueued.
  if (entry.story) {
    entry.fb_skipped = "an instagram story; nothing goes to facebook";
    changed = true;
    return;
  }
  if ((entry.account || "kmd") !== "kmd") {
    entry.fb_skipped = "not a KMD post; its facebook is scheduled on its own page";
    changed = true;
    return;
  }
  if (new Date(entry.publish_at) < new Date(FB_FROM)) {
    entry.fb_skipped = "before facebook publishing started";
    changed = true;
    return;
  }
  try {
    const twin = await liveFbTwin(entry);
    if (twin) {
      entry.fb_post_id = twin.id;
      entry.fb_posted_at = twin.created_time;
      entry.fb_adopted = "already live on the page; an earlier run's record was lost";
      delete entry.fb_error;
      console.log(`facebook ${entry.id} ADOPTED ${twin.id}: already live, not posted twice`);
      changed = true;
      return;
    }
    entry.fb_post_id = await publishToFacebook(entry);
    entry.fb_posted_at = new Date().toISOString();
    delete entry.fb_error;
    console.log(`facebook ${entry.id} -> ${entry.fb_post_id}`);
  } catch (e) {
    entry.fb_attempts = (entry.fb_attempts || 0) + 1;
    entry.fb_error = String(e.message).slice(0, 300);
    console.error(`facebook FAILED ${entry.id} (attempt ${entry.fb_attempts}): ${entry.fb_error}`);
  }
  changed = true;
}

async function waitReady(containerId, attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(`${API}/${containerId}?fields=status_code&access_token=${TOKEN}`);
    const json = await res.json();
    if (json.status_code === "FINISHED") return;
    if (json.status_code === "ERROR") throw new Error("container ERROR");
    await new Promise(r => setTimeout(r, 5000));
  }
  throw new Error("container not ready after 60s");
}

async function publishImage(entry) {
  const ig = igOf(entry);
  const c = await api(`${ig}/media`, {
    image_url: RAW + entry.image,
    caption: entry.caption,
    ...aiFlag(entry),
  });
  await waitReady(c.id);
  const pub = await api(`${ig}/media_publish`, { creation_id: c.id });
  return pub.id;
}

async function publishCarousel(entry) {
  const ig = igOf(entry);
  const children = [];
  for (const img of entry.images) {
    const c = await api(`${ig}/media`, {
      image_url: RAW + img,
      is_carousel_item: "true",
    });
    await waitReady(c.id);
    children.push(c.id);
  }
  const carousel = await api(`${ig}/media`, {
    media_type: "CAROUSEL",
    children: children.join(","),
    caption: entry.caption,
    ...aiFlag(entry),
  });
  await waitReady(carousel.id);
  const pub = await api(`${ig}/media_publish`, { creation_id: carousel.id });
  return pub.id;
}

const publishedThisRun = new Set();
for (const entry of queue) {
  if (entry.status !== "pending") continue;
  if (new Date(entry.publish_at) > now) continue;
  if (entry.next_try && new Date(entry.next_try) > now) continue;   // still in backoff
  const account = accountOf(entry);
  if (publishedThisRun.has(account)) continue;                      // one per brand per run
  if (!breathingRoom(account)) continue;
  try {
    console.log(`publishing ${entry.id}...`);
    igOf(entry);                                                     // the brand check runs before anything is read or posted
    const twin = await liveIgTwin(entry);
    if (twin) {
      entry.adopted = "already live on the account; an earlier run's record was lost";
      console.log(`ADOPTED ${entry.id} -> ${twin.id}: already live, not posted twice`);
    }
    const mediaId = twin ? twin.id : entry.story ? await publishStory(entry) : entry.video ? await publishReel(entry) : entry.images ? await publishCarousel(entry) : await publishImage(entry);
    entry.status = "published";
    entry.media_id = mediaId;
    entry.published_at = new Date().toISOString();
    if (twin) entry.verified_account = ACCOUNTS[entry.account || "kmd"].username;   // found by listing that account's own posts
    else await verifyOwner(entry, mediaId);
    delete entry.next_try;
    delete entry.alerted;
    delete entry.error;
    console.log(`published ${entry.id} -> ${mediaId}`);
    changed = true;
    publishedThisRun.add(account);
    await catchUpFacebook(entry);
    continue;   // one per brand per run, so each feed's backlog spaces itself out
  } catch (e) {
    entry.attempts = (entry.attempts || 0) + 1;
    entry.error = String(e.message).slice(0, 300);
    const overdueH = (now - new Date(entry.publish_at)) / 3600e3;
    if (overdueH > GIVE_UP_HOURS) {
      entry.status = "missed";
      newFailure = true;
      console.error(`MISSED ${entry.id}: ${overdueH.toFixed(1)} h past its slot after ${entry.attempts} attempts. Giving up, because posting it now would be worse than not. Last error: ${entry.error}`);
    } else {
      const wait = backoffFor(entry.attempts);
      entry.next_try = new Date(now.getTime() + wait * 60000).toISOString();
      if (entry.attempts >= 3 && !entry.alerted) {
        entry.alerted = true;      // shout once, then keep working quietly
        newFailure = true;
        console.error(`STRUGGLING ${entry.id}: ${entry.attempts} attempts, ${overdueH.toFixed(1)} h overdue, still retrying every ${wait} min: ${entry.error}`);
      } else {
        console.error(`RETRY ${entry.id} (attempt ${entry.attempts}, next in ${wait} min): ${entry.error}`);
      }
    }
  }
  changed = true;
}

// Facebook catch-up for posts Instagram carried on an earlier run. One per
// run, and only once the last Facebook post has had time to breathe, so a
// backlog spreads across the day instead of landing in a clump.
const lastFb = queue
  .filter(e => e.fb_posted_at)
  .map(e => new Date(e.fb_posted_at))
  .sort((a, b) => b - a)[0];
const fbGapOk = !lastFb || (now - lastFb) / 60000 >= FB_CATCHUP_GAP_MIN;

for (const entry of queue) {
  if (entry.status !== "published") continue;
  if (entry.fb_post_id || entry.fb_skipped || fbHandled.has(entry.id)) continue;
  if (new Date(entry.publish_at) < new Date(FB_FROM)) { entry.fb_skipped = "before facebook publishing started"; changed = true; continue; }
  if (!fbGapOk) {
    console.log(`facebook catch-up held: last facebook post ${Math.round((now - lastFb) / 60000)} min ago, under the ${FB_CATCHUP_GAP_MIN} min floor`);
    break;
  }
  await catchUpFacebook(entry);
  break;   // one extra post per run
}

// The late alarm (Brett, 2026-11-18: no client should be the one to tell us a
// morning post went out at 7 pm). Any post, on any account, still pending 20
// minutes past its slot turns this run red ONCE for that post, so GitHub emails
// the boss right away, whatever the cause: a dead token, an outage, a stuck
// retry. late_alarmed is saved with the queue so later runs stay quiet.
const LATE_ALARM_MIN = 20;
for (const entry of queue) {
  if (entry.status !== "pending" || entry.late_alarmed) continue;
  const lateMin = (now - new Date(entry.publish_at)) / 60000;
  if (lateMin <= LATE_ALARM_MIN) continue;
  entry.late_alarmed = true;
  newFailure = true;
  changed = true;
  console.error(`LATE ${entry.id} (${accountOf(entry)}): ${Math.round(lateMin)} min past its slot and not out yet${entry.error ? `; last error: ${entry.error}` : ""}`);
}

if (changed) {
  writeFileSync("queue.json", JSON.stringify(queue, null, 2) + "\n");
  console.log("queue updated");
} else {
  console.log("nothing due");
}

// A failure turns the run red ONCE, on the run where it happened, so
// GitHub emails the boss.
//
// It used to go red on every later run too, because the condition read a
// queue-wide "failed" state against an "acknowledged" flag that nothing in
// this repo ever set. Two things followed. Every run stayed red forever, so
// a SECOND real failure looked identical to the first and was invisible.
// Worse, the workflow only committed queue.json when this file exited 0, so
// once a failure existed the queue status stopped being saved, and every
// post that succeeded got published again on the next run. The workflow now
// commits with if: always(), and this exits 1 only for a failure that just
// happened.
const struggling = queue.filter(e => e.status === "pending" && e.attempts);
if (struggling.length) {
  console.log(`still retrying: ${struggling.map(e => `${e.id} (${e.attempts} attempts, next ${e.next_try})`).join(", ")}`);
}
const missed = queue.filter(e => e.status === "missed");
if (missed.length) {
  console.log(`gave up on: ${missed.map(e => e.id).join(", ")} (needs a human)`);
}
if (newFailure) {
  console.error("a post needs attention; see queue.json. It is still being retried unless it says missed.");
  process.exit(1);
}

// Reels: video processing is slower, so the readiness poll gets 5 minutes.
// Stories (2026-10-04, Global Symphony's Soul Journey invitations). The API publishes an image story
// but cannot add a link sticker, so the invitation and the address are part of the image itself.
// A story carries no caption; entry.caption is only the label the brand gate reads.
async function publishStory(entry) {
  const ig = igOf(entry);
  const c = await api(`${ig}/media`, { media_type: "STORIES", image_url: RAW + entry.story, ...aiFlag(entry) });
  await waitReady(c.id);
  const pub = await api(`${ig}/media_publish`, { creation_id: c.id });
  return pub.id;
}

// A designed cover (kmd-social Law 11, 2026-10-24) rides as cover_url: Meta fetches it from the public URL,
// JPEG, 8MB at most, 9:16 or it is centre-cropped to 9:16. Without one Instagram uses the first frame.
// Facebook keeps its own frame: its video thumb takes raw upload data, not a URL.
async function publishReel(entry) {
  const ig = igOf(entry);
  const c = await api(`${ig}/media`, {
    media_type: "REELS",
    video_url: RAW + entry.video,
    caption: entry.caption,
    share_to_feed: "true",
    ...(entry.cover ? { cover_url: RAW + entry.cover } : {}),
    ...aiFlag(entry),
  });
  await waitReady(c.id, 100);
  const pub = await api(`${ig}/media_publish`, { creation_id: c.id });
  return pub.id;
}

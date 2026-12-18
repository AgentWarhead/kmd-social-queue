# -*- coding: utf-8 -*-
"""The enqueue gate. Run before EVERY push that touches queue.json:

    py tools/validate_queue.py

Born 2026-08-24 after a slate built on the 22nd was enqueued on the
24th with its dates unchanged; the idempotent publisher then fired all
five backdated posts in one morning. The publisher is correct to fire
anything past due, so the gate lives here: nothing pending may carry a
publish_at in the past, and while we are here, every entry gets the
mechanical checks a stamped slate must already have passed.

Exits 1 with named failures; prints PASS with counts otherwise.
"""
import difflib
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from brands import BRANDS, brand_problems, pacific_date, cadence_problems
fails = []

# --queue <file> checks another queue against this repo's media: how the red controls prove each check fires.
QUEUE = sys.argv[sys.argv.index('--queue') + 1] if '--queue' in sys.argv else os.path.join(ROOT, 'queue.json')
try:
    q = json.load(io.open(QUEUE, encoding='utf-8-sig'))
except Exception as e:
    print('FAIL: queue.json does not parse: %s' % e)
    sys.exit(1)

now = datetime.now(timezone.utc)
pending = [e for e in q if e.get('status') == 'pending']

# A post the publisher gave up on. It kept retrying for two days and the
# content went stale, so a human has to decide: re-date it, rewrite it, or
# cancel it. Silence here would let one quietly rot in the queue.
missed = [e for e in q if e.get('status') == 'missed']

KILL = re.compile(r'\b(financing|loan|installments?|interest|rent-to-own|down payment)\b', re.I)

# The publisher does not read media off this disk. It hands Instagram a
# raw.githubusercontent URL, so a file that exists locally and was never
# committed is a 404 at publish time, and a post that dies three times.
# os.path.exists is the wrong question on its own.
try:
    TRACKED = set(subprocess.check_output(
        ['git', 'ls-files'], cwd=ROOT, text=True).replace(os.sep, '/').split('\n'))
except Exception as exc:
    TRACKED = None
    print('WARNING: could not read the git index (%s), so the committed check is skipped' % exc)

# Instagram caps a caption at 2200 characters.
CAPTION_MAX = 2200

# Meta's Reels cover spec (IG User Media reference, checked 2026-10-24): JPEG, 8MB maximum.
COVER_MAX_BYTES = 8 * 1024 * 1024
# The publisher's RAW base. Change both together.
RAW = 'https://raw.githubusercontent.com/AgentWarhead/kmd-social-queue/main/'


def served(path):
    """The HTTP status raw.githubusercontent gives for a repo path, or the error that stopped the ask."""
    try:
        req = urllib.request.Request(RAW + urllib.parse.quote(path), method='HEAD')
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status
    except urllib.error.HTTPError as exc:
        return exc.code
    except Exception as exc:
        return 'unreachable: %s' % exc


no_cover = []

for e in pending:
    eid = e.get('id', '<no id>')
    try:
        t = datetime.fromisoformat(e['publish_at'].replace('Z', '+00:00'))
        if t <= now:
            fails.append('%s: publish_at %s is in the past (the misfire law)' % (eid, e['publish_at']))
    except Exception:
        fails.append('%s: publish_at unparseable: %r' % (eid, e.get('publish_at')))

    media = e.get('images') or ([e['image']] if e.get('image') else []) or ([e['video']] if e.get('video') else []) \
        or ([e['story']] if e.get('story') else [])
    if not media:
        fails.append('%s: no media' % eid)
    for m in media:
        if not os.path.exists(os.path.join(ROOT, m)):
            fails.append('%s: media file missing: %s' % (eid, m))
        elif TRACKED is not None and m.replace(os.sep, '/') not in TRACKED:
            fails.append('%s: media on disk but NOT COMMITTED, so it will 404 '
                         'when the publisher fetches it: %s' % (eid, m))

    # A Reel's designed cover (kmd-social Law 11). The publisher hands Instagram the raw URL as cover_url,
    # so the same questions as media apply, plus Meta's spec: JPEG, 8MB at most. The served check asks
    # the URL itself, because a cover that is committed and never pushed is a 404 Meta will not report.
    cover = e.get('cover')
    if 'cover' in e and not cover:
        fails.append('%s: "cover" set but empty' % eid)
    elif cover:
        if not e.get('video'):
            fails.append('%s: cover set on a post that is not a reel (cover_url is REELS only): %s' % (eid, cover))
        if not cover.lower().endswith(('.jpg', '.jpeg')):
            fails.append('%s: cover must be a JPEG (Meta spec): %s' % (eid, cover))
        if not os.path.exists(os.path.join(ROOT, cover)):
            fails.append('%s: cover file missing: %s' % (eid, cover))
        elif os.path.getsize(os.path.join(ROOT, cover)) > COVER_MAX_BYTES:
            fails.append('%s: cover is %.1f MB, Meta caps it at 8 MB: %s'
                         % (eid, os.path.getsize(os.path.join(ROOT, cover)) / 1e6, cover))
        elif TRACKED is not None and cover not in TRACKED:
            fails.append('%s: cover on disk but NOT COMMITTED, so it will 404: %s' % (eid, cover))
        else:
            code = served(cover)
            if code != 200:
                fails.append('%s: cover not served (%s) at %s%s. Push the media commit first, then rerun.'
                             % (eid, code, RAW, cover))
        media_for_brand = media + [cover]
    else:
        media_for_brand = media
        if e.get('video'):
            no_cover.append(eid)

    cap = e.get('caption', '')
    if len(cap) > CAPTION_MAX:
        fails.append('%s: caption is %d characters, Instagram caps it at %d'
                     % (eid, len(cap), CAPTION_MAX))
    # The wrong-account gate (Brett, 2026-09-17: never, under any circumstances). The brand is read from the
    # post itself, its markers and its image, and must agree with the account it is queued for.
    account = e.get('account', 'kmd')
    for why in brand_problems(account, cap, (media or [None])[0]):
        fails.append('%s: WRONG ACCOUNT RISK, queued for %s but %s' % (eid, account, why))
    for m in media_for_brand[1:]:
        for why in brand_problems(account, cap, m):
            if 'image' in why:
                fails.append('%s: WRONG ACCOUNT RISK, %s' % (eid, why))
    if account != 'kmd' and not e.get('fb_skipped'):
        fails.append('%s: a %s post must carry fb_skipped, or the publisher would try KMD facebook' % (eid, account))
    # Five tags is Instagram's law. Facebook takes 0 to 2 (kmd-social, 2026-12-17), but an entry holds one
    # caption for both platforms, so the gate keeps 5 here and publish.mjs (facebookCaption) cuts every tag
    # after the second before the caption goes to Facebook. Write five; Facebook gets the first two.
    tags = re.findall(r'#\w+', cap)
    if e.get('story'):
        pass   # a story sends no caption: its caption is only the label the brand gate reads, so no tag law
    elif len(tags) != 5:
        fails.append('%s: %d hashtags, law says exactly 5' % (eid, len(tags)))
    elif account == 'kmd' and tags[-1] != '#KootenayMade':
        fails.append('%s: #KootenayMade is not the last tag' % eid)
    elif account != 'kmd' and '#KootenayMade' in tags:
        fails.append('%s: #KootenayMade on a %s post' % (eid, account))
    if '—' in cap:
        fails.append('%s: em dash in caption' % eid)
    # The kill-list is KMD's own offer language (kmd-brand rule 3). The List names third-party programs
    # that really are loans (Community Futures, BDC), which kmd-brand's carve-out allows, so it binds KMD only.
    m = KILL.search(cap) if account == 'kmd' else None
    if m:
        fails.append('%s: kill-list word "%s"' % (eid, m.group(1)))

# The cadence lock: every post that is out or on its way, per brand, per Pacific day. Published posts count
# too, so a queue cannot add a second post to a day that already had its one.
# Stories are not feed posts: they never count toward a brand's posts per day (2026-10-04).
# Breaking news (Brett, 2026-10-21, the PHP advisory: "post it immediately as its an urgent message"): a post
# carrying a written "breaking" reason may go out the same day as that day's scheduled post and does not count
# toward the lock. The reason is printed on every run so the exception never hides, and a breaking post with an
# empty reason fails.
for e in q:
    if 'breaking' in e and not str(e.get('breaking') or '').strip():
        fails.append('%s: "breaking" set without a reason' % e.get('id'))
    elif e.get('breaking') and e.get('status') == 'pending':
        print('BREAKING (outside the daily lock): %s: %s' % (e.get('id'), e['breaking']))
live = [e for e in q if e.get('status') in ('pending', 'published') and not e.get('story') and not e.get('breaking')]
for account in BRANDS:
    mine = [e for e in live if e.get('account', 'kmd') == account]
    todo = [e for e in mine if e.get('status') == 'pending']
    if not todo:
        continue
    first = min(pacific_date(e['publish_at']) for e in todo)
    days = [pacific_date(e['publish_at']) for e in mine if pacific_date(e['publish_at']) >= first]
    fails.extend(cadence_problems(account, days))

# The dupe sweep (kmd-social, the freshness engine, law 5), over the pending posts this gate already reads.
# Byte-identical media across two posts fails: the same file under a new name is still the same picture.
# Caption pairs on one account above half alike, hashtags set aside, are a warning for a human to read,
# because two posts in a series can share a frame on purpose. Stories are left out of both: a story's
# caption is only a label and its picture often repeats the feed post it points to.
DUPE_CAPTION_RATIO = 0.5
seen_media = {}
for e in pending:
    if e.get('story'):
        continue
    files = (e.get('images') or ([e['image']] if e.get('image') else []) or ([e['video']] if e.get('video') else [])) \
        + ([e['cover']] if e.get('cover') else [])
    for m in dict.fromkeys(files):
        path = os.path.join(ROOT, m)
        if not os.path.isfile(path):
            continue   # already failed above as missing
        h = hashlib.sha256()
        with open(path, 'rb') as fh:
            for block in iter(lambda: fh.read(1 << 20), b''):
                h.update(block)
        digest = h.hexdigest()
        first = seen_media.setdefault(digest, (e.get('id'), m))
        if first[0] != e.get('id'):
            fails.append('%s: media is byte-identical to %s in %s (dupe sweep): %s'
                         % (e.get('id'), first[1], first[0], m))


def caption_words(text):
    return re.sub(r'#\w+', ' ', text).lower().split()


near_dupes = []
feed = [e for e in pending if not e.get('story')]
for i, a in enumerate(feed):
    for b in feed[i + 1:]:
        if a.get('account', 'kmd') != b.get('account', 'kmd'):
            continue
        wa, wb = caption_words(a.get('caption', '')), caption_words(b.get('caption', ''))
        if not wa or not wb:
            continue
        ratio = difflib.SequenceMatcher(None, wa, wb, autojunk=False).ratio()
        if ratio > DUPE_CAPTION_RATIO:
            near_dupes.append((ratio, a.get('id'), b.get('id'), a.get('account', 'kmd')))

for e in missed:
    fails.append('%s: status "missed", the publisher gave up after %d attempts (%s). '
                 'Re-date it, rewrite it, or set status "cancelled".'
                 % (e.get('id'), e.get('attempts', 0), e.get('error', 'no error recorded')))

if fails:
    print('FAIL (%d):' % len(fails))
    for f in fails:
        print('  ' + f)
    sys.exit(1)

# Not a failure, a warning: the cron fires every 1.7 to 5.8 hours, so two
# slots closer than that land in the same window and the second one drifts.
times = sorted(datetime.fromisoformat(e['publish_at'].replace('Z', '+00:00'))
               for e in pending)
tight = [(a, b) for a, b in zip(times, times[1:])
         if (b - a).total_seconds() / 3600 < 4.5]
for a, b in tight:
    print('WARNING: %s and %s are %.1f h apart, inside the cron jitter window'
          % (a.strftime('%m-%d %H:%M'), b.strftime('%H:%M'),
             (b - a).total_seconds() / 3600))

# Law 11 says every Reel gets a designed cover. Not a failure yet, because reels already queued were stamped
# without one; a warning, so the gap is named on every run instead of sitting silent.
if no_cover:
    print('WARNING: %d pending reel(s) with no "cover", Instagram will use the first frame: %s'
          % (len(no_cover), ', '.join(no_cover)))

for ratio, a, b, account in sorted(near_dupes, reverse=True):
    print('WARNING: %s and %s (%s) captions are %d%% alike without hashtags, over the dupe sweep\'s 50%% (read both)'
          % (a, b, account, round(ratio * 100)))

per = ', '.join('%s %d' % (a, sum(1 for e in pending if e.get('account', 'kmd') == a)) for a in BRANDS)
locks = ', '.join('%s %s' % (a, b['posts_per_day'] or 'NO LOCK SET') for a, b in BRANDS.items())
print('PASS: %d entries, %d pending (%s), every post on its own brand, cadence per day: %s' % (len(q), len(pending), per, locks))

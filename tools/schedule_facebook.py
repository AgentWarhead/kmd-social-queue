# -*- coding: utf-8 -*-
"""Schedule a brand's Facebook posts natively on its own Page.

    py tools/schedule_facebook.py <plan.json> --account lapphund [--go]

plan.json is a list of {"when": ISO UTC time, "file": local image path, "message": text}; a carousel
adds "files": [paths] ("file" stays the first). "ai": true sets Meta's AI label on that post (kmd-social). Facebook
schedules natively through the API, so these never touch the cron queue.

Without --go it only checks. With --go it checks, schedules, then reads the Page back. It refuses to
schedule anything unless every post passes the brand gate for --account and the plan, together with what
is already scheduled on that Page, holds exactly the brand's locked number of posts per day. The Page is
taken from brands.py by account, never from the plan, so a plan cannot name the wrong Page.
"""
import io
import json
import os
import sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from brands import BRANDS, brand_problems, pacific_date, cadence_problems
import meta_local

plan_path = sys.argv[1]
account = sys.argv[sys.argv.index('--account') + 1]
GO = '--go' in sys.argv
if account not in BRANDS:
    raise SystemExit('unknown account %s' % account)
brand = BRANDS[account]
plan = json.load(io.open(plan_path, encoding='utf-8'))
tok = meta_local.page_token(brand['page_id'])
existing = meta_local.get('%s/scheduled_posts' % brand['page_id'], tok,
                          fields='id,message,scheduled_publish_time', limit=100).get('data', [])

fails = []
now = datetime.now(timezone.utc)
for i, p in enumerate(plan):
    when = datetime.fromisoformat(p['when'].replace('Z', '+00:00'))
    mins = (when - now).total_seconds() / 60
    if not 10 < mins < 30 * 24 * 60:
        fails.append('post %d at %s: Facebook schedules 10 minutes to 30 days ahead' % (i + 1, p['when']))
    for f in (p.get('files') or [p['file']]):
        if not os.path.exists(f):
            fails.append('post %d: image missing %s' % (i + 1, f))
    for why in brand_problems(account, p['message']):
        fails.append('post %d: WRONG ACCOUNT RISK for %s, %s' % (i + 1, brand['name'], why))
days = [pacific_date(p['when']) for p in plan] + \
       [pacific_date(datetime.fromtimestamp(int(e['scheduled_publish_time']), timezone.utc)) for e in existing]
# A day that still holds a scheduled post may also hold one that already went out that morning. Count those
# too, or a two-post day reads as one post short once the first has published (The Kootenay Slate,
# 2026-11-26: the markets carousel was out and the reveal reel was still scheduled for 6 pm).
open_days = set(days)
out = meta_local.get('%s/posts' % brand['page_id'], tok, fields='id,created_time', limit=25).get('data', [])
days += [d for d in (pacific_date(p['created_time'].replace('+0000', '+00:00')) for p in out) if d in open_days]
fails.extend(cadence_problems(account, days))
if fails:
    print('REFUSED (%d):' % len(fails))
    for f in fails:
        print('  ' + f)
    sys.exit(1)
print('checks pass: %d posts for %s, %d already scheduled there' % (len(plan), brand['name'], len(existing)))
if not GO:
    print('dry run; add --go to schedule')
    sys.exit(0)

# The AI label (Meta, 2026-12-02). A plan item with "ai": true is realistic AI content (a viewer could take it
# for a real photo, video or recording). Meta takes the label by editing the post after it exists, from Graph
# API v27.0, and accepts it on a scheduled post (proven on Lapphund Designs, 2026-12-02). Meta does not let the
# label be read back, so success here is Meta's "success": true; the live post shows "AI info".
def label_ai(post_id):
    import urllib.request, urllib.parse
    req = urllib.request.Request('https://graph.facebook.com/v27.0/%s' % post_id, method='POST',
                                 data=urllib.parse.urlencode({'is_ai_generated': 'true', 'access_token': tok}).encode())
    ok = json.loads(urllib.request.urlopen(req).read().decode()).get('success') is True
    print('    AI label %s on %s' % ('set' if ok else 'NOT set', post_id))
    if not ok:
        raise SystemExit('the AI label was refused on %s; the post is scheduled without it' % post_id)

for i, p in enumerate(plan):
    when = int(datetime.fromisoformat(p['when'].replace('Z', '+00:00')).timestamp())
    data = open(p['file'], 'rb').read()
    if p['file'].lower().endswith('.mp4'):
        # a video schedules itself: one upload with the time on it (The Kootenay List, 2026-09-30)
        r = meta_local.post_file('%s/videos' % brand['page_id'], tok, 'source', os.path.basename(p['file']), data,
                                 description=p['message'], published='false', scheduled_publish_time=str(when))
        print('scheduled %d/%d  %s  video %s' % (i + 1, len(plan), pacific_date(p['when']), r.get('id')))
        if p.get('ai') is True:
            label_ai(r.get('post_id') or r.get('id'))
        continue
    # an unpublished photo, then one scheduled feed post that attaches it. Meta's docs say temporary=true for
    # this; with only the Content task on a Page it is refused as "no permission to create an unpublished
    # post" (2026-09-17, Lapphund Designs), while the same upload without it succeeds and schedules fine.
    # A carousel names its photos in "files" (The Kootenay Slate, 2026-10-13); each is uploaded unpublished
    # and attached in order, the multi-photo shape PUBLISHING.md records for KMD's own Page.
    attached = {}
    for k, f in enumerate(p.get('files') or [p['file']]):
        ph = meta_local.post_file('%s/photos' % brand['page_id'], tok, 'source', os.path.basename(f),
                                  open(f, 'rb').read(), published='false')
        attached['attached_media[%d]' % k] = json.dumps({'media_fbid': ph['id']})
    r = meta_local.post('%s/feed' % brand['page_id'], tok, message=p['message'], published='false',
                        scheduled_publish_time=str(when), **attached)
    print('scheduled %d/%d  %s  %s' % (i + 1, len(plan), pacific_date(p['when']), r['id']))
    if p.get('ai') is True:
        label_ai(r['id'])

after = meta_local.get('%s/scheduled_posts' % brand['page_id'], tok,
                       fields='id,message,scheduled_publish_time', limit=100).get('data', [])
print('read back: %d scheduled on %s' % (len(after), brand['name']))

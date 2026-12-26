# -*- coding: utf-8 -*-
"""Which brand a post belongs to, and how many posts a day each brand is locked to.

Born 2026-09-17 when Lapphund Designs joined this queue. One token now reaches two brands, so the
only things standing between a post and the wrong feed are these definitions and the gates that read
them (validate_queue.py before every push, verify_live.py after scheduling, and the same markers
mirrored in publish.mjs at posting time). Brett's law: a post on the wrong account is never acceptable,
and each brand posts exactly its locked number per day, with no extra posts and no missed days.

A brand's post must carry at least one of its own markers and none of any other brand's. There is no
override flag on purpose: a cross-brand mention is a change to this file, made on purpose.
"""
from datetime import datetime, timedelta, timezone

BRANDS = {
    'kmd': {
        'name': 'Kootenay Made Digital',
        'ig_id': '17841446312533398', 'ig_username': 'kootenaymadedigital',
        'page_id': '1001276889744302',
        'markers': ['#kootenaymade', 'kootenaymade.ca'],
        'image_prefix': None,                 # anything except another brand's prefix
        # Brett, 2026-09-17: two a day. Brett, 2026-10-07: one a day from 2026-10-11, after the harvest showed
        # reach falling at two a day (median 15 in September to 5 in October, one follow from 64 posts).
        'posts_per_day': [('2026-10-11', 1), (None, 2)],
        # Brett, 2026-10-13 (the stamp): the Halloween carousel for paid ads runs beside the motel Fix the
        # day after its Stump episode, so October 14 carries two.
        #
        # Staging overrides, chair ruling 2026-10-24. Brett stamped one post on each of these days: the Stump
        # episodes 6 to 9 of the Oct 26 to Nov 8 slate. The rest of the slate is queued first, and each episode
        # follows when the chair has reviewed its film. These change the staging, not the cadence. Remove each
        # override in the same commit that adds its episode: the gate reports "overposting" until you do.
        'day_overrides': {
            '2026-10-14': 2,
            # Staging, 2026-12-25: Saturday January 9 is the film people vote for on January 3. Remove this line in
            # the same commit that adds it.
            '2027-01-09': 0,
        },
    },
    'lapphund': {
        'name': 'Lapphund Designs',
        'ig_id': '17841459350887730', 'ig_username': 'lapphunddesigns',
        'page_id': '109874835456732',
        'markers': ['lapphunddesigns.com', '#lapphunddesigns'],
        'image_prefix': 'images/ld-',
        # Brett, 2026-09-17: two a day. Brett, 2026-10-14: one a day from 2026-10-16, after the harvest showed account
        # reach flat at about 130 a day while per-post median fell from 116 to 39 and new follows from 25 to 4 a fortnight.
        'posts_per_day': [('2026-10-16', 1), (None, 2)],
        # Brett, 2026-12-04, one-day exemption for the real-order post: the real-order carousel takes the
        # morning slot and the Cabin plaid pillow post moves to the afternoon, so December 4 carries two.
        # Brett, 2026-12-18: the launch trailer goes out as a second post on December 19.
        'day_overrides': {'2026-12-04': 2, '2026-12-19': 2},
    },
    'list': {
        'name': 'The Kootenay List',
        'ig_id': '17841442960494232', 'ig_username': 'kootenaylist',
        'page_id': '1234528659738185',
        'markers': ['kootenaylist.ca'],
        'image_prefix': 'media/kl-',
        # The List's week (SOCIAL.md, ratified 2026-08-14): one post each weekday, none at the weekend.
        'posts_per_day': {0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 0},
        'since': '2026-09-30',                # first day the queue posted for it
    },
    'gsuw': {
        # Global Symphony for a United World, the first CLIENT on the machine (2026-10-04). Their signed
        # scope has KMD schedule the month Chantal approves; her approval of each week is the stamp. The
        # Page is shared to the KMD portfolio as a partner asset with partial access (Content task); their
        # Instagram is reached through the Page link, not assigned on its own.
        'name': 'Global Symphony for a United World',
        'ig_id': '17841474928481362', 'ig_username': 'gsuw_official',
        'page_id': '647250268477829',
        'markers': ['gsuw.org', '#globalsymphonyforaunitedworld', '#artembracingawareness', '#kindnessprints',
                    '#frantisekstrouhal'],
        'image_prefix': 'media/gsuw-',
        'since': '2026-10-05',                # first day the queue posts for it; its older feed is theirs
        # The signed scope: five a week, Monday to Friday, none at the weekend.
        'posts_per_day': {0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 0},
        # Named days that differ from the lock, each with the reason. Brett, 2026-10-13: Monday Oct 12 was
        # Thanksgiving and its Soul Journey for Women post never went out, so it runs on Oct 14 beside the reel.
        'day_overrides': {'2026-10-14': 2,
                          # Brett, 2026-11-30: the Nov 30 holiday-prices post could not be approved in time, so it runs
                          # Dec 1 in the early afternoon beside the GivingTuesday post; Christmas Day has no post.
                          '2026-11-30': 0, '2026-12-01': 2, '2026-12-25': 0},
    },
    'slate': {
        # The Kootenay Slate (Brett, 2026-10-13): the events sister to the List. Page and Instagram owned by
        # the KMD portfolio and assigned to kmd-shade with full control the same night. Its marker is its own
        # hashtag, never its domain: KMD and List posts link kootenayslate.ca on purpose (the Halloween wall),
        # and a domain marker would refuse them.
        'name': 'The Kootenay Slate',
        'ig_id': '17841455973071151', 'ig_username': 'kootenayslate',
        'page_id': '1443567115496518',
        'markers': ['#kootenayslate'],
        'image_prefix': 'media/ks-',
        'since': '2026-10-14',                # first day the queue posts for it
        # Brett, 2026-10-14: one post each weekday, none at the weekend, the List's week.
        'posts_per_day': {0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 0},
        # Brett, 2026-11-26: the reveal reel for the eight papers goes out the evening it was stamped, beside
        # that morning's markets carousel. One day only.
        'day_overrides': {'2026-11-26': 2},
    },
    'helpers': {
        # Kootenay Helpers (Brett, 2026-11-18): the volunteer sister to the List and the Slate. Page and
        # Instagram moved into the KMD portfolio and assigned to kmd-shade. The Instagram is not linked to
        # the Page in Meta's API, but the token reaches it directly with its own publishing quota (checked
        # 2026-11-18). Its marker is its hashtag, never its domain: List and Slate posts link
        # kootenayhelpers.ca on purpose.
        'name': 'Kootenay Helpers',
        'ig_id': '17841462409969574', 'ig_username': 'kootenayhelpers',
        'page_id': '1405032572698961',
        'markers': ['#kootenayhelpers'],
        'image_prefix': 'media/kh-',
        'since': '2026-11-18',
        # One post a day, every day (Brett, 2026-11-19: "one post a day"; first week stamped 2026-11-20).
        'posts_per_day': {0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1},
    },
}


def brand_problems(account, text, image=None):
    """Every reason this post cannot belong to `account`. Empty means it can."""
    if account not in BRANDS:
        return ['unknown account "%s"' % account]
    low = (text or '').lower()
    out = []
    mine = BRANDS[account]
    if not any(m in low for m in mine['markers']):
        out.append('carries none of the %s markers (%s)' % (mine['name'], ', '.join(mine['markers'])))
    for other, b in BRANDS.items():
        if other == account:
            continue
        hit = [m for m in b['markers'] if m in low]
        if hit:
            out.append('carries %s markers: %s' % (b['name'], ', '.join(hit)))
        if image and b['image_prefix'] and image.replace('\\', '/').startswith(b['image_prefix']):
            out.append('uses a %s image: %s' % (b['name'], image))
    if image and mine['image_prefix'] and not image.replace('\\', '/').startswith(mine['image_prefix']):
        out.append('image is not a %s image (%s...): %s' % (mine['name'], mine['image_prefix'], image))
    return out


def _nth_sunday(year, month, n):
    d = datetime(year, month, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


# 2 am PST on Sunday March 8, 2026, the last clock change BC makes.
BC_PERMANENT_UTC7 = datetime(2026, 3, 8, 10, 0)


def pacific_date(when):
    """The calendar day in Pacific time. The day is what the cadence lock counts, and a UTC date would
    move a late evening post onto tomorrow. This PC has no tz database, so the rule is written out.
    Before 2026: daylight time from 2 am on the second Sunday of March to 2 am on the first Sunday of
    November. From the March 8, 2026 change on, BC stays on UTC-7 all year and never falls back
    (BC Gov News release 2026AG0013-000209, March 2, 2026)."""
    if isinstance(when, str):
        when = datetime.fromisoformat(when.replace('Z', '+00:00'))
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    u = when.astimezone(timezone.utc).replace(tzinfo=None)
    if u >= BC_PERMANENT_UTC7:
        return (u - timedelta(hours=7)).date()
    start = _nth_sunday(u.year, 3, 2) + timedelta(hours=10)     # 2 am PST is 10:00 UTC
    end = _nth_sunday(u.year, 11, 1) + timedelta(hours=9)       # 2 am PDT is 09:00 UTC
    offset = -7 if start <= u < end else -8
    return (u + timedelta(hours=offset)).date()


def posts_allowed(account, d):
    """How many posts the brand is locked to on Pacific day `d`, or None when it has no lock. The one reading
    of the lock's three shapes (a number, a per-weekday dict, a dated list) and the named day overrides, so the
    pre-push gate and verify_live.py cannot read it two ways (verify_live crashed on KMD's dated list,
    2026-10-14)."""
    lock = BRANDS[account]['posts_per_day']
    if lock is None:
        return None
    overrides = BRANDS[account].get('day_overrides', {})
    if d.isoformat() in overrides:
        return overrides[d.isoformat()]
    if isinstance(lock, dict):
        return lock.get(d.weekday(), 0)
    if isinstance(lock, list):  # [(first ISO day the value applies, value), ..., (None, value before them all)]
        for start, value in lock:
            if start is None or d.isoformat() >= start:
                return value
    return lock


def cadence_problems(account, dates):
    """dates: the Pacific day of every post that is out or on its way for this brand. Across the span from
    the first to the last day, each day must hold exactly the locked number."""
    lock = BRANDS[account]['posts_per_day']
    if lock is None or not dates:
        return []
    per_day = lambda d: posts_allowed(account, d)
    count = {}
    for d in dates:
        count[d] = count.get(d, 0) + 1
    out = []
    day, last = min(count), max(count)
    while day <= last:
        n = count.get(day, 0)
        want = per_day(day)
        if n != want:
            out.append('%s on %s: %d post%s, locked to %d that day (%s)' % (
                BRANDS[account]['name'], day.isoformat(), n, '' if n == 1 else 's', want,
                'missed day' if n < want else 'overposting'))
        day += timedelta(days=1)
    return out

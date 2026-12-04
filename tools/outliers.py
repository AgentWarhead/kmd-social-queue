# -*- coding: utf-8 -*-
"""The outlier score (kmd-social, LEARN, 2026-12-04): every recent Instagram post against its own account's median.

    py tools/outliers.py --account lapphund [--posts 40] [--metric reach|engagement]

A post at 5x the account's median or more is an outlier: its skeleton goes into the format ledger and it earns 2 or 3
more versions that month (kmd-social references/formats.md). Reach comes from each post's insights; where insights
are missing it falls back to likes plus comments (stated in the header). The queue's "hook" tag, when present, is
printed beside each post so the families that win show up per brand. Read-only.

  --selftest   scores a fixed sample and must flag exactly the planted 10x post, or exits 1.
"""
import argparse
import io
import json
import os
import statistics
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))

OUTLIER = 5.0


def score(rows):
    """rows: dicts with 'value'. Adds 'x' (value over the median of all rows). Returns the median."""
    vals = [r['value'] for r in rows]
    med = statistics.median(vals) if vals else 0
    for r in rows:
        r['x'] = (r['value'] / med) if med else 0.0
    return med


def selftest():
    rows = [{'id': str(i), 'value': v} for i, v in enumerate([5, 6, 4, 5, 7, 50, 3, 5, 6, 4])]
    score(rows)
    flagged = [r['id'] for r in rows if r['x'] >= OUTLIER]
    ok = flagged == ['5']
    print('selftest', 'PASS' if ok else 'FAIL', flagged)
    return 0 if ok else 1


def hook_tags():
    try:
        q = json.load(io.open(os.path.join(ROOT, 'queue.json'), encoding='utf-8'))
    except Exception:
        return {}
    items = q if isinstance(q, list) else q.get('posts') or q.get('queue') or []
    return {x.get('media_id'): x.get('hook') for x in items if isinstance(x, dict) and x.get('media_id')}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--account')
    ap.add_argument('--posts', type=int, default=40)
    ap.add_argument('--metric', choices=['reach', 'engagement'], default='reach')
    ap.add_argument('--selftest', action='store_true')
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if not a.account:
        ap.error('--account is required')
    import meta_local
    from brands import BRANDS
    b = BRANDS[a.account]
    tok = meta_local.page_token(b['page_id'])
    media = meta_local.get('%s/media' % b['ig_id'], tok, fields='id,timestamp,media_type,like_count,comments_count,caption',
                           limit=a.posts).get('data', [])
    tags = hook_tags()
    rows, fallback = [], 0
    for m in media:
        eng = int(m.get('like_count', 0)) + int(m.get('comments_count', 0))
        val = eng
        if a.metric == 'reach':
            try:
                ins = meta_local.get('%s/insights' % m['id'], tok, metric='reach').get('data', [])
                val = int(ins[0]['values'][0]['value']) if ins else None
            except Exception:
                val = None
            if val is None:
                val, fallback = eng, fallback + 1
        rows.append({'id': m['id'], 'date': m['timestamp'][:10], 'type': m.get('media_type', '')[:5], 'value': val,
                     'likes': m.get('like_count', 0), 'comments': m.get('comments_count', 0), 'hook': tags.get(m['id']) or '',
                     'line': (m.get('caption') or '').split('\n')[0][:60]})
    med = score(rows)
    print('%s: %d posts, metric %s%s, median %.1f, outlier at %.0fx' % (
        b['name'], len(rows), a.metric, ' (%d fell back to likes+comments)' % fallback if fallback else '', med, OUTLIER))
    for r in sorted(rows, key=lambda r: -r['x']):
        flag = 'OUTLIER' if r['x'] >= OUTLIER else ''
        print('%5.1fx %-7s %s %-5s %6s  L%-4s C%-3s %-14s %s' % (r['x'], flag, r['date'], r['type'], r['value'], r['likes'],
                                                              r['comments'], r['hook'], r['line']))
    return 0


if __name__ == '__main__':
    sys.exit(main())

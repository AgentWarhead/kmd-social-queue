# -*- coding: utf-8 -*-
"""Checks on the per-day lock in brands.py, run with `py tools/test_brands.py`.

Started 2026-12-04 with Lapphund's one-day exemption (two posts on December 4 for the real-order post).
Each case asserts what the lock allows and what cadence_problems refuses, so a change to the lock that
widens or loses the exemption fails here before it reaches the gates.
"""
import os
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from brands import posts_allowed, cadence_problems

CASES = []


def case(fn):
    CASES.append(fn)
    return fn


@case
def lapphund_dec4_allows_two():
    assert posts_allowed('lapphund', date(2026, 12, 4)) == 2
    assert cadence_problems('lapphund', [date(2026, 12, 4)] * 2) == []


@case
def lapphund_dec5_still_one():
    assert posts_allowed('lapphund', date(2026, 12, 5)) == 1
    assert cadence_problems('lapphund', [date(2026, 12, 5)] * 2) != []
    assert cadence_problems('lapphund', [date(2026, 12, 4)] * 2 + [date(2026, 12, 5)]) == []


@case
def lapphund_dec3_still_one():
    assert posts_allowed('lapphund', date(2026, 12, 3)) == 1


@case
def kmd_dec4_unchanged():
    assert posts_allowed('kmd', date(2026, 12, 4)) == 1
    assert cadence_problems('kmd', [date(2026, 12, 4)] * 2) != []


@case
def lapphund_dec4_three_refused():
    out = cadence_problems('lapphund', [date(2026, 12, 4)] * 3)
    assert len(out) == 1 and 'overposting' in out[0], out


@case
def lapphund_dec4_one_is_a_missed_slot():
    out = cadence_problems('lapphund', [date(2026, 12, 4)])
    assert len(out) == 1 and 'missed day' in out[0], out


if __name__ == '__main__':
    failed = 0
    for fn in CASES:
        try:
            fn()
            print('PASS  %s' % fn.__name__)
        except AssertionError as exc:
            failed += 1
            print('FAIL  %s %s' % (fn.__name__, exc))
    print('%d of %d passed' % (len(CASES) - failed, len(CASES)))
    sys.exit(1 if failed else 0)

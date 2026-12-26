#!/usr/bin/env python3
"""Compare two report HTML files AWR-SECTION by AWR-SECTION.

usage: compare.py A.html B.html [--name "CDB1 / PDB1=CDB1"] [--expect 06_top_sql,14_segment_io]
                  [--show N] [--only SECTION]

Masked before comparing: run id, generation timestamp, report file name, and
the identity strings that must differ (caller user, connect string).  --name
also equates the database name: the driver adds the repository's container.
A differing section is called TIES only when the difference is proven to be the
order of rows with equal sort keys:
  06  same set of lines, and the sequence of "first seen" values (the ORDER BY
      of the plan table) is identical;
  18  same set of execution objects, and the sequence of start times (the ORDER
      BY of the scatter points) is identical, and all other text is identical.
      The section keeps 3,000 executions: at that cap the ones that differ must
      all have started in the same second, the one where the cap falls;
  29  same set of lines, and the sequence of the compared values is identical.
Exit code 1 when a section is DIFF and not listed in --expect.
"""
import argparse
import collections
import difflib
import re
import sys

MASK = [
    (re.compile(r'reports/awr_[^"\'<> ]+\.html'), 'REPORTFILE'),
    (re.compile(r'awr_trend_[A-Za-z0-9_]+_run\d+(\.html)?'), 'REPORTFILE'),
    (re.compile(r'\brun[ _]?\d{17}\b'), 'RUNID'),
    (re.compile(r'\b\d{17}\b'), 'RUNID'),
    (re.compile(r'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d\d:?\d\d'), 'GENERATED'),
    (re.compile(r"'[^' ]+@//localhost:1521/[a-z0-9.]+'"), 'CONNECT'),
    (re.compile(r'C##AWRREPO_[A-Z]+|\bAWRREPO_SRC\b|\bAWR_(CDB1|PDB1)\b'), 'CALLER'),
]
MARK = re.compile(r'<!-- AWR-SECTION: (\S+) (BEGIN|END) -->')


def sections(path):
    out, cur, order = {}, '(outside)', []
    for line in open(path, encoding='utf-8', errors='replace'):
        m = MARK.search(line)
        if m:
            cur = m.group(1) if m.group(2) == 'BEGIN' else '(outside)'
        for rx, rep in MASK:
            line = rx.sub(rep, line)
        if cur not in out:
            out[cur] = []
            order.append(cur)
        out[cur].append(line.rstrip('\n'))
    return out, order


POINT = re.compile(r'\{"t":"([^"]*)"[^{}]*\}')
SEQ = {
    '06_top_sql': re.compile(r'<td>(\d{4}-\d\d-\d\d \d\d:\d\d)</td>'),
    '29_who': re.compile(r'data-cur="[^"]*" data-mu="[^"]*"'),
}


def ties_only(sec, la, lb):
    if sec == '18_sqlmon':
        # the point list is wrapped at a comma, also inside an object
        a, b = ''.join(la), ''.join(lb)
        pa = collections.Counter(m.group(0) for m in POINT.finditer(a))
        pb = collections.Counter(m.group(0) for m in POINT.finditer(b))
        only = list((pa - pb).elements()) + list((pb - pa).elements())
        cut = sum(pa.values()) == 3000 and len({POINT.match(x).group(1) for x in only}) == 1
        return ((not only or cut)
                and POINT.findall(a) == POINT.findall(b)
                and POINT.sub('@', a) == POINT.sub('@', b))
    if sec in SEQ:
        rx = SEQ[sec]
        return sorted(la) == sorted(lb) and [rx.findall(x)[:1] for x in la] == [rx.findall(x)[:1] for x in lb]
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('a')
    ap.add_argument('b')
    ap.add_argument('--show', type=int, default=0, help='changed tokens to print per section')
    ap.add_argument('--only')
    ap.add_argument('--expect', default='', help='sections allowed to differ')
    ap.add_argument('--name', help='the database name as the reader shows it, "CDB1 / PDB1=CDB1"')
    o = ap.parse_args()
    if o.name:
        old, new = o.name.split('=')
        MASK.append((re.compile(re.escape(old)), new))
    expect = [x for x in o.expect.split(',') if x]
    a, oa = sections(o.a)
    b, ob = sections(o.b)
    bad = 0
    for s in oa + [x for x in ob if x not in oa]:
        if o.only and s != o.only:
            continue
        la, lb = a.get(s, []), b.get(s, [])
        if la == lb:
            print(f'{s:28} same   {len(la):6} lines')
            continue
        ties = ties_only(s, la, lb)
        if not ties and s not in expect:
            bad = 1
        if max(len(la), len(lb)) > 5000:
            # aligning 100,000 lines takes minutes: count and show unpaired lines
            ca, cb = collections.Counter(la), collections.Counter(lb)
            xa, xb = list((ca - cb).elements()), list((cb - ca).elements())
            ops = [('replace', 0, len(xa), 0, len(xb))]
        else:
            xa, xb = la, lb
            ops = [x for x in difflib.SequenceMatcher(None, la, lb, autojunk=False).get_opcodes() if x[0] != 'equal']
        n = sum(max(i2 - i1, j2 - j1) for _, i1, i2, j1, j2 in ops)
        print(f'{s:28} {"TIES" if ties else "diff" if s in expect else "DIFF"}   {n:6} of {max(len(la), len(lb))} lines')
        shown = 0
        for _, i1, i2, j1, j2 in ops:
            for k in range(max(i2 - i1, j2 - j1)):
                if shown >= o.show:
                    break
                x = xa[i1 + k] if i1 + k < i2 else ''
                y = xb[j1 + k] if j1 + k < j2 else ''
                p = 0
                while p < min(len(x), len(y)) and x[p] == y[p]:
                    p += 1
                p = max(0, p - 60)
                print(f'      a: {x[p:p + 200]}\n      b: {y[p:p + 200]}')
                shown += 1
    return bad


sys.exit(main())

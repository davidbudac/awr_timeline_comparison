"""
Twin of sql/09_ash_timeline.sql -- the ASH payloads (AWR_DATA.ashx / .ashe)
of the Activity charts, the DB time card and the Timeline's Activity lane
row, over the full compared span (range_start = target_end -
weeks_back*step_hours/24 - win_hours/24 .. target_end), ON-CPU -> 'CPU',
Idle excluded.  The section shows nothing of its own.

Data source: HourMetrics.ash_class (already 'CPU'-keyed, Idle excluded)
for every hour ending in (range_start, range_end]; bucket b (label =
range_start + b*bucket_hours, the bucket's START) holds the hour ending
at range_start + (b+1)h, exactly as the SQL's FLOOR((sample_time -
range_start)*24 / bucket_hours) assignment.

v1.6.1: ashe.ecls = each event's wait class (the model's (wait_class,
event) key, the first by name as the SQL), null for "Other events".

v1.6.0 Activity charts: AWR_DATA.ashe (by wait event) from
HourMetrics.ash_events ({(wait_class, event): samples}, ('CPU', 'CPU')
for on-CPU), rounded per (hour, event) like the classes.  The SQL's
"Other events" is the class total less the top events (integer samples,
so exactly the sum of the other events); here it is the sum of the other
events' rounded samples, which stays >= 0 although the model rounds
classes and events separately.

ashx.fine / ashe.fine (the 1-minute detail inside the compared windows,
same segments / cap / run-length encoding as the SQL) are SYNTHETIC: the
model is hourly, so each hour's integer samples per class are spread over
its 60 minutes by a seeded, deterministic minute profile (an AR(1) wobble
plus the odd short burst, model.rng keyed by the hour and the series;
largest-remainder rounding, so a window's minutes sum EXACTLY to its
hourly samples and the fine data agrees with ashx.win).  Each event is
spread with its class's minute counts as the weights, so the event chart's
minutes track the class chart's (they differ by rounding only; in the SQL
both come from the same samples and stack to the same totals).

ashx.pk (plan 041) derives from the same synthetic minutes: per valid
window inside the fine reach, the minute with the most samples over every
class (the earliest on a tie) / 6.

ashx.cpu (plan 042): cpu_count is a fixed CPU_COUNT (the model has no such
parameter); DB CPU per valid window is the model's own time-model 'DB CPU'
over the window's span, so the DB time card's capacity row agrees with the
DB CPU the report shows elsewhere; ASH on CPU is winfg's CPU value.
"""
from __future__ import annotations

import math
import re
from datetime import timedelta

from awrdemo import chrome, helpers, model
from awrdemo.helpers import ora_round, ts_min

SQL = chrome.sql_path("sql/09_ash_timeline.sql")


def put_clob_chunked(payload: str) -> list[str]:
    """sql/lib/put_clob_chunked.plsql: <=32500-char chunks, each non-final
    chunk backed off to end on its last comma; one PUT_LINE per chunk."""
    out = []
    c_chunk = 32500
    n = len(payload)
    pos = 0
    while pos < n:
        take = min(c_chunk, n - pos)
        if pos + take < n:
            cut = payload.rfind(",", pos, pos + take)
            if cut >= pos:
                take = cut - pos + 1
        out.append(payload[pos:pos + take])
        pos += take
    return out


def emit(w) -> str:
    L = [t for t, _ in chrome.put_lines(SQL)]
    out = []
    bh = w.bucket_hours
    range_start = w.target_end - timedelta(hours=w.weeks_back * w.step_hours + w.win_hours)
    range_end = w.target_end
    total_hours = max((range_end - range_start).total_seconds() / 3600, 1)
    total_buckets = max(int(-(-total_hours // bh)), 1)     # CEIL

    out.append(L[0])
    # (bucket, [week_offsets the samples fall in], class, samples, foreground
    # samples) for the Timeline.  A sample belongs to EVERY window whose
    # [start, start + win_hours) holds it (j_lo .. j_hi window steps after
    # range_start, as the SQL); foreground = ash_class minus the model's
    # background-wait samples (the SQL's session_type = 'FOREGROUND').
    cells_by_hour = []
    events_by_hour = []          # (bucket, [week_offsets], event, samples)
    fine_src = {"cls": {}, "ev": {}, "evc": {}}   # hour index -> {name: samples}; event -> class
    for m in w.hours(range_start, range_end):
        t = m.ts - timedelta(hours=1)
        b = int((t - range_start).total_seconds() / 3600 / bh)
        hh = round((t - range_start).total_seconds() / 3600, 6)
        j_lo = max(0, math.floor((hh - w.win_hours) / w.step_hours) + 1)
        j_hi = min(w.weeks_back, math.floor(hh / w.step_hours))
        wks = [w.weeks_back - j for j in range(j_lo, j_hi + 1)]
        bgs = {}
        for _ev, (bwc, _cnt, us) in m.bg_waits.items():
            if bwc != "Idle":
                bgs[bwc] = bgs.get(bwc, 0.0) + us / 1e6 / 10
        for wc, smp in m.ash_class.items():
            n = int(ora_round(smp, 0))
            if n <= 0:
                continue
            nfg = max(0, int(ora_round(smp - bgs.get(wc, 0.0), 0)))
            cells_by_hour.append((b, wks, wc, n, nfg))
            fine_src["cls"].setdefault(int(round(hh)), {})[wc] = n
        evs = {}
        for (ewc, ev), smp in m.ash_events.items():
            evs[ev] = evs.get(ev, 0.0) + smp
            fine_src["evc"].setdefault(ev, ewc)
            # ashe.ecls: an event under two classes keeps the first by name (SQL v_ecls)
            if ewc < fine_src["evc"][ev]:
                fine_src["evc"][ev] = ewc
        for ev, smp in evs.items():
            n = int(ora_round(smp, 0))
            if n > 0:
                events_by_hour.append((b, wks, ev, n))
                fine_src["ev"].setdefault(int(round(hh)), {})[ev] = n

    out.extend(_timeline(w, range_start, total_hours, total_buckets, bh, cells_by_hour, events_by_hour,
                         _Fine(w, range_start, range_end, fine_src)))
    out.append(L[-1])
    return "\n".join(out)


# ---------------------------------------------------------------------
# AWR_DATA.ashx + the Activity lane row (same scan)
# ---------------------------------------------------------------------
_CLS_RANK = {"CPU": 1, "User I/O": 2, "System I/O": 3, "Commit": 4, "Application": 5,
             "Concurrency": 6, "Network": 7, "Configuration": 8, "Scheduler": 9,
             "Cluster": 10, "Administrative": 11, "Queueing": 12, "Other": 99}


def hr_tok(v) -> str:
    """RTRIM(TO_CHAR(ROUND(v, 6), 'FM9999999990D999999'), '.') -- bh / wh"""
    return helpers.to_char_trim(ora_round(v, 6), 6)


def aas_tok(v) -> str:
    """RTRIM(TO_CHAR(ROUND(v, 3), 'FM9999999990D999'), '.')"""
    return helpers.to_char_trim(ora_round(v or 0, 3), 3)


# ---------------------------------------------------------------------
# the 1-minute detail (ashx.fine / ashe.fine), synthesized -- see the top
# ---------------------------------------------------------------------
FCAP = 40000


class _Fine:
    def __init__(self, w, range_start, range_end, src):
        wb, st, wh = w.weeks_back, w.step_hours, w.win_hours
        if st >= wh:
            nf = math.floor(FCAP / (wh * 60))
        else:
            nf = math.floor((FCAP / 60 - wh) / st) + 1
        nf = min(wb + 1, max(nf, 1))
        jmin = wb - nf + 1
        mend = int(ora_round((range_end - range_start).total_seconds() / 60, 0))
        mmin = max(0, mend - FCAP) if wh * 60 > FCAP else 0
        segs = []
        for j in range(jmin, wb + 1):
            a = max(int(ora_round(j * st * 60, 0)), mmin)
            b = min(int(ora_round((j * st + wh) * 60, 0)), mend)
            if b > a:
                if segs and a <= segs[-1][1]:
                    segs[-1][1] = max(segs[-1][1], b)
                else:
                    segs.append([a, b])
        self.segs = segs
        self.capped = jmin > 0 or mmin > 0
        self.jmin, self.mmin, self.mend = jmin, mmin, mend
        self.start = range_start
        self.src = src
        self._prof = {}
        self._cls = {}
        self._ev = {}

    def minutes(self):
        for a, b in self.segs:
            yield from range(a, b)

    def _key(self, hb):
        return (self.start + timedelta(hours=hb)).strftime("%Y-%m-%d %H:%M")

    def _profile(self, hb):
        """the hour's shared minute wobble: AR(1) in log space, a burst or two"""
        if hb not in self._prof:
            r = model.rng("ash-fine", self._key(hb))
            x, wt = model.q10(r.gauss(0, 0.3)), []
            for _ in range(60):
                x = 0.8 * x + model.q10(r.gauss(0, 0.22))
                wt.append(model.q10(math.exp(x)))
            for _ in range(r.choice((0, 0, 1, 1, 2))):
                c0, ln, amp = r.randrange(60), r.randint(2, 7), r.uniform(0.5, 1.8)
                for i in range(c0, min(60, c0 + ln)):
                    wt[i] *= 1 + amp
            self._prof[hb] = wt
        return self._prof[hb]

    @staticmethod
    def _alloc(n, wt):
        """n integer samples over the minutes, largest remainder"""
        if n <= 0:
            return [0] * 60
        s = sum(wt)
        q = [n * x / s for x in wt]
        fl = [int(math.floor(v)) for v in q]
        for i in sorted(range(60), key=lambda i: (-(q[i] - fl[i]), i))[:n - sum(fl)]:
            fl[i] += 1
        return fl

    def cls(self, hb, wc):
        if (hb, wc) not in self._cls:
            r = model.rng("ash-fine", self._key(hb), wc)
            wt = [x * model.q10(math.exp(model.q10(r.gauss(0, 0.3)))) for x in self._profile(hb)]
            self._cls[(hb, wc)] = self._alloc(self.src["cls"].get(hb, {}).get(wc, 0), wt)
        return self._cls[(hb, wc)]

    def ev(self, hb, ev):
        if (hb, ev) not in self._ev:
            r = model.rng("ash-fine", self._key(hb), "ev", ev)
            base = self.cls(hb, self.src["evc"].get(ev, "Other"))
            wt = [(x + 0.15) * model.q10(math.exp(model.q10(r.gauss(0, 0.2)))) for x in base]
            self._ev[(hb, ev)] = self._alloc(self.src["ev"].get(hb, {}).get(ev, 0), wt)
        return self._ev[(hb, ev)]

    def series(self, get):
        """RLE of get(hour, minute) over every segment minute (as fine_put)"""
        out, z = [], 0
        for m in self.minutes():
            v = get(m // 60, m % 60)
            if v == 0:
                z += 1
                continue
            if z:
                out.append("0" if z == 1 else "-" + str(z))
                z = 0
            out.append(str(v))
        if z:
            out.append("0" if z == 1 else "-" + str(z))
        return ["["] + put_clob_chunked(",".join(out)) + ["]"]

    def block(self, gets):
        """'],' + fine_head + the series + ']}};</script>' (the SQL's lines)"""
        out = ["],", '"fine":{"bm":1,"capped":' + ("1" if self.capped else "0") + ',"segs":[']
        out.extend(put_clob_chunked(",".join("[" + str(a) + "," + str(b - a) + "]" for a, b in self.segs)))
        out.append('],"vals":[')
        for i, g in enumerate(gets):
            if i:
                out.append(",")
            out.extend(self.series(g))
        out.append("]}};</script>")
        return out


def _events(w, range_start, total_hours, cbh, m, nc, events_by_hour, fine):
    """AWR_DATA.ashe: the top 14 events (samples desc, name asc), biggest
    first, then "Other events" (only when more are left)."""
    ec, ew, et = {}, {}, {}
    for b, wks, ev, n in events_by_hour:
        ec[(b // m, ev)] = ec.get((b // m, ev), 0) + n
        for wk in wks:
            ew[(wk, ev)] = ew.get((wk, ev), 0) + n
        et[ev] = et.get(ev, 0) + n
    top = sorted(et, key=lambda e: (-et[e], e))[:14]
    rest = [e for e in et if e not in top]
    names = top + (["Other events"] if rest else [])

    def cell(d, key0, i):
        if i < len(top):
            return d.get((key0, top[i]), 0)
        return sum(d.get((key0, e), 0) for e in rest)

    out = ['<script>AWR_DATA.ashe={"t0":"' + ts_min(range_start) + '","end":"'
           + ts_min(w.target_end) + '","bh":' + hr_tok(cbh)
           + ',"wh":' + hr_tok(w.win_hours) + ',"classes":[']
    for i, e in enumerate(names):
        out.append(("," if i else "") + '"' + helpers.json_escape(e) + '"')
    # ecls (v1.6.1): each series' wait class, "Other events" -> null
    out.append('],"ecls":[' + ",".join('"' + helpers.json_escape(fine.src["evc"].get(e, "Other")) + '"'
                                        for e in top) + (",null" if rest else ""))
    out.append('],"vals":[')
    for i in range(len(names)):
        vals = []
        for b in range(nc):
            cov = min(cbh, total_hours - b * cbh)
            vals.append(aas_tok(cell(ec, b, i) / (360 * cov) if cov > 0 else 0))
        out.append(("," if i else "") + "[")
        out.extend(put_clob_chunked(",".join(vals)))
        out.append("]")
    out.append('],"win":[')
    for i in range(len(names)):
        row = [aas_tok(cell(ew, k, i) / (360 * w.win_hours)) for k in range(w.weeks_back, -1, -1)]
        out.append(("," if i else "") + "[" + ",".join(row) + "]")

    def fget(i):
        if i < len(top):
            return lambda hb, mi: fine.ev(hb, top[i])[mi]
        return lambda hb, mi: sum(fine.ev(hb, e)[mi] for e in rest)
    out.extend(fine.block([fget(i) for i in range(len(names))]))
    return out


def _timeline(w, range_start, total_hours, total_buckets, bh, cells_by_hour, events_by_hour, fine):
    out = []
    # the fine grid; coarsened only past 10000 buckets (SQL v_m)
    m = max(1, math.ceil(total_buckets / 10000))
    cbh = m * bh
    nc = math.ceil(total_buckets / m)
    ccells, wcells, wfcells, totals = {}, {}, {}, {}
    for b, wks, wc, n, nfg in cells_by_hour:
        ccells[(b // m, wc)] = ccells.get((b // m, wc), 0) + n
        for wk in wks:
            wcells[(wk, wc)] = wcells.get((wk, wc), 0) + n
            wfcells[(wk, wc)] = wfcells.get((wk, wc), 0) + nfg
        totals[wc] = totals.get(wc, 0) + n
    classes = sorted(totals, key=lambda c: (_CLS_RANK.get(c, 50), c))
    valid = {win.week_offset: win.valid_flag for win in w.windows}
    out.append('<script>AWR_DATA.ashx={"t0":"' + ts_min(range_start) + '","end":"'
               + ts_min(w.target_end) + '","bh":' + hr_tok(cbh)
               + ',"wh":' + hr_tok(w.win_hours) + ',"classes":[')
    for i, c in enumerate(classes):
        out.append(("," if i else "") + '"' + c.replace('"', '\\"') + '"')
    out.append('],"vals":[')
    for i, c in enumerate(classes):
        vals = []
        for b in range(nc):
            n = ccells.get((b, c), 0)
            cov = min(cbh, total_hours - b * cbh)
            vals.append(aas_tok(n / (360 * cov) if cov > 0 else 0))
        out.append(("," if i else "") + "[")
        out.extend(put_clob_chunked(",".join(vals)))
        out.append("]")
    out.append('],"win":[')
    wtot = {k: 0.0 for k in range(w.weeks_back + 1)}
    cc, cm = {}, {}
    for i, c in enumerate(classes):
        row, ssum, cnt = [], 0.0, 0
        for k in range(w.weeks_back, -1, -1):
            aas = wcells.get((k, c), 0) / (360 * w.win_hours)
            row.append(aas_tok(aas))
            wtot[k] += aas
            if k == 0:
                cc[i] = aas
            elif valid.get(k) == "Y":
                ssum += aas
                cnt += 1
        cm[i] = ssum / cnt if cnt else None
        out.append(("," if i else "") + "[" + ",".join(row) + "]")
    out.append('],"winfg":[')
    for i, c in enumerate(classes):
        row = [aas_tok(wfcells.get((k, c), 0) / (360 * w.win_hours)) for k in range(w.weeks_back, -1, -1)]
        out.append(("," if i else "") + "[" + ",".join(row) + "]")
    pkv, pkm = _peaks(w, fine, classes, valid, bool(totals))
    out.extend(_pk_lines(w, range_start, pkv, pkm))
    cpn, cpu = _cpu(w)
    out.extend(_cpu_lines(w, cpn, cpu, wfcells, valid, bool(totals)))
    # the SQL's fine_head follows the cpu object's own '},' (no '],' here)
    out.extend(fine.block([(lambda c: lambda hb, mi: fine.cls(hb, c)[mi])(c) for c in classes])[1:])
    out.extend(_events(w, range_start, total_hours, cbh, m, nc, events_by_hour, fine))
    if not totals:
        return out
    prior = [wtot[k] for k in range(w.weeks_back, 0, -1) if valid.get(k) == "Y"]
    cur = wtot[0]
    mu = sum(prior) / len(prior) if prior else None
    tot = ",".join(helpers.wg_tok(wtot[k]) for k in range(w.weeks_back, -1, -1))
    leg = "".join('<li><i class="sw" data-wc="' + helpers.esc(c) + '"></i>' + helpers.esc(c) + '</li>'
                  for c in classes)
    gut = ('<div class="g" role="cell" title="ASH active sessions, Current vs the mean of the '
           'valid prior windows; ASH is not scored"><div class="gl1">'
           + helpers.delta_span(cur, mu, None, "Y").replace('class="d ', 'class="d d1 ', 1)
           + '<span class="z">total</span></div>')
    chosen = []
    for _ in range(min(3, len(classes))):
        k = None
        for i in range(len(classes)):
            if i in chosen:
                continue
            if k is None or cc[i] > cc[k]:
                k = i
        if k is None or cc[k] <= 0:
            break
        chosen.append(k)
        gut += ('<span class="d3"><i class="sw" data-wc="' + helpers.esc(classes[k]) + '"></i>'
                + helpers.esc(classes[k]) + ' '
                + re.sub(r"<[^>]+>", "", helpers.delta_span(cc[k], cm[k], None, "Y")) + '</span>')
    gut += '</div>'
    row = ('<div class="r ash" id="tl-activity" data-v="' + tot + '"'
           ' data-name="Active sessions (ASH)" data-unit="AAS" role="row">'
           '<div class="l" role="rowheader"><span class="nm">'
           + helpers.ent('Active sessions', 'activity', 'chart') + '</span>'
           '<span class="sub">ASH, by wait class</span><ul class="leg">' + leg + '</ul>'
           '<span class="axn" aria-hidden="true"></span></div>')
    for k in range(w.weeks_back, -1, -1):
        row += ('<div class="c' + (" cur" if k == 0 else "") + '" data-w="' + str(k)
                + '"><span class="v">' + helpers.fmt_num(wtot[k]) + '</span></div>')
    out.append(helpers.tl_open('activity') + row + gut + '</div>' + helpers.tl_close())
    return out


# ---------------------------------------------------------------------
# plan 041: each window's busiest minute (ashx.pk)
# ---------------------------------------------------------------------
def _peaks(w, fine, classes, valid, any_ash):
    """{week_offset: AAS}, {week_offset: minute since range_start}; only a
    valid window inside the fine reach (the SQL's loop over v_fm)"""
    wb, st, wh = w.weeks_back, w.step_hours, w.win_hours
    pkv, pkm = {}, {}
    for k in range(wb + 1):
        j = wb - k
        if not (any_ash and j >= fine.jmin and valid.get(k) == "Y"):
            continue
        a = max(int(ora_round(j * st * 60, 0)), fine.mmin)
        b = min(int(ora_round((j * st + wh) * 60, 0)), fine.mend)
        best, bm = -1, None
        for mi in range(a, b):
            n = sum(fine.cls(mi // 60, c)[mi % 60] for c in classes)
            if n > best:
                best, bm = n, mi
        if bm is not None:
            pkv[k] = best / 6
            pkm[k] = bm
    return pkv, pkm


def _pk_ts(range_start, mi):
    return ts_min(range_start + timedelta(minutes=mi))


def _pk_lines(w, range_start, pkv, pkm):
    """'],"pk":[' + the entries (lines under 30000 bytes), oldest first"""
    out, row = ['],"pk":['], ""
    for k in range(w.weeks_back, -1, -1):
        tok = ("," if k < w.weeks_back else "") + "[" + str(k) + "," + (
            aas_tok(pkv[k]) + ',"' + _pk_ts(range_start, pkm[k]) + '"' if k in pkv else "null,null") + "]"
        if row and len(row) + len(tok) > 30000:
            out.append(row)
            row = ""
        row += tok
    if row:
        out.append(row)
    return out


# ---------------------------------------------------------------------
# plan 042: CPU capacity per window (ashx.cpu)
# ---------------------------------------------------------------------
# The modelled host: a fixed cpu_count (the model has no parameter for it).
# 16 puts the busiest hours' DB CPU (about 10 AAS) visibly below it and the
# line inside the class chart's y range (0-30 AAS), so the demo shows both
# the line and, with the big classes hidden, the "above this scale" note.
CPU_COUNT = 16


def _cpu(w):
    """{week_offset: cpu_count}, {week_offset: DB CPU AAS}: valid windows
    only (the SQL's valid_windows); DB CPU = the time model's microseconds
    over the window / its span, the same number 07's DB CPU row shows"""
    cpn, cpu = {}, {}
    for win in w.windows:
        m = w.window_metrics(win)
        if m is None:
            continue
        cpn[win.week_offset] = CPU_COUNT
        v = m.time_model.get("DB CPU")
        if v is not None and m.dur_sec > 0:
            cpu[win.week_offset] = v / 1e6 / m.dur_sec
    return cpn, cpu


def _cpu_ash(w, k, wfcells, any_ash):
    return wfcells.get((k, "CPU"), 0) / (360 * w.win_hours) if any_ash else None


def _cpu_lines(w, cpn, cpu, wfcells, valid, any_ash):
    """'],"cpu":{"n":[...],"used":[...],"cur":{...}},' as the SQL prints it"""
    out = ['],"cpu":{"n":[']
    for p, tab in ((1, cpn), (2, cpu)):
        if p == 2:
            out.append('],"used":[')
        row = ""
        for k in range(w.weeks_back, -1, -1):
            tok = ("," if k < w.weeks_back else "") + (aas_tok(tab[k]) if k in tab else "null")
            if row and len(row) + len(tok) > 30000:
                out.append(row)
                row = ""
            row += tok
        if row:
            out.append(row)
    ash = _cpu_ash(w, 0, wfcells, any_ash) if valid.get(0) == "Y" else None
    out.append('],"cur":{"n":' + (aas_tok(cpn[0]) if 0 in cpn else "null")
               + ',"used":' + (aas_tok(cpu[0]) if 0 in cpu else "null")
               + ',"pct":' + (aas_tok(cpu[0] / cpn[0] * 100) if 0 in cpn and 0 in cpu else "null")
               + ',"ash":' + (aas_tok(ash) if ash is not None else "null") + '}},')
    return out

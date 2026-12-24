"""
The data parts of the explorer report (sql/explorer/00_meta.sql ..
50_sqlmon.sql) for the demo world: the same tables in the same text format
(sql/lib/ix_put.plsql), one row per AWR snapshot, no windows and no scoring.

    Parts(w, hours)            the loaded history: the last `hours` hours
    .text(part)                the text of one part (snap, counters, ...)
    .element(name)             what SQL*Plus prints for sql/explorer/<name>.sql

exact=True writes the model's numbers unrounded, so that the page can be held
to the Python section twins (tools/js_explorer_tests.js), and an hour's ASH
samples all in its first minute; else counters are whole numbers and averages
have 6 digits, as small as the real extract.

What the twins make up per window (metric peaks, wait histograms, host and
memory) is made up here per hour by the same functions; the hours that are a
window of the classic demo page use that window's seed, so both pages agree.
"""
from __future__ import annotations

import base64
import calendar
import gzip
import json
import math
import re
from datetime import timedelta
from types import SimpleNamespace

from . import chrome
from . import model as M
from .sections import s02_load_profile as S02
from .sections import s03_sysmetric as S03
from .sections import s06_top_sql as S06
from .sections import s09_ash_timeline as S09
from .sections import s22_wait_histogram as S22
from .sections import s29_who as S29
from .sections import s30_host_memory as S30
from .helpers import ora_round, ts_min

H = timedelta(hours=1)
DI = 1001                # 1000 * rank of the DBID + instance number
CELL = 60                # minutes of an ASH cell: ix_cell
FILE = {"00_meta": "snap", "10_counters": "counters", "20_activity": "activity", "30_sql": "sql",
        "35_io": "io", "40_params": "params", "45_host": "host", "50_sqlmon": "sqlmon"}
# 10_counters.sql v_stat / v_met: read by sections 16, 17, 20 and 25 whatever the template says
MORE_STATS = ("user calls", "execute count", "session logical reads", "physical reads", "physical writes",
              "redo size", "user commits", "user rollbacks", "DB time", "bytes sent via SQL*Net to client")


def epoch(dt) -> int:
    """DB-local time as if it were UTC"""
    return calendar.timegm(dt.timetuple())


def esc(s) -> str:
    """ix_esc: ASCIISTR, then line breaks and less-than signs"""
    if s is None:
        return ""
    return "".join(c if 32 <= ord(c) < 127 and c not in "\\<" or c == "\t" else "\\%04X" % ord(c) for c in str(s))


def _template(w, name) -> list[tuple]:
    """the string literals of each SELECT of a template list"""
    with open(chrome.sql_path(f"sql/lib/templates/{w.template}/{name}.sql"), encoding="utf-8") as fh:
        rows = [re.findall(r"'([^']*)'", x) for x in re.sub(r"--.*", "", fh.read()).split("UNION ALL")]
    return [tuple(r) for r in rows if r]


class Parts:
    def __init__(self, w, hours: int, exact: bool = False, opens: dict | None = None):
        self.w, self.exact = w, exact
        self.opens = opens or {}
        end = w.target_end
        self.snaps = [s for s in w.snaps if end - H * hours <= s.end_ts <= end]
        self.hours = [(s, M.hour(s.end_ts)) for s in self.snaps[1:]]
        self.keys = {x.win_end_ts: x.week_offset for x in w.windows}
        self.raw = {s.snap_id: S30._raw(w, SimpleNamespace(week_offset=self.key(s.end_ts), win_end_ts=s.end_ts), m)
                    for s, m in self.hours}

    def key(self, ts):
        """the window of the classic demo page that ends at ts, else ts"""
        return self.keys.get(ts, ts)

    # ---- the writer (ix_line, ix_tab, ix_cum) ----------------------------
    def num(self, v) -> str:
        """a counter"""
        if self.exact and v != int(v):
            return repr(float(v))
        return str(int(ora_round(v, 0)))

    def avg(self, v) -> str:
        return repr(float(v)) if self.exact else "%.6g" % v

    @staticmethod
    def table(name, cols, rows) -> str:
        """rows: (group, di, t, value text), in the extractor's order"""
        out, g0, d0, t0 = [f"#{name}\t{cols}"], None, None, None
        for g, di, t, v in rows:
            if g != g0:
                out.append("=" + g)
                g0, d0 = g, None
            if di != d0:
                out.append("@" + str(di))
                d0, t0 = di, None
            out.append(("" if t0 is not None and t == t0 + 1 else str(t)) + "\t" + v)
            t0 = t
        return "\n".join(out) + "\n"

    def cum(self, name, cols, get) -> str:
        """get(m) -> {group: [change of each counter over the hour]}"""
        data = [(s, get(m)) for s, m in self.hours]
        n = cols.count(",")
        rows = []
        for g in sorted({g for _s, d in data for g in d}):
            up = self.snaps[0].startup_time
            if g in data[0][1]:                  # there since before the history
                rows.append((g, DI, self.snaps[0].snap_id, "\t" * n))
            for s, d in data:
                v = [self.num(x) for x in d.get(g, ())]
                if any(x != "0" for x in v) or v and s.startup_time != up:
                    rows.append((g, DI, s.snap_id, "\t".join(v)))
                up = s.startup_time
        return self.table(name, cols, rows)

    def gauge(self, name, series) -> str:
        """series: {group: [value per snapshot]}, written when it changes"""
        rows = []
        for g in sorted(series):
            last = None
            for s, v in zip(self.snaps, series[g]):
                if v != last:
                    rows.append((g, DI, s.snap_id, str(v)))
                last = v
        return self.table(name, "v", rows)

    # ---- the parts ------------------------------------------------------
    def meta(self) -> str:
        w = self.w
        o = {"auto": 1, "end": epoch(w.target_end), "req": epoch(w.target_end), "win_h": w.win_hours,
             "step_h": int(w.step_hours), "n": w.weeks_back, "plain": 0}
        o.update(self.opens)
        d = {"schema": 3, "db_name": w.db_name, "host": w.host_name, "version": w.db_version, "dbid": w.dbid,
             "dbid_list": w.dbid_list, "dbid_skipped": "", "report_dbid_list": w.dbid_list, "inst_num": w.inst_num,
             "con_id": 0, "awr_version": w.awr_version, "run_id": w.run_id, "caller": w.caller_user,
             "generated": w.generated_at, "template": w.template, "sqlmon": "Y", "top_n": w.top_n,
             "profile_days": w.profile_days,
             "history_days": round((self.snaps[-1].end_ts - self.snaps[0].end_ts).total_seconds() / 86400),
             "cell": CELL,
             "load": [r[0] for r in _template(w, "sysstat_load_targets")],
             "metric": [list(r[:2]) for r in _template(w, "sysmetric_targets")],
             "wait": [r[0] for r in _template(w, "wait_event_targets")], "open": o}
        return "<script>window.AWR_META=" + json.dumps(d, separators=(",", ":")).replace("<", "\\u003c") + ";</script>"

    def snap(self) -> str:
        return self.table("snap", "end,exact,begin,startup", [
            (f"{s.dbid}\t{s.instance_number}", DI, s.snap_id,
             f"{epoch(s.end_ts)}\t{epoch(s.end_ts)}\t{epoch(s.begin_ts)}\t{epoch(s.startup_time)}") for s in self.snaps])

    def counters(self) -> str:
        w = self.w
        stats = sorted(set(MORE_STATS) | {r[0] for r in _template(w, "sysstat_load_targets")})
        got = [n for n in stats if n in self.hours[0][1].load]
        fg = lambda m: {f"{ev}\t{x[0]}": [x[1], x[2], *m.sys_waits_fg[ev][1:]]        # noqa: E731
                        for ev, x in m.sys_waits.items() if x[0] != "Idle"}
        big = set()                              # section 22 shows the 8 largest of the Current window: of any hour
        for _s, m in self.hours:
            big.update(sorted((ev for ev, x in m.sys_waits.items() if x[0] != "Idle"), key=lambda e: -m.sys_waits[e][2])[:8])
        hist = {}
        for s, m in self.hours:
            hist[s.snap_id] = {f"{ev}\t{2.0 ** k:.10g}": [n] for ev in sorted(big) if ev in m.sys_waits
                               for k, n in S22.histogram(w, ev, self.key(s.end_ts), s.end_ts, *m.sys_waits[ev][1:]).items()}
        met = []
        dbt = "Database Time Per Sec"            # section 20 reads it; the model has it as the time model's DB time
        for n in sorted([dbt, *self.hours[0][1].sysmetric]):
            for s, m in self.hours:
                v = m.time_model["DB time"] / 1e4 / m.dur_sec if n == dbt else m.sysmetric[n]
                met.append((f"{n}\t{S03.METRIC_UNIT.get(n, '')}", DI, s.snap_id,
                            self.avg(v) + "\t" + self.avg(S03.peak(w, n, self.key(s.end_ts), v))))
        by_ts = {id(m): s.snap_id for s, m in self.hours}
        return (self.cum("stat", "d", lambda m: {n: [m.load[n]] for n in got})
                + self.cum("tm", "us", lambda m: {n: [v] for n, v in S02._tm_window(w, m).items()})
                + self.table("metric", "avg,max", met)
                + self.cum("ev", "n,us,nfg,usfg", fg)
                + self.cum("bg", "n,us", lambda m: {f"{ev}\t{x[0]}": [x[1], x[2]] for ev, x in m.bg_waits.items() if x[0] != "Idle"})
                + self.cum("hist", "n", lambda m: hist[by_ts[id(m)]]))

    def activity(self) -> str:
        w = self.w
        minute, who, held = {}, {}, {}
        for s, m in self.hours:
            t0 = s.end_ts - H
            m0, cell = epoch(t0) // 60, epoch(t0) // 3600
            # per minute: section 09's one-hour wobble, event by event
            src = {"cls": {0: {}}, "ev": {0: {}}, "evc": {}}
            for wc, smp in m.ash_class.items():
                src["cls"][0][wc] = int(ora_round(smp, 0))
            for (wc, ev), smp in m.ash_events.items():
                src["ev"][0][ev] = int(ora_round(smp, 0))
                src["evc"][ev] = wc
            fine = S09._Fine(w, t0, s.end_ts, src)
            for (wc, ev) in sorted(m.ash_events):
                n = [src["ev"][0][ev]] if self.exact else fine.ev(0, ev)
                b = m.bg_waits.get(ev)
                bg = min(sum(n), int(ora_round(b[2] / 1e7, 0))) if b else 0
                acc = done = 0
                for i, x in enumerate(n):
                    if not x:
                        continue
                    acc += x * bg
                    back = acc // sum(n) - done          # the background sessions' share, spread evenly
                    done += back
                    for di, c in ((0, back), (1, x - back)):
                        if c:
                            minute.setdefault((f"{wc}\t{ev}", di), []).append((m0 + i, c))
            for c, n in zip(S29.CLIENTS, S29._hour_clients(w, m)):
                if n:
                    for g in range(len(S29.DIMS)):
                        d = who.setdefault(f"{g + 1}\t{esc(S29._key(g, c))}", {})
                        d[cell] = d.get(cell, 0) + n
                    d = who.setdefault("6\tv0", {})
                    d[cell] = d.get(cell, 0) + n
            raw = self.raw[s.snap_id]
            for q, (tb, pb) in [("*", (raw["tpk"], raw["ppk"]))] + sorted(raw["st"].items()):
                held.setdefault(q, []).append((cell, f"{tb}\t{pb}"))
        return (self.table("ashm", "n", [(g, di, t, str(n)) for (g, di) in sorted(minute) for t, n in minute[(g, di)]])
                + self.table("ashw", "n", [(g, DI, t, str(who[g][t])) for g in sorted(who) for t in sorted(who[g])])
                + self.table("ashq", "temp,pga", [(q, DI, t, v) for q in sorted(held) for t, v in held[q]])
                + self.table("svc", "name", sorted((str(v), 0, 0, esc(k)) for k, v in S29.SVC_HASH.items()))
                + self.table("usr", "name", sorted((str(v), 0, 0, esc(k)) for k, v in S29.USER_ID.items()))
                + self.table("con", "name", []))

    def sql(self) -> str:
        w = self.w
        used = sorted({sid for _s, m in self.hours for sid in m.sql})
        envs = sorted({(d.schema, d.module, d.action or "(none)") for d in (w.sql_by_id[i] for i in used)})
        env = {sid: 1 + envs.index((d.schema, d.module, d.action or "(none)")) for sid, d in ((i, w.sql_by_id[i]) for i in used)}
        rows, ash, info, plans, text = [], {}, [], [], []
        for sid in used:
            d = w.sql_by_id[sid]
            for s, m in [(self.snaps[0], M.hour(self.snaps[0].end_ts)), *self.hours]:
                x = m.sql.get(sid)
                if x is None:
                    continue
                v = [x.execs, x.elapsed_us, x.cpu_us, x.iowait_us, S06._class_us(x, "Application"),
                     S06._class_us(x, "Concurrency"), 0, x.gets, x.reads, x.rows]
                rows.append((sid, DI, s.snap_id, "\t".join([str(x.plan_hash), str(env[sid])] + [str(int(ora_round(n, 0))) for n in v])))
                for ev, smp in m.ash_sql.get(sid, {}).items():
                    n = int(ora_round(smp, 0))
                    if n > 0 and S06._EV_CLASS.get(ev) != "Idle":
                        ash.setdefault(f"{sid}\t{ev}", []).append((epoch(s.end_ts - H) // 3600, n))
            pts = S06._retention(w, sid)
            info.append((sid, 0, 0, "\t".join(esc(v) for v in (
                ts_min(min(p[0].begin_ts for p in pts)), ts_min(max(p[0].end_ts for p in pts)),
                len({p[4] for p in pts if p[4]}), int(sum(p[1] for p in pts)), len(pts), 1 if d.module else 0,
                d.schema, d.module, d.action, "ALL_ROWS", w.rng("force_sig", sid).randrange(10 ** 18, 10 ** 19), None))))
            by = {}
            for p in pts:
                by.setdefault(p[4], []).append(p)
            for ph, ps in sorted(by.items(), key=lambda kv: (kv[1][0][0].begin_ts, kv[0])):
                plans.append((sid, 0, ph, "\t".join((ts_min(ps[0][0].begin_ts), ts_min(ps[-1][0].end_ts), str(len(ps)),
                              *(str(int(sum(p[i] for p in ps))) for i in (1, 2, 3))))))
        mon = {m.sql_id for m in w.monexecs()}
        for sid in sorted(set(used) | mon):
            t = w.sql_by_id[sid].text
            text += [(f"{sid}\t{len(t)}", 0, i // 2000, esc(t[i:i + 2000]).replace("\t", "\\0009")) for i in range(0, min(len(t), 8000), 2000)]
        return (self.table("sql", "plan,env,execs,ela,cpu,io,app,cc,cl,gets,reads,rows", rows)
                + self.table("env", "schema,module,action", [("", 0, i + 1, "\t".join(esc(v) for v in e)) for i, e in enumerate(envs)])
                + self.table("sqli", "first,last,plans,execs,snaps,modules,schema,module,action,opt,sig,profile", info)
                + self.table("sqlp", "first,last,snaps,execs,ela,gets", plans)
                + self.table("ashs", "n", [(g, 0, t, str(n)) for g in sorted(ash) for t, n in ash[g]])
                + self.table("text", "piece", text))

    def io(self) -> str:
        w = self.w
        seg = {(g.owner, g.name): f"{g.owner}.{g.name}\t{g.object_type}\t{g.tablespace}" for g in w.segments}
        fil = {(f.is_temp, f.file_id): "\t".join(("temp" if f.is_temp else "data", str(f.file_id), "0", f.name, f.tablespace, "8192"))
               for f in w.files}
        whole = lambda t: [ora_round(x, 0) for x in t]        # noqa: E731
        srows = {}
        for s, m in self.hours:
            for k, v in m.seg.items():
                srows.setdefault(seg[k], []).append((s.snap_id, "\t".join(self.num(x) for x in whole(v[:4]))))
        return (self.table("seg", "pr,pw,rr,wr", [(g, DI, t, v) for g in sorted(srows) for t, v in srows[g]])
                + self.cum("file", "rd,wr,brd,bwr", lambda m: {fil[k]: whole(v[:4]) for k, v in m.files.items()})
                + self.cum("ftype", "rmb,wmb,rr,wr", lambda m: {k: whole(v) for k, v in m.iostat.items()}))

    def params(self) -> str:
        w, rows = self.w, []
        for name in sorted({p.name for p in w.param_changes}):
            vals = [w.param_value(name, s.end_ts) for s in self.snaps]
            if len(set(vals)) > 1:
                rows += [(name, DI, s.snap_id, "=" + esc(v)) for i, (s, v) in enumerate(zip(self.snaps, vals))
                         if not i or vals[i - 1] != v]
        return self.table("param", "value", rows) + self.table("cpus", "n", [("", DI, self.snaps[0].snap_id, str(M.CPU_COUNT))])

    def host(self) -> str:
        raw = [self.raw[s.snap_id] for s, _m in self.hours]
        os_, first = {}, 10 ** 9
        for n in raw[0]["os"]:
            if n.endswith("_TIME") or n in ("VM_IN_BYTES", "VM_OUT_BYTES"):
                v = [first]                                  # counters since the host started
                for x in raw:
                    v.append(v[-1] + x["os"][n])
            else:
                v = [x["os"][n] for x in raw]
                v = v[:1] + v
            os_[n] = v
        lead = lambda d, n: [d[0][n]] + [x[n] for x in d]     # noqa: E731
        pg, mc = [x["pg"] for x in raw], [x["mc"] for x in raw]
        undo = []
        for (s, _m), x in zip(self.hours, raw):
            un, t0 = x["un"], epoch(s.end_ts - H)
            ub, tx = round(un["ub"] * x["dur"]), round(un["tx"] * x["dur"])
            for i in range(6):
                undo.append(("", DI, t0 + 600 * i, "\t".join(str(v) for v in (
                    t0 + 600 * (i + 1), ub // 6 + (i < ub % 6), tx // 6 + (i < tx % 6), un["mq"] - 7 * ((i + 4) % 6), un["mqs"],
                    un["mc"] - (i + 3) % 6, un["e1555"] if i == 2 else 0, 0, un["tr"] + 13 * ((i + 5) % 6)))))
        return (self.gauge("os", os_) + self.gauge("pga", {n: lead(pg, n) for n in pg[0]}) + self.gauge("mem", {n: lead(mc, n) for n in mc[0]})
                + self.table("undo", "end,ub,tx,mq,mqs,mc,e1555,enos,tr", undo)
                + self.table("resize", "op,mode,ini,tgt,fin,status,end", []))

    def sqlmon(self) -> str:
        lo, hi = self.snaps[0].end_ts, self.w.target_end
        ms = sorted((m for m in self.w.monexecs() if lo <= m.exec_start < hi), key=lambda m: (m.sql_id, m.exec_start, m.report_id))
        return self.table("mon", "report,ela,io,plan,req,got,status,user,module", [
            (m.sql_id, 1, epoch(m.exec_start), "\t".join((str(m.report_id), self.num(m.elapsed_us), self.num(m.read_bytes + m.write_bytes),
             str(m.plan_hash), str(m.px_req), str(m.px_alloc), esc(m.status), esc(m.username), esc(m.module)))) for m in ms])

    def text(self, part: str) -> str:
        return getattr(self, part)()

    def element(self, name: str) -> str:
        part = FILE[name]
        z = base64.b64encode(gzip.compress(self.text(part).encode("ascii"), 9, mtime=0)).decode()
        lines = [z[i:i + 31680] for i in range(0, len(z), 31680)]
        el = "\n".join([f'<script type="text/plain" class="awr-part" id="awr-part-{part}">', *lines, "</script>"])
        return self.meta() + "\n" + el if name == "00_meta" else el


def unpack(html: str) -> str:
    """The page with its data parts as text: two zlib builds pack differently."""
    return re.sub(r'(<script type="text/plain" class="awr-part"[^>]*>)([^<]*)(</script>)',
                  lambda m: m[1] + gzip.decompress(base64.b64decode(m[2])).decode("ascii") + m[3], html)

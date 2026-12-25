/* The data of the page and the windows cut out of it.

   A data part (sql/explorer/*.sql, format in sql/lib/ix_put.plsql) holds
   tables of rows per AWR snapshot.  WORLD.read() decodes them, new
   WORLD.World(meta, tables, sel) pairs the selection's windows with
   snapshots exactly as sql/lib/windows_cte.sql does and answers what the
   section queries answer: each method names the CTE it stands for.

   Times are seconds since 1970 of the database's own clock. */
const WORLD = (function () {
  /* 0, 1, 2, 3, 4 .. as 0, -1, 1, -2, 2 .. */
  const zz = (n) => n % 2 ? -(n + 1) / 2 : n / 2;
  /* n / 10 ** k, the double closest to it */
  const dec = (n, k) => typeof n === 'number' && k < 23 ? n / 10 ** k : Number(n + 'e-' + k);
  /* n / q rounded as the view and 10_counters.sql do: to 11 places, to 11
     digits below 1 and to 15 digits */
  function ratio(n, q) {
    let d = 11, a = n, b = q;
    if (a < b) while (a * 10 <= b) { a *= 10; d++; } else while (a >= 10000 * b) { b *= 10; d--; }
    const p = 10n ** BigInt(d);
    return dec((BigInt(n) * p * 2n + BigInt(q)) / (2n * BigInt(q)), d);
  }
  /* v * a / b, rounded */
  function share(v, a, b) {
    if (v * a + b >= 2 ** 53) return Number((BigInt(v) * BigInt(a) + (BigInt(b) >> 1n)) / BigInt(b));
    const x = v * a + Math.floor(b / 2), q = Math.floor(x / b);
    return q * b > x ? q - 1 : q;
  }
  const p2 = (x) => String(x).padStart(2, '0');
  const minute = (m) => { const d = new Date(m * 60000); return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()) + ' ' + p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()); };

  /* The tables of an unpacked data part, into T.  A table: rows in the
     extractor's order (group, di, t); seg = the stretches of rows of one
     group and di; one array per column, NaN or null where there is no value.
     How a column is packed is told by its kind: ix_put.plsql, "Kinds". */
  function read(part, T) {
    const text = part.text, late = [];
    let at = 0, used = 0;
    const line = () => { const e = text.indexOf('\n', at), s = text.slice(at, e); at = e + 1; return s; };
    const field = (x) => x === '' ? null : AWR_Z.unesc(x);
    while (at < text.length) {
      const [id, spec, groups, excs, qs, err, note] = line().slice(1).split('\t'), [name, tk] = id.split(':'), q = qs.split(',').map(Number);
      const names = RT.range(+groups).map(line), exc = new Map();
      for (let i = 0; i < +excs; i++) { const [c, v] = line().split('\t'); if (!exc.has(+c)) exc.set(+c, []); exc.get(+c).push(v); }
      /* the reader of the next packed column: a number, null, or text for a value no packed form fits */
      const reader = () => {
        const c = part.cols[used++], x = exc.get(used + 4);
        let i = 0;
        return (big) => { const v = c.next(big); return v === AWR_Z.EXC ? x[i++] : v; };
      };
      const [r_segs, r_di, r_rows, r_abs, r_gap, r_ref] = RT.range(6).map(reader);
      const cols = spec.split(',').map((x) => {
        const [c, k] = x.split(':'), o = { c, k: k ? k[0] : 'n', a: k ? +k.slice(1) : 0 };
        if (o.k !== 'x') o.get = reader();
        if (o.k === 'f' || o.k === 'p') o.digits = reader();
        return o;
      });
      const t = T[name] = { name, cols: cols.map((x) => x.c), n: 0, t: null, groups: [], segs: [], err: field(err), note };
      let id0 = 0;
      for (const l of names) {
        let own = '';
        if (tk && tk[1] === 'r') { const k = r_ref(); if (k) own = T.sqli.groups[(id0 += zz(k - 1)) - 1][0]; }
        const g = t.groups.push((own + l).split('\t').map(field)) - 1;
        for (let k = r_segs(); k; k--) { const lo = t.n; t.n += r_rows(); t.segs.push({ g, di: r_di(), lo, hi: t.n }); }
      }
      const n = t.n, ts = t.t = new Float64Array(n), ev = tk === 'v' ? T.ev : null, row = ev && (t.$ev = new Int32Array(n).fill(-1));
      if (ev && !ev.$lo) ev.$lo = new Map(ev.segs.map((s) => [ev.groups[s.g][0] + '\t' + s.di, s.lo]));
      for (const s of t.segs) {
        let last = 0, p = ev && ev.$lo.get(t.groups[s.g][0] + '\t' + s.di) - 1;
        for (let r = s.lo; r < s.hi; r++) {
          const k = tk && tk[0] === 'a' || !ev && r === s.lo ? 0 : r_gap();
          if (ev && k) last = ev.t[row[r] = p += k];
          else if (ev) last += r_abs();
          else last = tk && tk[0] === 'a' || r === s.lo ? r_abs() : last + k;
          ts[r] = last;
        }
      }
      for (const { c, k, a, get, digits } of cols) {
        const v = t[c] = k === 'x' || k === 'm' || k === '"' ? new Array(n) : new Float64Array(n), o = a ? t[cols[a - 1].c] : k === 'z' ? ts : v;
        /* fn(packed value, row, seg) gives the value */
        const each = (fn) => { for (const s of t.segs) for (let r = s.lo; r < s.hi; r++) { const y = get(); v[r] = y === null ? NaN : typeof y === 'string' ? +y : fn(y, r, s); } };
        let last = 0, m;
        if (k === 'x') for (let r = 0; r < n; r++) v[r] = field(line());
        else if (k === '"') for (let r = 0; r < n; r++) { const y = get(1); v[r] = y === null ? null : String(y); }
        else if (k === 'm') for (let r = 0; r < n; r++) { const y = get(); v[r] = y === null ? null : minute(last += zz(y)); }
        else if (k === 'n') each((y) => y);
        else if (k === 'z') each((y, r) => o[r] + zz(y));
        else if (k === 'd') for (let r = 0; r < n; r++) { if (r && Number.isInteger(o[r - 1]) && Math.abs(o[r - 1]) <= 1e14) last = o[r - 1]; const y = get(); v[r] = y === null ? NaN : typeof y === 'string' ? +y : last + zz(y); }
        else if (k === 'f') each((y, r) => { const x = zz(digits()); return y ? dec(BigInt(o[r]) * 10n ** BigInt(y) + BigInt(x), y) : o[r] + x; });
        else if (k === 'p') each((y) => { const x = digits(1); return y < 16 ? dec(x, y) : y === 16 ? Number(x) / 1024 : y === 17 ? ratio(Number(x), 60) : y < 32 ? dec(x, y - 2) : ratio(Number(x) * 100, q[y - 32]); });
        else if (k === 'k') each((y) => T.env.t[y]);
        else if (k === 's') { m = T.$sp || (T.$sp = new Map(T.sqlp.segs.map((s) => [T.sqlp.groups[s.g][0], s.lo]))); each((y, r, s) => T.sqlp.t[m.get(t.groups[s.g][0]) + y]); }
        else if (k === 'r') {
          /* o[r] times the rate of the last row with the same first column */
          const id = t[t.cols[0]];
          for (const s of t.segs) {
            m = new Map();
            for (let r = s.lo; r < s.hi; r++) {
              const p = m.get(id[r]), y = get();
              v[r] = y === null ? NaN : typeof y === 'string' ? +y : p === undefined || !o[p] || !o[r] || Number.isNaN(v[p]) ? y : share(v[p], o[r], o[p]) + zz(y);
              if (!Number.isNaN(id[r])) m.set(id[r], r);
            }
          }
        } else late.push(() => {
          const E = T.ev;
          if (k === 'e') each((y, r) => y ? y - 1 : o[r]);
          else if (k === 'c') each((y, r) => t.ela[r] - t.io[r] - t.app[r] - t.cc[r] - t.cl[r] - zz(y));
          else if (k === 'b') each((y, r) => row[r] < 0 ? y : zz(y) + ((a === 1 ? E.n[row[r]] - E.nfg[row[r]] : E.us[row[r]] - E.usfg[row[r]]) || 0));
          else {                                     /* h: the sum of the event's histogram */
            const sum = new Float64Array(n), H = T.hist;
            for (let r = 0; r < H.t.length; r++) if (H.$ev[r] >= 0 && H.n[r] >= 0 && H.n[r] <= 1e14 && Number.isInteger(H.n[r])) sum[H.$ev[r]] += H.n[r];
            each((y, r) => sum[r] ? sum[r] + zz(y) : y);
          }
        });
      }
      t.v0 = t[t.cols[0]];
    }
    for (const fn of late) fn();
    return T;
  }

  /* first index in [lo, hi) whose a[i] > x */
  function after(a, lo, hi, x) { while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] > x) hi = m; else lo = m + 1; } return lo; }

  /* the snapshots: one list per di, in snap_id order */
  function snaps(T) {
    const t = T.snap, by = new Map();
    for (const s of t.segs) {
      const [dbid, inst] = t.groups[s.g].map(Number), o = { di: s.di, dbid, inst, n: 0, id: [], end: [], exact: [], beg: [], start: [], first: [] };
      for (let r = s.lo; r < s.hi; r++) {
        o.id.push(t.t[r]); o.end.push(t.end[r]); o.exact.push(t.exact[r]); o.beg.push(t.begin[r]); o.start.push(t.startup[r]);
        /* the first snapshot since the same startup */
        o.first.push(o.n && o.start[o.n - 1] === o.start[o.n] ? o.first[o.n - 1] : t.t[r]);
        o.n++;
      }
      by.set(s.di, o);
    }
    return by;
  }

  const LEFT_OUT = 'left out in the Compare panel';

  class World {
    /* sel: end, win_hours, step_hours, weeks_back, requested, skip (Set of
       window offsets left out) */
    constructor(meta, T, sel) {
      this.meta = meta; this.T = T; this.sel = sel;
      this.target_end = sel.end; this.target_end_requested = sel.requested == null ? sel.end : sel.requested;
      this.win_hours = sel.win_hours; this.step_hours = sel.step_hours; this.weeks_back = sel.weeks_back;
      this.bucket_hours = Math.min(sel.step_hours, 1);
      this.top_n = sel.top_n || meta.top_n; this.profile_days = sel.profile_days == null ? meta.profile_days : sel.profile_days; this.inst_num = meta.inst_num;
      this.db_name = meta.db_name; this.host_name = meta.host; this.db_version = meta.version; this.dbid = meta.dbid;
      this.dbid_list = meta.dbid_list; this.run_id = meta.run_id; this.template = meta.template;
      this.generated_at = meta.generated; this.caller_user = meta.caller; this.awr_version = meta.awr_version;
      this.load_targets = meta.load; this.metric_targets = meta.metric.map(([n]) => n);
      this.win_label = fmt_one(this.win_hours); this.step_label = fmt_one(this.step_hours);
      this.offset_labels = RT.range(1, this.weeks_back + 1).map((k) => fmt_one(k * this.step_hours));
      this.sn = T.$sn || (T.$sn = snaps(T));
      this.span_start = this.start_of(this.weeks_back);
      this.memo = new Map();
      this._windows();
    }
    /* period_axis_fmt of awr_trend.sql: a step of hours needs the time on the axis */
    axis_label(t) { return this.step_hours % 24 ? HL.mon_dd_hm(t) : HL.mon_dd(t); }
    start_of(k) { return Math.round(this.target_end - (k * this.step_hours + this.win_hours) * 3600); }
    end_of(k) { return Math.round(this.target_end - k * this.step_hours * 3600); }
    once(key, fn) { if (!this.memo.has(key)) this.memo.set(key, fn()); return this.memo.get(key); }

    /* begin_snap .. windows_rollup of windows_cte.sql */
    _windows() {
      const insts = new Map();
      for (const o of this.sn.values()) { if (!insts.has(o.inst)) insts.set(o.inst, []); insts.get(o.inst).push(o); }
      this.inst_windows = []; this.windows = []; this.valid = [];
      for (let k = 0; k <= this.weeks_back; k++) {
        const a = this.start_of(k), b = this.end_of(k), rows = [], out = this.sel.skip && this.sel.skip.has(k);
        for (const [inst, os] of insts) {
          let bs = null, es = null;
          for (const o of os) {
            for (let i = 0; i < o.n; i++) {
              const x = o.exact[i];
              if (x < a - 86400 || x > b + 86400) continue;
              if (x <= a + 300 && (!bs || x > bs.x || (x === bs.x && o.id[i] > bs.id))) bs = { o, i, x, id: o.id[i] };
              if (x >= b - 300 && (!es || x < es.x || (x === es.x && o.id[i] < es.id))) es = { o, i, x, id: o.id[i] };
            }
          }
          if (!bs && !es) continue;
          let why = !bs ? 'no snapshot at/before window start' : !es ? 'no snapshot at/after window end'
            : bs.id === es.id ? 'begin and end snapshot identical (window shorter than AWR interval)'
            : bs.o.dbid !== es.o.dbid ? 'DBID changed inside window (non-CDB->PDB migration or DB rename)'
            : bs.o.start[bs.i] !== es.o.start[es.i] ? 'instance restarted inside window'
            : bs.x < a - 900 || es.x > b + 900 ? 'no snapshot within 15 min of window edge' : null;
          if (out) why = LEFT_OUT;
          rows.push({ k, inst, bs, es, valid: why === null, why });
        }
        if (!rows.length) rows.push({ k, inst: null, bs: null, es: null, valid: false, why: out ? LEFT_OUT : 'no snapshot at/before window start' });
        const ids = (f) => rows.map(f).filter((x) => x != null), whys = ids((r) => r.why);
        const ok = rows.filter((r) => r.valid);
        for (const r of rows) {
          r.dbid = r.bs ? r.bs.o.dbid : r.es ? r.es.o.dbid : null;
          r.t0 = a; r.t1 = b;
          if (r.valid) {
            r.di = r.bs.o.di; r.o = r.bs.o; r.b = r.bs.id; r.e = r.es.id;
            r.dur = r.o.end[r.es.i] - r.o.end[r.bs.i];
            r.first = r.o.first[r.es.i];
            this.valid.push(r);
          }
          this.inst_windows.push(r);
        }
        const b_ids = ids((r) => r.bs && r.bs.id), e_ids = ids((r) => r.es && r.es.id), d_ids = ids((r) => r.dbid);
        this.windows.push({ week_offset: k, win_start_ts: a, win_end_ts: b, valid: ok.length > 0, valid_flag: ok.length ? 'Y' : 'N',
          begin_snap_id: b_ids.length ? Math.min(...b_ids) : null, end_snap_id: e_ids.length ? Math.max(...e_ids) : null,
          skip_reason: whys.length ? RT.sorted(whys)[0] : null, dbid: d_ids.length ? Math.max(...d_ids) : null, left_out: !!out,
          dur_sec: ok.length ? Math.max(...ok.map((r) => r.dur)) : 0, rows: ok });
      }
      this.valid_windows = this.windows.filter((x) => x.valid);
    }

    /* pairs -> bounds -> deltas: per window, name (first group field) ->
       [group fields, change of each column], summed over the instances.  A
       name is there when it had a row at the end snapshot; with both = true,
       at the begin snapshot too. */
    deltas(name, cols, key, both) {
      return this.once('d ' + name, () => {
        const t = this.T[name], out = this.windows.map(() => new Map());
        const by = RT_group(t);
        for (const r of this.valid) {
          const m = out[r.k];
          for (const s of by.get(r.di) || []) {
            const hi = after(t.t, s.lo, s.hi, r.e);
            if (hi === s.lo || t.t[hi - 1] < r.first) continue;
            const lo = after(t.t, s.lo, hi, r.b);
            if (both && (lo === s.lo || t.t[lo - 1] < r.first)) continue;
            const g = t.groups[s.g], id = key ? key(g) : g[0];
            let a = m.get(id);
            if (!a) m.set(id, a = [g].concat(cols.map(() => 0)));
            for (let i = lo; i < hi; i++) for (let c = 0; c < cols.length; c++) a[c + 1] += t[cols[c]][i] || 0;
          }
        }
        return out;
      });
    }
    /* s.snap_id BETWEEN begin_snap_id + 1 AND end_snap_id: fn(group, row, window) for every row */
    rows_in(name, fn) {
      const t = this.T[name], by = RT_group(t);
      for (const r of this.valid) for (const s of by.get(r.di) || []) {
        const hi = after(t.t, s.lo, s.hi, r.e);
        for (let i = after(t.t, s.lo, hi, r.b); i < hi; i++) fn(t.groups[s.g], i, r, s);
      }
    }
    /* the value a gauge or a parameter had at snapshot id of di: undefined = no row yet */
    value_at(name, seg, id) { const t = this.T[name], i = after(t.t, seg.lo, seg.hi, id); return i > seg.lo ? t[t.cols[0]][i - 1] : undefined; }

    /* SYSMETRIC_SUMMARY: per_snap -> facts.  name -> {unit, avg, peak, n_inst} per window */
    metrics() {
      return this.once('metrics', () => {
        const add = new Map(this.meta.metric.map(([n, a]) => [n, a === 'Y'])), t = this.T.metric, acc = this.windows.map(() => new Map());
        this.rows_in('metric', (g, i, r) => {
          const m = acc[r.k];
          let a = m.get(g[0]);
          if (!a) m.set(g[0], a = { unit: g[1], snaps: new Map(), peak: null });
          let x = a.snaps.get(t.t[i]);
          if (!x) a.snaps.set(t.t[i], x = { v: 0, n: 0, inst: new Set() });
          if (!Number.isNaN(t.avg[i])) { x.v += t.avg[i]; x.n++; }
          x.inst.add(r.inst);
          if (!Number.isNaN(t.max[i]) && (a.peak === null || t.max[i] > a.peak)) a.peak = t.max[i];
        });
        return acc.map((m) => { const o = new Map(); for (const [n, a] of m) {
          const vs = [...a.snaps.values()].filter((x) => x.n).map((x) => add.get(n) === false || n === 'SQL Service Response Time' ? x.v / x.n : x.v);
          o.set(n, { unit: a.unit, avg: vs.length ? RT.fsum(vs) / vs.length : null, peak: a.peak, n_inst: Math.max(...[...a.snaps.values()].map((x) => x.inst.size)) }); } return o; });
      });
    }
    /* neighbouring snapshots of one instance, both taken in [lo, hi], without a restart between */
    pairs(lo, hi) {
      const out = [];
      for (const o of this.sn.values()) for (let i = 1; i < o.n; i++)
        if (o.exact[i - 1] >= lo && o.exact[i] <= hi && o.start[i] === o.start[i - 1] && o.end[i] > o.end[i - 1])
          out.push({ o, i, inst: o.inst, beg: o.end[i - 1], end: o.end[i], span: o.end[i] - o.end[i - 1] });
      return out;
    }
    /* the change of a load statistic over a pair, DB time and DB CPU in
       centiseconds; NaN when one of the two snapshots has no row */
    step(stat, p) {
      const T = this.T, tm = stat === 'DB time' || stat === 'DB CPU', c = T.$step || (T.$step = new Map());
      if (!c.has(stat)) {
        const t = tm ? T.tm : T.stat, v = t[t.cols[0]], m = new Map(), x = tm ? 10000 : 1;
        for (const s of t.segs) if (t.groups[s.g][0] === stat) {
          const o = this.sn.get(s.di), a = new Float64Array(o.n).fill(NaN);
          let r = s.lo, on = false;
          for (let i = 0; i < o.n; i++) {
            const hit = r < s.hi && t.t[r] === o.id[i];
            if (i && o.start[i] !== o.start[i - 1]) on = false;
            if (on) a[i] = hit ? v[r] / x : 0;
            if (hit) { on = true; r++; }
          }
          m.set(s.di, a);
        }
        c.set(stat, m);
      }
      const a = c.get(stat).get(p.o.di);
      return a ? a[p.i] : NaN;
    }
    /* lr_pts of loadresp_cte.sql: one entry per snapshot of [from, to] with a
       system metric: {end, cur, m: the metrics of names} */
    metric_points(names, from, to) {
      const T = this.T, at = T.$at || (T.$at = new Map()), acc = new Map();
      for (const s of T.metric.segs) {
        const n = T.metric.groups[s.g][0], k = n + '|' + s.di;
        if (names.includes(n) && !at.has(k)) { const m = new Map(); for (let i = s.lo; i < s.hi; i++) m.set(T.metric.t[i], T.metric.avg[i]); at.set(k, m); }
      }
      for (const o of this.sn.values()) {
        const c = this.valid.find((r) => r.k === 0 && r.o === o);
        for (let i = 1; i < o.n; i++) {
          if (o.start[i] !== o.start[i - 1] || !(o.exact[i] > from && o.exact[i] <= to && o.exact[i - 1] > from - 86400)) continue;
          const v = names.map((n) => { const m = at.get(n + '|' + o.di); return m && m.get(o.id[i]); });
          if (v.every((x) => x === undefined)) continue;
          const k = o.dbid + '|' + o.id[i];
          let a = acc.get(k);
          if (!a) acc.set(k, a = { end: o.exact[i], dbid: o.dbid, id: o.id[i], cur: 0, s: names.map(() => 0), n: names.map(() => 0) });
          a.end = Math.min(a.end, o.exact[i]);
          if (c && o.id[i] > c.b && o.id[i] <= c.e) a.cur = 1;
          v.forEach((x, j) => { if (x !== undefined && !Number.isNaN(x)) { a.s[j] += x; a.n[j]++; } });
        }
      }
      return RT.sort_by([...acc.values()], (a) => [a.end, a.dbid, a.id])
        .map((a) => ({ end: a.end, cur: a.cur, m: a.s.map((x, j) => !a.n[j] ? null : names[j] === 'SQL Service Response Time' ? x / a.n[j] : x) }));
    }
    /* cpu_count of a window's instance at its end snapshot, null when it is not a number */
    cpu_count(r) {
      const x = (RT_group(this.T.cpus).get(r.di) || [])[0], v = x && this.value_at('cpus', x, r.e);
      return v === undefined || Number.isNaN(v) ? null : v;
    }
    /* the ASH samples of the compared span: per minute since span_start, by
       class and event, all sessions and the foreground ones */
    ash() {
      return this.once('ash', () => {
        const t = this.T.ashm, m0 = Math.round(this.span_start / 60), N = Math.round(this.target_end / 60) - m0;
        const o = { cls: new Map(), ev: new Map(), all: new Int32Array(N) };
        for (const s of t.segs) {
          const lo = after(t.t, s.lo, s.hi, m0 - 1), hi = after(t.t, lo, s.hi, m0 + N - 1);
          if (lo === hi) continue;
          const [cls, ev] = t.groups[s.g];
          let c = o.cls.get(cls), e = o.ev.get(ev);
          if (!c) o.cls.set(cls, c = { n: new Int32Array(N), fg: new Int32Array(N) });
          if (!e) o.ev.set(ev, e = { n: new Int32Array(N), cls, total: 0 });
          if (cls < e.cls) e.cls = cls;
          for (let i = lo; i < hi; i++) {
            const m = t.t[i] - m0, n = t.n[i];
            c.n[m] += n; e.n[m] += n; o.all[m] += n; e.total += n;
            if (s.di) c.fg[m] += n;
          }
        }
        return o;
      });
    }
    /* the cells of an ASH table inside the compared span: fn(group, row, bucket
       of bucket_hours, seg).  A cell belongs where its middle is. */
    cells_in(name, fn) {
      const t = this.T[name], c = this.meta.cell, lo = this.span_start / 60 / c - 0.5, hi = this.target_end / 60 / c - 0.5, per = c / 60 / this.bucket_hours;
      for (const s of t.segs) for (let i = after(t.t, s.lo, s.hi, Math.ceil(lo) - 1); i < s.hi && t.t[i] < hi; i++) fn(t.groups[s.g], i, Math.floor((t.t[i] - lo) * per), s);
    }
    /* the cells of an ASH table inside each valid window, per instance:
       fn(group, row, window).  Overlapping windows both get a shared cell. */
    window_cells(name, fn) {
      const t = this.T[name], c = this.meta.cell * 60, by = RT_group(t);
      for (const r of this.valid) for (const s of by.get(r.di) || [])
        for (let i = after(t.t, s.lo, s.hi, Math.ceil(r.t0 / c - 0.5) - 1); i < s.hi && t.t[i] * c + c / 2 < r.t1; i++) fn(t.groups[s.g], i, r);
    }
    /* the ASH samples of the foreground sessions by one attribute: 29's wg.
       [attribute 1..6] -> key -> samples per window (Map) */
    who() {
      return this.once('who', () => {
        const t = this.T.ashw, out = RT.range(7).map(() => new Map());
        this.window_cells('ashw', ([g, k], i, r) => { const m = RT.setdefault(out[+g], k, new Map()); m.set(r.k, (m.get(r.k) || 0) + t.n[i]); });
        return out;
      });
    }
    /* a table of names: {err, get(id)} */
    names(tab) {
      const T = this.T, k = '$n_' + tab, t = T[tab];
      if (!T[k]) T[k] = { err: t.err, map: new Map(t.segs.map((s) => [t.groups[s.g][0], t.v0[s.lo]])) };
      return T[k];
    }
    /* SQL_ID -> {total, ev: event -> {total, n: samples per bucket}} */
    ash_sql() {
      return this.once('ashs', () => {
        const t = this.T.ashs, out = new Map(), nb = Math.ceil(Math.max(this.weeks_back * this.step_hours + this.win_hours, 1) / this.bucket_hours);
        this.cells_in('ashs', ([id, ev], i, b) => {
          const s = RT.setdefault(out, id, { total: 0, ev: new Map() });
          let e = s.ev.get(ev);
          if (!e) s.ev.set(ev, e = { total: 0, n: new Float64Array(nb) });
          e.n[b] += t.n[i]; e.total += t.n[i]; s.total += t.n[i];
        });
        return out;
      });
    }
    /* 12's pv, only the changed parameters: [name, week_offset] -> value
       (null = unset), name order; no entry = not there at that window */
    params() {
      return this.once('params', () => {
        const t = this.T.param, out = new RT.TMap(), wins = this.windows.filter((x) => x.end_snap_id != null && !x.left_out);
        const di = new Map();
        for (const o of this.sn.values()) if (!di.has(o.dbid) || o.di < di.get(o.dbid)) di.set(o.dbid, o.di);
        const by = new Map(t.groups.map(([n]) => [n, new Map()]));
        for (const s of t.segs) by.get(t.groups[s.g][0]).set(s.di, s);
        for (const name of [...by.keys()].sort()) {
          const vals = [];
          for (const x of wins) {
            const s = by.get(name).get(di.get(x.dbid)), v = s && this.value_at('param', s, x.end_snap_id);
            if (v && v !== '-') vals.push([x.week_offset, v.slice(1) || null]);
          }
          if (vals.length && (vals.length < wins.length || new Set(vals.map(([, v]) => v)).size > 1)) for (const [k, v] of vals) out.set([name, k], v);
        }
        return out;
      });
    }
    wait_ok(ev) { const w = this.meta.wait; return w.includes('*') || w.includes(ev); }

    /* what the section code reads per window (demo/awrdemo/model.py HourMetrics) */
    window_metrics(win) {
      if (!win || !win.valid) return null;
      return this.once('m' + win.week_offset, () => {
        const w = this, k = win.week_offset, lazy = {}, get = (n, fn) => ({ configurable: true, get: () => n in lazy ? lazy[n] : (lazy[n] = fn()) });
        const waits = (tab, a, b) => () => new Map([...w.deltas(tab, tab === 'ev' ? ['n', 'us', 'nfg', 'usfg'] : ['n', 'us'])[k]]
          .filter(([ev]) => w.wait_ok(ev)).map(([ev, x]) => [ev, [x[0][1], x[a], x[b]]]));
        return Object.defineProperties({ week_offset: k, ts: win.win_end_ts, dur_sec: win.dur_sec, win }, {
          load: get('load', () => new Map([...w.deltas('stat', ['d'])[k]].map(([n, x]) => [n, x[1]]))),
          time_model: get('tm', () => new Map([...w.deltas('tm', ['us'])[k]].map(([n, x]) => [n, x[1]]))),
          sysmetric: get('met', () => new Map([...w.metrics()[k]].filter(([, x]) => x.avg !== null).map(([n, x]) => [n, x.avg]))),
          sys_waits: get('ev', waits('ev', 1, 2)), sys_waits_fg: get('evfg', waits('ev', 3, 4)), bg_waits: get('bg', waits('bg', 1, 2)),
          sql: get('sql', () => w.sql_windows()[k])
        });
      });
    }
    window(k) { return this.windows[k]; }
    window_series(fn) { return this.windows.map((x) => x.valid ? fn(this.window_metrics(x)) : null); }

    /* SQLSTAT, agg: per window, SQL_ID -> sums; the plan and schema of the last snapshot */
    sql_windows() {
      return this.once('sqlw', () => {
        const t = this.T.sql, env = this.envs(), out = this.windows.map(() => new Map());
        this.rows_in('sql', (g, i, r) => {
          if (g[0] === null) return;
          const m = out[r.k];
          let a = m.get(g[0]);
          if (!a) m.set(g[0], a = { execs: 0, elapsed_us: 0, cpu_us: 0, gets: 0, reads: 0, rows: 0, iowait_us: 0, apwait_us: 0, ccwait_us: 0, clwait_us: 0, plan_hash: null, schema: null, at: -1, plans: new Map() });
          a.execs += t.execs[i]; a.elapsed_us += t.ela[i]; a.cpu_us += t.cpu[i]; a.gets += t.gets[i]; a.reads += t.reads[i]; a.rows += t.rows[i];
          a.iowait_us += t.io[i]; a.apwait_us += t.app[i]; a.ccwait_us += t.cc[i]; a.clwait_us += t.cl[i];
          const e = env.get(t.env[i]), id = t.t[i];
          if (id > a.at) { a.at = id; a.plan_hash = t.plan[i]; a.schema = e[0]; } else if (id === a.at) { a.plan_hash = Math.max(a.plan_hash, t.plan[i]); if (e[0] > a.schema) a.schema = e[0]; }
          let p = a.plans.get(t.plan[i]);
          if (!p) a.plans.set(t.plan[i], p = { execs: 0, elapsed_us: 0, reads: 0, gets: 0 });
          p.execs += t.execs[i]; p.elapsed_us += t.ela[i]; p.reads += t.reads[i]; p.gets += t.gets[i];
        });
        return out;
      });
    }
    /* base of 06's second cursor: per window, schema / module / action -> name -> sums */
    sql_groups() {
      return this.once('sqlg', () => {
        const t = this.T.sql, env = this.envs(), out = new Map();
        for (const x of this.windows) if (x.valid) out.set(x.week_offset, new Map([['schema', new Map()], ['module', new Map()], ['action', new Map()]]));
        this.rows_in('sql', (g, i, r) => {
          const e = env.get(t.env[i]);
          let k = 0;
          for (const m of out.get(r.k).values()) {
            const v = e[k++];
            let a = m.get(v);
            if (!a) m.set(v, a = { execs: 0, ela: 0, cpu: 0, gets: 0, reads: 0 });
            a.execs += t.execs[i]; a.ela += t.ela[i]; a.cpu += t.cpu[i]; a.gets += t.gets[i]; a.reads += t.reads[i];
          }
        });
        return out;
      });
    }
    /* base_execs of 17 / 18: the captured executions, start order not kept */
    monexecs() {
      const T = this.T, t = T.mon;
      if (!t || this.meta.sqlmon === 'N') return [];
      if (!T.$mon) {
        const num = (x) => Number.isNaN(x) ? null : x;
        T.$mon = [];
        for (const s of t.segs) for (let i = s.lo; i < s.hi; i++) T.$mon.push({ sql_id: t.groups[s.g][0], exec_start: t.t[i], report_id: t.report[i], elapsed_us: t.ela[i], io: t.io[i],
          plan_hash: t.plan[i] || 0, px_req: num(t.req[i]), px_alloc: num(t.got[i]), status: t.status[i], username: t.user[i], module: t.module[i] });
      }
      const lo = this.span_start, hi = this.target_end;
      return T.$mon.filter((m) => m.exec_start >= lo && m.exec_start < hi);
    }
    /* the valid windows an execution started in: two when windows overlap, [null] when none */
    offsets_of(ts) {
      const o = this.valid_windows.filter((x) => x.win_start_ts <= ts && ts < x.win_end_ts).map((x) => x.week_offset);
      return o.length ? o : [null];
    }
    /* the statement over the whole AWR history: 06's per-SQL query */
    sql_info(id) {
      const T = this.T, s = T.sqli, num = { plans: 1, execs: 1, snaps: 1, modules: 1 };
      if (!T.$info) T.$info = new Map(s.segs.map((x) => [s.groups[x.g][0], x.lo]));
      const i = T.$info.get(id), o = {};
      for (const c of s.cols) o[c] = i === undefined ? (num[c] ? 0 : null) : num[c] ? +s[c][i] : s[c][i];
      return o;
    }
    sql_plans(id) {
      const T = this.T, s = T.sqlp;
      if (!T.$plans) T.$plans = new Map(s.segs.map((x) => [s.groups[x.g][0], x]));
      const x = T.$plans.get(id);
      return x ? RT.range(x.lo, x.hi).map((i) => ({ phv: s.t[i], first: s.first[i], last: s.last[i], snaps: s.snaps[i], execs: s.execs[i], ela: s.ela[i], gets: s.gets[i] })) : [];
    }
    /* its loaded rows: one point per end_interval_time and plan, oldest first */
    sql_points(id) {
      const T = this.T, t = T.sql;
      if (!T.$sqs) { T.$sqs = new Map(); for (const x of t.segs) { const g = t.groups[x.g][0]; if (!T.$sqs.has(g)) T.$sqs.set(g, []); T.$sqs.get(g).push(x); } }
      const m = new RT.TMap();
      for (const x of T.$sqs.get(id) || []) {
        const o = this.sn.get(x.di), at = o.$at || (o.$at = new Map(o.id.map((v, i) => [v, i])));
        for (let i = x.lo; i < x.hi; i++) {
          const j = at.get(t.t[i]), end = o.exact[j], k = [end, t.plan[i]];
          let a = m.get(k);
          if (!a) m.set(k, a = { end, phv: t.plan[i], execs: 0, ela: 0 });
          a.execs += t.execs[i]; a.ela += t.ela[i];
        }
      }
      return RT.sort_by([...m.values()], (a) => [a.end, a.phv]);
    }
    envs() { const T = this.T; if (!T.$env) { T.$env = new Map(); const e = T.env; for (let i = 0; i < e.n; i++) T.$env.set(e.t[i], [e.schema[i], e.module[i], e.action[i]]); } return T.$env; }
    /* the SQL text as the database holds it, null when unknown */
    sql_text(id) {
      const T = this.T;
      if (!T.$text) { T.$text = new Map(); T.$len = new Map(); for (const s of T.text.segs) { const id = T.text.groups[s.g][0]; T.$text.set(id, T.text.piece[s.lo] || ''); if (T.text.len[s.lo]) T.$len.set(id, T.text.len[s.lo]); } }
      return T.$text.has(id) ? T.$text.get(id) : null;
    }
    /* its full length: the page carries the first 8,000 characters */
    sql_len(id) { const x = this.sql_text(id); return this.T.$len.get(id) || (x || '').length; }
  }
  /* di -> its segs */
  function RT_group(t) { if (!t.$by) { t.$by = new Map(); for (const s of t.segs) { if (!t.$by.has(s.di)) t.$by.set(s.di, []); t.$by.get(s.di).push(s); } } return t.$by; }
  /* the driver's fmt_one */
  function fmt_one(h) {
    const whole = (x) => Math.abs(x - Math.round(x)) < 1e-9;
    if (h < 1 && whole(h * 60)) return Math.round(h * 60) + 'm';
    if (whole(h / 168)) return Math.round(h / 168) + 'w';
    if (whole(h / 24)) return Math.round(h / 24) + 'd';
    if (whole(h)) return Math.round(h) + 'h';
    return String(HL.ora_round(h, 2)).replace(/^0(?=\.)/, '') + 'h';
  }
  return { read, World, after, LEFT_OUT, fmt_one, group: RT_group };
})();

/* Tidy, the traces: what a row did hour by hour up to the end of this window,
   so that "since when" needs no click.  A row says where its values come from
   in r.tr: {tab: table, g: fn(group) picks the rows, f: fn(table, i) the
   change since the snapshot before, d: the same for a divisor (ms per wait,
   per run)} or {m: system metric, k: its scale}.  Per second, summed over the
   instances, like the row's own values. */
const TIDY_TRACE = (function () {
  const HOUR = 3600, DAY = 24 * HOUR, SIZES = [300, 600, 900, 1800, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY];

  /* the stretch every trace covers: 7 days and this window when windows are a
     day or more apart, else the compared span, at least a day; cut into cells
     no shorter than the usual time between two snapshots */
  function frame(w) {
    return w.once('tidy frame', () => {
      /* a snapshot taken a little off the edge of a cell counts as on it */
      const on = (t) => { const e = t1 - Math.round((t1 - t) / HOUR) * HOUR; return Math.abs(t - e) <= 180 ? e : t; };
      const t1 = w.target_end, len = w.step_hours >= 24 ? 7 * DAY + w.win_hours * HOUR : Math.min(7 * DAY, Math.max(DAY, t1 - w.span_start)), gaps = [], all = [];
      for (const o of w.sn.values()) for (let i = 1; i < o.n; i++) {
        const a0 = o.exact[i - 1], b0 = o.exact[i], a = on(a0), b = on(b0);
        if (o.start[i] !== o.start[i - 1] || !(b > a) || b <= t1 - len || a >= t1) continue;
        gaps.push(b - a); all.push({ o, i, a, b });
      }
      gaps.sort((x, y) => x - y);
      const usual = gaps.length ? gaps[gaps.length >> 1] : HOUR, cell = SIZES.find((c) => c >= usual * 0.95 && len / c <= 200) || Math.ceil(len / 200 / DAY) * DAY, n = Math.ceil(len / cell), t0 = t1 - n * cell, dur = new Map(), iv = new Map();
      for (const q of all) {
        let d = dur.get(q.o.inst);
        if (!d) dur.set(q.o.inst, d = new Float64Array(n));
        q.k0 = Math.max(0, Math.floor((q.a - t0) / cell)); q.k1 = Math.min(n - 1, Math.ceil((q.b - t0) / cell) - 1);
        for (let k = q.k0; k <= q.k1; k++) d[k] += over(q, k, t0, cell);
        if (!iv.has(q.o)) iv.set(q.o, []);
        iv.get(q.o).push(q);
      }
      return { t0, t1, cell, n, dur, iv, label: len >= 2 * DAY ? 'Last ' + Math.round(len / DAY) + ' days' : 'Last ' + Math.round(len / HOUR) + ' hours' };
    });
  }
  const over = (q, k, t0, cell) => Math.max(0, Math.min(q.b, t0 + (k + 1) * cell) - Math.max(q.a, t0 + k * cell));

  /* the changes of the picked rows, spread over the cells: instance -> array */
  function cells(w, x, f) {
    const F = frame(w), t = w.T[x.tab], by = new Map(), out = new Map(), hit = w.T.$tg || (w.T.$tg = new Map());
    if (!t) return out;
    let of = hit.get(x.tab);
    if (!of) { hit.set(x.tab, of = t.groups.map(() => [])); for (const s of t.segs) of[s.g].push(s); }
    t.groups.forEach((g, i) => { if (x.g(g)) for (const s of of[i]) { if (!by.has(s.di)) by.set(s.di, []); by.get(s.di).push(s); } });
    for (const [o, iv] of F.iv) {
      const segs = by.get(o.di);
      if (!segs) continue;
      const from = o.id[iv[0].i], v = new Map();
      for (const s of segs) for (let i = WORLD.after(t.t, s.lo, s.hi, from - 1); i < s.hi; i++) { const y = f(t, i); if (y) v.set(t.t[i], (v.get(t.t[i]) || 0) + y); }
      let a = out.get(o.inst);
      if (!a) out.set(o.inst, a = new Float64Array(F.n));
      for (const q of iv) { const y = v.get(o.id[q.i]); if (y) for (let k = q.k0; k <= q.k1; k++) a[k] += y * over(q, k, F.t0, F.cell) / (q.b - q.a); }
    }
    return out;
  }
  const known = (F, k) => { for (const d of F.dur.values()) if (d[k] >= F.cell / 4) return true; return false; };

  /* a system metric: the mean of its snapshots in each cell; a snapshot taken
     a little after the edge still belongs to the cell before it */
  function gauge(w, name, scale) {
    const F = frame(w), names = w.once('tidy tr names', () => [...new Set(w.T.metric.groups.map((g) => g[0]))]), pts = w.once('tidy tr metrics', () => w.metric_points(names, F.t0, F.t1 + F.cell / 10)), j = names.indexOf(name);
    if (j < 0) return null;
    const s = new Float64Array(F.n), c = new Float64Array(F.n);
    for (const p of pts) { const k = Math.min(F.n - 1, Math.max(0, Math.ceil((p.end - F.t0) / F.cell - 0.1) - 1)), y = p.m[j]; if (y != null) { s[k] += y; c[k]++; } }
    return [...s].map((y, k) => c[k] ? y / c[k] * scale : null);
  }

  /* the trace of a row, oldest cell first, null = unknown; null when the row has none */
  function of(w, r) {
    if (!r.tr) return null;
    if (r.trace !== undefined) return r.trace;
    const x = r.tr, F = frame(w);
    let v = null;
    if (x.m) v = gauge(w, x.m, x.k);
    else {
      const a = cells(w, x, x.f), b = x.d ? cells(w, x, x.d) : null;
      v = [];
      for (let k = 0; k < F.n; k++) {
        if (!known(F, k)) { v.push(null); continue; }
        let s = 0, d = 0;
        for (const [inst, q] of F.dur) {
          if (b) { s += (a.get(inst) || [])[k] || 0; d += (b.get(inst) || [])[k] || 0; } else if (q[k] >= F.cell / 4) s += ((a.get(inst) || [])[k] || 0) / q[k];
        }
        v.push(b ? (d > 0 ? s / d : null) : s);
      }
    }
    return r.trace = v && v.some((y) => y != null) ? v : null;
  }
  return { frame, of };
})();

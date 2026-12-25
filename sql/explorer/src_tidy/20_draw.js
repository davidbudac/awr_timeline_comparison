/* Tidy, the marks: number and date formats, the one row every list is made
   of, the change charts and the area chart of the active sessions. */
const TIDY_DRAW = (function () {
  const { day_of } = RT, esc = HL.esc, ln = Math.log;
  const mean = (a) => a.length ? sum(a) / a.length : null, known = (a) => a.filter((x) => x != null && !Number.isNaN(x));

  /* ---- numbers ---- */
  const MINUS = '\u2212', TIMES = '\u00d7';
  const sig = (v) => { const a = Math.abs(v); return a === 0 ? '0' : Number.isInteger(v) && a < 1e3 ? String(v) : a < 0.000001 ? (v < 0 ? '>' + MINUS : '<') + '0.000001' : a < 0.0001 ? v.toFixed(5 + (a < 0.00001)) : v.toFixed(Math.min(Math.max(0, 2 - Math.floor(Math.log10(a))), 4)); };
  const num = (v) => {
    if (v == null || Number.isNaN(v)) return '';
    const a = Math.abs(v);
    return a >= 1e12 ? sig(v / 1e12) + ' T' : a >= 1e9 ? sig(v / 1e9) + ' G' : a >= 1e6 ? sig(v / 1e6) + ' M' : a >= 1e4 ? sig(v / 1e3) + ' k' : a >= 1e3 ? Math.round(v).toLocaleString('en-US') : sig(v);
  };
  /* a number on an axis: no trailing zeros, the steps are round already */
  const tick = (v) => num(v).replace(/(\.\d*?)0+(?=$| )/, '$1').replace(/\.(?=$| )/, '');
  /* the change in words: x4.5 from twice the mean on, a percentage below */
  const chg = (c, m) => { if (c == null) return ''; if (!m) return c > 0 ? 'new' : ''; const r = c / m; return r >= 2 ? TIMES + (r >= 9.95 ? Math.round(r).toLocaleString('en-US') : r.toFixed(1)) : (Math.abs(r - 1) < 0.005 ? '' : r > 1 ? '+' : MINUS) + Math.abs((r - 1) * 100).toFixed(0) + '%'; };
  /* active sessions added */
  const plus = (v) => '+' + v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);
  const lim = (r) => { const s = 2 * Math.max(r.sd || 0, 0.02 * Math.abs(r.mu)); return [Math.max(0, r.mu - s), r.mu + s]; };
  const range_ = (r) => { if (!r.n || r.mu == null) return 'none before'; if (r.n < 2) return num(r.mu); const [a, b] = lim(r); return num(a) + ' to ' + num(b); };

  /* ---- dates, of the database's own clock ---- */
  const hm = (t) => strftime(t, '%H:%M'), dm = (t) => day_of(t) + ' ' + strftime(t, '%b'), ddm = (t) => strftime(t, '%a') + ' ' + dm(t);
  const midnight = (t) => t % 86400 === 0;
  function when(a, b) {
    if (midnight(a) && midnight(b)) return b - a === 86400 ? ddm(a) : ddm(a) + ' to ' + ddm(b - 1);
    const same = Math.floor(a / 86400) === Math.floor((b - 1) / 86400);
    return same ? ddm(a) + ', ' + hm(a) + ' to ' + (midnight(b) ? '24:00' : hm(b)) : ddm(a) + ' ' + hm(a) + ' to ' + ddm(b) + ' ' + hm(b);
  }
  /* what the windows are called: "the 4 Thursdays before", "Thursdays" */
  function words(w) {
    const s = w.step_hours, L = w.win_hours, n = w.weeks_back, t0 = w.windows[0].win_start_ts, near = (x) => Math.abs(x - Math.round(x)) < 1e-9;
    const one = s === 168 && L <= 24 ? strftime(t0, '%A') : s === 24 && L <= 24 ? 'day' : s === 1 && L === 1 ? 'hour' : 'window';
    const step = s < 1 ? Math.round(s * 60) + ' minutes' : near(s / 168) ? (s === 168 ? 'week' : s / 168 + ' weeks') : near(s / 24) ? (s === 24 ? 'day' : s / 24 + ' days') : s === 1 ? 'hour' : HL.fmt_num(s).replace(/\.0+$/, '') + ' hours';
    const tail = one === 'window' && s !== L ? ', one every ' + step : '';
    return { one, many: one + 's', before: (n === 1 ? 'the ' + one : 'the ' + n + ' ' + one + 's') + ' before' + tail, hours: s % 24 !== 0 };
  }

  /* ---- wait classes: bottom of the stack first, colours in css_tidy.css ---- */
  const WC = { CPU: 'cpu', Scheduler: 'sched', 'User I/O': 'userio', 'System I/O': 'sysio', Concurrency: 'concurrency', Application: 'application', Commit: 'commit', Configuration: 'config', Administrative: 'admin', Network: 'network', Queueing: 'queue', Cluster: 'cluster', Other: 'other' };
  const color = (c) => 'var(--wc-' + (WC[c] || 'other') + ')', ORDER = Object.keys(WC), by_class = (a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99;
  /* events: the colour of their class, a step lighter for each one after the first */
  function event_colors(evs) {
    const seen = new Map();
    return evs.map((c) => { const k = seen.get(c) || 0; seen.set(c, k + 1); return k ? 'color-mix(in oklab,' + color(c) + ' ' + Math.max(34, 100 - 22 * k) + '%,' + (k % 2 ? '#fff' : '#000') + ')' : color(c); });
  }
  const swatch = (c, l) => '<span><i class="sw" style="--c:' + c + '"></i>' + esc(l) + '</span>';

  /* ---- the change chart: one shared scale for every row, a doubling is the
     same distance everywhere; block = normal range, dot = now ---- */
  let CW = 200, TOP = 100, LOW = 0.75;
  const TK = [1, 2, 5, 20, 100, 500];
  const dx = (q) => { const a = ln(LOW), b = ln(TOP); return 4 + (CW - 10) * (Math.min(b, Math.max(a, q > 0 ? ln(q) : a)) - a) / (b - a); };
  const svg = (w, h, o, c) => '<svg class="gl ' + (c || '') + '" width="' + w + '" height="' + h + '" font-size="13" aria-hidden="true">' + o + '</svg>';
  function fit(wide, rows) {
    CW = wide ? 200 : 168;
    const q = rows.filter((r) => r.mu > 0 && r.c != null).map((r) => r.c / r.mu);
    TOP = Math.min(1000, Math.max(22, ...rows.filter((r) => r.f && r.mu > 0).map((r) => r.c / r.mu * 1.15)));
    LOW = q.some((x) => x < 0.6) ? 0.4 : 0.75;
  }
  const grid = () => TK.map((q, i) => '--x' + i + ':' + (q <= TOP ? dx(q).toFixed(1) : -9) + 'px').join(';');
  function axis() {
    let last = -99;
    return svg(CW, 18, TK.filter((q) => q <= TOP).map((q) => {
      const x = dx(q), t = TIMES + q, w = t.length * 3.6, l = x + w > CW ? x - 2 * w : x - w;
      if (l < last + 5) return '';
      last = l + 2 * w;
      return '<text x="' + x.toFixed(1) + '" y="13" text-anchor="' + (x + w > CW ? 'end' : 'middle') + '">' + t + '</text>';
    }).join(''));
  }
  const tone = (r) => r.f ? 'f' : r.good ? 'good' : '';
  function dist(r, h) {
    if (r.c == null) return '<span class="gd"></span>';
    const m = h / 2, z = dx(1), some = r.mu > 0, x = some ? dx(r.c / r.mu) : CW - 6;
    let o = '';
    if (some) { const [a, b] = lim(r).map((v) => dx(v / r.mu)); o = '<rect class="bn" x="' + (a - 1).toFixed(1) + '" y="' + (m - 6) + '" width="' + (b - a + 2).toFixed(1) + '" height="12" rx="2"/>'; }
    if (some || r.c > 0) o += (Math.abs(x - z) > 4 ? '<path class="st" d="M' + z.toFixed(1) + ' ' + m + 'H' + x.toFixed(1) + '"' + (some ? '' : ' stroke-dasharray="2 3"') + '/>' : '') + '<circle class="now" cx="' + x.toFixed(1) + '" cy="' + m + '" r="' + (r.f ? 5 : 3.5) + '"/>';
    return '<span class="gd">' + svg(CW, h, o, tone(r)) + '</span>';
  }

  /* ---- Timeline: the line through the windows over the normal range ---- */
  function scale_y(r, h, p) {
    const l = r.mu > 0 ? lim(r) : [0, 0], a = known(r.v.slice(0, -1).concat(r.mu > 0 ? l : [])).filter((x) => x > 0);
    if (!a.length) a.push((r.c || 1) / 3);
    let lo = Math.min(...a), hi = Math.max(...a);
    const k = 1.5, cap = hi * 2, up = r.c > cap;
    if (r.c > 0) { hi = Math.max(hi, Math.min(r.c, cap)); lo = Math.min(lo, r.c); }
    lo = Math.max(lo, hi / 50);
    if (hi / lo < k) { const c = Math.sqrt(hi * lo); lo = c / Math.sqrt(k); hi = c * Math.sqrt(k); }
    lo = ln(lo); hi = ln(hi);
    return { y: (v) => v > 0 ? h - p - (h - 2 * p) * Math.max(0, Math.min(1, (ln(v) - lo) / (hi - lo))) : h - p, l, up };
  }
  function line(r, w, h, x) {
    const n = r.v.length, { y, l, up } = scale_y(r, h, 5), P = r.v.map((v, i) => v == null ? null : [x(i), y(v)]), pt = (q) => q[0].toFixed(1) + ' ' + q[1].toFixed(1);
    let o = '', run = [];
    if (r.mu > 0) o += '<rect class="bn" x="' + (x(0) - 3).toFixed(1) + '" y="' + y(l[1]).toFixed(1) + '" width="' + (x(n - 1) - x(0) + 6).toFixed(1) + '" height="' + Math.max(2, y(l[0]) - y(l[1])).toFixed(1) + '" rx="2"/>';
    /* a skipped window breaks the line */
    P.slice(0, -1).concat([null]).forEach((q) => { if (q) return run.push(q); if (run.length > 1) o += '<path class="hs" d="M' + run.map(pt).join('L') + '"/>'; run = []; });
    if (P[n - 1] && P[n - 2]) o += '<path class="st" d="M' + pt(P[n - 2]) + 'L' + pt(P[n - 1]) + '"/>';
    if (w / n > 9) o += P.slice(0, -1).filter(Boolean).map((q) => '<circle class="pr" cx="' + q[0].toFixed(1) + '" cy="' + q[1].toFixed(1) + '" r="2"/>').join('');
    const e = P[n - 1];
    if (e) o += up ? '<path class="now" d="M' + e[0].toFixed(1) + ' ' + (e[1] - 6).toFixed(1) + 'l5.5 9.5h-11z"/>' : '<circle class="now" cx="' + e[0].toFixed(1) + '" cy="' + e[1].toFixed(1) + '" r="' + (r.f ? 4.5 : 3.5) + '"/>';
    return svg(w.toFixed(0), h, o, tone(r));
  }

  /* ---- the area chart ---- */
  const LEFT = 34, BOT = 26, HEAD = 24;
  const nice = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
  function flags(ms, X, y, bottom, right) {
    let last = -1e9;
    return ms.map((m, i) => {
      const x = X(m.t), w = m.l.length * 7.1, next = ms[i + 1] ? X(ms[i + 1].t) : 1e9, left = x - w - 8 > last && x - w - 8 >= LEFT - 4, room = left || (x + w + 8 < next && x + w + 8 <= right);
      last = left ? x : x + w + 8;
      return '<g><title>' + esc(m.l) + ', ' + ddm(m.t) + ' ' + hm(m.t) + '</title><path class="l" d="M' + x.toFixed(1) + ' ' + (y - 13) + 'V' + bottom + '" stroke-width="1.5"/>' + (room ? '<text class="k" font-weight="600" x="' + (left ? x - 8 : x + 8).toFixed(1) + '" y="' + (y - 3) + '" text-anchor="' + (left ? 'end' : 'start') + '">' + esc(m.l) + '</text>' : '') + '</g>';
    }).join('');
  }
  /* o: s [{l, c, n: samples per cell}], t0, cell (seconds), a..b (cells), h,
     W (windows), marks, zoomed.  Samples stand for 10 seconds.  Returns what
     the hover needs. */
  function area(el, o) {
    const w = el.clientWidth, H = o.h, B = H - BOT, pw = w - LEFT, cells = o.b - o.a, x_of = (t) => LEFT + pw * ((t - o.t0) / o.cell - o.a) / cells;
    if (w < 80) return null;
    const max_cells = Math.max(1, Math.round(3600 / o.cell)), sizes = [1, 2, 5, 10, 15, 30, 60].map((m) => Math.max(1, Math.round(m * 60 / o.cell))).filter((c) => c <= max_cells);
    const kb = sizes.find((c) => cells / c <= pw / 1.2) || max_cells, off = Math.round(o.t0 / o.cell) % kb, first = Math.floor((o.a + off) / kb) * kb - off, nb = Math.ceil((o.b - first) / kb);
    const val = o.s.map((q) => { const v = new Float64Array(nb); for (let i = 0; i < nb; i++) { const lo = Math.max(0, first + i * kb), hi = Math.min(q.n.length, first + (i + 1) * kb); let t = 0; for (let j = lo; j < hi; j++) t += q.n[j]; v[i] = hi > lo ? t * 10 / ((hi - lo) * o.cell) : 0; } return v; });
    const tot = new Float64Array(nb); for (const v of val) for (let i = 0; i < nb; i++) tot[i] += v[i];
    /* several buckets on one pixel: its busiest one */
    const g = Math.max(1, Math.ceil(nb / pw)), P = [];
    for (let i = 0; i < nb; i += g) { let b = i; for (let j = i; j < Math.min(i + g, nb); j++) if (tot[j] > tot[b]) b = j; P.push([i, Math.min(i + g, nb), b]); }
    const mx = Math.max(...P.map((p) => tot[p[2]]), 0.01), st = nice(mx / 3), y = (v) => B - (B - HEAD) * v / (mx * 1.02), xb = (i) => Math.max(LEFT, Math.min(w, LEFT + pw * (first + i * kb - o.a) / cells));
    let s = '';
    for (let v = 0; v < mx; v += st) s += '<path class="g" d="M' + LEFT + ' ' + y(v).toFixed(1) + 'H' + w + '"/><text x="' + (LEFT - 8) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end">' + +v.toPrecision(3) + '</text>';
    for (const q of o.W.filter((x) => !x.ok)) { const a = Math.max(LEFT, x_of(q.t0)), b = Math.min(w, x_of(q.t1)); if (b > a) s += '<rect class="sk" x="' + a.toFixed(1) + '" y="' + HEAD + '" width="' + Math.max(1.5, b - a).toFixed(1) + '" height="' + (B - HEAD) + '"/>'; }
    const cum = new Float64Array(P.length);
    o.s.forEach((q, k) => {
      if (o.only && o.only !== q.l) return;
      let up = '', dn = '';
      P.forEach((p, j) => { const lo = cum[j], hi = lo + val[k][p[2]], a = xb(p[0]).toFixed(1), b = xb(p[1]).toFixed(1); up += (j ? 'L' : 'M') + a + ' ' + y(hi).toFixed(1) + 'H' + b; dn = 'L' + b + ' ' + y(lo).toFixed(1) + 'H' + a + dn; cum[j] = hi; });
      s += '<path d="' + up + dn + 'Z" style="fill:' + q.c + '"/>';
    });
    s += time_axis(o, x_of, w, B, H) + flags(o.marks.filter((m) => m.t >= o.t0 + o.a * o.cell && m.t <= o.t0 + o.b * o.cell), x_of, HEAD - 4, B, w);
    el.innerHTML = '<svg width="' + w + '" height="' + H + '" font-size="13">' + s + '<path class="hair l" stroke-dasharray="2 3" d=""/><rect class="pick" y="' + HEAD + '" height="' + (B - HEAD) + '" width="0" x="0"/></svg>';
    return { el, o, w, H, B, val, tot, nb, kb, first, pw, cells,
      at(px) { const i = Math.floor(((px - LEFT) / pw * cells + o.a - first) / kb); return px >= LEFT && i >= 0 && i < nb ? i : -1; },
      cell_at: (px) => Math.max(o.a, Math.min(o.b, o.a + (px - LEFT) / pw * cells)),
      time: (i) => o.t0 + (first + i * kb) * o.cell, x: (i) => (xb(i) + xb(i + 1)) / 2 };
  }
  /* under the chart: every compared window when there is room for its date, else plain dates or times */
  function time_axis(o, X, w, B, H) {
    const t0 = o.t0 + o.a * o.cell, t1 = o.t0 + o.b * o.cell, W = o.W.filter((q) => q.t1 > t0 && q.t0 < t1), now = o.W[o.W.length - 1], tiled = o.W.length > 1 && o.W[1].t0 <= o.W[0].t1, few = !o.zoomed && W.length <= 14 && !tiled;
    let s = '', last = -99;
    for (const q of W) { const a = Math.max(LEFT, X(q.t0)), b = Math.min(w, X(q.t1)), c = q === now; if (!tiled || c) s += '<rect class="' + (c ? 'wn' : 'wp') + '" x="' + (b - a < 2 ? a - (c ? 2 : 0) : a).toFixed(1) + '" y="' + (B + 3) + '" width="' + Math.max(c ? 4 : 2, b - a).toFixed(1) + '" height="5"/>'; }
    if (few) {
      for (const q of W.slice().reverse()) {
        const c = q === now, l = c && W.length < 9 ? ddm(q.t0) + (midnight(q.t0) ? '' : ' ' + hm(q.t0)) : dm(q.t0), x = c ? Math.min(w, Math.max(X(q.t0), X(q.t1))) : Math.max(LEFT, X(q.t0)), tw = l.length * 7;
        if (!c && x + tw > last - 12) continue;
        last = c ? x - tw : x;
        s += '<text' + (c ? ' class="k" font-weight="600"' : '') + ' x="' + x.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="' + (c ? 'end' : 'start') + '">' + l + '</text>';
      }
      return s;
    }
    const span = t1 - t0, step = [300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 1209600, 2419200].find((x) => span / x <= (w - LEFT) / 90) || 7257600, base = step >= 604800 ? 4 * 86400 : 0;
    for (let t = Math.ceil((t0 - base) / step) * step + base; t < t1; t += step) {
      const x = X(t), l = step >= 86400 || midnight(t) ? ddm(t) : hm(t);
      if (x < LEFT || x + l.length * 6.6 > w) continue;
      s += '<path class="g" d="M' + x.toFixed(1) + ' ' + B + 'v4"/><text x="' + (x + 4).toFixed(1) + '" y="' + (H - 4) + '">' + l + '</text>';
    }
    return s;
  }

  /* ---- plain charts for the diagnosis rows ---- */
  const chart = (el, w, h, o) => { el.innerHTML = '<svg width="' + w + '" height="' + h + '" font-size="13">' + o + '</svg>'; };
  const gridline = (l, w, y, t) => '<path class="g" d="M' + l + ' ' + y.toFixed(1) + 'H' + w + '"/><text x="' + (l - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end">' + t + '</text>';

  return { esc, num, tick, sig, chg, plus, lim, range: range_, mean, known, hm, dm, ddm, when, words, color, by_class, event_colors, swatch, fit, grid, axis, dist, line, area, nice, flags, chart, gridline, svg, tone, TIMES, MINUS, get CW() { return CW; }, LEFT };
})();

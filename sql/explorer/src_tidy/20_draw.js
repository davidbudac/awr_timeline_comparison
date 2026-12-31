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
  const chg = (c, m) => { if (c == null) return ''; if (!m) return c > 0 ? 'new' : ''; const r = c / m; return r >= 9999.5 ? TIMES + Math.round(r / 1e3).toLocaleString('en-US') + ' k' : r >= 2 ? TIMES + (r >= 9.95 ? Math.round(r).toLocaleString('en-US') : r.toFixed(1)) : (Math.abs(r - 1) < 0.005 ? '' : r > 1 ? '+' : MINUS) + Math.abs((r - 1) * 100).toFixed(0) + '%'; };
  /* active sessions added */
  const plus = (v) => '+' + v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);
  const lim = (r) => { const s = 2 * Math.max(r.sd || 0, 0.02 * Math.abs(r.mu)); return [Math.max(0, r.mu - s), r.mu + s]; };
  const range_ = (r) => { if (!r.n || r.mu == null) return 'none before'; if (r.n < 2) return num(r.mu); const [a, b] = lim(r); return !b ? '0' : b < 0.0001 ? 'under 0.0001' : (a < b / 50 ? '0' : num(a)) + ' to ' + num(b); };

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
  /* wait classes and events in the colours of the classic charts */
  const ORDER = ['CPU', 'Scheduler', 'User I/O', 'System I/O', 'Concurrency', 'Application', 'Commit', 'Configuration', 'Administrative', 'Network', 'Queueing', 'Cluster', 'Other'];
  const color = (c) => window.AWR_WAIT_COLORS[c] || '#9AA3AD', by_class = (a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99;
  const swatch = (c, l) => '<span><i class="sw" style="--c:' + c + '"></i>' + esc(l) + '</span>';

  /* ---- the change chart: one shared scale for every row, a doubling is the
     same distance everywhere; block = normal range, line = the normal mean,
     dot = now, with its change written on it ---- */
  let CW = 480, TOP = 100, LOW = 0.75, FR = null;
  const PL = 40, PR = 54;
  const dx = (q) => { const a = ln(LOW), b = ln(TOP); return PL + (CW - PL - PR) * (Math.min(b, Math.max(a, q > 0 ? ln(q) : a)) - a) / (b - a); };
  const svg = (w, h, o, c) => '<svg class="gl ' + (c || '') + '" width="' + w + '" height="' + h + '" font-size="13" aria-hidden="true">' + o + '</svg>';
  /* the width and the shared scale for a page this wide; ms = the release markers */
  function fit(w, mw, rows, ms) {
    /* a third of the row, less when the names would get under 300 px */
    CW = Math.round(Math.max(236, Math.min(mw * 0.335, mw - 606)));
    const F = TIDY_TRACE.frame(w);
    FR = { F, w, ms: ms.filter((m) => m.t > F.t0 && m.t < F.t1).map((m) => ({ l: m.l, x: (m.t - F.t0) / (F.t1 - F.t0) })), now: Math.max(0, F.n - Math.max(1, Math.round((F.t1 - w.windows[0].win_start_ts) / F.cell))) };
    TOP = Math.min(1000, Math.max(8, ...rows.filter((r) => r.f && r.mu > 0).map((r) => r.c / r.mu)));
    LOW = rows.some((r) => (r.f || r.good) && r.mu > 0 && r.c / r.mu < 0.6) ? 0.4 : 0.75;
  }
  const axis = (t) => svg(CW, 18, '<text x="' + dx(1).toFixed(1) + '" y="13" text-anchor="middle">' + (t || 'usual') + '</text>');
  const zero = () => '--x0:' + dx(1).toFixed(1) + 'px';
  const tone = (r) => r.f ? 'f' : r.good ? 'good' : '';
  function dist(r, h, m0) {
    const mu = m0 === undefined ? r.mu : m0;
    if (r.c == null) return '<span class="gd"></span>';
    const m = h / 2, z = dx(1), some = mu > 0, x = some ? dx(r.c / mu) : z, left = some && r.c < mu, t = chg(r.c, mu), li = r.mu > 0 ? lim(r) : [mu, mu];
    let o = '';
    if (some) { const [a, b] = li.map((v) => dx(v / mu)); o = '<rect class="bn" x="' + (a - 1).toFixed(1) + '" y="' + (m - 7) + '" width="' + (b - a + 2).toFixed(1) + '" height="14" rx="3"/>' + (Math.abs(x - z) > 4 ? '<path class="st" d="M' + z.toFixed(1) + ' ' + m + 'H' + x.toFixed(1) + '"/>' : '') + '<circle class="now" cx="' + x.toFixed(1) + '" cy="' + m + '" r="' + (r.f ? 6 : 4) + '"/>'; }
    if (t) o += '<text class="cg halo" x="' + (left ? Math.min(x, dx(li[0] / mu)) - 11 : (some ? Math.max(x, r.f ? x : dx(li[1] / mu)) : z) + 11).toFixed(1) + '" y="' + (m + 5) + '" text-anchor="' + (left ? 'end' : 'start') + '">' + t + '</text>';
    return '<span class="gd">' + svg(CW, h, o, tone(r)) + '</span>';
  }

  /* ---- the trace: what the row did up to the end of this window, from zero,
     this window in the colour of its change; a line = a release ---- */
  function spark(v, now, W, H, c, ms) {
    const n = v.length, k = Math.max(1, Math.ceil(n / W)), s = known(v).sort((a, b) => a - b), last = Math.max(0, ...known(v.slice(now))), top = Math.max(s[Math.floor(0.985 * (s.length - 1))] || 0, last, 1e-12), B = H - 3;
    const y = (u) => (B - (B - 5) * Math.min(1, u / top)).toFixed(1), x = (i) => (W * i / n).toFixed(1), x1 = Math.min(W * now / n, W - 3).toFixed(1);
    let d = '', on = false;
    for (let i = 0; i < now; i += k) {
      const u = known(v.slice(i, Math.min(now, i + k)));
      if (u.length) d += (on ? 'V' : 'M' + x(i) + ' ' + B + 'V') + y(Math.max(...u)) + 'H' + x(Math.min(now, i + k)); else if (on) d += 'V' + B + 'Z';
      on = u.length > 0;
    }
    return svg(W, H, (d ? '<path class="pr" d="' + d + (on ? 'V' + B + 'Z' : '') + '"/>' : '') + (last > 0 ? '<path class="now" d="M' + x1 + ' ' + B + 'V' + y(last) + 'H' + W + 'V' + B + 'Z"/>' : '') + (ms || []).map((m) => '<path class="ml" d="M' + (W * m.x).toFixed(1) + ' 0V' + H + '"/>').join(''), c);
  }
  /* a row without a trace shows its windows instead */
  function bars(r, W, H) {
    const n = r.v.length, top = Math.max(...known(r.v), 1e-12), b = W / n, B = H - 3;
    return svg(W, H, r.v.map((u, i) => u > 0 ? '<rect class="' + (i === n - 1 ? 'now' : 'pr') + '" x="' + (i * b).toFixed(1) + '" y="' + (B - (B - 5) * u / top).toFixed(1) + '" width="' + Math.max(0.8, b - (b > 4 ? 1.5 : 0)).toFixed(1) + '" height="' + ((B - 5) * u / top).toFixed(1) + '"/>' : '').join(''), tone(r));
  }
  function trace(r, H, W) { const v = TIDY_TRACE.of(FR.w, r); return v ? spark(v, FR.now, W, H, tone(r), FR.ms) : bars(r, W, H); }
  const has_trace = (r) => !!TIDY_TRACE.of(FR.w, r);
  const trace_name = () => FR.F.label;
  /* over the column: what it covers, and the release its line stands for */
  function trace_head(W) {
    const t = FR.F.label, m = FR.ms[FR.ms.length - 1], x = m ? m.x * W : 0, l = m ? m.l.length * 6.8 : 0, left = m && x - l - 5 > t.length * 6.6 + 8, right = m && !left && x + l + 5 < W;
    return svg(W, 18, '<text x="0" y="13">' + t + '</text>' + (left || right ? '<text class="k" x="' + (left ? x - 5 : x + 5).toFixed(1) + '" y="13" text-anchor="' + (left ? 'end' : 'start') + '">' + esc(m.l) + '</text><path class="ml" d="M' + x.toFixed(1) + ' 2V25"/>' : ''));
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
  /* o: s [{l, c, n: samples per cell}], t0, cell (seconds), b (cells), h,
     W (windows), marks.  Samples stand for 10 seconds.  Drawn as the classic
     chart draws its bands: a point in the middle of every bucket, straight
     lines, a darker top edge.  Returns what the hover needs. */
  function area(el, o) {
    const w = el.clientWidth, H = o.h, B = H - BOT, pw = w - LEFT, x_of = (t) => LEFT + pw * (t - o.t0) / o.cell / o.b;
    if (w < 80) return null;
    const max_cells = Math.max(1, Math.round(3600 / o.cell)), kb = [1, 2, 5, 10, 15, 30, 60].map((m) => Math.max(1, Math.round(m * 60 / o.cell))).find((c) => c <= max_cells && o.b / c <= pw / 1.2) || max_cells, nb = Math.ceil(o.b / kb);
    const val = o.s.map((q) => { const v = new Float64Array(nb); for (let i = 0; i < nb; i++) { const lo = i * kb, hi = Math.min(q.n.length, lo + kb); let t = 0; for (let j = lo; j < hi; j++) t += q.n[j]; v[i] = hi > lo ? t * 10 / ((hi - lo) * o.cell) : 0; } return v; });
    const tot = new Float64Array(nb); for (const v of val) for (let i = 0; i < nb; i++) tot[i] += v[i];
    /* several buckets on one pixel: its busiest one */
    const g = Math.max(1, Math.ceil(nb / pw)), P = [], xb = (i) => Math.min(w, LEFT + pw * i * kb / o.b);
    for (let i = 0; i < nb; i += g) { let b = i; for (let j = i; j < Math.min(i + g, nb); j++) if (tot[j] > tot[b]) b = j; P.push([(xb(i) + xb(Math.min(i + g, nb))) / 2, b]); }
    P.unshift([LEFT, P[0][1]]); P.push([w, P[P.length - 1][1]]);
    const mx = Math.max(...P.map((p) => tot[p[1]]), 0.01), st = nice(mx / 3), y = (v) => B - (B - HEAD) * v / (mx * 1.02);
    let s = '';
    for (let v = 0; v < mx; v += st) s += '<path class="g" d="M' + LEFT + ' ' + y(v).toFixed(1) + 'H' + w + '"/><text x="' + (LEFT - 8) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end">' + +v.toPrecision(3) + '</text>';
    const cum = new Float64Array(P.length), fill = [], edge = [];
    o.s.forEach((q, k) => {
      const d = P.map((p, j) => p[0].toFixed(1) + ' ' + y(cum[j] += val[k][p[1]]).toFixed(1)).join('L');
      fill.unshift('<path d="M' + LEFT + ' ' + B + 'L' + d + 'V' + B + 'Z" style="fill:' + q.c + '"/>');
      edge.unshift('<path fill="none" stroke-width=".8" d="M' + d + '" style="stroke:color-mix(in srgb,' + q.c + ' 80%,#000)"/>');
    });
    s += fill.join('') + edge.join('');
    o.W.forEach((q, i) => { const c = i === o.W.length - 1, a = x_of(q.t0), b = Math.max(a + (c ? 4 : 3), x_of(q.t1)); s += '<rect class="xw' + (c ? ' cur' : '') + (q.ok ? '' : ' sk') + '" x="' + Math.min(a, w - 4).toFixed(1) + '" y="' + HEAD + '" width="' + (b - a).toFixed(1) + '" height="' + (B - HEAD) + '"/>'; });
    s += time_axis(o, x_of, w, B, H) + flags(o.marks.filter((m) => m.t >= o.t0 && m.t <= o.t0 + o.b * o.cell), x_of, HEAD - 4, B, w);
    el.innerHTML = '<svg width="' + w + '" height="' + H + '" font-size="13">' + s + '<path class="hair l" stroke-dasharray="2 3" d=""/></svg>';
    return { el, o, B, val, tot, at(px) { const i = Math.floor((px - LEFT) / pw * o.b / kb); return px >= LEFT && i >= 0 && i < nb ? i : -1; }, time: (i) => o.t0 + i * kb * o.cell, x: (i) => (xb(i) + xb(i + 1)) / 2 };
  }
  /* under the chart: every compared window when there is room for its date, else plain dates */
  function time_axis(o, X, w, B, H) {
    const t0 = o.t0, t1 = o.t0 + o.b * o.cell, W = o.W.filter((q) => q.t1 > t0 && q.t0 < t1), now = o.W[o.W.length - 1], tiled = o.W.length > 1 && o.W[1].t0 <= o.W[0].t1, few = W.length <= 14 && !tiled;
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

  return { esc, num, tick, chg, plus, range: range_, mean, known, hm, dm, ddm, when, words, color, by_class, swatch, fit, zero, axis, dist, trace, has_trace, trace_name, trace_head, line, area, nice, chart, gridline, svg, get CW() { return CW; } };
})();

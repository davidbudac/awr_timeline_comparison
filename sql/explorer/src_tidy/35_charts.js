/* Tidy, the charts inside opened rows.  Each one: fn(element, world, state,
   row registry), draws into the element at its present width; from data the
   classic sections print, so both looks plot the same numbers. */
const TIDY_CHARTS = (function () {
  const R = TIDY_ROWS, D = TIDY_DRAW, P = TIDY_PARTS, { esc, num, tick, dm, hm, ddm, nice, chart, gridline, color } = D;
  const f1 = (x) => x.toFixed(1), tip_ = (t) => '<title>' + esc(t) + '</title>';
  const quant = (a, q) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
  /* ticks from lo to hi, about n of them */
  function ticks(lo, hi, n) { const st = nice((hi - lo) / n), out = []; for (let v = Math.ceil(lo / st - 1e-9) * st; v <= hi * (1 + 1e-9); v += st) out.push(+v.toPrecision(10)); return out; }
  /* labels of days along the bottom, at most one every 90 px */
  function days(t0, t1, X, w, H, L) {
    const span = t1 - t0, st = [6 * 3600, 43200, 86400, 172800, 604800, 1209600, 2419200, 4838400].find((x) => span / x <= (w - L) / 90) || 9676800, base = st >= 604800 ? 4 * 86400 : 0;
    let s = '';
    for (let t = Math.ceil((t0 - base) / st) * st + base; t < t1; t += st) { const x = X(t), l = t % 86400 ? hm(t) : dm(t); if (x + l.length * 7 <= w) s += '<path class="g" d="M' + f1(x) + ' ' + (H - 20) + 'v4"/><text x="' + f1(x + 4) + '" y="' + (H - 4) + '">' + l + '</text>'; }
    return s;
  }
  const mark_lines = (w, X, a, b, y0, y1) => P.marks(w).filter((m) => m.t >= a && m.t <= b).map((m) => '<path class="l" stroke-dasharray="3 3" d="M' + f1(X(m.t)) + ' ' + y0 + 'V' + y1 + '">' + tip_(m.l + ', ' + ddm(m.t) + ' ' + hm(m.t)) + '</path>').join('');

  /* a plain row's windows as a line over its normal range */
  function line(el, w, S, reg) {
    const r = reg.get(el.dataset.r), W = el.clientWidth;
    if (r) el.innerHTML = D.line(r, W, 64, (i) => 6 + (W - 14) * i / Math.max(1, r.v.length - 1));
  }

  /* load against response time */
  function scatter(el, w, S) {
    const d = P.payload(w, 's20_load_response', 'loadresp'), p = S.lr == null ? d.def : S.lr, q = d.p[p], mini = el.dataset.mini, W = el.clientWidth, H = mini ? 170 : 300, L = mini ? 38 : 48, B = 40, T = mini ? 6 : 14;
    const xy = (m) => { const x = m[p % 3], y = p < 3 ? m[3] : m[4] == null || !(x > 0) ? null : m[4] * 10 / x * (p % 3 === 2 ? 1000 : 1); return x > 0 && y != null ? [x, y] : null; };
    const pts = d.bt.map((t, i) => { const m = xy([d.b0[i], d.b1[i], d.b2[i], d.b3[i], d.b4[i]]); return m && { x: m[0], y: m[1], t: R.t_of(d.t0) + t * 60, c: d.bc[i] }; }).filter(Boolean), win = d.w.map((x) => ({ o: x.o, p: xy(x.m) })).filter((x) => x.p);
    if (!pts.length) { el.innerHTML = ''; return; }
    const xs = pts.map((a) => a.x), ys = pts.map((a) => a.y), hi = Math.max(quant(ys, 0.99), ...win.map((x) => x.p[1])) * 1.06, lo = quant(ys, 0.005) * 0.9, mx = Math.max(quant(xs, 0.995), ...win.map((x) => x.p[0])) * 1.03;
    const x = (v) => L + (W - L) * v / mx, y = (v) => H - B - (H - B - T) * (Math.min(v, hi) - lo) / (hi - lo);
    let o = '', cut = 0;
    for (const v of ticks(lo, hi, mini ? 3 : 5)) o += gridline(L, W, y(v), tick(v));
    for (const v of ticks(0, mx, mini ? 4 : 7)) if (v > 0 && x(v) < W - 16) o += '<text x="' + f1(x(v)) + '" y="' + (H - 22) + '" text-anchor="middle">' + tick(v) + '</text>';
    o += '<text x="' + W + '" y="' + (H - 4) + '" text-anchor="end">' + esc(mini ? q.yl + ' by ' + q.xl[0].toLowerCase() + q.xl.slice(1) : q.xl) + '</text><g fill="var(--bar)" opacity=".8">';
    const every = mini ? Math.ceil(pts.length / 900) : 1;
    for (const a of pts.filter((a, i) => i % every === 0)) { if (a.x > mx || a.y > hi) { cut++; if (a.x > mx) continue; } o += '<circle cx="' + f1(x(a.x)) + '" cy="' + f1(y(a.y)) + '" r="' + (mini ? 1.6 : 2.2) + '">' + (mini ? '' : tip_(ddm(a.t) + ' ' + hm(a.t) + ': ' + num(a.x) + ' ' + q.xu + ', ' + num(a.y) + ' ' + q.yu)) + '</circle>'; }
    o += '</g>' + (q.c.length > 1 ? '<path class="bn" opacity=".7" d="M' + q.c.map((c) => f1(x(c[0])) + ' ' + f1(y(c[3]))).concat(q.c.slice().reverse().map((c) => f1(x(c[0])) + ' ' + f1(y(c[2])))).join('L') + 'Z"/><path class="st" stroke-dasharray="5 4" d="M' + q.c.map((c) => f1(x(c[0])) + ' ' + f1(y(c[1]))).join('L') + '"/>' : '');
    const dots = win.map((v) => ({ v, x: x(v.p[0]), y: y(v.p[1]) }));
    for (const { v, x: a, y: b } of dots.sort((m, n) => n.v.o - m.v.o)) {
      const c = v.o === 0, l = c ? 'Now' : P.lab(w, v.o);
      o += '<circle class="' + (c ? 'dn' : 'dp') + '" cx="' + f1(a) + '" cy="' + f1(b) + '" r="' + (c ? 6 : 5) + '">' + tip_(P.lab(w, v.o) + ': ' + num(v.p[0]) + ' ' + q.xu + ', ' + num(v.p[1]) + ' ' + q.yu) + '</circle>';
      /* its name beside it, on a side without another window's dot */
      const clear = (s) => !dots.some((u) => u.v !== v && Math.abs(u.y - b) < 14 && s * (u.x - a) > -6 && s * (u.x - a) < 16 + l.length * 7) && (s < 0 || a + 14 + l.length * 7 < W), side = (win.length <= 6 && !mini) || c ? [-1, 1].find(clear) || (c ? -1 : 0) : 0;
      if (side) o += '<text class="halo' + (c ? ' k' : '') + '"' + (c ? ' font-weight="600"' : '') + ' x="' + f1(a + 11 * side) + '" y="' + f1(b + 4) + '" text-anchor="' + (side < 0 ? 'end' : 'start') + '">' + l + '</text>';
    }
    chart(el, W, H, o);
    if (cut && !mini) el.insertAdjacentHTML('beforeend', '<p class="axt">' + cut + (cut === 1 ? ' interval lies' : ' intervals lie') + ' outside the chart.</p>');
  }

  /* a metric of the trend breaks: the series over its normal, the breaks */
  function trend(el, w) {
    const d = P.payload(w, 's25_onset', 'onset'), m = d.m[+el.dataset.i], W = el.clientWidth, mini = el.dataset.mini, H = mini ? 150 : 120, L = mini ? 38 : 48, B = 20, n = d.nb, t1 = R.t_of(d.t1), t0 = t1 - n * d.bm * 60, g = (a, i) => a[i] == null ? null : a[i];
    const v = range(n).map((i) => g(m.x, i)), up = range(n).map((i) => g(m.md, i) == null ? 0 : m.md[i] + 2 * (m.s[i] || 0)), mx = Math.max(...v.map((x) => x || 0), ...up, 1e-9) * 1.03, x = (i) => L + (W - L) * i / n, y = (q) => H - B - (H - B - 6) * Math.max(0, q) / mx;
    const k = Math.max(1, Math.floor(n / (W - L)));
    let o = '', run = [], s = '', a = '';
    for (const q of ticks(0, mx, 2)) o += gridline(L, W, y(q), tick(q));
    const band = range(0, n, k).filter((i) => g(m.md, i) != null);
    if (band.length) a = '<path class="bn" d="M' + band.map((i) => f1(x(i + 0.5)) + ' ' + f1(y(up[i]))).join('L') + 'L' + band.reverse().map((i) => f1(x(i + 0.5)) + ' ' + f1(y(m.md[i] - 2 * (m.s[i] || 0)))).join('L') + 'Z"/>';
    const flush = () => { if (run.length) s += 'M' + run.join('L') + (run.length === 1 ? 'h.5' : ''); run = []; };
    for (let i = 0; i < n; i += k) { const q = known(v.slice(i, i + k)); if (q.length) run.push(f1(x(i + k / 2)) + ' ' + f1(y(Math.max(...q)))); else flush(); }
    flush();
    o += a + '<path class="ser" d="' + s + '"/>' + (m.on ? '<path class="brk" d="M' + f1(x(m.on[0])) + ' 0V' + (H - B) + '"/>' : '') + (m.cl && m.cl[0] != null ? '<rect class="cls" x="' + f1(x(m.cl[0])) + '" y="' + (H - B) + '" width="' + f1(Math.max(2, x(m.cl[1]) - x(m.cl[0]))) + '" height="3">' + tip_('The last break that ended: ' + ddm(t0 + m.cl[0] * d.bm * 60) + ' ' + hm(t0 + m.cl[0] * d.bm * 60)) + '</rect>' : '');
    chart(el, W, H, o + mark_lines(w, (t) => L + (W - L) * (t - t0) / (t1 - t0), t0, t1, 0, H - B) + days(t0, t1, (t) => L + (W - L) * (t - t0) / (t1 - t0), W, H, L));
  }
  const known = D.known;

  /* waits by duration, before and now */
  function hist(el, w, S) {
    const e = P.payload(w, 's22_wait_histogram', 'waithist').ev[+el.dataset.i], time = S.wh === 't', cur = time ? e.ct : e.cc, nor = time ? e.mt : e.mc, s = sum(cur) || 1, c = cur.map((v) => v / s), W = el.clientWidth, H = el.dataset.mini ? 150 : 130, B = 20, n = e.lab.length, mx = Math.max(...c, ...nor, 0.01), b = W / n, y = (v) => (H - B) * (1 - 0.92 * v / mx), q = Math.ceil(56 / b);
    const pc = (v) => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%';
    let o = '<path class="g" d="M0 ' + (H - B) + 'H' + W + '"/>';
    for (let i = 0; i < n; i++) {
      o += '<g>' + tip_(e.rg[i] + ': now ' + pc(c[i]) + ', before ' + pc(nor[i])) + '<rect x="' + f1(i * b) + '" y="0" width="' + f1(b) + '" height="' + (H - B) + '" fill="transparent"/><rect class="pb" x="' + f1(i * b + 2) + '" y="' + f1(y(nor[i])) + '" width="' + f1(b / 2 - 3) + '" height="' + f1(H - B - y(nor[i])) + '"/><rect class="nb" x="' + f1(i * b + b / 2) + '" y="' + f1(y(c[i])) + '" width="' + f1(b / 2 - 3) + '" height="' + f1(H - B - y(c[i])) + '"/></g>'
        + (i % q ? '' : '<text x="' + f1(i * b + 2) + '" y="' + (H - 3) + '">' + esc(e.lab[i]) + '</text>');
    }
    chart(el, W, H, o);
  }

  /* the last 24 hours against the same hours before */
  function day(el, w) {
    const d = P.payload(w, 's16_day_profile', 'dayProfile'), tone = (z, b) => { const a = Math.min(1, Math.abs(z) / 6); return 'background:color-mix(in oklab,var(--' + (z > 0 ? 'alarm' : 'cool') + ') ' + (b ? 22 + a * 46 : a * 22).toFixed(0) + '%,var(--page))'; };
    const nm = (s) => { const x = s.replace(/ \(.*/, '').replace(/\/s$/, ''); return x[0].toUpperCase() + x.slice(1); }, hit = (s, i) => ['large', 'moderate', 'improved'].includes(s.sev[i]);
    const mini = el.dataset.mini;
    el.innerHTML = '<div class="heat' + (mini ? ' mini' : '') + '" style="--n:' + d.hours.length + '"><span></span>' + d.hours.map((h, i) => '<span class="hh">' + (i % (mini ? 6 : 3) ? '' : h) + '</span>').join('') + d.stats.map((s) => '<span class="hn" title="' + esc(s.name) + '">' + esc(nm(s.name)) + '</span>' + d.hours.map((h, i) => {
      const p = s.pct[i], z = s.z[i], b = hit(s, i);
      if (s.cur[i] == null) return '<span title="' + esc(nm(s.name)) + ', ' + h + ': no value"></span>';
      return '<span' + (z == null ? '' : ' style="' + tone(z, b) + '"') + ' title="' + esc(nm(s.name) + ', ' + h + ': ' + num(s.cur[i]) + ', mean before ' + num(s.mu[i]) + (z == null ? '' : ', ' + z.toFixed(1) + ' standard deviations')) + '">' + (b && p != null && !mini ? D.chg(s.cur[i], s.mu[i]).replace('%', '') : '') + '</span>';
    }).join('')).join('') + '</div><div class="hk"><i style="' + tone(-5, 1) + '"></i>below<i style="background:var(--band)"></i>as usual<i style="' + tone(5, 1) + '"></i>above</div>';
  }

  /* distance between every two windows */
  function matrix(el, w) {
    const d = P.payload(w, 's26_window_similarity', 'winsim'), n = d.w.length, mini = el.dataset.mini, W = Math.min(el.clientWidth, 760), many = n > 14, L = many ? 0 : mini ? 62 : 118, c = Math.min(many ? 30 : 74, mini && many ? 190 / n : 99, (W - L) / n), h = many ? c : mini ? Math.min(24, 190 / n) : 30, mx = Math.max(...d.dm.flat().filter((x) => x != null), 0.01), txt = c >= 38;
    let o = '';
    d.w.forEach((a, i) => {
      if (!many) o += '<text' + (a.o ? '' : ' class="k" font-weight="600"') + ' x="0" y="' + f1(i * h + h / 2 + 4) + '">' + (!mini ? P.lab(w, a.o) : a.o ? D.dm(w.start_of(a.o)) : 'Now') + '</text>';
      for (let j = 0; j < n; j++) {
        const v = i === j ? 0 : i > j ? d.dm[i][j] : d.dm[j][i], b = d.w[j];
        if (i === j) continue;
        o += '<g>' + tip_(P.lab(w, a.o) + ' and ' + P.lab(w, b.o) + (v == null ? ': unknown' : ': ' + v.toFixed(2))) + '<rect x="' + f1(L + j * c) + '" y="' + f1(i * h) + '" width="' + f1(Math.max(1, c - 2)) + '" height="' + f1(Math.max(1, h - 2)) + '" style="fill:color-mix(in oklab,var(--dim) ' + (v == null ? 0 : Math.round(6 + 50 * v / mx)) + '%,var(--page))"/>' + (txt && v != null ? '<text class="k" x="' + f1(L + j * c + c / 2 - 1) + '" y="' + f1(i * h + h / 2 + 3.5) + '" text-anchor="middle">' + v.toFixed(1) + '</text>' : '') + '</g>';
      }
      if (!many) o += '<text' + (a.o ? '' : ' class="k" font-weight="600"') + ' x="' + f1(L + i * c + c / 2 - 1) + '" y="' + f1(n * h + 14) + '" text-anchor="middle">' + (a.o ? D.dm(w.start_of(a.o)) : 'Now') + '</text>';
    });
    chart(el, L + n * c, n * h + 20, o);
    if (!mini) el.insertAdjacentHTML('beforeend', '<p class="axt">The stronger the grey, the less alike. ' + (many ? 'Oldest window top left, now bottom right. ' : '') + 'Hover a cell for the two windows.</p>');
  }

  /* captured runs: elapsed seconds over the span */
  function mon(el, w) {
    const all = w.monexecs().filter((m) => m.elapsed_us > 0 && m.exec_start >= w.span_start && m.exec_start <= w.target_end), W = el.clientWidth, mini = el.dataset.mini, H = mini ? 170 : 260, L = 48, B = 20, T = 6, t0 = w.span_start, t1 = w.target_end;
    if (!all.length) { el.innerHTML = ''; return; }
    const lg = Math.log10, sec = all.map((m) => m.elapsed_us / 1e6), a = Math.floor(lg(Math.max(1e-3, Math.min(...sec)))), b = Math.max(a + 1, Math.ceil(lg(Math.max(...sec)))), X = (t) => L + (W - L - 6) * (t - t0) / (t1 - t0), Y = (s) => H - B - (H - B - T) * (lg(s) - a) / (b - a), now = w.windows[0], step = Math.ceil(all.length / (mini ? 900 : 6000));
    let o = '';
    for (let e = a; e <= b; e++) o += gridline(L, W, Y(Math.pow(10, e)), (e < 0 ? String(Math.pow(10, e)) : tick(Math.pow(10, e))) + ' s');
    for (const x of w.windows) { const p = X(x.win_start_ts), q = X(x.win_end_ts); o += '<rect class="' + (x.week_offset ? 'bn' : 'wt') + '" x="' + f1(p) + '" y="' + T + '" width="' + f1(Math.max(1.5, q - p)) + '" height="' + (H - B - T) + '"/>'; }
    const dot = (m, c) => '<circle class="' + c + '" cx="' + f1(X(m.exec_start)) + '" cy="' + f1(Y(m.elapsed_us / 1e6)) + '" r="' + (c === 'nb' ? 3 : 2) + '">' + tip_(m.sql_id + ', ' + ddm(m.exec_start) + ' ' + hm(m.exec_start) + ', ' + num(m.elapsed_us / 1e6) + ' s, ' + (m.status || '').toLowerCase()) + '</circle>';
    const cur = (m) => m.exec_start >= now.win_start_ts && m.exec_start < now.win_end_ts;
    o += all.filter((m, i) => !cur(m) && i % step === 0).map((m) => dot(m, 'pb')).join('') + all.filter(cur).map((m) => dot(m, 'nb')).join('');
    chart(el, W, H, o + mark_lines(w, X, t0, t1, T, H - B) + days(t0, t1, X, W, H, L));
    if (step > 1 && !mini) el.insertAdjacentHTML('beforeend', '<p class="axt">Outside this window every ' + step + 'th of ' + num(all.length) + ' runs is drawn.</p>');
  }

  /* time per run of a statement over the whole history, one ink per plan */
  function plans(el, w) {
    const pt = w.sql_points(el.dataset.id).filter((p) => p.execs > 0), W = el.clientWidth, H = 150, L = 48, B = 20, T = 6;
    if (!pt.length) { el.innerHTML = '<p class="axt">No finished run in the history.</p>'; return; }
    const t0 = pt[0].end, t1 = Math.max(w.target_end, pt[pt.length - 1].end, t0 + 3600), v = pt.map((p) => p.ela / p.execs / 1e3), mx = Math.max(quant(v, 0.995), v[v.length - 1]) * 1.06, X = (t) => L + (W - L - 6) * (t - t0) / (t1 - t0), Y = (q) => H - B - (H - B - T) * Math.min(1, q / mx), last = pt[pt.length - 1].phv, k = Math.ceil(pt.length / (W - L));
    let o = '';
    for (const q of ticks(0, mx, 3)) o += gridline(L, W, Y(q), tick(q));
    pt.forEach((p, i) => { if (i % k && p.phv !== last) return; o += '<circle class="' + (p.phv === last ? 'nb' : 'pb') + '" cx="' + f1(X(p.end)) + '" cy="' + f1(Y(v[i])) + '" r="1.8">' + tip_(ddm(p.end) + ' ' + hm(p.end) + ', plan ' + p.phv + ': ' + num(v[i]) + ' ms per run, ' + num(p.execs) + ' runs') + '</circle>'; });
    chart(el, W, H, o + mark_lines(w, X, t0, t1, T, H - B) + days(t0, t1, X, W, H, L));
    const n = new Set(pt.map((p) => p.phv)).size;
    el.insertAdjacentHTML('beforeend', '<div class="key">' + D.swatch('var(--ink)', 'Plan ' + last) + (n > 1 ? D.swatch('var(--bar)', n === 2 ? 'Plan ' + pt.find((p) => p.phv !== last).phv : 'Earlier plans') : '') + '</div>');
  }

  /* active sessions of one statement by wait event */
  const EV_MAX = 8, event_colors = CLASSIC_CHART({}).event_colors;
  /* an event keeps the colour it has in the page's first chart */
  const event_color = (w) => w.once('tidy evcol', () => {
    const x = P.payload(w, 's09_ash_timeline', 'ashe'), all = (x ? x.classes : []).filter((e) => e !== 'Other events'), c = event_colors(all), m = new Map(all.map((e, i) => [e, c[i]]));
    return (evs) => { const rest = evs.filter((e) => !m.has(e)), l = event_colors(all.concat(rest)); rest.forEach((e, i) => m.set(e, l[all.length + i])); return evs.map((e) => m.get(e)); };
  });
  function sql_series(w, id) {
    const a = w.ash_sql().get(id), top = sorted([...a.ev.keys()], (e) => [-a.ev.get(e).total, e]), few = top.slice(0, EV_MAX), c = event_color(w)(few);
    const s = few.map((e, i) => ({ l: e, c: c[i], n: a.ev.get(e).n }));
    if (top.length > EV_MAX) { const n = new Float64Array(s[0].n.length); for (const e of top.slice(EV_MAX)) a.ev.get(e).n.forEach((x, i) => { n[i] += x; }); s.push({ l: 'Other events', c: '#9AA3AD', n }); }
    return s;
  }
  function ash(el, w) {
    const s = sql_series(w, el.dataset.id), cell = w.bucket_hours * 3600, k = document.querySelector('[data-key-of="' + el.dataset.id + '"]');
    if (k) k.innerHTML = s.map((x) => D.swatch(x.c, x.l)).join('');
    return D.area(el, { s, t0: w.span_start, cell, b: Math.round((w.target_end - w.span_start) / cell), h: 170, W: R.windows(w), marks: P.marks(w) });
  }
  return { line, scatter, trend, hist, day, matrix, mon, plans, ash, event_color };
})();

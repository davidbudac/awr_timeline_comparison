/* Tidy, the scope: the whole history as active sessions by wait class (the
   colours of the classic charts), a mark under every hour that is not normal
   under the picked comparison, the compared windows pulled out of the curve,
   and the parts of before and now.  Drag along the curve to compare another
   window; the page follows.  Made once: a new comparison moves it.
   It scores nothing by itself: a window's DB time comes from the same
   snapshots as in WORLD.World (db_time) and goes through HL.policy_bucket;
   verify_tidy.js compares the two. */
const SCOPE = (function () {
  const D = TIDY_DRAW, esc = HL.esc, HR = 3600, DAY = 86400;
  /* from the top: flags, the curve, the marks, the beams, the windows, their dates */
  const CT = 27, CH = 92, VS = 8, BH = 30, SH = 134, SL = 36, cb = CT + CH, vb = cb + VS, st = vb + BH, sb = st + SH, TALL = sb + SL;
  /* the cadences of the switch: step in hours, windows at most, unit */
  const CAD = [[168, 4, 'week'], [24, 7, 'day'], [1, 8, 'hour']];
  let H = null, A = null, on = {}, root = null, svg = null, gs, gd, gh, W = 0, WS = 0, sel = null, end = 0, world = null, shown = null, raf = 0;
  let SEG = [], SUM = null, DBT = [], DBM = new Map(), DBL = 0, SET = {}, mode = 'cls', marks = [], cpus = null, K = 1, strip_key = '', JUMPS = [];
  let lit = null, stuck = null, over = null, vs = null, all = false, moved = new Map();
  const calm = () => MOTION.calm(), $ = (s) => root.querySelector(s), $$ = (s) => root.querySelectorAll(s);
  const lerp = (a, b, k) => a + (b - a) * k, ease = (k) => k < .5 ? 4 * k * k * k : 1 - Math.pow(2 - 2 * k, 3) / 2, out = (k) => 1 - Math.pow(1 - k, 3);
  const X = (t) => (t - A.t0) / (A.n * A.B) * W, share = (e) => (e - len() / 2 - A.t0) / (A.n * A.B), len = () => sel.win * HR, two = (v) => v > 0 && v < .005 ? '<0.01' : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);

  /* ---- the data ---- */
  /* the ASH samples as the report counts them: whole minutes, one sample = 10 s */
  function load(w) {
    A = H.ash;
    const t = PAGE.T.ashm, by = { cls: new Map(), ev: new Map() }, tot = new Map();
    SUM = new Float64Array(t.t.length + 1);
    for (let i = 0; i < t.t.length; i++) SUM[i + 1] = SUM[i] + (t.n[i] || 0);
    SEG = t.segs;
    for (const s of SEG) {
      const [c, e] = t.groups[s.g];
      setdefault(by.cls, c, []).push(s); setdefault(by.ev, e, []).push(s);
      tot.set(e, (tot.get(e) || 0) + SUM[s.hi] - SUM[s.lo]);
    }
    const set = (names, segs, cols) => ({ names, segs, cols, v: segs.map(columns) }), cls = [...by.cls.keys()].sort(D.by_class);
    SET.cls = set(cls, cls.map((c) => by.cls.get(c)), cls.map(D.color));
    /* CPU, the 12 biggest events, the rest as one */
    const cpu = [...by.ev.keys()].filter((e) => /^(ON )?CPU$/.test(e)), rest = sorted([...by.ev.keys()].filter((e) => !cpu.includes(e)), (e) => [-tot.get(e), e]), top = cpu.concat(rest.slice(0, 12)), few = rest.slice(12);
    SET.ev = set(top.concat(few.length ? ['Other events'] : []), top.map((e) => by.ev.get(e)).concat(few.length ? [[].concat(...few.map((e) => by.ev.get(e)))] : []), []);
    /* DB time per snapshot and instance, as a running sum */
    const tm = PAGE.T.tm;
    DBT = [];
    for (const o of w.sn.values()) {
      const v = new Map(), sm = new Float64Array(o.n + 1);
      for (const s of tm.segs) if (s.di === o.di && tm.groups[s.g][0] === 'DB time') for (let i = s.lo; i < s.hi; i++) v.set(tm.t[i], (v.get(tm.t[i]) || 0) + (tm.us[i] || 0));
      for (let i = 0; i < o.n; i++) sm[i + 1] = sm[i] + (v.get(o.id[i]) || 0);
      if (v.size) DBT.push({ o, sm });
    }
    K = HL.metric_scale('LOAD', 'DB time');
    marks = TIDY_ROWS.markers().filter((m) => m.t > H.T0 && m.t < H.T1);
  }
  /* sessions per column of the curve */
  function columns(segs) {
    const t = PAGE.T.ashm, v = new Float64Array(A.n), b0 = Math.round(A.t0 / A.B);
    for (const s of segs) for (let i = s.lo; i < s.hi; i++) { const b = Math.floor(t.t[i] * 60 / A.B) - b0; if (b >= 0 && b < A.n) v[b] += t.n[i] * 10 / A.B; }
    return v;
  }
  /* average active sessions of these rows from a to b */
  function rate(segs, a, b) {
    const t = PAGE.T.ashm.t, m0 = Math.round(a / 60) - 1, m1 = Math.round(b / 60) - 1;
    let n = 0;
    for (const s of segs) { const lo = WORLD.after(t, s.lo, s.hi, m0); if (lo < s.hi && t[lo] <= m1) n += SUM[WORLD.after(t, lo, s.hi, m1)] - SUM[lo]; }
    return n * 10 / (b - a);
  }
  /* the snapshots around a window, by the rules of WORLD.World: null = the window is not whole */
  function pair(o, a, b) {
    const i = WORLD.after(o.exact, 0, o.n, a + 300) - 1, j = WORLD.after(o.exact, 0, o.n, b - 300 - 1e-6);
    return i < 0 || j >= o.n || i >= j || o.start[i] !== o.start[j] || o.exact[i] < a - 900 || o.exact[j] > b + 900 ? null : [i, j];
  }
  const whole = (a, b) => [...world.sn.values()].some((o) => pair(o, a, b));
  /* DB time per second over a window, null when there is none */
  function db_time(a, b) {
    if (b - a !== DBL) { DBL = b - a; DBM = new Map(); }
    if (!DBM.has(b)) DBM.set(b, db_time_(a, b));
    return DBM.get(b);
  }
  function db_time_(a, b) {
    let us = 0, dur = 0;
    for (const { o, sm } of DBT) { const p = pair(o, a, b); if (p) { us += sm[p[1] + 1] - sm[p[0] + 1]; dur = Math.max(dur, o.end[p[1]] - o.end[p[0]]); } }
    return dur > 0 ? us / 1e6 / dur : null;
  }
  /* window k of a comparison that ends at e: left out by hand or as a day? */
  function is_out(e, k) {
    if (!sel.xw.length && !sel.xd.length && !sel.dow.length) return false;
    return !!COMPARE.left_out(Object.assign({}, sel, { end: e }, e === sel.end ? null : { xw: [] }), k);
  }
  /* DB time of the window that ends at e, against the windows of s before it */
  function score(e, s = sel) {
    const L = s.win * HR, c = db_time(e - L, e), [mu, sd, n] = HL.mean_sd(range(1, s.n + 1).map((k) => s === sel && is_out(e, k) ? null : db_time(e - k * s.step * HR - L, e - k * s.step * HR))), q = (x) => x == null ? null : x / K;
    return { c, mu, sd, n, g: c == null ? 'n/a' : HL.policy_bucket('LOAD', 'DB time', null, q(c), q(mu), q(sd), n) };
  }
  const bad = (g) => g === 'large' || g === 'moderate', mute = (g) => g === 'insufficient history' || g === 'n/a';
  /* windows follow each other from the picked one, inside the history */
  function clamp(e) {
    const L = len();
    if (e > H.T1 + 900) e -= Math.ceil((e - H.T1 - 900) / L) * L;
    if (e - L < H.T0 - 900) e += Math.ceil((H.T0 - 900 - e + L) / L) * L;
    return e;
  }
  const snap = (t) => clamp(end - Math.floor((end - t) / len()) * len());

  /* ---- the curve, drawn once per width ---- */
  function area(S) {
    const acc = new Float64Array(A.n), fill = [], edge = [], x = range(A.n).map((i) => X(A.t0 + (i + .5) * A.B).toFixed(1)), y = (i) => (cb - acc[i] / A.max * CH).toFixed(1);
    S.names.forEach((c, k) => {
      let lo = '', hi = '';
      for (let i = A.n - 1; i >= 0; i--) lo += 'L' + x[i] + ' ' + y(i);
      for (let i = 0; i < A.n; i++) { acc[i] += S.v[k][i]; hi += (i ? 'L' : 'M') + x[i] + ' ' + y(i); }
      fill.push('<path class="ar" data-k="' + k + '" d="' + hi + lo + 'Z" style="--c:' + S.cols[k] + '"/>');
      edge.push('<path class="ed" data-k="' + k + '" d="' + hi + '" style="--c:' + S.cols[k] + '"/>');
    });
    return fill.join('') + edge.join('');
  }
  function curve() {
    const o = [], step = D.nice(A.max / 2.6), Y = (v) => cb - v / A.max * CH, line = (c, v) => '<line class="' + c + '" x1="0" x2="' + W + '" y1="' + Y(v) + '" y2="' + Y(v) + '"/>';
    for (let v = step; v < A.max; v += step) o.push(line('gr', v));
    o.push('<g class="ars">' + area(SET[mode]) + '</g>');
    for (let v = step; v < A.max; v += step) o.push('<text class="gt" x="2" y="' + (Y(v) - 4) + '">' + D.tick(v) + '</text>');
    if (cpus && cpus < A.max) o.push(line('cp', cpus) + '<text class="gt" x="' + W * .3 + '" y="' + (Y(cpus) - 4) + '">' + cpus + ' CPUs</text>');
    /* a flag's name stands on the side that has room, or not at all */
    let last = -99;
    marks.forEach((m, i) => {
      const x = X(m.t), w = m.l.length * 6.6 + 10, right = x + w < Math.min(W, marks[i + 1] ? X(marks[i + 1].t) : 1e9), left = !right && x - w > last;
      last = right ? x + w : x;
      o.push('<line class="mk" x1="' + x + '" x2="' + x + '" y1="4" y2="' + cb + '"><title>' + esc(m.l + ', ' + D.ddm(m.t) + ' ' + D.hm(m.t)) + '</title></line>' + (right || left ? '<text class="mt" x="' + (right ? x + 5 : x - 5) + '" y="12"' + (right ? '' : ' text-anchor="end"') + '>' + esc(m.l) + '</text>' : ''));
    });
    /* dates: Mondays, or days when the history is short */
    const days = (H.T1 - H.T0) / DAY, every = days > 70 ? 7 * Math.ceil(days / 56) : days > 40 ? 14 : days > 14 ? 7 : Math.max(1, Math.ceil(days / 8)), d0 = Math.ceil(H.T0 / DAY);
    for (let d = every > 6 ? d0 + (11 - d0 % 7) % 7 : d0; d * DAY < H.T1; d += every) { const x = X(d * DAY); if (x > 8 && x < W - 50) o.push('<text class="dt" x="' + x + '" y="' + (vb + 13) + '">' + D.dm(d * DAY) + '</text>'); }
    gs.innerHTML = o.join('') + '<g class="vs"></g>';
    strip(true);
  }
  /* every end the picked window could have, hour by hour: normal or not */
  function strip(force) {
    const g = Math.min(HR, len()), key = [sel.win, sel.step, sel.n, sel.xd, sel.dow, end % g].join('|');
    if (!W || !force && key === strip_key) return;
    strip_key = key;
    const d = { large: '', moderate: '', few: '' };
    let n = 0, f = 0, run_ = null;
    const flush = () => { if (run_ && run_.c) { const x = X(run_.a), w = Math.max(run_.c === 'few' ? .7 : 1.3, X(run_.b) - x); d[run_.c] += 'M' + x.toFixed(1) + ' ' + (cb + 2) + 'h' + w.toFixed(1) + 'v' + (VS - 2) + 'h-' + w.toFixed(1) + 'z'; } };
    for (let e = end - Math.floor((end - H.T0) / g) * g + g; e <= H.T1 + 900; e += g) {
      const s = score(e).g, c = bad(s) ? s : mute(s) ? 'few' : '';
      if (c !== 'few') n++;
      if (bad(s)) f++;
      if (!run_ || run_.c !== c) { flush(); run_ = { c, a: e - g, b: e }; } else run_.b = e;
    }
    flush();
    const box = gs.querySelector('.vs');
    box.innerHTML = '<rect class="v0" x="0" width="' + W + '" y="' + (cb + 2) + '" height="' + (VS - 2) + '"/><path class="vf" d="' + d.few + '"/><path class="vm" d="' + d.moderate + '"/><path class="vx" d="' + d.large + '"/>';
    if (!calm()) { box.classList.remove('in'); box.getBoundingClientRect(); box.classList.add('in'); }
    const c = (x) => x.toLocaleString('en-US'), one = sel.win === 1 ? 'hour' : 'window';
    $('.sc-foot').textContent = (!n ? 'This history holds too few earlier windows to judge any ' + one + ' by this comparison.' : c(f) + ' of ' + c(n) + ' ' + one + 's ' + (f === 1 ? 'is' : 'are') + ' not normal by this comparison' + (f ? ': the marks under the curve.' : '.')) + ' Drag along the curve to check any ' + one + '. Click a window to compare against it.';
  }

  /* ---- a comparison as plain numbers, so that it can be moved ---- */
  function frame(e) {
    const S = SET[mode], L = len(), n = sel.n, hot = L <= HR ? 1 : Math.min(24, Math.round(L / HR)), u = L / hot, ctx = L <= 3 * HR && sel.step >= 24 && n <= 12 ? 6 : 0, f = { r: score(e), e, L, ctx, m: mode, pan: [], top: 0, lo: 0, hi: 0 };
    for (let k = n; k >= 0; k--) {
      const a = e - k * sel.step * HR - L, gone = !!k && is_out(e, k), miss = !gone && !whole(a, a + L);
      const bars = range(-ctx, hot + ctx).map((q) => { const x = a + q * u; if (q < 0 || q >= hot) return { t: rate(SEG, x, x + u) }; const v = S.segs.map((s) => rate(s, x, x + u)); return { v, t: sum(v), hot: 1 }; });
      f.pan.push({ k, a, s: a, bars, miss, out: gone, tot: miss ? null : sum(bars.filter((b) => b.hot).map((b) => b.t)) / hot });
      if (!miss) for (const y of bars) f.top = Math.max(f.top, y.t);
    }
    const [mu, sd, c] = HL.mean_sd(f.pan.filter((p) => p.k && !p.out).map((p) => p.tot));
    if (c > 1) { const s = 2 * Math.max(sd, .02 * mu); f.lo = Math.max(0, mu - s); f.hi = mu + s; f.top = Math.max(f.top, f.hi); }
    f.top = Math.max(f.top, .01) * 1.16;
    return f;
  }
  const alike = (a, b) => a && a.m === b.m && a.pan.length === b.pan.length && a.L === b.L && a.ctx === b.ctx;
  const mix = (a, b, k) => k >= 1 ? b : Object.assign({}, b, { top: lerp(a.top, b.top, k), lo: lerp(a.lo, b.lo, k), hi: lerp(a.hi, b.hi, k),
    pan: b.pan.map((p, x) => Object.assign({}, p, { s: lerp(a.pan[x].s, p.s, k), bars: p.bars.map((y, z) => { const q = a.pan[x].bars[z]; return { hot: y.hot, t: lerp(q.t, y.t, k), v: y.v && y.v.map((v, c) => lerp(q.v[c], v, k)) }; }) })) });
  /* fan 0..1: at 0 every window still stands on the present one */
  function paint(f, fan) {
    if (!W) return;
    const S = SET[mode], o = [], np = f.pan.length, gap = np > 60 ? 1 : np > 16 ? 2 : np > 8 ? 6 : 16, pw = (WS - gap * (np - 1)) / np, pc = (np - 1) * (pw + gap), cur = f.pan[np - 1], Y = (v) => sb - v / f.top * SH, every = Math.ceil(np * 58 / WS), hl = stuck != null ? stuck : lit;
    const r1 = (x) => x.toFixed(1), rect = (c, x, w, y, h, more) => '<rect class="' + c + '" x="' + r1(x) + '" width="' + r1(w) + '" y="' + r1(y) + '" height="' + r1(h) + '"' + (more || '') + '/>';
    shown = f;
    const nb = lerp(pc, 0, fan);
    if (f.hi) o.push(rect('nb', nb, WS - nb, Y(f.hi), Math.max(2, Y(f.lo) - Y(f.hi)), ' opacity="' + .13 * fan + '"'));
    f.pan.forEach((p, i) => {
      const now = i === np - 1, own = now ? 1 : Math.max(0, Math.min(1, fan * 1.6 - (np - 2 - i) / np * .6));
      if (!own) return;
      const e = now ? 1 : out(own), px = lerp(pc, i * (pw + gap), e), s = lerp(cur.s, p.s, e), mid = px + pw / 2, c = (now ? 'cur' : 'pri') + (p.out ? ' out' : '') + (vs === p.k ? ' pin' : '') + (over === p.k && !now ? ' hov' : ''), lab = now || (np - 1 - i) % every === 0, x0 = X(s), x1 = Math.max(x0 + 1.5, X(s + f.L));
      if (x1 > 0) {
        o.push('<path class="bm ' + c + '" d="M' + r1(x0) + ' ' + vb + 'L' + r1(x1) + ' ' + vb + 'L' + r1(px + pw) + ' ' + st + 'L' + r1(px) + ' ' + st + 'Z"/>');
        o.push(rect('sl ' + c + (x1 - x0 > 7 ? ' wide' : ''), x0, x1 - x0, CT - 2, CH + VS + 2));
      }
      o.push(rect('pb ' + c, px, pw, st, SH + SL, ' data-w="' + p.k + '"'));
      const date = (l) => '<text class="dl ' + c + '" x="' + r1(mid) + '" y="' + (sb + 15) + '">' + (pw < 76 ? D.dm(p.a) : D.ddm(p.a)) + '</text>' + l;
      if (p.miss) { o.push('<g opacity="' + e + '">' + rect('mis', px, pw, st, SH) + (lab ? date('<text class="dl" x="' + r1(mid) + '" y="' + (sb + 30) + '">' + (pw > 44 ? 'no data' : '') + '</text>') : '') + '</g>'); return; }
      /* the window itself is wider than the hours around it */
      const nh = p.bars.filter((b) => b.hot).length, nc = p.bars.length - nh, hw = nc ? Math.max(1, 5 / nh) : 1, u = pw / (nc + nh * hw), grow = now ? Math.min(1, fan * 3) : e, g = u > 4 ? 1 : 0;
      let x = px, hx = null, he = 0;
      for (const b of p.bars) {
        const w = u * (b.hot ? hw : 1);
        if (b.hot) {
          let y = sb;
          if (hx == null) hx = x;
          he = x + w;
          b.v.forEach((q, j) => { const h = q / f.top * SH * grow; if (h < .15) return; y -= h; o.push(rect('hb', x + g / 2, Math.max(.8, w - g), y, h + .3, ' fill="' + S.cols[j] + '" opacity="' + (hl != null && hl !== j ? .18 : 1) * (p.out ? .3 : 1) + '"')); });
        } else if (b.t) { const h = b.t / f.top * SH * grow; o.push(rect('cx', x + g / 2, Math.max(.8, w - g), sb - h, h)); }
        x += w;
      }
      if (e <= .6) return;
      const top = Math.max(...p.bars.filter((b) => b.hot).map((b) => b.t)), say = over === p.k && !now && pw > 58;
      o.push('<g opacity="' + (now ? 1 : (e - .6) / .4) + '">' + (now || lab && pw > 26 ? '<text class="vl ' + c + '" x="' + r1((hx + he) / 2) + '" y="' + r1(Y(top * grow) - 7) + '">' + (p.tot >= 1 && p.tot < 100 ? p.tot.toFixed(1) : two(p.tot)) + '</text>' : '')
        + (lab ? date(say ? '<text class="dx" data-x="' + p.k + '" x="' + r1(mid) + '" y="' + (sb + 30) + '">' + (p.out ? 'put back' : 'leave out') + '</text>' : '<text class="dl ' + c + '" x="' + r1(mid) + '" y="' + (sb + 30) + '">' + (p.out ? 'left out' : pw > 40 ? D.hm(p.a) : '') + '</text>') : '') + '</g>');
    });
    o.push('<line class="ax" x1="0" x2="' + WS + '" y1="' + sb + '" y2="' + sb + '"/><circle class="kn" cx="' + r1(X(cur.s + f.L / 2)) + '" cy="' + (CT - 2) + '" r="7"/>');
    gd.innerHTML = o.join('');
    on.pos(share(cur.s + f.L));
  }

  /* ---- the parts: before and now; at = the start of a window under the pointer.
     What moved in the report is darker; its change is red or green only when
     the samples agree on the direction ---- */
  function parts(f, at) {
    const S = SET[mode], hot = (p) => { const h = p.bars.filter((b) => b.hot); return S.names.map((n, c) => sum(h.map((b) => b.v[c])) / h.length); }, pin = vs == null ? null : f.pan.find((p) => p.k === vs);
    const now = at != null ? S.segs.map((s) => rate(s, at, at + f.L)) : hot(f.pan[f.pan.length - 1]), P = pin ? [hot(pin)] : f.pan.filter((p) => p.k && !p.miss && !p.out).map(hot), was = S.names.map((n, c) => P.length ? sum(P.map((p) => p[c])) / P.length : 0), any = P.length > 0;
    const T0 = sum(was), T1 = sum(now), big = Math.max(T0, T1), order = S.names.map((n, c) => c).reverse(), keep = order.filter((c) => all || Math.max(was[c], now[c]) >= .015 * big), few = order.length - keep.length, name = (t) => D.dm(t) + (f.L < DAY && sel.step < 24 ? ' ' + D.hm(t) : '');
    const html = '<div class="lgr h"><span class="nm"></span><span class="n was">' + (pin ? name(pin.a) : 'Before') + '</span><span class="n nw">' + (at != null ? D.dm(at) : 'Now') + '</span><span class="n cg"></span></div>'
      + '<div class="lgr tot"><span class="nm">All</span><span class="n was">' + (any ? two(T0) : '') + '</span><span class="n nw">' + two(T1) + '</span><span class="n cg">' + (any ? D.chg(T1, T0) : '') + '</span></div>'
      + keep.map((c) => { const j = at == null && moved.get(mode + S.names[c]); return '<button type="button" class="lgr' + (!j ? '' : (j === 'f') === (now[c] > was[c]) ? ' mv ' + j : ' mv') + '" data-c="' + c + '" aria-pressed="' + (stuck === c) + '" title="' + esc(S.names[c]) + '"><i class="sw" style="--c:' + S.cols[c] + '"></i><span class="nm">' + esc(S.names[c]) + '</span><span class="n was">' + (any ? two(was[c]) : '') + '</span><span class="n nw">' + two(now[c]) + '</span><span class="n cg">' + (any ? D.chg(now[c], was[c]) : '') + '</span></button>'; }).join('')
      + (few || all ? '<button type="button" class="lgm">' + (all ? 'Hide the small ones' : few + ' smaller one' + (few === 1 ? '' : 's')) + '</button>' : '');
    const box = $('.sc-lg');
    if (box.dataset.h !== html) { box.innerHTML = html; box.dataset.h = html; }
  }

  /* ---- moving ---- */
  function run(dur, step) {
    cancelAnimationFrame(raf);
    if (calm()) { step(1); return; }
    const t0 = performance.now();
    (function tick(t) { const k = Math.min(1, Math.max(0, (t - t0) / dur)); step(k); if (k < 1) raf = requestAnimationFrame(tick); })(t0);
  }
  function go(e, how) {
    if (!W) { on.pos(share(e)); return; }
    const from = shown, to = frame(e), l = to.pan.length - 1;
    parts(to);
    if (how === 'cut') { cancelAnimationFrame(raf); paint(to, 1); return; }
    if (!from || how === 'fan' || !alike(from, to)) {
      const s0 = from ? from.pan[from.pan.length - 1].s : to.pan[l].s;
      run(from ? 850 : 1300, (k) => paint(k < 1 && s0 !== to.pan[l].s ? Object.assign({}, to, { pan: to.pan.map((p, i) => i < l ? p : Object.assign({}, p, { s: lerp(s0, p.s, out(Math.min(1, k * 2.5))) })) }) : to, k));
      return;
    }
    const far = Math.abs(from.pan[l].s - to.pan[l].s) > 30 * HR;
    run(far ? 650 : 280, (k) => paint(mix(from, to, far ? ease(k) : out(k)), 1));
  }
  /* under the hand the scope and the headline follow at once, the rows when it rests */
  let hold = 0;
  function live(e) {
    if (e === end) return;
    end = e; moved = new Map();
    go(e, 'cut'); buttons();
    on.live(score(e));
    clearTimeout(hold);
    hold = setTimeout(commit, 140);
  }
  function commit() { clearTimeout(hold); if (COMPARE.state.sel.end !== end) COMPARE.change({ end }); }

  /* one window on; steps that come faster than the page add up */
  let goal = null;
  function step(d) {
    const from = goal == null ? end : goal, e = clamp(from + d * len());
    stop();
    if (e === from) return;
    goal = e;
    COMPARE.change({ end: e }).then(() => { if (goal === e) goal = null; });
  }

  /* ---- windows worth a look, found in the data ---- */
  /* how many windows of a cadence fit before e */
  const fit = (c, e, win) => Math.max(0, Math.min(c[1], Math.floor((e - win * HR - H.T0 + 900) / (c[0] * HR))));
  const cadence = (e, win) => CAD.find((c) => c[0] >= win && fit(c, e, win) >= 3);
  function jumps() {
    const o0 = { end, win: sel.win, step: sel.step, n: sel.n }, o = [{ l: 'The ' + (sel.win === 1 ? 'hour' : 'window') + ' of this report', p: o0 }], c = H.gap <= HR * 1.1 && cadence(H.T1, 1), last = marks[marks.length - 1];
    const add = (l, p) => { if (!o.some((x) => ['end', 'win', 'step', 'n'].every((k) => x.p[k] === p[k]))) o.push({ l, p }); };
    if (c) {
      const at = (e) => ({ end: e, win: 1, step: c[0], n: fit(c, e, 1) });
      let first = null, busy = null, most = 0;
      for (let e = end - Math.floor((end - H.T0) / HR) * HR + HR; e <= H.T1 + 900; e += HR) {
        const r = score(e, at(e));
        if (!first && last && e - HR >= last.t && r.g === 'large') first = e;
        if (!mute(r.g) && r.c > most) { most = r.c; busy = e; }
      }
      if (first) add('First hour off after ' + last.l, at(first));
      if (busy) add('Busiest hour', at(busy));
      if (sel.win === 1 && fit(CAD[2], end, 1) >= 3) add('That hour, against the hours before', { end, win: 1, step: 1, n: fit(CAD[2], end, 1) });
    }
    const mid = Math.floor(H.T1 / DAY) * DAY, d = CAD.find((x) => x[0] >= 24 && fit(x, mid, 24) >= 3);
    if (d) add('The whole day before', { end: mid, win: 24, step: d[0], n: fit(d, mid, 24) });
    return o;
  }
  function buttons() {
    for (const b of $$('[data-j]')) { const p = JUMPS[b.dataset.j].p; b.setAttribute('aria-pressed', p.end === end && ['win', 'step', 'n'].every((k) => p[k] === sel[k])); }
    for (const b of $$('[data-cad]')) { const c = CAD[b.dataset.cad], own = c[0] === sel.step, n = own ? sel.n : fit(c, end, sel.win); b.hidden = !own && (!n || c[0] < sel.win); b.setAttribute('aria-pressed', own); b.textContent = n + ' ' + c[2] + (n === 1 ? '' : 's'); }
    for (const b of $$('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === mode);
    ink();
    const r = $('.sc-range input'), L = len(), hi = clamp(end + Math.floor((H.T1 + 900 - end) / L) * L), n = Math.max(1, Math.round((hi - clamp(end - Math.floor((end - H.T0) / L) * L)) / L));
    r.max = n; r.value = n - Math.round((hi - end) / L); r.dataset.hi = hi;
    r.setAttribute('aria-valuetext', D.when(end - L, end));
  }
  const ink = (cut) => { for (const q of ['.sc-pre', '.sc-cad', '.sc-mode']) MOTION.ink($(q), cut); };

  /* ---- play: hour by hour over the last release, or the last day ---- */
  let timer = 0, run_no = 0, PLAY = null;
  function stop() { if (!run_no) return; clearTimeout(timer); run_no = 0; const b = $('.sc-play'); b.classList.remove('on'); b.lastChild.textContent = b.dataset.l; }
  function play_span() {
    if (H.gap > HR * 1.1) return null;
    const last = marks[marks.length - 1], on_grid = (t) => end + Math.floor((t - end) / HR) * HR, a = last ? Math.max(on_grid(last.t) - 5 * HR, on_grid(H.T0) + 2 * HR) : on_grid(H.T1) - DAY, b = Math.min(on_grid(H.T1), a + 30 * HR);
    return b > a && cadence(a, 1) ? { a, b, l: 'Play ' + (last ? last.l : 'the last day') } : null;
  }
  async function play() {
    if (run_no) { stop(); return; }
    const b = $('.sc-play'), no = run_no = performance.now(), wait = (ms) => new Promise((r) => { timer = setTimeout(r, ms); });
    b.classList.add('on'); b.lastChild.textContent = 'Pause';
    if (end < PLAY.a || end >= PLAY.b || sel.win !== 1 || fit([sel.step, sel.n], PLAY.a, 1) < 3) {
      const c = cadence(PLAY.a, 1);
      await COMPARE.change({ end: PLAY.a, win: 1, step: c[0], n: fit(c, PLAY.a, 1) });
      await wait(1100);
    } else await wait(350);
    /* another choice on the page ends it */
    for (let at = end; run_no === no && end === at && sel.win === 1 && end < PLAY.b;) {
      const was = score(end).g;
      at = end + HR;
      await COMPARE.change({ end: at });
      /* the hour it breaks is worth a longer look */
      await wait(score(end).g === 'large' && was !== 'large' ? 1900 : 520);
    }
    if (run_no === no) stop();
  }

  /* ---- the hand ---- */
  function wire() {
    const hit = svg.querySelector('.hit'), time = (e) => { const q = svg.getBoundingClientRect(); return A.t0 + Math.max(0, Math.min(.99999, (e.clientX - q.left) / q.width)) * A.n * A.B; };
    let drag = false;
    const hover = (t) => {
      if (t == null || drag) { if (gh.firstChild) { gh.innerHTML = ''; parts(shown); } return; }
      const e = snap(t), a = e - len(), x = X(a + len() / 2), right = x > W - 270, g = score(e).g, say = !whole(a, e) ? 'no data' : bad(g) ? 'not normal' : mute(g) ? 'too few windows before' : g === 'improved' ? 'lower than usual' : 'normal', i = Math.max(0, Math.min(A.n - 1, Math.floor((a + len() / 2 - A.t0) / A.B)));
      gh.innerHTML = '<line class="hl" x1="' + x + '" x2="' + x + '" y1="' + CT + '" y2="' + vb + '"/><circle class="hd" cx="' + x + '" cy="' + (cb - A.tot[i] / A.max * CH) + '" r="3.5"/><text class="ht" x="' + (right ? x - 9 : x + 9) + '" y="' + (CT + 13) + '"' + (right ? ' text-anchor="end"' : '') + '>' + D.ddm(a) + ' ' + D.hm(a) + ', ' + two(rate(SEG, a, e)) + ' sessions, <tspan class="' + (say === 'not normal' ? 'bad' : say === 'normal' ? 'ok' : '') + '">' + say + '</tspan></text>';
      parts(shown, a);
    };
    hit.addEventListener('pointerdown', (e) => { if (e.button) return; stop(); drag = true; hit.setPointerCapture(e.pointerId); hover(null); live(snap(time(e))); });
    hit.addEventListener('pointermove', (e) => { if (drag) live(snap(time(e))); else if (e.pointerType === 'mouse') hover(time(e)); });
    hit.addEventListener('pointerleave', () => hover(null));
    for (const t of ['pointerup', 'pointercancel']) hit.addEventListener(t, () => { if (drag) { drag = false; commit(); } });
    /* the windows: a click compares with one, its second line leaves it out */
    const pan = (e) => { const b = e.target.closest('.pb,.dx'); return b ? +(b.dataset.w || b.dataset.x) : null; }, to = (k) => { if (k === over) return; over = k; paint(shown, 1); on.over(k); };
    gd.addEventListener('pointermove', (e) => { const k = pan(e); if (k != null) to(k); });
    svg.addEventListener('pointerleave', () => to(null));
    gd.addEventListener('click', (e) => { const x = e.target.closest('.dx'), k = pan(e), p = shown.pan.find((q) => q.k === k); if (x) on.leave(+x.dataset.x); else if (k != null && !p.miss && !p.out) on.pin(!k || k === vs ? null : k); });
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button'), d = b && b.dataset;
      if (!b) return;
      if (b.classList.contains('sc-play')) play();
      else if (d.j) { stop(); COMPARE.change(Object.assign({}, JUMPS[d.j].p)); } else if (d.cad) { stop(); const c = CAD[d.cad]; if (c[0] !== sel.step) COMPARE.change({ step: c[0], n: fit(c, end, sel.win) }); }
      else if (d.mode) { if (d.mode === mode) return; mode = d.mode; stuck = lit = null; curve(); const f = frame(end); parts(f); run(420, (k) => paint(f, k)); buttons(); }
      else if (d.c) { stuck = stuck === +d.c ? null : +d.c; light(); parts(shown); $('.sc-lg [data-c="' + d.c + '"]').focus({ preventScroll: true }); } else if (b.classList.contains('lgm')) { all = !all; parts(shown); $('.lgm').focus({ preventScroll: true }); }
    });
    const lg = $('.sc-lg');
    lg.addEventListener('pointerover', (e) => { const b = e.target.closest('[data-c]'), k = b ? +b.dataset.c : null; if (k !== lit) { lit = k; light(); } });
    lg.addEventListener('pointerleave', () => { if (lit != null) { lit = null; light(); } });
    $('.sc-range input').addEventListener('input', (e) => { stop(); live(clamp(+e.target.dataset.hi - (e.target.max - e.target.value) * len())); });
  }
  function light() {
    const k = stuck != null ? stuck : lit;
    for (const p of gs.querySelectorAll('.ar,.ed')) p.style.opacity = k == null || +p.dataset.k === k ? '' : .16;
    paint(shown, 1);
  }
  /* events in the colours of the chart below, which go by the comparison */
  function colours() {
    SET.ev.cols = SET.ev.names.map((e) => /^(ON )?CPU$/.test(e) ? D.color('CPU') : '#9AA3AD');
    const e = SET.ev.names.filter((x) => !/^(ON )?CPU$/.test(x) && x !== 'Other events');
    TIDY_CHARTS.event_color(world)(e).forEach((c, i) => { SET.ev.cols[SET.ev.names.indexOf(e[i])] = c; });
    if (mode === 'ev') for (const p of gs.querySelectorAll('.ar,.ed')) p.style.setProperty('--c', SET.ev.cols[p.dataset.k]);
  }
  /* the width: again after a resize, and when the Report comes back into view */
  function size() {
    const w = root && root.firstChild ? $('.sc-plot').clientWidth : 0;
    if (!w || w === W) return;
    W = w; WS = Math.round(W * .665);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + TALL); svg.setAttribute('width', W); svg.setAttribute('height', TALL);
    const h = svg.querySelector('.hit'); h.setAttribute('width', W); h.setAttribute('height', vb);
    curve(); ink(true);
    if (shown) go(end, 'cut'); else go(end, 'fan');
  }

  /* on: live(score), pos(share of the width), leave(k), pin(k), over(k).  False: AWR holds no samples */
  function mount(el, w, h) {
    root = el; on = h; world = w; H = COMPARE.hist; sel = COMPARE.state.sel; end = sel.end; W = 0; shown = null; mode = 'cls'; lit = stuck = over = vs = null; run_no = 0;
    if (!PAGE.T.ashm.t.length) { root.hidden = true; root = null; return false; }
    load(w);
    const x = TIDY_PARTS.payload(w, 's09_ash_timeline', 'ashx');
    cpus = x && x.cpu && x.cpu.cur && x.cpu.cur.n || null;
    JUMPS = jumps(); PLAY = play_span();
    const tabs = (c, l, h_) => '<div class="tabs ' + c + '" role="group" aria-label="' + l + '">' + h_ + '</div>';
    root.innerHTML = '<div class="sc-bar">' + (PLAY ? '<button type="button" class="sc-play" data-l="' + esc(PLAY.l) + '" title="Walks hour by hour, the whole report follows"><svg viewBox="0 0 12 12" aria-hidden="true"><path class="pl" d="M2 1l9 5-9 5z"/><path class="pa" d="M2 1h3v10H2zM7 1h3v10H7z"/></svg><span>' + esc(PLAY.l) + '</span></button>' : '')
      + tabs('sc-pre', 'Windows worth a look', JUMPS.map((j, i) => '<button type="button" data-j="' + i + '">' + esc(j.l) + '</button>').join(''))
      + '<div class="segm sc-cad" role="group" aria-label="Compare with the earlier">' + CAD.map((c, i) => '<button type="button" data-cad="' + i + '"></button>').join('') + '</div></div>'
      + '<div class="sc-plot"><label class="sc-range">Window to check<input type="range" min="0" step="1"></label><svg role="img" aria-label="Active sessions by wait class over the whole history, and the compared windows enlarged"><g class="g-static"></g><g class="g-live"></g><g class="g-hover"></g><rect class="hit" x="0" y="0"/></svg>'
      + '<div class="sc-side">' + tabs('sm sc-mode', 'Split by', '<button type="button" data-mode="cls">Wait classes</button><button type="button" data-mode="ev">Events</button>') + '<div class="sc-lg"></div></div></div>'
      + '<p class="sc-foot"></p>';
    svg = $('.sc-plot svg'); gs = svg.querySelector('.g-static'); gd = svg.querySelector('.g-live'); gh = svg.querySelector('.g-hover');
    colours();
    if (!calm()) gs.classList.add('draw');
    size(); wire(); buttons();
    if (document.fonts) document.fonts.ready.then(() => ink(true));
    window.addEventListener('resize', size);
    return true;
  }
  /* a new comparison, from here or from anywhere else on the page */
  function sync(w, mv) {
    const still = end === COMPARE.state.sel.end;
    world = w; moved = mv; sel = COMPARE.state.sel; end = sel.end; vs = null;
    if (!root) return;
    colours(); strip(); buttons();
    go(end, still && shown && shown.e === end && alike(shown, frame(end)) ? 'cut' : 'move');
  }
  return { mount, sync, size, live, commit, stop, snap, score, get on() { return !!root; }, get end() { return end; }, get ends() { return [H.T0, H.T1]; },
    judged(m) { moved = m; if (shown) parts(shown); }, pin(k) { vs = k; if (shown) { paint(shown, 1); parts(shown); } }, over(k) { if (k !== over && shown) { over = k; paint(shown, 1); } },
    can: (d) => clamp(end + d * len()) !== end, step };
})();

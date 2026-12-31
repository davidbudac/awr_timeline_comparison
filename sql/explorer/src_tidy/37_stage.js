/* The stage: one chart that stays in place.  Whatever row the pointer or the
   focus is on, its windows, its last days and the three questions of the
   scoring rule are here; the columns move to the answer. */
const STAGE = (function () {
  const D = TIDY_DRAW, esc = HL.esc, H = 190, TOP = 22, BASE = 158, TH = 46;
  let root = null, on = {}, r = null, V = null, w = null, now = null, raf = 0, W = 0, over = null, vs = null, trace = null, key = null, pending = 0;
  const $ = (s) => root.querySelector(s), lerp = (a, b, k) => a + (b - a) * k;
  const sc = (x) => x < .5 ? 4 * x * x * x : 1 - Math.pow(2 - 2 * x, 3) / 2;

  function mount(el, h) {
    root = el; on = h;
    root.innerHTML = '<div class="sg-h"><div class="sg-n"><p class="sg-k"></p><h2 class="sg-t"></h2><p class="sg-u"></p></div><p class="sg-v"><b></b><span></span></p></div>'
      + '<svg class="sg-c" height="' + H + '" role="img"><rect class="sb"/><g class="sc"></g><line class="sx"/><g class="sm"></g><g class="sd"></g><g class="sh"></g></svg>'
      + '<p class="sg-a"></p><div class="sg-tr"><p></p><svg height="' + TH + '" aria-hidden="true"><path class="tp"/><path class="tn"/><g></g></svg></div><ul class="sg-r"></ul>';
    const svg = $('.sg-c'), col = (e) => { const h = e.target.closest('.sh rect'); return h ? +h.dataset.i : null; };
    svg.addEventListener('pointermove', (e) => { const i = col(e); if (i !== over) { over = i; words(); on.over(i == null ? null : V.W[i].k); } });
    svg.addEventListener('pointerleave', () => { over = null; words(); on.over(null); });
    svg.addEventListener('click', (e) => { const i = col(e); if (i == null) return; const k = V.W[i].k; on.pin(!k || k === vs ? null : k); });
    root.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.out) on.leave(+b.dataset.out); else if (b.dataset.unpin) on.pin(null); });
  }
  function target() {
    const n = r.v.length, lim = r.mu > 0 && r.n > 1 ? [Math.max(0, r.mu - 2 * Math.max(r.sd || 0, .02 * r.mu)), r.mu + 2 * Math.max(r.sd || 0, .02 * r.mu)] : null, top = Math.max(...r.v.map((x) => x || 0), lim ? lim[1] : 0, 1e-12), h = BASE - TOP - 8;
    return { h: r.v.map((x) => (x || 0) / top * h), lo: lim ? lim[0] / top * h : 0, hi: lim ? lim[1] / top * h : 0, n };
  }
  function paint(t) {
    const cw = W / t.n, g = cw > 14 ? 5 : cw > 6 ? 1.5 : .5, last = t.n - 1;
    const c = $('.sc');
    if (c.childElementCount !== t.n) c.innerHTML = t.h.map(() => '<rect/>').join('');
    [...c.children].forEach((e, i) => { const h = Math.max(t.h[i], r.v[i] ? .8 : 0); e.setAttribute('x', (i * cw + g / 2).toFixed(1)); e.setAttribute('width', Math.max(.8, cw - g).toFixed(1)); e.setAttribute('y', (BASE - h).toFixed(1)); e.setAttribute('height', h.toFixed(1)); e.setAttribute('class', i === last ? 'cur' : V.W[i].k === vs ? 'pin' : ''); });
    const b = $('.sb'); b.setAttribute('width', W); b.setAttribute('y', (BASE - t.hi).toFixed(1)); b.setAttribute('height', Math.max(t.hi ? 2 : 0, t.hi - t.lo).toFixed(1));
    now = t;
  }
  function tr_paint(q) {
    const n = q.v.length, B = TH - 3, x = (i) => (W * i / n).toFixed(1), y = (u) => (B - (B - 4) * Math.min(1, u)).toFixed(1), seg = (a, b) => { let d = ''; for (let i = a; i < b; i++) d += (i > a ? 'V' : 'M' + x(a) + ' ' + B + 'V') + y(q.v[i]) + 'H' + x(i + 1); return d ? d + 'V' + B + 'Z' : ''; };
    $('.tp').setAttribute('d', seg(0, q.now)); $('.tn').setAttribute('d', seg(q.now, n));
    trace = q;
  }
  function tr_target() {
    const v = TIDY_TRACE.of(w, r);
    if (!v) return null;
    const F = TIDY_TRACE.frame(w), at = Math.max(0, F.n - Math.max(1, Math.round((F.t1 - w.windows[0].win_start_ts) / F.cell))), s = v.filter((x) => x != null).sort((a, b) => a - b), top = Math.max(s[Math.floor(.985 * (s.length - 1))] || 0, ...v.slice(at).map((x) => x || 0), 1e-12);
    return { v: v.map((x) => (x || 0) / top), now: at, F };
  }
  function move(t, q, dur) {
    cancelAnimationFrame(raf);
    const from = now && now.n === t.n ? now : { h: now ? t.h.map((x, i) => now.h[now.h.length - t.n + i] || 0) : t.h.map(() => 0), lo: now ? now.lo : 0, hi: now ? now.hi : 0, n: t.n }, tq = q && trace && trace.v.length === q.v.length ? trace : null;
    if (MOTION.calm() || !dur) { paint(t); if (q) tr_paint(q); return; }
    const t0 = performance.now(), lag = Math.min(16, 160 / t.n);
    (function tick(ts) {
      const el = ts - t0, k = (i) => sc(Math.min(1, Math.max(0, (el - i * lag) / dur)));
      if (el >= dur + t.n * lag) { paint(t); if (q) tr_paint(q); return; }
      paint({ n: t.n, h: t.h.map((x, i) => lerp(from.h[i], x, k(i))), lo: lerp(from.lo, t.lo, k(t.n / 2)), hi: lerp(from.hi, t.hi, k(t.n / 2)) });
      if (q) { const e = k(0); tr_paint(tq ? { now: q.now, F: q.F, v: q.v.map((x, i) => lerp(tq.v[i], x, e)) } : { now: q.now, F: q.F, v: q.v.map((x) => x * e) }); }
      raf = requestAnimationFrame(tick);
    })(t0);
  }

  /* ---- words ---- */
  const lab = (i) => TIDY_PARTS.lab(w, V.W[i].k);
  function words() {
    const last = r.v.length - 1, i = over == null ? last : over, pin = vs == null ? null : last - vs, m = pin == null ? r.mu : r.v[pin], b = $('.sg-v b'), s = $('.sg-v span');
    const x = r.v[i] == null ? (V.W[i].ok ? 'none' : 'skipped') : D.num(r.v[i]), c = i === pin ? '' : D.chg(r.v[i], m);
    b.textContent = x; b.className = i === last && r.f ? 'f' : i === last && r.good ? 'good' : '';
    s.innerHTML = i === last ? (m ? '<b>' + c + '</b> ' + (/^[+\u2212]/.test(c) ? 'on' : 'of') + ' ' + (pin == null ? 'the usual ' : lab(pin) + ', ') + D.num(m) : 'nothing before') : lab(i) + (c ? ', ' + c + (pin == null ? ' to the usual' : ' to ' + lab(pin)) : '');
    [...$('.sd').children].forEach((e) => { const k = +e.dataset.i; e.setAttribute('class', k === last ? 'cur' : k === pin ? 'pin' : k === over ? 'hot' : ''); });
    [...$('.sh').children].forEach((e, k) => e.setAttribute('class', k === pin ? 'pin' : k === over ? 'hot' : ''));
    const h = pin == null ? 'Click a window to compare every row against it.' : 'Every row is compared with ' + esc(lab(pin)) + ' now. <button type="button" class="lk" data-out="' + vs + '">Leave it out instead</button> <button type="button" class="lk" data-unpin="1">Back to the usual</button>';
    if ($('.sg-a').innerHTML !== h) $('.sg-a').innerHTML = h;
  }
  const li = (ok, t, d) => '<li data-ok="' + (ok ? 1 : 0) + '"><b>' + t + '</b><span>' + d + '</span></li>';
  function rule() {
    const judged = r.bucket != null && r.dom !== 'X', p = judged ? HL.metric_policy(r.dom === 'EVENT' ? 'WAIT' : r.dom, r.name, r.cls) : null, conf = HL.conf_mod(r.n), pct = r.mu > 0 && r.c != null ? (r.c / r.mu - 1) * 100 : null, z = r.z;
    if (!judged) return '<li class="ctx"><b>Shown for context</b><span>This figure is never judged.</span></li>';
    if (r.n < 3) return li(0, 'Enough windows to judge', r.n + ' of the 3 it needs.');
    const need = p[3] == null ? 10 : p[3], s = (v, d) => (v >= 0 ? '+' : '\u2212') + (Math.abs(v) >= 100 ? 'over 100' : Math.abs(v).toFixed(d));
    return li(z != null && Math.abs(z) > 2, 'Far from usual', z == null ? 'The windows before were all alike.' : 'z ' + (Math.abs(z) >= 100 ? 'is over 100' : '= ' + s(z, 1)) + '. Past 2 counts, past 3 is large.')
      + li(pct == null ? r.c > 0 : Math.abs(pct) >= need && (r.f || r.good || Math.abs(z) <= 2), 'Big enough to matter', (pct == null ? 'New here.' : D.chg(r.c, r.mu) + '.') + ' It needs ' + need + '%' + (r.dom === 'WAIT' || r.dom === 'EVENT' ? ' and a real share of all waits.' : p[4] != null ? ' and a certain size.' : '.'))
      + li(1, 'Enough windows to judge', r.n + ' windows before.' + (conf ? ' An unchanged figure still falls outside ' + Math.round(conf) + '% of the time.' : ''));
  }

  function show(row, kick, cut) {
    if (!row || !root) return;
    const same = r && r.key === row.key && !cut;
    if (same && r === row) return;
    const fresh = !r || r.key !== row.key;
    r = row; key = row.key; over = null;
    root.className = 'stage' + (r.f ? ' f' : r.good ? ' good' : '');
    $('.sg-k').textContent = kick || '';
    $('.sg-t').innerHTML = r.id ? '<code>' + esc(r.id) + '</code>' : esc(r.label); $('.sg-t').title = r.full || r.label;
    $('.sg-u').textContent = r.unit || '';
    size();
    const n = r.v.length, cw = W / n, every = Math.max(1, Math.ceil(46 / cw));
    $('.sd').innerHTML = V.W.map((x, i) => (n - 1 - i) % every ? '' : '<text data-i="' + i + '" x="' + ((i + .5) * cw).toFixed(1) + '" y="' + (BASE + 17) + '">' + (V.words.hours ? D.hm(x.t0) : D.dm(x.t0)) + '</text>').join('');
    $('.sh').innerHTML = V.W.map((x, i) => '<rect data-i="' + i + '" x="' + (i * cw).toFixed(1) + '" width="' + cw.toFixed(1) + '" y="' + (TOP - 8) + '" height="' + (H - TOP + 8) + '"/>').join('');
    $('.sm').innerHTML = V.M.map((m) => '<line x1="' + (m.k * cw).toFixed(1) + '" x2="' + (m.k * cw).toFixed(1) + '" y1="3" y2="' + BASE + '"/><text x="' + (m.k * cw - 5).toFixed(1) + '" y="12" text-anchor="end">' + esc(m.l) + '</text>').join('');
    const q = tr_target(); $('.sg-tr').hidden = !q;
    if (q) { $('.sg-tr p').textContent = q.F.label; $('.sg-tr g').innerHTML = V.M.filter((m) => m.t > q.F.t0 && m.t < q.F.t1).map((m) => { const x = (W * (m.t - q.F.t0) / (q.F.t1 - q.F.t0)).toFixed(1); return '<line x1="' + x + '" x2="' + x + '" y1="0" y2="' + TH + '"/>'; }).join(''); }
    $('.sg-r').innerHTML = rule();
    $('.sg-c').setAttribute('aria-label', r.label + ', one column per compared window');
    words();
    move(target(), q, fresh || cut ? 420 : 0);
    if (fresh && !MOTION.calm()) for (const e of [$('.sg-t'), $('.sg-u'), $('.sg-v')]) MOTION.flip(e);
  }
  /* the pointer passes over many rows on its way: only the one it rests on counts */
  function soon(row, kick) { clearTimeout(pending); if (row && (!r || row.key !== r.key)) pending = setTimeout(() => show(row, kick), 70); }
  function size() { const x = $('.sg-r').clientWidth; if (x) { W = x; for (const s of root.querySelectorAll('svg')) s.setAttribute('width', W); const l = $('.sx'); l.setAttribute('x2', W); l.setAttribute('y1', BASE + .5); l.setAttribute('y2', BASE + .5); } }
  function facts(world, v) { w = world; V = v; vs = null; }
  return { mount, show, soon, facts, get key() { return key; }, get row() { return r; }, pin(k) { vs = k; if (r) { paint(now); words(); } }, over(i) { over = i; if (r) words(); } };
})();

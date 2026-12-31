/*
 * Home page story: one chart of the five windows the demo report compares.
 * It stays in place while the text scrolls; each step asks the same five
 * hours another question and the columns move to the answer.  Data:
 * story-data.js, generated from the demo report.  Without JavaScript, or on a
 * narrow screen, the steps show screenshots of the report instead.
 */
(function () {
  var D = window.STORY, tale = document.getElementById('tale');
  if (!D || !tale || !window.matchMedia || !window.IntersectionObserver) return;
  var wide = matchMedia('(min-width: 901px)'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var steps = [].slice.call(tale.querySelectorAll('.story > li')), N = D.w.length, C = N - 1, SEG = 6;
  var H = 402, TOP = 26, BASE = 374, GUT = 172;

  function f(x) {                                        // the report's number style: 4 digits, k / M
    var a = Math.abs(x), u = '';
    if (a >= 1e6) { x /= 1e6; u = ' M'; } else if (a >= 1e4) { x /= 1e3; u = ' k'; }
    a = Math.abs(x);
    return (a >= 100 ? Math.round(x).toLocaleString('en-US') : a >= 10 ? x.toFixed(1) : a >= 1 ? x.toFixed(2) : x.toFixed(3)) + u;
  }
  function change(a, b) {                                // now against then
    if (!b) return 'new';
    var q = a / b, p = (q - 1) * 100;
    return q >= 2 ? '\u00d7' + (q >= 10 ? Math.round(q) : q.toFixed(1)) : (p >= 0 ? '+' : '\u2212') + Math.abs(p).toFixed(Math.abs(p) < 10 ? 1 : 0) + '%';
  }
  function mean(v) { var s = 0; for (var i = 0; i < C; i++) s += v[i]; return s / C; }
  function row(n) { for (var i = 0; i < D.rows.length; i++) if (D.rows[i].n === n) return D.rows[i]; }
  function solo(v) { return v.map(function (x) { return [x]; }); }

  var db = row('DB time'), rd = row('Read I/O requests'), parts = D.parts.slice(), left = db.v[C] - db.mu;
  parts.forEach(function (p) { left -= p[1]; });
  var split = solo(db.v); split[C] = [db.mu].concat(parts.map(function (p) { return p[1]; }), [Math.max(0, left)]);
  var mods = D.w.map(function (_, k) { return D.mods.map(function (m) { return m[1][k]; }); });
  var total = mods.map(function (m) { return m.reduce(function (a, b) { return a + b; }, 0); });
  var rise = total[C] - mean(total), om = D.mods[0][1];

  var S = [
    { t: 'DB time', u: 'average active sessions', v: db.v, bars: split, lo: db.mu - 2 * db.sd, hi: db.mu + 2 * db.sd, cls: 's0',
      note: 'The shaded band is the usual range.',
      tags: [['Usual', f(db.mu)]].concat(parts.map(function (p) { return [p[0], '+' + p[1].toFixed(p[1] < 1 ? 2 : 1)]; })) },
    { t: 'Read I/O requests', u: 'per second', v: rd.v, bars: solo(rd.v), lo: rd.mu - 2 * rd.sd, hi: rd.mu + 2 * rd.sd, cls: 's1',
      note: 'The same five hours, and the table and wait event that moved with the reads.', free: true, tags: [[change(rd.v[C], rd.mu), 'of the usual ' + f(rd.mu)]].concat(D.ev.map(function (e) { return [e[1], e[0].toLowerCase() + ', ' + change(e[2], 1)]; })) },
    { t: 'Buffer gets per run', u: 'statement ' + D.sql, v: D.gets, bars: solo(D.gets), cls: 's2',
      note: 'Rows returned per run: 6.2 before, 6.2 now.', tags: [['New plan', D.plan[C]]], old: 'plan ' + D.plan[0] },
    { t: 'Active sessions by module', u: 'foreground, average', v: total, bars: mods, cls: 's3',
      note: 'The report has the same split by service, machine, program and user.',
      tags: D.mods.map(function (m, i) { return [m[0], i ? '+' + (m[1][C] - mean(m[1])).toFixed(1) : '+' + (om[C] - mean(om)).toFixed(1) + ', ' + Math.round((om[C] - mean(om)) / rise * 100) + '% of the rise']; }) },
    { t: 'Everything, week by week', u: '', v: db.v, bars: solo(db.v), cls: 's4', grid: true, note: 'Click a week to compare against it.' , tags: [] }
  ];

  /* ---- the stage ---- */
  var stage = document.createElement('div');
  stage.className = 'stage';
  stage.innerHTML = '<div class="sg-h"><div><p class="sg-t"></p><p class="sg-u"></p></div><p class="sg-v"><b></b><span></span></p></div>'
    + '<svg role="img" aria-label="" height="' + H + '"><g class="flags"></g><rect class="band"/><g class="cols"></g><g class="grid"></g><g class="plan"></g>'
    + '<line class="base"/><g class="dates"></g><g class="tags"></g><g class="hits"></g></svg><p class="sg-n"></p>';
  tale.appendChild(stage);
  function q(s) { return stage.querySelector(s); }
  var svg = q('svg'), W = 0, CW = 0, cw = 0, bw = 0, at = -1, pin = null, over = null, raf = 0, cols = [], i, j, r;
  for (i = 0; i < N; i++) {
    cols.push([]);
    for (j = 0; j < SEG; j++) { r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('class', 'c' + j + (i === C ? ' cur' : '')); q('.cols').appendChild(r); cols[i].push(r); }
  }
  var RH = (BASE - TOP) / D.rows.length;

  function target(s) {                                   // a scene as plain numbers: segment heights, band
    var top = 0, t = { h: [], lo: 0, hi: 0, base: BASE }, h = BASE - TOP - 26;
    if (s.grid) { h = RH - 14; t.base = TOP + RH - 3; }
    s.v.forEach(function (x) { top = Math.max(top, x); });
    s.bars.forEach(function (b) { for (var k = 0, o = []; k < SEG; k++) o.push((b[k] || 0) / top * h); t.h.push(o); });
    if (s.hi) { t.lo = Math.max(0, s.lo) / top * h; t.hi = s.hi / top * h; }
    return t;
  }
  var now = { h: cols.map(function () { return [0, 0, 0, 0, 0, 0]; }), lo: 0, hi: 0, base: BASE };
  function paint(n) {
    for (var a = 0; a < N; a++) for (var b = 0, y = n.base; b < SEG; b++) {
      var h = n.h[a][b]; y -= h;
      var e = cols[a][b];
      e.setAttribute('x', (a + .5) * cw - bw / 2); e.setAttribute('width', bw);
      e.setAttribute('y', y); e.setAttribute('height', h > .4 ? Math.max(.5, h - (b ? 1 : 0)) : 0);
    }
    var bd = q('.band'); bd.setAttribute('y', n.base - n.hi); bd.setAttribute('height', Math.max(0, n.hi - n.lo)); bd.setAttribute('width', CW);
    now = n;
  }
  function move(t, dur) {
    cancelAnimationFrame(raf);
    var from = now, t0 = performance.now();
    if (calm || !dur || document.hidden) return paint(t);
    (function tick(ts) {
      var el = ts - t0, end = el >= dur + N * 16;
      function k(a) { var x = Math.min(1, Math.max(0, (el - a * 16) / dur)); return x < .5 ? 4 * x * x * x : 1 - Math.pow(2 - 2 * x, 3) / 2; }
      if (end) return paint(t);
      paint({ h: t.h.map(function (c, a) { var e = k(a); return c.map(function (x, b) { return from.h[a][b] + (x - from.h[a][b]) * e; }); }),
        lo: from.lo + (t.lo - from.lo) * k(6), hi: from.hi + (t.hi - from.hi) * k(6), base: from.base + (t.base - from.base) * k(0) });
      raf = requestAnimationFrame(tick);
    })(t0);
  }

  function esc(x) { return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function tags(s, t) {
    var y = t.base, o = [], pos = [];
    s.tags.forEach(function (g, k) { var h = t.h[C][k] || 0; pos.push(s.free ? TOP + 62 + k * 52 : y - h / 2); y -= h; });
    if (!s.free) for (var k = 1; k < pos.length; k++) pos[k] = Math.min(pos[k], pos[k - 1] - 34);         // keep the labels apart
    var over0 = TOP + 24 - Math.min.apply(null, pos.concat([999]));
    if (over0 > 0) pos = pos.map(function (p) { return p + over0; });
    s.tags.forEach(function (g, k) {
      o.push('<g style="--d:' + (380 + k * 70) + 'ms"><rect class="k k' + k + '" x="' + (CW + 8) + '" y="' + (pos[k] - 14) + '" width="4" height="28"/>'
        + '<text x="' + (CW + 20) + '" y="' + (pos[k] - 2) + '" class="tn">' + esc(g[0]) + '</text><text x="' + (CW + 20) + '" y="' + (pos[k] + 13) + '" class="tv">' + esc(g[1]) + '</text></g>');
    });
    q('.tags').innerHTML = o.join('');
  }
  function grid(on) {
    var o = [];
    if (on) D.rows.forEach(function (w, k) {
      var b = TOP + (k + 1) * RH - 3, top = Math.max.apply(null, w.v), a;
      o.push('<g class="gr' + (k ? '' : ' first') + '" style="--d:' + k * 55 + 'ms">');
      if (k) for (a = 0; a < N; a++) { var h = Math.max(1, w.v[a] / top * (RH - 14)); o.push('<rect class="gb' + (a === C ? ' cur ' + w.g : '') + '" x="' + ((a + .5) * cw - bw / 2) + '" width="' + bw + '" y="' + (b - h) + '" height="' + h + '"/>'); }
      o.push('<line x1="0" x2="' + W + '" y1="' + (b + 2.5) + '" y2="' + (b + 2.5) + '"/><text class="tn" x="' + (CW + 12) + '" y="' + (b - 19) + '">' + esc(w.n) + '</text><text class="tv gd ' + w.g + '" x="' + (CW + 12) + '" y="' + (b - 4) + '"></text></g>');
    });
    q('.grid').innerHTML = o.join('');
  }

  /* ---- words around it ---- */
  function day(k) { return 'Thu ' + D.w[k].d; }
  function head() {
    var s = S[at], k = over == null ? C : over, v = s.v[k], m = mean(s.v), b = q('.sg-v b'), sp = q('.sg-v span');
    q('.sg-t').textContent = s.t; q('.sg-u').textContent = s.u;
    if (s.grid) {
      b.textContent = pin == null ? '' : day(pin);
      sp.textContent = pin == null ? 'Thu 10 Sep against the average of ' + C + ' weeks' : 'against this week instead of the average';
      [].forEach.call(stage.querySelectorAll('.gd'), function (e, n) {
        var w = D.rows[n], x = change(w.v[C], pin == null ? mean(w.v) : w.v[pin]);
        if (e.textContent && e.textContent !== x && !calm) { e.classList.remove('flip'); e.getBoundingClientRect(); e.classList.add('flip'); }
        e.textContent = x;
      });
    } else {
      b.textContent = f(v);
      sp.textContent = k === C ? 'Thu 10 Sep, 09:00' : day(k) + ', ' + change(v, m) + ' to the average';
    }
    [].forEach.call(stage.querySelectorAll('.dates text'), function (e, n) { e.setAttribute('class', n === C ? 'cur' : n === pin ? 'pin' : n === over ? 'hot' : ''); });
    [].forEach.call(stage.querySelectorAll('.hits rect'), function (e, n) {
      e.setAttribute('class', n === pin ? 'pin' : n === over ? 'hot' : '');
      if (s.grid && n !== C) { e.setAttribute('tabindex', '0'); e.setAttribute('role', 'button'); e.setAttribute('aria-pressed', String(n === pin)); e.setAttribute('aria-label', 'Compare against ' + day(n)); }
      else ['tabindex', 'role', 'aria-pressed', 'aria-label'].forEach(function (x) { e.removeAttribute(x); });
    });
  }
  function show(k, cut) {
    if (k === at && !cut) return;
    var s = S[k], t = target(s);
    if (k !== at) { pin = null; over = null; }
    at = k;
    stage.setAttribute('class', 'stage ' + s.cls);
    steps.forEach(function (e, n) { e.classList.toggle('on', n === k); });
    svg.setAttribute('aria-label', s.t + ' for five Thursdays, 09:00 to 10:00. Now ' + f(s.v[C]) + ', on average ' + f(mean(s.v)) + ' before.');
    tags(s, t); grid(!!s.grid);
    q('.plan').innerHTML = s.old ? '<text x="' + (CW - cw) / 2 + '" y="' + (BASE - 40) + '">' + s.old + ', 38 gets per run</text>' : '';
    q('.sg-n').textContent = s.note;
    head(); move(t, cut ? 0 : 620);
  }

  /* ---- layout ---- */
  function size() {
    var w = svg.parentNode.clientWidth - 40;
    if (!wide.matches || w < 200 || w === W) return;
    W = w; CW = W - GUT; cw = CW / N; bw = Math.max(1, Math.min(72, cw - 6));
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('width', W);
    var b = q('.base'); b.setAttribute('x2', CW); b.setAttribute('y1', BASE); b.setAttribute('y2', BASE);
    q('.flags').innerHTML = D.marks.map(function (m) {
      for (var k = 0; k < N && D.w[k].s < m[0]; k++);
      var lb = /^Hotfix/.test(m[1]) ? '' : m[1].replace(/^RU /, '');
      return '<line x1="' + k * cw + '" x2="' + k * cw + '" y1="' + (lb ? 4 : 19) + '" y2="' + BASE + '"><title>' + m[1] + '</title></line><text x="' + (k * cw + 5) + '" y="13">' + lb + '</text>';
    }).join('');
    q('.dates').innerHTML = D.w.map(function (x, k) { return '<text x="' + (k + .5) * cw + '" y="' + (BASE + 18) + '">' + (cw < 40 && k % 2 ? '' : x.d) + '</text>'; }).join('');
    q('.hits').innerHTML = D.w.map(function (x, k) { return '<rect data-k="' + k + '" x="' + k * cw + '" y="' + TOP + '" width="' + cw + '" height="' + (BASE - TOP + 26) + '"/>'; }).join('');
    if (at >= 0) show(at, true);
  }
  function col(e) { var h = e.target.closest && e.target.closest('.hits rect'); return h ? Number(h.getAttribute('data-k')) : null; }
  svg.addEventListener('pointermove', function (e) { var k = col(e); if (k !== over) { over = k; head(); } });
  svg.addEventListener('pointerleave', function () { over = null; head(); });
  function press(k) { if (k == null || !S[at].grid) return; pin = k === C || k === pin ? null : k; head(); }
  svg.addEventListener('click', function (e) { press(col(e)); });
  svg.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var k = col(e); if (k == null) return;
    e.preventDefault(); press(k);
  });

  /* the step in the middle of the screen drives the chart */
  var io = new IntersectionObserver(function (es) {
    if (wide.matches) es.forEach(function (e) { if (e.isIntersecting) show(steps.indexOf(e.target)); });
  }, { rootMargin: '-46% 0px -53% 0px' });
  steps.forEach(function (s) { io.observe(s); });
  function mode() { tale.classList.toggle('live', wide.matches); W = 0; size(); }
  if (wide.addEventListener) wide.addEventListener('change', mode);
  window.addEventListener('resize', size);
  mode();
  var first = new IntersectionObserver(function (es) {
    if (es[0].isIntersecting) { first.disconnect(); if (at < 0 && wide.matches) show(0); }
  }, { rootMargin: '0px 0px -30% 0px' });
  first.observe(stage);
  window.AWR_STORY = { show: show, at: function () { return at; }, press: press };
})();

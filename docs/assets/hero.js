/*
 * Home page instrument: pick an hour of the demo database, see the same hour
 * on earlier weeks / days / hours pulled out of the activity curve, scored the
 * way the report scores DB time (sql/lib/metric_policy.plsql: |z| over a sigma
 * floored at 2% of the mean, > 3 large, > 2 moderate, and at least 15% and 0.2
 * sessions above the mean).  Data: hero-data.js.  No library.
 *
 * Motion shows the method: the earlier windows fan out of the picked hour along
 * the curve, a preset slides all of them together, and "Play Release 4.2"
 * walks hour by hour.  The curve is a static layer; a frame redraws only the
 * windows.  prefers-reduced-motion: every change is immediate.
 */
(function () {
  var D = window.HERO, box = document.getElementById('inst');
  if (!D || !box) return;
  var MIN_PCT = 15, MIN_ABS = 0.2;
  var CAD = {
    w: { step: 168, k: 4, ctx: 6, one: 'week' },
    d: { step: 24, k: 7, ctx: 6, one: 'day' },
    h: { step: 1, k: 8, ctx: 1, one: 'hour' }
  };
  var DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var v = D.v.map(function (x) { return x / 10; }), n = v.length;
  function ms(s) { return Date.parse(s.replace(' ', 'T') + ':00Z'); }   // wall clock, read as UTC
  var T0 = ms(D.t0);
  function at(i) { return new Date(T0 + i * 36e5); }
  function idx(s) { return Math.round((ms(s) - T0) / 36e5); }
  function p2(x) { return (x < 10 ? '0' : '') + x; }
  function dmy(d) { return DAY[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
  function hm(d) { return p2(d.getUTCHours()) + ':00'; }
  function f1(x) { return x.toFixed(1); }
  function $(s) { return box.querySelector(s); }

  function score(i, cad) {
    var c = CAD[cad], pr = [], j, sum = 0, sq = 0;
    for (j = c.k; j >= 1; j--) if (i - j * c.step >= 0) pr.push(i - j * c.step);
    var r = { i: i, cad: cad, pr: pr, cur: v[i], g: 'few' };
    if (pr.length < 3) return r;
    pr.forEach(function (x) { sum += v[x]; });
    r.mu = sum / pr.length;
    pr.forEach(function (x) { sq += (v[x] - r.mu) * (v[x] - r.mu); });
    r.sd = Math.max(Math.sqrt(sq / (pr.length - 1)), 0.02 * r.mu);
    r.z = (r.cur - r.mu) / r.sd;
    r.pct = (r.cur / r.mu - 1) * 100;
    var big = Math.abs(r.pct) >= MIN_PCT && Math.abs(r.cur - r.mu) >= MIN_ABS, a = Math.abs(r.z);
    r.g = a <= 2 ? 'ok' : !big ? 'small' : r.z < 0 ? 'low' : a > 3 ? 'large' : 'moderate';
    return r;
  }

  /* ---- the answer in words ---- */
  function busier(x) { var k = 0; v.forEach(function (y) { if (y > x) k++; }); return Math.round(k / n * 100); }
  function answer(r) {
    var c = CAD[r.cad], d = at(r.i), h, why = '', np = r.pr.length;
    var when = '<b>' + f1(r.cur) + ' active sessions</b> on ' + dmy(d) + ' at ' + hm(d) + '. ';
    if (r.g === 'few') {
      return { h: 'Too little history', p: when + (np ? 'Only ' + np + ' of the ' + c.k + ' earlier windows exist' : 'No earlier window exists')
        + ' at this point of the chart. The report needs 3 before it scores anything.', g: '' };
    }
    var base = r.cad === 'h' ? 'The ' + np + ' hours before' : 'The same hour on the ' + np + ' ' + c.one + 's before';
    var top = busier(r.cur);
    if (r.g === 'large' || r.g === 'moderate') {
      h = r.g === 'large' ? 'Not normal' : 'Worth a look';
      if (r.cad === 'h') {
        var w = score(r.i, 'w');
        if (w.g === 'ok' || w.g === 'small') why = 'But the same hour is normal week over week. Consecutive hours suit a sudden incident; here they only see the time of day.';
      } else if (top >= 30) why = top + '% of all hours on this chart were busier, so an alert on load alone would stay silent.';
    } else if (r.g === 'low') {
      h = 'Lower than usual';
      why = 'The report lists a drop in DB time as improved, not as a finding.';
    } else if (r.g === 'small') {
      h = 'Normal';
      why = 'It is outside the usual range, but by less than ' + MIN_PCT + '%, which is too small to matter.';
    } else {
      h = 'Normal';
      if (r.cad !== 'h' && top <= 15) why = (top < 1 ? 'Hardly any' : 'Only ' + top + '% of the') + ' hours on this chart were busier, and still nothing is wrong: this hour always is.';
    }
    return {
      h: h, g: r.g, why: why,
      p: when + base + ' averaged ' + f1(r.mu) + '.',
      n: (r.pct >= 0 ? '+' : '\u2212') + Math.abs(Math.round(r.pct)) + '%, z\u2009=\u2009' + (r.z >= 0 ? '+' : '\u2212') + Math.abs(r.z).toFixed(1)
    };
  }
  function command(r) {
    var e = at(r.i + 1), s = e.getUTCFullYear() + '-' + p2(e.getUTCMonth() + 1) + '-' + p2(e.getUTCDate()) + ' ' + hm(e);
    return "./run_awr_trend.sh user/pw@svc '" + s + "'" + (r.cad === 'd' ? ' 1 7 10 0 1 d' : r.cad === 'h' ? ' 1 8 10 0 1 h' : '');
  }

  /* ---- drawing ---- */
  var svg = $('svg'), gs = svg.querySelector('.g-static'), gd = svg.querySelector('.g-live'), gh = svg.querySelector('.g-hover');
  var W = 0, CH = 112, CT = 20, VS = 9, BH = 54, SH = 168, SL = 34;
  var cb = CT + CH, vb = cb + VS, st = vb + BH, sb = st + SH;            // curve base, verdict strip base, samples top / base
  var state = { i: 0, cad: 'w' }, shown = null, narrow = false, WS = 0;
  var mx = Math.max.apply(null, v), flagged = {};
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function X(i) { return i / n * W; }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function ease(k) { return k < .5 ? 4 * k * k * k : 1 - Math.pow(2 - 2 * k, 3) / 2; }
  function out(k) { return 1 - Math.pow(1 - k, 3); }

  function curve() {
    var o = [], i, path = 'M0 ' + cb;
    for (i = 0; i < n; i++) path += 'L' + X(i + .5).toFixed(1) + ' ' + (cb - v[i] / mx * CH).toFixed(1);
    o.push('<path class="cv" d="' + path + 'L' + W + ' ' + cb + 'Z"/>');
    D.marks.forEach(function (m) {
      var x = X((ms(m[0]) - T0) / 36e5), end = x > W - 90, lb = m[1].replace(/^RU /, '').replace(/^Hotfix.*/, '');
      o.push('<line class="mk" x1="' + x + '" x2="' + x + '" y1="' + (lb ? 4 : 19) + '" y2="' + cb + '"><title>' + m[1] + '</title></line>');
      if (lb && (!narrow || end || x < W * 0.3)) o.push('<text class="mt" x="' + (end ? x - 5 : x + 5) + '" y="12"' + (end ? ' text-anchor="end"' : '') + '>' + lb + '</text>');
    });
    gs.innerHTML = o.join('') + '<g class="vs"></g>';
    strip();
  }
  /* every hour, scored with the picked comparison: the marks under the curve */
  function strip() {
    var o = { large: '', moderate: '', few: '' }, i, r, c = { n: 0, f: 0 };
    for (i = 0; i < n; i++) {
      r = score(i, state.cad).g;
      if (r !== 'few') c.n++;
      if (r === 'large' || r === 'moderate') c.f++;
      if (o[r] !== undefined) o[r] += 'M' + X(i).toFixed(1) + ' ' + (cb + 2) + 'h' + Math.max(r === 'few' ? .7 : 1.3, W / n).toFixed(2) + 'v' + (VS - 2) + 'h-' + Math.max(r === 'few' ? .7 : 1.3, W / n).toFixed(2) + 'z';
    }
    flagged = c;
    var g = gs.querySelector('.vs');
    g.innerHTML = '<rect class="v0" x="0" width="' + W + '" y="' + (cb + 2) + '" height="' + (VS - 2) + '"/><path class="vf" d="' + o.few + '"/>'
      + '<path class="vm" d="' + o.moderate + '"/><path class="vx" d="' + o.large + '"/>';
    g.classList.remove('in'); if (!calm) { g.getBoundingClientRect(); g.classList.add('in'); }
    var t = box.querySelector('.iv-cnt');
    if (t) t.textContent = 'The marks under the curve are the hours this comparison flags: ' + c.f.toLocaleString('en-US') + ' of ' + c.n.toLocaleString('en-US') + '.';
  }

  /* what the picked hour looks like, as plain numbers that can be tweened */
  function frame(i, cad) {
    var c = CAD[cad], r = score(i, cad), f = { r: r, pos: i, pan: [], top: 0, lo: 0, hi: 0 }, j, q, s, b;
    for (j = c.k; j >= 0; j--) {
      s = i - j * c.step; b = [];
      for (q = -c.ctx; q <= c.ctx; q++) {
        if (cad === 'h' && q) continue;
        b.push(s + q >= 0 && s + q < n ? v[s + q] : 0);
      }
      f.pan.push({ s: s, b: b });
      b.forEach(function (x) { f.top = Math.max(f.top, x); });
    }
    if (r.mu) { f.hi = r.mu + 2 * r.sd; f.lo = Math.max(0, r.mu - 2 * r.sd); f.top = Math.max(f.top, f.hi); }
    f.top *= 1.14;
    return f;
  }
  function mix(a, b, k) {
    if (k >= 1 || !a || a.pan.length !== b.pan.length) return b;
    return {
      r: b.r, pos: lerp(a.pos, b.pos, k), top: lerp(a.top, b.top, k), lo: lerp(a.lo, b.lo, k), hi: lerp(a.hi, b.hi, k),
      pan: b.pan.map(function (p, x) {
        return { s: lerp(a.pan[x].s, p.s, k), b: p.b.map(function (y, z) { return lerp(a.pan[x].b[z], y, k); }) };
      })
    };
  }
  /* fan 0..1: 0 = every window still sits on the picked hour */
  function paint(f, fan) {
    var c = CAD[state.cad], o = [], np = f.pan.length, gap = narrow || np > 6 ? 6 : 14, pw = (WS - gap * (np - 1)) / np, r = f.r;
    var pc = (np - 1) * (pw + gap);
    shown = f;
    function Ys(x) { return sb - x / f.top * SH; }
    if (f.hi) o.push('<rect class="nb" x="' + lerp(pc, 0, fan) + '" width="' + (WS - lerp(pc, 0, fan)) + '" y="' + Ys(f.hi) + '" height="' + Math.max(2, Ys(f.lo) - Ys(f.hi)) + '" opacity="' + .16 * fan + '"/>');
    f.pan.forEach(function (p, k) {
      var cur = k === np - 1, own = cur ? 1 : Math.max(0, Math.min(1, fan * 1.6 - (np - 2 - k) / np * .6));
      if (!cur && !own) return;
      var e = cur ? 1 : out(own), px = lerp(pc, k * (pw + gap), e), s = lerp(f.pos, p.s, e), mid = px + pw / 2;
      var cls = cur ? 'cur g-' + r.g : 'pri', real = Math.round(p.s);
      if (real < 0) {
        o.push('<g opacity="' + e + '"><rect class="mis" x="' + px + '" y="' + st + '" width="' + pw + '" height="' + SH + '"/><text class="dl" x="' + mid + '" y="' + (sb + 15) + '">no data</text></g>');
        return;
      }
      var x0 = X(s), x1 = Math.max(x0 + 1.5, X(s + 1));
      o.push('<path class="bm ' + cls + '" d="M' + x0 + ' ' + vb + 'L' + x1 + ' ' + vb + 'L' + (px + pw) + ' ' + st + 'L' + px + ' ' + st + 'Z"/>');
      o.push('<rect class="sl ' + cls + '" x="' + x0 + '" width="' + (x1 - x0) + '" y="' + (CT - 2) + '" height="' + (CH + VS + 2) + '"/>');
      var m2 = p.b.length, bw = pw / m2, hot = (m2 - 1) / 2, grow = cur ? Math.min(1, fan * 3) : e;
      p.b.forEach(function (x, q) {
        if (!x) return;
        var h = (sb - Ys(x)) * grow, on = q === hot;
        o.push('<rect class="' + (on ? 'hr ' + cls : 'cx') + '" x="' + (px + q * bw + .5) + '" width="' + Math.max(1, bw - 1) + '" y="' + (sb - h) + '" height="' + h + '"/>');
      });
      var d = at(Math.max(0, Math.min(n - 1, real))), val = p.b[hot];
      if (e > .6) {
        o.push('<g opacity="' + (cur ? 1 : (e - .6) / .4) + '"><text class="vl ' + cls + '" x="' + mid + '" y="' + (sb - (sb - Ys(val)) * grow - 7) + '">' + f1(val) + '</text>'
          + '<text class="dl ' + cls + '" x="' + mid + '" y="' + (sb + 15) + '">' + (pw < 62 ? d.getUTCDate() + ' ' + MON[d.getUTCMonth()] : dmy(d)) + '</text>'
          + '<text class="dl ' + cls + '" x="' + mid + '" y="' + (sb + 30) + '">' + hm(d) + '</text></g>');
      }
    });
    o.push('<line class="ax" x1="0" x2="' + WS + '" y1="' + sb + '" y2="' + sb + '"/>');
    o.push('<circle class="kn" cx="' + X(f.pos + .5) + '" cy="' + (CT - 2) + '" r="7"/>');
    gd.innerHTML = o.join('');
  }
  function words(r) {
    var a = answer(r);
    box.setAttribute('data-g', r.g);
    $('.iv-h').textContent = a.h;
    $('.iv-n').textContent = a.n || '';
    $('.iv-p').innerHTML = a.p;
    $('.iv-w').textContent = a.why || '';
    $('.iv-cmd').textContent = command(r);
  }
  function buttons(r) {
    var rg = $('input[type=range]'), dd = at(state.i);
    rg.value = state.i;
    rg.setAttribute('aria-valuetext', dmy(dd) + ' ' + hm(dd) + ', ' + f1(r.cur) + ' active sessions: ' + answer(r).h);
    svg.setAttribute('aria-label', 'Activity of the demo database, hour by hour over twelve weeks, with the picked hour and ' + CAD[state.cad].k + ' earlier windows enlarged below.');
    [].forEach.call(box.querySelectorAll('[data-cad]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-cad') === state.cad)); });
    [].forEach.call(box.querySelectorAll('[data-at]'), function (b) {
      b.setAttribute('aria-pressed', String(idx(b.getAttribute('data-at')) === state.i && b.getAttribute('data-c') === state.cad));
    });
  }

  /* ---- moving ---- */
  var raf = 0, timer = 0;
  function run(dur, step, done) {
    cancelAnimationFrame(raf);
    if (calm || document.hidden) { step(1); if (done) done(); return; }
    var t0 = performance.now();
    (function tick(t) {
      var k = Math.min(1, Math.max(0, (t - t0) / dur));
      step(k);
      if (k < 1) raf = requestAnimationFrame(tick); else if (done) done();
    })(t0);
  }
  function go(i, cad, how, dur) {
    i = Math.max(0, Math.min(n - 1, i)); cad = cad || state.cad;
    var turn = cad !== state.cad, from = shown;
    state.i = i; state.cad = cad;
    var to = frame(i, cad);
    if (turn) strip();
    buttons(to.r);
    if (how === 'cut') { cancelAnimationFrame(raf); paint(to, 1); words(to.r); box.classList.remove('busy'); return; }
    if (turn || how === 'fan') {
      box.classList.add('busy');
      var near = from && Math.abs(from.pos - i) > 0 ? from.pos : i;
      return run(dur || 900, function (k) {
        var f = to;
        if (near !== i && k < 1) { f = {}; for (var x in to) f[x] = to[x]; f.pos = lerp(near, i, out(Math.min(1, k * 2.5))); }
        paint(f, k);
      }, function () { words(to.r); box.classList.remove('busy'); });
    }
    if (how === 'glide') {
      box.classList.add('busy');
      return run(dur || 700, function (k) { paint(mix(from, to, ease(k)), 1); }, function () { words(to.r); box.classList.remove('busy'); });
    }
    words(to.r);                                   // step: a short slide, the words change at once
    run(dur || 160, function (k) { paint(mix(from, to, k), 1); });
  }
  function set(i, cad) { stop(); go(i, cad, 'cut'); }

  /* ---- walk through the release, hour by hour ---- */
  var pl = $('.iv-play'), P0 = idx('2026-09-08 12:00'), P1 = idx('2026-09-09 14:00');
  function stop() { if (!timer) return; clearTimeout(timer); timer = 0; pl.classList.remove('on'); pl.querySelector('span').textContent = pl.getAttribute('data-l'); }
  function play() {
    if (timer) return stop();
    pl.classList.add('on'); pl.querySelector('span').textContent = 'Pause';
    if (state.cad !== 'w' || state.i < P0 || state.i >= P1) go(P0, 'w', state.cad === 'w' ? 'glide' : 'fan', 600);
    (function next(wait) {
      timer = setTimeout(function () {
        if (state.i >= P1) return stop();
        go(state.i + 1, 'w', 'step', 230);
        var g = score(state.i, 'w').g;
        next(g === 'large' && score(state.i - 1, 'w').g !== 'large' ? 1500 : 330);   // rest where it turns
      }, wait);
    })(900);
  }

  /* ---- input ---- */
  box.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b === pl) return play();
    if (b.hasAttribute('data-cad')) { stop(); if (b.getAttribute('data-cad') !== state.cad) go(state.i, b.getAttribute('data-cad'), 'fan'); }
    else if (b.hasAttribute('data-at')) { stop(); go(idx(b.getAttribute('data-at')), b.getAttribute('data-c'), 'glide'); }
    else if (b.hasAttribute('data-go')) { stop(); go(state.i + Number(b.getAttribute('data-go')), null, 'step'); }
  });
  $('input[type=range]').max = n - 1;
  $('input[type=range]').addEventListener('input', function () { stop(); go(Number(this.value), null, 'step'); });

  var drag = false;
  function hourAt(e) { var q = svg.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor((e.clientX - q.left) / q.width * n))); }
  function hover(i) {
    if (i == null || drag) { gh.innerHTML = ''; return; }
    var r = score(i, state.cad), d = at(i), x = X(i + .5), end = x > W - 250, g = answer(r).h.toLowerCase();
    gh.innerHTML = '<line class="hl" x1="' + x + '" x2="' + x + '" y1="' + CT + '" y2="' + vb + '"/><circle class="hd" cx="' + x + '" cy="' + (cb - v[i] / mx * CH) + '" r="3.5"/>'
      + '<text class="ht" x="' + (end ? x - 8 : x + 8) + '" y="' + (CT + 14) + '"' + (end ? ' text-anchor="end"' : '') + '>' + dmy(d) + ' ' + hm(d) + ', ' + f1(v[i]) + ' sessions, <tspan class="g-' + r.g + '">' + g + '</tspan></text>';
  }
  var hit = svg.querySelector('.hit');
  hit.addEventListener('pointerdown', function (e) { drag = true; hit.setPointerCapture(e.pointerId); hover(null); set(hourAt(e)); box.classList.add('drag'); });
  hit.addEventListener('pointermove', function (e) { if (drag) set(hourAt(e)); else if (e.pointerType === 'mouse') hover(hourAt(e)); });
  hit.addEventListener('pointerleave', function () { hover(null); });
  ['pointerup', 'pointercancel'].forEach(function (t) { hit.addEventListener(t, function () { drag = false; box.classList.remove('drag'); }); });

  function size() {
    var w = $('.iv-plot').clientWidth;
    if (!w || w === W) return;
    W = w; narrow = W < 720; WS = narrow ? W : W * 0.655;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + (sb + SL));
    svg.setAttribute('height', sb + SL);
    svg.setAttribute('width', W);
    hit.setAttribute('width', W); hit.setAttribute('height', vb);
    curve();
    if (shown) go(state.i, null, 'cut');
  }
  window.addEventListener('resize', size);
  state.i = idx(box.getAttribute('data-start'));
  box.classList.add('on');
  size();
  words(score(state.i, state.cad));
  if (calm) go(state.i, null, 'cut');
  else { gs.classList.add('draw'); go(state.i, 'w', 'fan', 1300); }
  window.AWR_HERO = { score: score, answer: answer, idx: idx, set: set, state: state };
})();

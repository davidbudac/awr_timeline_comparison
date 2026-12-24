/*
 * "How it decides": drag the bars, watch the rule.  Same rule as the hero and
 * the report (policy line "DB time" in sql/lib/metric_policy.plsql: more than
 * 2 / 3 sigma, sigma at least 2% of the mean, at least 15% and 0.2 sessions, a
 * drop is an improvement).  CHANCE is conf_mod() in sql/lib/baseline_conf.plsql.
 */
(function () {
  var box = document.getElementById('lab');
  if (!box) return;
  var CHANCE = { 3: 23, 4: 17, 5: 14, 6: 12, 7: 11, 8: 10 }, MAX = 30, N = 9, C = 8;
  var SETS = {
    jump: { v: [13.1, 14.2, 12.8, 13.6, 14.4, 13.3, 13.9, 13.5, 21.8], t: 'Drag the last bar down and find the point where it stops being a finding.' },
    tiny: { v: [20, 20.2, 19.9, 20.1, 20, 19.8, 20.1, 20, 21.6], t: 'A very steady metric. Far outside its range, but only 8% up: nobody would notice.' },
    noisy: { v: [8.2, 15.1, 11.4, 19.2, 9.3, 16.4, 12.1, 18.3, 19.6], t: 'These weeks were all over the place, so a busy hour proves nothing.' },
    odd: { v: [10.1, 10.4, 9.8, 26, 10.1, 9.9, 10.2, 10.3, 15], t: 'One bad week hides the change. Click its label below the chart to leave it out.' }
  };
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var v = SETS.jump.v.slice(), out = {}, preset = 'jump', W = 0, H = 260, B = 246, T = 22, raf = 0, NS = 'http://www.w3.org/2000/svg';
  box.innerHTML = '<div class="lb-pre iv-pre" role="group" aria-label="Examples"><button type="button" data-s="jump">A real jump</button><button type="button" data-s="tiny">Steady, tiny move</button>'
    + '<button type="button" data-s="noisy">Noisy weeks</button><button type="button" data-s="odd">One odd week</button></div>'
    + '<div class="lb-m"><div><svg height="' + H + '"><rect class="band"/><line class="mu"/><g class="b"></g><line class="base" x1="0" y1="' + B + '" y2="' + B + '"/></svg><div class="lb-w"></div><p class="lb-t"></p></div>'
    + '<div class="lb-a" aria-live="polite"><p class="lb-h"></p><ul><li data-c="z"><b>Far from usual</b><span></span></li><li data-c="p"><b>Big enough to matter</b><span></span></li><li data-c="n"><b>Enough weeks to judge</b><span></span></li></ul></div></div>';
  function $(s) { return box.querySelector(s); }
  var svg = $('svg'), g = $('.b'), bars = [], i;
  for (i = 0; i < N; i++) {
    var e = document.createElementNS(NS, 'g');
    e.innerHTML = '<rect class="hit" y="0" height="' + H + '"/><rect class="r"/><rect class="grip" height="4" rx="2"/><text></text>';
    e.setAttribute('role', 'slider'); e.setAttribute('tabindex', '0'); e.setAttribute('aria-valuemin', '0'); e.setAttribute('aria-valuemax', String(MAX));
    e.setAttribute('aria-label', i === C ? 'This week' : (C - i) + (C - i === 1 ? ' week ago' : ' weeks ago'));
    e.setAttribute('data-i', i); g.appendChild(e); bars.push(e);
    var b = document.createElement(i === C ? 'span' : 'button');
    b.textContent = i === C ? 'now' : '\u2212' + (C - i) + 'w';
    if (i !== C) { b.type = 'button'; b.setAttribute('data-o', i); }
    $('.lb-w').appendChild(b);
  }

  function score() {
    var p = [], s = 0, q = 0, r = {};
    for (var k = 0; k < C; k++) if (!out[k]) p.push(v[k]);
    r.n = p.length; r.cur = v[C];
    p.forEach(function (x) { s += x; }); r.mu = r.n ? s / r.n : 0;
    p.forEach(function (x) { q += (x - r.mu) * (x - r.mu); });
    r.sd = r.n > 1 ? Math.max(Math.sqrt(q / (r.n - 1)), .02 * r.mu) : 0;
    r.z = r.sd ? (r.cur - r.mu) / r.sd : 0; r.d = r.cur - r.mu; r.pct = r.mu ? r.d / r.mu * 100 : 0;
    r.far = Math.abs(r.z) > 2; r.big = Math.abs(r.pct) >= 15 && Math.abs(r.d) >= .2; r.enough = r.n >= 3;
    r.g = !r.enough ? 'few' : !r.far ? 'ok' : !r.big ? 'small' : r.z < 0 ? 'low' : Math.abs(r.z) > 3 ? 'large' : 'moderate';
    return r;
  }
  var HEAD = { few: 'Too little history to score', ok: 'Normal', small: 'Normal, too small to matter', low: 'Improved', large: 'Large finding', moderate: 'Moderate finding' };
  function sg(x, d) { return (x >= 0 ? '+' : '\u2212') + Math.abs(x).toFixed(d); }
  function draw() {
    var r = score(), cw = W / N, k = (B - T) / MAX;
    if (!W) return;
    var lo = Math.max(0, r.mu - 2 * r.sd), hi = Math.min(MAX + 1, r.mu + 2 * r.sd), bd = $('.band'), mu = $('.mu');
    bd.setAttribute('width', W); bd.setAttribute('y', B - hi * k); bd.setAttribute('height', r.enough ? Math.max(2, (hi - lo) * k) : 0);
    mu.setAttribute('x2', W); mu.setAttribute('y1', B - r.mu * k); mu.setAttribute('y2', B - r.mu * k);
    bars.forEach(function (e, a) {
      var c = e.children, x = a * cw, y = B - v[a] * k;
      e.setAttribute('class', (a === C ? 'cur' : '') + (out[a] ? ' off' : ''));
      e.setAttribute('aria-valuenow', v[a].toFixed(1)); e.setAttribute('aria-valuetext', v[a].toFixed(1) + ' active sessions' + (out[a] ? ', left out' : ''));
      c[0].setAttribute('x', x); c[0].setAttribute('width', cw);
      c[1].setAttribute('x', x + 5); c[1].setAttribute('width', cw - 10); c[1].setAttribute('y', y); c[1].setAttribute('height', B - y);
      c[2].setAttribute('x', x + cw / 2 - 9); c[2].setAttribute('width', 18); c[2].setAttribute('y', y + 4);
      c[3].setAttribute('x', x + cw / 2); c[3].setAttribute('y', y - 6); c[3].textContent = v[a].toFixed(1);
    });
    box.setAttribute('data-g', r.g);
    $('.lb-h').textContent = HEAD[r.g];
    function li(n, ok, t) { var e = $('[data-c="' + n + '"]'); e.setAttribute('data-ok', ok ? '1' : '0'); e.querySelector('span').textContent = t; }
    li('z', r.enough && r.far, r.enough ? 'z = ' + sg(r.z, 1) + '. Past 2 counts, past 3 is large.' : 'Not scored.');
    li('p', r.big, sg(r.pct, 0) + '%, ' + sg(r.d, 1) + ' sessions. DB time needs 15% and 0.2.');
    li('n', r.enough, r.enough ? r.n + ' weeks. An unchanged metric still lands outside 2 sigma about ' + CHANCE[r.n] + '% of the time.' : r.n + ' of the 3 it needs.');
    $('.lb-t').textContent = preset === 'odd' && out[3] ? 'Without that week it is a finding. The report makes this test itself and says so under the verdict.' : preset ? SETS[preset].t : 'Drag any bar. Click a week\u2019s label to leave it out.';
    [].forEach.call(box.querySelectorAll('[data-s]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-s') === preset)); });
    [].forEach.call(box.querySelectorAll('[data-o]'), function (b) {
      var o = !!out[b.getAttribute('data-o')];
      b.setAttribute('aria-pressed', String(o)); b.title = o ? 'Put this week back' : 'Leave this week out';
      b.classList.toggle('hint', preset === 'odd' && b.getAttribute('data-o') === '3' && !o);
    });
  }
  function load(n) {
    var from = v.slice(), to = SETS[n].v, t0 = performance.now();
    preset = n; out = {}; cancelAnimationFrame(raf);
    if (calm || document.hidden) { v = to.slice(); return draw(); }
    (function tick(t) {
      var k = Math.min(1, Math.max(0, (t - t0) / 420)), e = 1 - Math.pow(1 - k, 3);
      v = to.map(function (x, a) { return k < 1 ? from[a] + (x - from[a]) * e : x; }); draw();
      if (k < 1) raf = requestAnimationFrame(tick);
    })(t0);
  }
  function put(a, x) { cancelAnimationFrame(raf); v[a] = Math.max(0, Math.min(MAX, Math.round(x * 10) / 10)); draw(); }
  box.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-s')) load(b.getAttribute('data-s'));
    else { var k = b.getAttribute('data-o'); out[k] = !out[k]; draw(); }
  });
  var held = null;
  function yv(e) { var q = svg.getBoundingClientRect(); return (B - (e.clientY - q.top) * H / q.height) / (B - T) * MAX; }
  g.addEventListener('pointerdown', function (e) {
    var b = e.target.closest('g[data-i]'); if (!b) return;
    held = Number(b.getAttribute('data-i')); g.setPointerCapture(e.pointerId); box.classList.add('drag'); put(held, yv(e));
  });
  g.addEventListener('pointermove', function (e) { if (held != null) put(held, yv(e)); });
  ['pointerup', 'pointercancel'].forEach(function (t) { g.addEventListener(t, function () { held = null; box.classList.remove('drag'); }); });
  g.addEventListener('keydown', function (e) {
    var a = Number(e.target.getAttribute('data-i')), d = { ArrowUp: .5, ArrowRight: .5, ArrowDown: -.5, ArrowLeft: -.5, PageUp: 3, PageDown: -3 }[e.key];
    if (!d) return;
    e.preventDefault(); put(a, v[a] + d);
  });
  function size() { var w = svg.parentNode.clientWidth; if (w && w !== W) { W = w; svg.setAttribute('width', W); $('.base').setAttribute('x2', W); draw(); } }
  window.addEventListener('resize', size);
  box.hidden = false; size();
  window.AWR_LAB = { score: score, load: load, put: put };
})();

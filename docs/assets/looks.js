/*
 * Home page: the demo report in its two looks, on one stage.  One switch picks
 * the look, one the place; the picture is wiped over by the other look, so the
 * eye stays on the spot.  Without JavaScript both looks stand below each other.
 * Pictures: docs/gen_shots.js, one screen each, all of the same size.
 */
(function () {
  var box = document.getElementById('looks-x');
  if (!box) return;
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var DEMO = 'examples/demo_busy_db_explorer';
  var LOOKS = [['tidy', 'Tidy'], ['classic', 'Classic']];
  /* place: its name, then per look the picture, the address in the demo, what to see (picture text, caption) */
  var PLACES = [
    { n: 'The answer' },                                    // as in the page's own markup
    { n: 'A finding', tidy: ['finding', '#f-IO', 'The row Physical I/O, opened: read I/O requests at 4.5 times the usual, and below it the statement, segment, file, wait events and metrics behind it, each with its change on the same scale. A panel beside it shows the figure in every window.',
      'A finding is a row. Open it, and the statement, table, file and waits behind it are rows too, on the same scale. The panel follows the row you point at.'],
      classic: ['classic_finding', '#f-io', 'The card Read I/O requests 4.5 times normal: 16.01 k per second, a bar for each of the five windows with Release 4.2 marked, and the segment, file, statement and two wait events beside it.',
      'A finding is a card: the value and its normal range, a bar for every window, and the evidence beside it.'] },
    { n: 'Week by week', tidy: ['windows', '#view=timeline', 'Timeline view: one column per window, active sessions by wait class on top, then the plan and the parameter that changed, then load and metrics with the change of each row.',
      'Timeline shows the same rows with one column per window, so you see since when.'],
      classic: ['classic_windows', '#view=timeline', 'Timeline view of the classic look: a grid with one column per window, a bar in every cell, the release marked above it, and the change against the prior mean on the right.',
      'One grid for load, waits, statements, storage and parameters, with a bar in every cell. Click a date to compare against that week.'] }
  ];
  var figs = {}, look = 'tidy', place = 0, run = [];
  LOOKS.forEach(function (l) {
    var f = figs[l[0]] = box.querySelector('[data-look="' + l[0] + '"]'), i = f.querySelector('img');
    PLACES[0][l[0]] = [i.getAttribute('src').replace(/^.*shot_|\.jpg$/g, ''), '', i.alt, f.querySelector('.lk-s').textContent];
  });

  var bar = document.createElement('div');
  bar.className = 'iv-bar';
  bar.innerHTML = '<div class="iv-seg lk-l" role="group" aria-label="Look">' + LOOKS.map(function (l) { return '<button type="button" data-l="' + l[0] + '">' + l[1] + '</button>'; }).join('') + '</div>'
    + '<div class="iv-pre" role="group" aria-label="Part of the report">' + PLACES.map(function (p, k) { return '<button type="button" data-p="' + k + '">' + p.n + '</button>'; }).join('') + '</div>';
  box.insertBefore(bar, box.firstChild);
  box.classList.add('live');

  function shot(name, dark) { return 'assets/shot_' + name + (dark ? '_dark' : '') + '.jpg'; }
  function seen(f) { return [].filter.call(f.querySelectorAll('img'), function (i) { return i.offsetParent; })[0]; }
  function ready(f) {                                      // the picture on show is there, or is taking too long
    var i = seen(f);
    return !i || !i.decode ? Promise.resolve() : Promise.race([i.decode().catch(function () {}), new Promise(function (r) { setTimeout(r, 1500); })]);
  }
  function fill() {
    LOOKS.forEach(function (l) {
      var f = figs[l[0]], d = PLACES[place][l[0]], a = f.querySelector('.screen'), href = DEMO + (l[0] === 'classic' ? '_classic' : '') + '.html' + d[1];
      [].forEach.call(f.querySelectorAll('img'), function (i) { i.alt = d[2]; i.src = shot(d[0], i.className === 'on-dark'); });
      a.href = href; f.querySelector('.btn').href = href;
      f.querySelector('.lk-s').textContent = d[3];
    });
  }
  function mark() {
    [].forEach.call(bar.querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-l') === look || b.getAttribute('data-p') === String(place))); });
    LOOKS.forEach(function (l) { var on = l[0] === look; figs[l[0]].classList.toggle('on', on); figs[l[0]].inert = !on; });
  }
  function stop() { run.splice(0).forEach(function (a) { a.cancel(); }); LOOKS.forEach(function (l) { figs[l[0]].classList.remove('was'); }); }
  function play(el, frames, ms) { var a = el.animate(frames, { duration: ms, easing: 'cubic-bezier(.45,0,.15,1)' }); run.push(a); return a; }

  var turn = 0;
  function pick(l, p) {
    if (l === look && p === place) return;
    var my = ++turn, swap = l !== look, old = figs[look], moved = p !== place, still = calm || document.hidden || !box.animate;
    stop();
    look = l; place = p;
    if (moved) fill();
    if (still) return mark();
    if (swap) old.classList.add('was');
    mark();
    var f = figs[look], s = f.querySelector('.screen'), t = f.querySelector('.lk-t');
    if (swap) s.style.visibility = 'hidden';
    ready(f).then(function () {
      s.style.visibility = '';
      if (my !== turn) return;
      play(t, [{ opacity: 0 }, { opacity: 1 }], 260);
      if (!swap) return play(s.querySelector('.on-dark').offsetParent ? s.querySelector('.on-dark') : s.querySelector('.on-light'), [{ opacity: .25 }, { opacity: 1 }], 240);
      /* Classic stands right of Tidy in the switch: each comes in from its own side */
      var right = look === 'classic';
      play(s, [{ clipPath: right ? 'inset(0 0 0 100%)' : 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], 620).onfinish = function () { old.classList.remove('was'); };
      edge.style.height = s.offsetHeight + 'px';
      play(edge, [{ opacity: 1, left: right ? '100%' : '0%' }, { opacity: 1, left: right ? '0%' : '100%' }], 620);
    });
  }
  var edge = document.createElement('i');
  edge.className = 'lk-e';
  box.querySelector('.lk-v').appendChild(edge);

  bar.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (b) pick(b.getAttribute('data-l') || look, b.hasAttribute('data-p') ? Number(b.getAttribute('data-p')) : place);
  });
  mark();

  /* #looks-classic, the address the other pages link to */
  function byHash() { if (location.hash === '#looks-classic') pick('classic', place); }
  window.addEventListener('hashchange', byHash);
  byHash();

  /* have the other pictures ready before they are asked for */
  if (window.IntersectionObserver) {
    var io = new IntersectionObserver(function (es) {
      if (!es[0].isIntersecting) return;
      io.disconnect();
      var i = seen(figs[look]), dark = !!i && i.className === 'on-dark';
      PLACES.forEach(function (p) { LOOKS.forEach(function (l) { new Image().src = shot(p[l[0]][0], dark); }); });
    }, { rootMargin: '200px' });
    io.observe(box);
  }
  window.AWR_LOOKS = { pick: pick, state: function () { return { look: look, place: place }; } };
})();

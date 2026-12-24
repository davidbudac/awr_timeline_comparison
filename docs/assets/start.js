/*
 * "Your first report": replay of the check for different databases, the
 * guided look at the report, and the band symbol you can drag.
 */
(function () {
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---- the check, line by line ---- */
  var rp = document.getElementById('replay');
  if (rp) {
    var tabs = [].slice.call(rp.querySelectorAll('[data-r]')), outs = [].slice.call(rp.querySelectorAll('.rp-o')), timer = 0;
    outs.forEach(function (o) {                    // one span per line, so lines can appear in turn
      var p = o.querySelector('pre');
      p.innerHTML = p.innerHTML.split('\n').map(function (l) { return '<span class="ln">' + (l || ' ') + '</span>'; }).join('');
    });
    var show = function (k, play) {
      clearTimeout(timer);
      tabs.forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-r') === k)); });
      outs.forEach(function (o) {
        var on = o.getAttribute('data-o') === k, ls = [].slice.call(o.querySelectorAll('.ln')), i = 0;
        o.classList.toggle('on', on);
        if (!on) return;
        if (!play || calm || document.hidden) { ls.forEach(function (l) { l.classList.add('in'); }); return; }
        ls.forEach(function (l) { l.classList.remove('in'); });
        (function next() {
          if (i >= ls.length) return;
          var l = ls[i++]; l.classList.add('in');
          timer = setTimeout(next, i === 1 ? 420 : /^\S/.test(l.textContent) ? 130 : 45);
        })();
      });
    };
    rp.classList.add('live');
    tabs.forEach(function (b) { b.addEventListener('click', function () { show(b.getAttribute('data-r'), true); }); });
    show('d8', false);
    if (!calm && window.IntersectionObserver) {
      var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { io.disconnect(); show('d8', true); } }, { threshold: .35 });
      io.observe(rp);
    }
  }

  /* ---- the guided look: a step lights up its place on the screenshot ---- */
  var tour = document.getElementById('tour');
  if (tour) {
    var scr = tour.querySelector('.screen'), sp = document.createElement('span'), items = [].slice.call(tour.querySelectorAll('li[data-box]')), kept = null;
    sp.className = 'spot'; scr.appendChild(sp); tour.classList.add('live');
    var light = function (li) {
      items.forEach(function (x) { x.classList.toggle('on', x === li); });
      scr.classList.toggle('lit', !!li);
      if (!li) return;
      var b = li.getAttribute('data-box').split(' ');
      sp.style.left = b[0] + '%'; sp.style.top = b[1] + '%'; sp.style.width = b[2] + '%'; sp.style.height = b[3] + '%';
    };
    items.forEach(function (li) {
      li.tabIndex = 0;
      li.addEventListener('mouseenter', function () { light(li); });
      li.addEventListener('focus', function () { light(li); });
      li.addEventListener('click', function () { kept = kept === li ? null : li; light(kept || li); });
    });
    tour.querySelector('ol').addEventListener('mouseleave', function () { light(kept); });
    tour.addEventListener('focusout', function (e) { if (!tour.contains(e.relatedTarget)) light(kept); });
  }

  /* ---- the band symbol ---- */
  var gl = document.getElementById('glyph');
  if (gl) {
    var svg = gl.querySelector('svg'), dot = gl.querySelector('.gd'), now = gl.querySelector('.gn'), say = gl.querySelector('.gs'), z = 6.1, drag = false;
    var set = function (x) {
      z = Math.max(-4, Math.min(8, Math.round(x * 10) / 10));
      var px = 10 + (z + 4) / 12 * 400, a = Math.abs(z), g = a <= 2 ? 'ok' : z < 0 ? 'low' : a > 3 ? 'large' : 'moderate';
      dot.setAttribute('cx', px); now.setAttribute('x', px); dot.setAttribute('class', 'gd ' + g);
      dot.setAttribute('aria-valuenow', z); dot.setAttribute('aria-valuetext', z + ' sigma');
      say.innerHTML = '<b class="' + g + '">' + { ok: 'Normal', low: 'Improved', large: 'Large', moderate: 'Moderate' }[g] + '</b> '
        + { ok: 'Inside the range of the earlier windows.', low: 'Below the usual range. For most metrics less is better.', large: 'More than 3 sigma above, if the move is also big enough to matter.', moderate: 'Between 2 and 3 sigma above, if the move is also big enough to matter.' }[g];
    };
    var from = function (e) { var q = svg.getBoundingClientRect(); set(((e.clientX - q.left) / q.width * 420 - 10) / 400 * 12 - 4); };
    dot.setAttribute('role', 'slider'); dot.setAttribute('tabindex', '0'); dot.setAttribute('aria-label', 'Current window'); dot.setAttribute('aria-valuemin', '-4'); dot.setAttribute('aria-valuemax', '8');
    svg.removeAttribute('role'); svg.classList.add('live');
    svg.addEventListener('pointerdown', function (e) { drag = true; svg.setPointerCapture(e.pointerId); from(e); });
    svg.addEventListener('pointermove', function (e) { if (drag) from(e); });
    ['pointerup', 'pointercancel'].forEach(function (t) { svg.addEventListener(t, function () { drag = false; }); });
    dot.addEventListener('keydown', function (e) { var d = { ArrowRight: .5, ArrowUp: .5, ArrowLeft: -.5, ArrowDown: -.5 }[e.key]; if (d) { e.preventDefault(); set(z + d); } });
    set(z);
  }
})();

/*
 * Fleet example: pick the hour, the databases re-sort worst first.  Invented
 * databases; the order is the console's own (unreachable first, then 10 per
 * large and 3 per moderate finding).
 */
(function () {
  var box = document.getElementById('fleet-x');
  if (!box) return;
  var ERR = 'No answer: ORA-12541, no listener', HRS = ['00', '01', '02', '03', '04', '05', '06', '07'];
  var DB = [                                   // hour: [worst finding, large, moderate]
    ['orders', { 2: ['User I/O waits \u00d72.6', 2, 1], 3: ['Physical reads \u00d75.4', 4, 1], 4: ['Physical reads \u00d72.1', 1, 1] }],
    ['billing', { 2: ['User I/O waits \u00d73.1', 2, 2], 3: ['User I/O waits \u00d72.8', 2, 1] }],
    ['warehouse', { 0: ['Redo generated +48%', 0, 1], 1: ['Redo generated +61%', 0, 2], 5: ['DB time +62%', 1, 1] }],
    ['crm', { 6: ['Hard parses \u00d74.0', 0, 1] }],
    ['hr', {}],
    ['reporting', { 4: ERR, 5: ERR }]
  ];
  var SAY = ['Only warehouse moved: its nightly load wrote more redo than usual.', 'Only warehouse moved.',
    'orders and billing went wrong in the same hour. Look at what they share: storage, network, host.', 'Still both at once: orders and billing.',
    'reporting stopped answering. orders is recovering.', 'reporting is still down. warehouse is slower than usual.', 'One moderate finding on crm.', 'Nothing moved on any database.'];
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches, h = 0, timer = 0;
  function sev(x) { return !x ? '' : x === ERR ? 'e' : x[1] ? 'l' : 'm'; }
  function rank(d) { var x = d[1][h]; return !x ? 0 : x === ERR ? 1e3 : 10 * x[1] + 3 * x[2]; }
  box.innerHTML = '<div class="fx-h" role="group" aria-label="Hour of the night"><span>Hour</span>' + HRS.map(function (x, i) { return '<button type="button" data-h="' + i + '" aria-label="' + x + ':00">' + x + '</button>'; }).join('') + '</div><div class="fx-b"></div><p class="fx-s" aria-live="polite"></p>';
  var body = box.querySelector('.fx-b'), rows = DB.map(function (d) {
    var e = document.createElement('div');
    e.className = 'fx-r';
    e.innerHTML = '<div class="fx-n"><b>' + d[0] + '</b><span></span></div>' + HRS.map(function (_, i) { return '<i data-h="' + i + '" class="' + sev(d[1][i]) + '"></i>'; }).join('');
    body.appendChild(e);
    return { d: d, e: e };
  });
  function show(n) {
    h = n;
    var was = rows.map(function (r) { return r.e.offsetTop; });
    rows.slice().sort(function (a, b) { return rank(b.d) - rank(a.d) || rows.indexOf(a) - rows.indexOf(b); }).forEach(function (r) { body.appendChild(r.e); });
    rows.forEach(function (r, i) {
      var x = r.d[1][h], dy = was[i] - r.e.offsetTop;
      r.e.className = 'fx-r ' + sev(x);
      r.e.querySelector('span').textContent = !x ? 'Nothing moved' : x === ERR ? x : x[0] + ', ' + x[1] + ' large, ' + x[2] + ' moderate';
      if (dy && !calm && r.e.animate) r.e.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.3,.7,.2,1)' });
    });
    [].forEach.call(box.querySelectorAll('[data-h]'), function (b) {
      var on = b.getAttribute('data-h') === String(h);
      if (b.tagName === 'BUTTON') b.setAttribute('aria-pressed', String(on)); else b.classList.toggle('on', on);
    });
    box.querySelector('.fx-s').textContent = SAY[h];
  }
  box.addEventListener('click', function (e) { var b = e.target.closest('[data-h]'); if (b) { clearTimeout(timer); show(Number(b.getAttribute('data-h'))); } });
  box.hidden = false;
  document.getElementById('fleet-s').hidden = true;
  show(calm ? 3 : 0);
  /* once, when it comes into view: from midnight to the hour two databases share */
  if (!calm && window.IntersectionObserver) {
    var io = new IntersectionObserver(function (es) {
      if (!es[0].isIntersecting) return;
      io.disconnect();
      (function next() { timer = setTimeout(function () { show(h + 1); if (h < 2) next(); }, 1100); })();
    }, { threshold: .6 });
    io.observe(box);
  }
  window.AWR_FLEET = { show: show };
})();

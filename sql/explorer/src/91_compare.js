/* The Compare panel: which window is Current, what it is compared with, and
   what is left out.  It hangs under the classic top bar, closed until the
   "Current ..." pill is clicked, and is put back after each PAGE.show().  A look
   with live = true (design tidy) stays on screen and updates itself instead.  The
   selection lives in the query part of the address, so a copied link or a
   reload opens the page on it. */
const COMPARE = (function () {
  const meta = window.AWR_META, T = PAGE.T, esc = HL.esc, HR = 3600, DAY = 86400, WEEK = 604800;
  const $ = (id) => document.getElementById(id);
  let w = null, sel = null, is_open = false, busy = false, base = null, base_key = '', note = '';
  let PRESETS = [], at_times = [], T0 = 0, T1 = 0, gap = HR, holes = [], ash = null;

  /* ---- texts ---- */
  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const day = (t) => Math.floor(t / DAY), dow = (d) => mod(d + 3, 7);
  const f_hm = (t) => strftime(t, '%H:%M'), f_iso = (t) => strftime(t, '%Y-%m-%d'), f_date = (t) => day_of(t) + ' ' + strftime(t, '%b'), f_day = (t) => strftime(t, '%a') + ' ' + f_date(t);
  const near = (x) => Math.abs(x - Math.round(x)) < 1e-6, num = (x) => String(Math.round(x * 1e4) / 1e4);
  /* 0.25 -> 15 minutes, 1 -> hour, 48 -> 2 days */
  function long(h) {
    const s = (n, u) => n === 1 ? u : n + ' ' + u + 's';
    return h < 1 ? s(+num(h * 60), 'minute') : near(h / 168) ? s(Math.round(h / 168), 'week') : near(h / 24) ? s(Math.round(h / 24), 'day') : s(+num(h), 'hour');
  }
  const len_txt = (h) => long(h).replace(/^(?=[a-z])/, '1 ');

  /* ---- the loaded history ---- */
  function history_of() {
    const all = new Set();
    for (const o of w.sn.values()) for (const x of o.exact) { const r = Math.round(x / 300) * 300; all.add(Math.abs(x - r) <= 150 ? r : Math.floor(x / 60) * 60); }
    at_times = [...all].sort((a, b) => a - b);
    T0 = at_times[0]; T1 = at_times[at_times.length - 1];
    const g = at_times.slice(1).map((t, i) => t - at_times[i]);
    gap = g.length ? median(g) : HR;
    holes = [];
    at_times.slice(1).forEach((t, i) => { if (t - at_times[i] > 1.6 * gap) holes.push([at_times[i], t]); });
    /* average active sessions per chart step and wait class */
    const t = T.ashm, B = Math.max(HR, Math.ceil((T1 - T0) / HR / 2400) * HR), b0 = Math.floor(T0 / B), n = Math.max(1, Math.ceil(T1 / B) - b0), by = new Map(), days = new Map();
    for (const s of t.segs) {
      const v = setdefault(by, t.groups[s.g][0], new Float64Array(n));
      for (let i = s.lo; i < s.hi; i++) {
        const b = Math.floor(t.t[i] * 60 / B) - b0, d = Math.floor(t.t[i] / 1440);
        if (b >= 0 && b < n) v[b] += t.n[i] * 10 / B;
        days.set(d, (days.get(d) || 0) + t.n[i] * 10 / DAY);
      }
    }
    const tot = new Float64Array(n);
    for (const v of by.values()) for (let i = 0; i < n; i++) tot[i] += v[i];
    ash = { B, t0: b0 * B, n, tot, days, cls: [...by.keys()].sort((a, b) => (b === 'CPU') - (a === 'CPU') || (a < b ? -1 : 1)).map((c) => ({ c, v: by.get(c) })), max: Math.max(...tot, 0.01), day_max: Math.max(...days.values(), 0.01) };
  }

  /* ---- presets and the first selection ---- */
  const same = (a, b) => ['end', 'win', 'step', 'n'].every((k) => Math.abs(a[k] - b[k]) < 1e-6);
  const full = (p) => ({ end: p.end, win: p.win, step: p.step, n: p.n, xw: [], xd: [], dow: [], top: meta.top_n, prof: meta.profile_days });
  function presets() {
    const O = meta.open, now = O.auto ? O.end : [...at_times].reverse().find((t) => t % HR === 0) || T1, mid = Math.floor(T1 / DAY) * DAY;
    /* AWR often keeps less than 8 weeks: no more windows than the history holds */
    const mk = (id, name, end, win, step, max, tail) => {
      const n = Math.max(1, Math.min(max, Math.floor((end - win * HR - T0 + 900) / (step * HR))));
      return { id, html: '<b>' + name + '</b> vs ' + tail(n), sel: { end, win, step, n } };
    };
    const wk = (n) => n === 1 ? 'last week' : 'last ' + n + ' weeks', dy = (n) => n === 1 ? 'the day before' : 'last ' + n + ' days';
    PRESETS = [mk('h4', 'Current hour', now, 1, 168, 4, wk), mk('d8', 'Entire day', mid, 24, 168, 8, wk), mk('h8', 'Current hour', now, 1, 168, 8, wk), mk('hd', 'Current hour', now, 1, 24, 28, dy),
      mk('dd', 'Entire day', mid, 24, 24, 14, (n) => n === 1 ? 'the day before' : 'each of the last ' + n + ' days'), mk('h24', 'Current hour', now, 1, 1, 24, (n) => 'the ' + n + ' before it')]
      .filter((p, i, a) => p.sel.end - p.sel.win * HR >= T0 - 900 && !a.slice(0, i).some((q) => same(p.sel, q.sel)));
  }
  function first() {
    const O = meta.open, asked = { end: O.end, win: O.win_h, step: O.step_h, n: O.n };
    if (!O.auto || !O.plain) {
      if (!PRESETS.some((p) => same(p.sel, asked))) PRESETS.unshift({ id: 'arg', html: '<b>As asked</b>: ' + len_txt(asked.win) + ' to ' + f_date(asked.end) + ' ' + f_hm(asked.end) + ', ' + asked.n + ' prior, every ' + long(asked.step), sel: asked });
      return Object.assign(full(asked), { req: O.req });
    }
    /* nothing asked: the current hour, against the first cadence that has 3 windows to score */
    for (const id of ['h4', 'hd', 'h24']) {
      const p = PRESETS.find((x) => x.id === id);
      if (p && world(full(p.sel)).valid_windows.filter((x) => x.week_offset > 0).length >= 3) {
        if (id !== 'h4') note = 'This history has fewer than 3 usable weeks for the current hour, so it is compared with ' + (id === 'hd' ? 'earlier days' : 'the hours before it') + '. Change it above.';
        return full(p.sel);
      }
    }
    return full(asked);
  }

  /* ---- the selection in the address ---- */
  function read_url(s) {
    const q = new URLSearchParams(location.search), nums = (k) => (q.get(k) || '').split(',').filter(Boolean).map(Number).filter((x) => !Number.isNaN(x));
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(q.get('end') || '');
    if (m) { s.end = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000; delete s.req; note = ''; }
    for (const [k, p] of [['win', 'len'], ['step', 'step'], ['n', 'n'], ['top', 'top']]) if (+q.get(p) > 0) s[k] = +q.get(p);
    if (q.has('profile')) s.prof = Math.max(0, +q.get('profile') || 0);
    s.xw = nums('xw'); s.dow = nums('dow');
    s.xd = (q.get('xd') || '').split(',').map((x) => Date.parse(x + 'T00:00:00Z') / 864e5).filter((x) => !Number.isNaN(x));
    return s;
  }
  function query() {
    const a = ['end=' + f_iso(sel.end) + 'T' + f_hm(sel.end), 'len=' + num(sel.win), 'step=' + num(sel.step), 'n=' + sel.n];
    if (sel.xw.length) a.push('xw=' + sel.xw.join(','));
    if (sel.xd.length) a.push('xd=' + sel.xd.map((d) => f_iso(d * DAY)).join(','));
    if (sel.dow.length) a.push('dow=' + sel.dow.join(','));
    if (sel.top !== meta.top_n) a.push('top=' + sel.top);
    if (sel.prof !== meta.profile_days) a.push('profile=' + sel.prof);
    return '?' + a.join('&');
  }

  /* ---- selection -> world ---- */
  const left_out = (s, k) => {
    if (s.xw.includes(k)) return 'picked';
    const b = s.end - k * s.step * HR;
    for (let d = day(b - s.win * HR); d <= day(b - 1); d++) { if (s.xd.includes(d)) return 'day'; if (s.dow.includes(dow(d))) return 'weekday'; }
    return null;
  };
  const world = (s) => new WORLD.World(meta, T, { end: s.end, requested: s.req, win_hours: s.win, step_hours: s.step, weeks_back: s.n, top_n: s.top, profile_days: s.prof,
    skip: new Set(range(1, s.n + 1).filter((k) => left_out(s, k))) });
  function norm(s) {
    s.win = Math.max(1 / 60, Math.min(s.win || 1, (T1 - T0) / HR || 1));
    s.step = Math.max(1 / 60, s.step || 1);
    s.n = Math.max(1, Math.min(Math.round(s.n) || 1, 400));
    s.end = Math.max(T0, Math.min(Math.round(s.end / 60) * 60, Math.max(T1, meta.open.end)));
    s.top = Math.max(1, Math.min(Math.round(s.top) || meta.top_n, 100));
    s.prof = Math.min(Math.round(s.prof) || 0, 60);
    s.xw = s.xw.filter((k) => k >= 1 && k <= s.n);
    return s;
  }
  /* a change of the comparison itself drops the picked windows (they are
     numbered by it); left-out days and weekdays stay.  One that arrives while
     another is computed runs after it, the last value of each field counts.
     The promise: the page shows it */
  let queued = null, waiters = [];
  const live = () => !!(window.IX.look && window.IX.look.live);
  function change(p) {
    const done = new Promise((r) => { waiters.push(r); });
    if (busy) { queued = Object.assign(queued || {}, p); return done; }
    const core = ['end', 'win', 'step', 'n'].some((k) => k in p && p[k] !== sel[k]);
    sel = norm(Object.assign({}, sel, { req: undefined }, core && !p.xw ? { xw: [] } : {}, p));
    note = '';
    busy = true;
    document.body.classList.add('ix-busy');
    const b = $('ix-toggle');
    if (b && !live()) b.firstChild.textContent = 'Computing';
    try { history.replaceState(null, '', location.pathname + query() + location.hash); } catch (e) { /* not on this address */ }
    setTimeout(render, live() ? 0 : 30);
    return done;
  }
  function render() {
    const f = document.activeElement && is_open && document.activeElement.id;
    let stays = live();
    w = world(sel);
    if (stays) try { window.IX.look.update(w); } catch (e) { if (window.console) console.error(e); stays = false; }
    if (!stays) PAGE.show(w);
    busy = false;
    document.body.classList.remove('ix-busy');
    if (stays) sync(); else mount();
    const q = queued, ws = waiters;
    queued = null; waiters = [];
    if (q) change(q).then(() => ws.forEach((r) => r())); else ws.forEach((r) => r());
    if (f && $(f)) $(f).focus({ preventScroll: true });
  }

  /* ---- the panel ---- */
  const SHELL = '<div class="ix-top"><h2 id="ix-h">Compare</h2><p id="ix-hist"></p></div>'
    + '<div class="ix-presets" id="ix-presets" role="group" aria-label="Presets"></div>'
    + '<div class="ix-form"><div class="ix-grp"><span class="ix-lab">Current window</span><label>ends <input type="date" id="ix-date"></label><label>at <select id="ix-hour"></select></label>'
    + '<label>length <select id="ix-len"></select></label><span class="ix-step"><button type="button" id="ix-prev" title="Move Current one window earlier">&#8592;</button>'
    + '<button type="button" id="ix-next" title="Move Current one window later">&#8594;</button><button type="button" id="ix-latest" title="Jump to the newest snapshot">Latest</button></span></div>'
    + '<div class="ix-grp"><span class="ix-lab">Baseline</span><label><input type="number" id="ix-n" min="1" max="400" step="1"> prior windows,</label><label>one every <input type="number" id="ix-stepn" min="0.01" max="999" step="any">'
    + '<select id="ix-stepu" aria-label="Unit"><option value="1">hours</option><option value="24">days</option><option value="168">weeks</option></select></label></div>'
    + '<div class="ix-grp"><span class="ix-lab">Report</span><label>rows per table <select id="ix-top"></select></label><label>day profile <select id="ix-prof"></select></label></div></div>'
    + '<div class="ix-histo"><div class="ix-legend" id="ix-legend"></div><div class="ix-chart" id="ix-chart"><canvas id="ix-canvas"></canvas><div class="ix-flags" id="ix-flags"></div><div class="ix-tip" id="ix-tip" hidden></div></div>'
    + '<div class="ix-weeks" id="ix-weeks"></div><div class="ix-days" id="ix-days"></div>'
    + '<p class="ix-hint">Click the chart to move Current there. Click a day or a week to leave it out of the baseline; click again to bring it back.</p></div>'
    + '<div class="ix-dow"><span class="ix-lab">Leave out weekdays</span><span id="ix-dow"></span><span class="ix-dow-note" id="ix-dow-note"></span></div>'
    + '<div class="ix-base" id="ix-base"></div>';
  function mount() {
    const bar = $('topbar'), win = bar && bar.querySelector('.win');
    if (!win) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'ix-toggle'; b.setAttribute('aria-controls', 'ix-compare'); b.title = 'Change the Current window and the baseline';
    b.innerHTML = '<span></span><svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const out = w.windows.filter((x) => x.left_out).length;
    if (out) win.insertAdjacentHTML('beforeend', '<span class="ix-exn">' + out + ' left out</span>');
    win.append(b);
    win.classList.add('ix-pill');
    win.onclick = () => toggle(!is_open);
    const p = document.createElement('section');
    p.id = 'ix-compare'; p.className = 'ix-panel'; p.setAttribute('aria-labelledby', 'ix-h'); p.hidden = true;
    bar.after(p);
    if (note) { const u = $('narrative-slot'); if (u) { u.insertAdjacentHTML('afterbegin', '<li class="ix-note"><span><b>Opened on another comparison:</b> ' + esc(note) + '</span></li>'); u.hidden = false; } }
    toggle(is_open, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && is_open && $('ix-compare').contains(document.activeElement)) { toggle(false); $('ix-toggle').focus(); } });
    window.addEventListener('resize', () => { if (is_open) chart(); });
    new MutationObserver(() => { if (is_open) chart(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }
  /* the page stayed: only what names the comparison is new */
  function sync() {
    const b = $('ix-toggle'), old = document.querySelector('.ix-exn'), out = w.windows.filter((x) => x.left_out).length;
    if (old) old.remove();
    if (out) b.insertAdjacentHTML('beforebegin', '<span class="ix-exn">' + out + ' left out</span>');
    if (is_open) fill();
  }
  function toggle(on, quiet) {
    const p = $('ix-compare'), b = $('ix-toggle');
    is_open = on;
    b.setAttribute('aria-expanded', on);
    b.firstChild.textContent = on ? 'Done' : 'Change';
    $('topbar').querySelector('.win').classList.toggle('ix-on', on);
    p.hidden = !on;
    if (!on) return;
    if (!p.firstChild) { p.innerHTML = SHELL; wire(); }
    fill();
    if (!quiet && window.scrollY > 0) window.scrollTo({ top: 0 });
  }
  const opts = (xs, v, txt) => xs.map((x) => '<option value="' + x + '"' + (Math.abs(x - v) < 1e-6 ? ' selected' : '') + '>' + txt(x) + '</option>').join('');
  function fill() {
    $('ix-hist').innerHTML = 'The file holds every AWR snapshot from ' + f_day(T0) + ' to ' + f_day(T1) + ' ' + f_hm(T1) + '. Changing anything here recomputes the whole report in the browser; the database is not asked again.';
    $('ix-presets').innerHTML = PRESETS.map((p) => '<button type="button" id="ix-p-' + p.id + '" data-p="' + p.id + '" aria-pressed="' + same(p.sel, sel) + '">' + p.html + '</button>').join('');
    const d = $('ix-date'), d0 = day(sel.end - 1) * DAY;
    /* a window ending at midnight belongs to the day before: 24:00 */
    d.value = f_iso(d0); d.min = f_iso(T0); d.max = f_iso(T1);
    let hs = at_times.filter((t) => t > d0 && t <= d0 + DAY);
    if (!hs.includes(sel.end)) hs = hs.concat(sel.end).sort((a, b) => a - b);
    $('ix-hour').innerHTML = opts(hs, sel.end, (t) => t === d0 + DAY ? '24:00' : f_hm(t));
    $('ix-len').innerHTML = opts(sorted(new Set([gap / HR, 0.5, 1, 2, 3, 4, 6, 8, 12, 24, 48, 168, sel.win].filter((x) => x === sel.win || (x * HR >= gap * 0.99 && x * HR <= T1 - T0)))), sel.win, len_txt);
    $('ix-n').value = sel.n;
    const u = near(sel.step / 168) ? 168 : near(sel.step / 24) ? 24 : 1;
    $('ix-stepn').value = +num(sel.step / u); $('ix-stepu').value = u;
    $('ix-top').innerHTML = opts(sorted(new Set([5, 10, 15, 20, 30, meta.top_n, sel.top])), sel.top, String);
    $('ix-prof').innerHTML = opts(sorted(new Set([0, 7, 14, 28, meta.profile_days, sel.prof])), sel.prof, (x) => x ? 'last ' + x + ' days' : 'off');
    $('ix-prev').disabled = sel.end - 2 * sel.win * HR < T0 - 900;
    $('ix-next').disabled = sel.end + sel.win * HR > T1 + 900;
    $('ix-latest').disabled = sel.end >= T1;
    legend(); strip(); baseline(); chart();
  }

  /* ---- history chart ---- */
  const css = (n) => getComputedStyle(document.body).getPropertyValue(n).trim();
  const WC = { 'CPU': '--wc-cpu', 'Scheduler': '--wc-sched', 'User I/O': '--wc-userio', 'System I/O': '--wc-sysio', 'Concurrency': '--wc-concurrency', 'Application': '--wc-application', 'Commit': '--wc-commit',
    'Configuration': '--wc-config', 'Administrative': '--wc-admin', 'Network': '--wc-network', 'Queueing': '--wc-queue', 'Cluster': '--wc-cluster', 'Other': '--wc-other' };
  const color = (c) => css(WC[c] || '--wc-other') || (window.AWR_WAIT_COLORS || {})[c] || '#888888';
  const PAD = { l: 44, r: 12, t: 24, b: 22 };
  const frac = (t) => (Math.max(T0, Math.min(T1, t)) - T0) / (T1 - T0 || 1);
  function legend() {
    $('ix-legend').innerHTML = ash.cls.map((s) => '<span><i style="--c:' + color(s.c) + '"></i>' + esc(s.c) + '</span>').join('')
      + '<span class="ix-lg-w"><span><i class="ix-k-cur"></i>Current</span><span><i class="ix-k-pri"></i>prior window</span><span><i class="ix-k-out"></i>left out or skipped</span>'
      + (holes.length ? '<span><i class="ix-k-nodata"></i>no snapshots</span>' : '') + '</span>';
  }
  function draw_base(W, H, dpr) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
    c.width = W * dpr; c.height = H * dpr; g.scale(dpr, dpr);
    const raw = ash.max / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p, st = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p, top = Math.ceil(ash.max / st) * st;
    const X = (t) => PAD.l + frac(t) * pw, Y = (v) => PAD.t + ph - v / top * ph, muted = css('--muted');
    g.font = '11px ' + getComputedStyle(document.body).fontFamily; g.textBaseline = 'middle'; g.textAlign = 'right';
    for (let v = 0; v <= top * 1.0001; v += st) {
      const y = Math.round(Y(v)) + 0.5;
      g.strokeStyle = css('--line-soft'); g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(W - PAD.r, y); g.stroke();
      g.fillStyle = muted; g.fillText(num(v), PAD.l - 8, y);
    }
    g.save(); g.translate(10, PAD.t + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText('AAS', 0, 0); g.restore();
    const acc = new Float64Array(ash.n), x_at = range(ash.n + 1).map((i) => X(ash.t0 + i * ash.B));
    for (const s of ash.cls) {
      g.beginPath(); g.moveTo(x_at[0], Y(acc[0]));
      for (let i = 0; i < ash.n; i++) { g.lineTo(x_at[i], Y(acc[i])); g.lineTo(x_at[i + 1], Y(acc[i])); }
      for (let i = ash.n - 1; i >= 0; i--) { acc[i] += s.v[i]; g.lineTo(x_at[i + 1], Y(acc[i])); g.lineTo(x_at[i], Y(acc[i])); }
      g.closePath(); g.fillStyle = color(s.c); g.fill();
    }
    g.fillStyle = css('--skip'); g.globalAlpha = 0.16;
    for (const [a, b] of holes) g.fillRect(X(a), PAD.t, X(b) - X(a), ph);
    g.globalAlpha = 1; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillStyle = muted;
    for (let d = Math.ceil(T0 / DAY); d * DAY <= T1; d++) if (dow(d) === 0) {
      const x = X(d * DAY);
      g.strokeStyle = css('--hairline'); g.beginPath(); g.moveTo(Math.round(x) + 0.5, PAD.t + ph); g.lineTo(Math.round(x) + 0.5, PAD.t + ph + 5); g.stroke();
      if (x > PAD.l + 14 && x < W - PAD.r - 14) g.fillText(f_date(d * DAY), x, PAD.t + ph + 7);
    }
    return c;
  }
  function hatch(g, col) {
    const p = document.createElement('canvas'), q = p.getContext('2d');
    p.width = p.height = 6; q.strokeStyle = col; q.lineWidth = 1.2;
    q.beginPath(); for (const o of [-4, 2, 8]) { q.moveTo(o - 3, 9); q.lineTo(o + 9, -3); } q.stroke();
    return g.createPattern(p, 'repeat');
  }
  const marks = () => (window.AWR_MARKERS || []).map((m) => { const x = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/.exec(m.t); return x ? [Date.UTC(+x[1], +x[2] - 1, +x[3], +x[4], +x[5]) / 1000, m.label] : null; })
    .filter((m) => m && m[0] >= T0 && m[0] <= T1).sort((a, b) => a[0] - b[0]);
  function chart() {
    const box = $('ix-chart'), cv = $('ix-canvas'), W = box.clientWidth, H = box.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!W) return;
    const key = W + 'x' + H + '@' + dpr + (document.body.classList.contains('dark') ? 'd' : 'l');
    if (key !== base_key) { base = draw_base(W, H, dpr); base_key = key; }
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'), pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b, X = (t) => PAD.l + frac(t) * pw;
    g.drawImage(base, 0, 0); g.scale(dpr, dpr);
    const acc = css('--acc'), skip = css('--skip'), tiled = sel.step <= sel.win || w.windows.length > 30, pat = hatch(g, skip);
    for (const x of [...w.windows].reverse()) {
      if (x.win_end_ts < T0 || x.win_start_ts > T1) continue;
      const a = X(x.win_start_ts), b = X(x.win_end_ts), ww = Math.max(3, b - a), x0 = (a + b) / 2 - ww / 2;
      if (x.week_offset === 0) {
        g.fillStyle = acc; g.globalAlpha = 0.24; g.fillRect(x0, PAD.t, ww, ph); g.globalAlpha = 1; g.fillRect(x0, PAD.t + ph, ww, 3);
        const xc = x0 + ww / 2; g.beginPath(); g.moveTo(xc - 6, PAD.t - 9); g.lineTo(xc + 6, PAD.t - 9); g.lineTo(xc, PAD.t); g.closePath(); g.fill();
      } else if (!x.valid) {
        g.fillStyle = pat; g.globalAlpha = tiled ? 0.4 : 0.6; g.fillRect(x0, PAD.t, ww, ph); g.globalAlpha = 1;
        if (!tiled) { g.strokeStyle = skip; g.setLineDash([3, 2]); g.strokeRect(x0 + 0.5, PAD.t + 0.5, ww - 1, ph - 1); g.setLineDash([]); }
      } else {
        g.fillStyle = css('--ink');
        if (!tiled) { g.globalAlpha = 0.09; g.fillRect(x0, PAD.t, ww, ph); }
        g.globalAlpha = 0.6; g.fillRect(x0 + (tiled ? 1 : 0), PAD.t - 3, Math.max(1, ww - (tiled ? 2 : 0)), 3); g.globalAlpha = 1;
      }
    }
    const ms = marks();
    g.strokeStyle = css('--mk'); g.globalAlpha = 0.55;
    for (const [t] of ms) { const x = Math.round(X(t)) + 0.5; g.beginPath(); g.moveTo(x, 18); g.lineTo(x, PAD.t + ph); g.stroke(); }
    g.globalAlpha = 1;
    $('ix-flags').innerHTML = ms.map(([t, l]) => '<span' + (frac(t) > 0.86 ? ' class="ix-r"' : '') + ' style="left:' + (frac(t) * 100).toFixed(3) + '%">' + esc(l) + '</span>').join('');
  }
  const time_of = (e) => { const r = $('ix-chart').getBoundingClientRect(); return T0 + Math.max(0, Math.min(1, (e.clientX - r.left - PAD.l) / (r.width - PAD.l - PAD.r))) * (T1 - T0); };
  /* the window the chart is clicked on: whole window lengths from the present one */
  function moved(t) {
    const L = sel.win * HR, e = sel.end - Math.floor((sel.end - t) / L) * L;
    return e > T1 + 900 ? e - L : e - L < T0 - 900 ? e + L : e;
  }

  /* ---- days, weeks, weekdays ---- */
  function strip() {
    const has_ = new Set(), cur = new Set(), d1 = day(T1 - 1), off = (d) => sel.xd.includes(d) || sel.dow.includes(dow(d)), pct = (d) => frac(d * DAY) * 100;
    for (const x of w.windows) if (x.valid) for (let d = day(x.win_start_ts); d <= day(x.win_end_ts - 1); d++) (x.week_offset ? has_ : cur).add(d);
    let ds = '', ws = '';
    for (let d = day(T0); d <= d1; d++) {
      const o = off(d), a = ash.days.get(d) || 0, h = a / ash.day_max, l = pct(d), r = pct(d + 1);
      ds += '<button type="button" id="ix-d-' + d + '" data-d="' + d + '" class="' + (o ? 'ix-off ' : '') + (cur.has(d) ? 'ix-has ix-cur ' : has_.has(d) ? 'ix-has ' : '') + (dow(d) > 4 ? 'ix-we ' : '') + (h > 0.55 && !o ? 'ix-dk' : '')
        + '" style="left:' + l.toFixed(3) + '%;width:' + (r - l).toFixed(3) + '%;--h:' + (0.12 + 0.88 * h).toFixed(3) + '" aria-pressed="' + o + '" title="' + f_day(d * DAY) + ' &middot; ' + HL.fmt_num(a) + ' AAS mean' + (o ? ' &middot; left out of the baseline' : '')
        + '"><span>' + ((r - l) * $('ix-days').clientWidth > 1500 ? day_of(d * DAY) : '') + '</span></button>';
      if (dow(d) === 0 || d === day(T0)) {
        const e = Math.min(d + 7 - dow(d), d1 + 1), all = range(d, e).every((x) => sel.xd.includes(x));
        ws += '<button type="button" id="ix-w-' + d + '" data-w="' + d + '" data-e="' + e + '" aria-pressed="' + all + '" class="' + (all ? 'ix-off' : '') + '" style="left:' + l.toFixed(3) + '%;width:' + (pct(e) - l).toFixed(3)
          + '%" title="Leave the week of ' + f_date(d * DAY) + ' out of the baseline">' + (pct(e) - l > 5 ? 'Week of ' + f_date(d * DAY) : '&nbsp;') + '</button>';
      }
    }
    $('ix-days').innerHTML = ds; $('ix-weeks').innerHTML = ws;
    const weekly = near(sel.step / 168) && sel.win <= 24;
    $('ix-dow').innerHTML = DOW.map((n, i) => '<button type="button" id="ix-dw-' + i + '" data-dow="' + i + '" aria-pressed="' + sel.dow.includes(i) + '"' + (weekly && !sel.dow.includes(i) ? ' disabled' : '') + '>' + n + '</button>').join('');
    $('ix-dow-note').textContent = weekly ? 'Every window of a weekly cadence falls on the same weekday.' : '';
  }
  function baseline() {
    const why = { picked: 0, day: 0, weekday: 0 }, pr = w.windows.slice(1), used = pr.filter((x) => x.valid).length;
    for (const x of pr) if (x.left_out) why[left_out(sel, x.week_offset)]++;
    const out = why.picked + why.day + why.weekday, parts = [why.picked && why.picked + ' picked', why.day && why.day + ' on a left-out day', why.weekday && why.weekday + ' on a left-out weekday'].filter(Boolean);
    const sk = pr.length - used - out;
    $('ix-base').innerHTML = '<div class="ix-sum"><span>Baseline: <b>' + used + ' of ' + pr.length + '</b> prior window' + (pr.length === 1 ? '' : 's') + ' used</span>'
      + (out ? '<span class="ix-warn">' + out + ' left out by you (' + parts.join(', ') + ')</span>' : '') + (sk ? '<span>' + sk + ' skipped: no usable snapshots</span>' : '')
      + (used < 3 ? '<span class="ix-warn">3 are needed to score</span>' : '') + '<span class="ix-foot">'
      + (sel.xw.length || sel.xd.length || sel.dow.length ? '<button type="button" id="ix-clear">Bring all back</button>' : '')
      + '<button type="button" id="ix-link" title="Copy the address: the file opens on this comparison">Copy link</button><button type="button" id="ix-close">Done</button></span></div>'
      + '<div class="ix-chips" role="group" aria-label="Prior windows; click one to leave it out">' + pr.map((x) => {
        const k = x.week_offset, y = x.left_out ? left_out(sel, k) : null;
        return '<button type="button" id="ix-x-' + k + '" data-k="' + k + '" aria-pressed="' + (y !== null) + '"' + ((y && y !== 'picked') || (!x.valid && !y) ? ' disabled' : '') + ' title="'
          + (y === 'picked' ? 'Left out; click to bring it back' : y ? 'On a left-out ' + y : x.valid ? 'Click to leave this window out of the baseline' : 'Skipped: ' + esc(x.skip_reason || 'no usable snapshots')) + '">'
          + (sel.step < 24 ? f_day(x.win_start_ts) + ' ' + f_hm(x.win_start_ts) : f_day(x.win_start_ts)) + '</button>';
      }).join('') + '</div>';
  }

  /* ---- clicks ---- */
  const flip = (xs, v) => xs.includes(v) ? xs.filter((x) => x !== v) : sorted([...xs, v]);
  function copy() {
    const url = location.href.split(/[?#]/)[0] + query() + location.hash, b = $('ix-link'), done = () => { b.textContent = 'Copied'; setTimeout(() => { if (b.isConnected) b.textContent = 'Copy link'; }, 1800); };
    const old = () => { const t = document.createElement('textarea'); t.value = url; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select(); try { document.execCommand('copy'); done(); } finally { t.remove(); } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, old); else old();
  }
  function wire() {
    const p = $('ix-compare'), v = (id) => +$(id).value;
    p.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      const d = b.dataset;
      if (d.p) change(Object.assign({}, PRESETS.find((x) => x.id === d.p).sel));
      else if (d.d) change({ xd: flip(sel.xd, +d.d) });
      else if (d.w) { const ds = range(+d.w, +d.e), all = ds.every((x) => sel.xd.includes(x)); change({ xd: sorted(new Set(all ? sel.xd.filter((x) => !ds.includes(x)) : sel.xd.concat(ds))) }); }
      else if (d.dow) change({ dow: flip(sel.dow, +d.dow) });
      else if (d.k) change({ xw: flip(sel.xw, +d.k) });
      else if (b.id === 'ix-prev') change({ end: sel.end - sel.win * HR });
      else if (b.id === 'ix-next') change({ end: sel.end + sel.win * HR });
      else if (b.id === 'ix-latest') change({ end: T1 });
      else if (b.id === 'ix-clear') change({ xw: [], xd: [], dow: [] });
      else if (b.id === 'ix-link') copy();
      else if (b.id === 'ix-close') { toggle(false); $('ix-toggle').focus(); }
    });
    p.addEventListener('change', (e) => {
      const id = e.target.id;
      if (id === 'ix-date') {
        const d0 = Date.parse(e.target.value + 'T00:00:00Z') / 1000;
        if (Number.isNaN(d0)) return;
        /* the same time of that day, or the closest snapshot */
        const want = d0 + sel.end - day(sel.end - 1) * DAY;
        change({ end: min_by(at_times, (t) => Math.abs(t - want)) });
      } else if (id === 'ix-hour') change({ end: v(id) });
      else if (id === 'ix-len') change({ win: v(id) });
      else if (id === 'ix-n') change({ n: v(id) });
      else if (id === 'ix-stepn' || id === 'ix-stepu') change({ step: v('ix-stepn') * v('ix-stepu') });
      else if (id === 'ix-top') change({ top: v(id) });
      else if (id === 'ix-prof') change({ prof: v(id) });
    });
    const c = $('ix-chart'), tip = $('ix-tip');
    c.addEventListener('click', (e) => change({ end: moved(time_of(e)) }));
    c.addEventListener('mouseleave', () => { tip.hidden = true; });
    c.addEventListener('mousemove', (e) => {
      const t = time_of(e), i = Math.max(0, Math.min(ash.n - 1, Math.floor((t - ash.t0) / ash.B))), r = c.getBoundingClientRect(), x = e.clientX - r.left;
      tip.innerHTML = '<b>' + f_day(ash.t0 + i * ash.B) + ' ' + f_hm(ash.t0 + i * ash.B) + '</b> &middot; ' + HL.fmt_num(ash.tot[i]) + ' AAS<br>'
        + ash.cls.filter((s) => s.v[i] > 0).sort((a, b) => b.v[i] - a.v[i]).slice(0, 4).map((s) => '<i style="--c:' + color(s.c) + '"></i>' + esc(s.c) + ' ' + HL.fmt_num(s.v[i])).join('<br>');
      tip.hidden = false;
      tip.style.left = (x > r.width / 2 ? x - tip.offsetWidth - 14 : x + 14) + 'px';
    });
  }

  async function start() {
    try {
      await PAGE.load();
      w = new WORLD.World(meta, T, { end: meta.open.end, win_hours: 1, step_hours: 1, weeks_back: 1 });
      if (!w.sn.size) throw new Error('AWR holds no snapshots for this database');
      history_of(); presets();
      sel = norm(read_url(first()));
      render();
    } catch (e) { AWR_Z.fail(e); }
  }
  return { start, change, world, left_out, get hist() { return { T0, T1, gap, ash }; }, get state() { return { sel, w, open: is_open }; } };
})();
window.IX = { PAGE, COMPARE, WORLD, mods };
if (document.readyState === 'complete') COMPARE.start(); else window.addEventListener('load', () => setTimeout(COMPARE.start, 0));

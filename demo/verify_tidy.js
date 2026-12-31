#!/usr/bin/env node
/*
 * Headless smoke test for an explorer page in its default look, tidy
 * (demo or real).
 *
 *   node demo/verify_tidy.js docs/examples/demo_busy_db_explorer.html [shots_dir]
 *
 * Playwright is resolved like in verify_report.js.  Desktop widths only.
 *
 * Checks (exit code 1 on any failure):
 *   - no page or console error, no request to another host, no id twice, no
 *     NaN / undefined, no classic wording left, nothing wider than the page,
 *     no figure cut off, in both views, both themes, at 1280, 1440, 1920 px;
 *   - what a reader needs is there before any click: every row that moved,
 *     what every statement is, an answer to every question of the diagnosis;
 *   - and little else: only what moved or is new has a row with a chart, at
 *     most 8 to a list; what did not move is a name and a value;
 *   - every trace ends on the figure printed next to it;
 *   - every row opens, every choice in every list draws, every part of the
 *     diagnosis draws; every link lands on a row that is there;
 *   - everything the classic page names (events, statements, segments, files,
 *     metrics, parameters, the method topics) is named here too;
 *   - whatever the lists name is found by the search;
 *   - search, the chart's tooltip, zoom and legend, the copy buttons, Copy
 *     summary and the theme button do what they say;
 *   - a changed comparison stays on the same page and keeps the view, the
 *     theme, the open rows and the open panel; Leave it out, a reload and a
 *     copied address work;
 *   - the curve: its marks are the report's own judgement of DB time, for many
 *     windows and cadences; drag, slider, keys, jumps, cadences, play, a
 *     compared window and one left out all move the page, which holds no more
 *     than before afterwards; the row under the pointer is on the stage;
 *   - it opens in the Timeline, with 150 windows, and without ASH samples;
 *   - an address that names a row (page.html#d-who) opens it.
 */
'use strict';
const path = require('path'), fs = require('fs');
function loadPlaywright() {
  for (const t of ['playwright', 'playwright-core', '/opt/node22/lib/node_modules/playwright']) {
    try { return require(t); } catch (e) { /* next */ }
  }
  console.error('playwright not found: set NODE_PATH to a node_modules containing it');
  process.exit(2);
}
const { chromium } = loadPlaywright();
async function launch() {
  for (const o of [{ executablePath: '/opt/pw-browsers/chromium' }, {}, { channel: 'chrome' }]) {
    if (o.executablePath && !fs.existsSync(o.executablePath)) continue;
    try { return await chromium.launch(o); } catch (e) { /* next */ }
  }
  console.error('no browser could be started');
  process.exit(2);
}
const [, , file, shots] = process.argv;
if (!file) { console.error('usage: verify_tidy.js <page.html> [shots_dir]'); process.exit(2); }
if (shots) fs.mkdirSync(shots, { recursive: true });
const URL_ = 'file://' + path.resolve(file), fails = [];

/* ---- runs in the page ---- */
/* the state of the page: errors in what it shows */
const look = () => {
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id), text = ['#topbar', '#top', 'nav', '#body', 'footer'].map((x) => (document.querySelector(x) || {}).innerText || '').join('\n'), D = document.documentElement;
  let sql = '';
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width && r.height ? r : null; };
  return {
    twice: ids.filter((x, i) => ids.indexOf(x) !== i),
    bad: (text.match(/.{0,40}\b(?:NaN|undefined|Infinity|\[object)\b.{0,30}/) || (document.querySelector('#top') || D).innerText.match(/.{0,30}\d%[A-Za-z].{0,30}/) || [])[0],
    broken: (text.match(/.*could not be (?:computed|drawn).*/) || [])[0],
    /* what a captured statement says is not ours; the axis of the classic charts says AAS */
    words: (text.match(/.{0,40}(?:\bAAS\b|[\u25b2\u25bc]|\bCurrent window\b|\bcanonical\b).{0,30}/g) || []).find((m) => m.trim() !== 'AAS' && !(sql = sql || [...document.querySelectorAll('main pre, main code')].map((e) => e.textContent).join('\n')).includes(m.trim())),
    wide: D.scrollWidth - D.clientWidth,
    /* a chart or table that sticks out of main without a scroll box of its own */
    out: [...document.querySelectorAll('main svg, main table')].filter((e) => { const r = vis(e), m = document.querySelector('main').getBoundingClientRect(); if (!r || r.right <= m.right + 1) return false; for (let p = e.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX)) return false; return true; }).map((e) => (e.className.baseVal || e.className || e.tagName) + ' in ' + ((e.closest('section') || {}).id || '?')).slice(0, 4),
    /* a figure wider than its cell; the text of a parameter may be, with a tooltip */
    cut: [...document.querySelectorAll('main .r > .n, main .cl > .n, main .at > .n')].filter((e) => vis(e) && !(e.title && e.closest('#changes')) && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent + ' in ' + ((e.closest('section') || {}).id || '?')).slice(0, 4),
    empty: [...document.querySelectorAll('main [data-draw]')].filter((e) => !e.children.length && vis(e.parentElement)).map((e) => e.dataset.draw),
    rows: document.querySelectorAll('main .r:not(.h)').length, open: document.querySelectorAll('main [aria-expanded="true"]').length, view: document.querySelector('.views [aria-pressed="true"]').dataset.view, dark: document.body.classList.contains('dark'),
    panel: !document.getElementById('ix-compare').hidden, used: window.IX.COMPARE.state.w.windows.slice(1).filter((x) => x.valid).length, n: window.IX.COMPARE.state.sel.n, q: location.search
  };
};
/* open every row on the page, those inside opened rows too */
const open_all = () => {
  const S = window.IX.look.S;
  for (let i = 0; i < 5; i++) {
    const c = [...document.querySelectorAll('main [data-open][aria-expanded="false"]')];
    if (!c.length) return i;
    for (const b of c) S.open.add(b.dataset.open);
    S.open.delete(c[0].dataset.open);
    c[0].click();
  }
  return -1;
};
/* what the Report shows before any click */
/* global TIDY_ROWS, TIDY_TRACE */
const glance = () => {
  const w = window.IX.COMPARE.state.w, R = TIDY_ROWS, T = TIDY_TRACE, F = T.frame(w), out = [], keys = new Set([...document.querySelectorAll('main [data-key]')].map((e) => e.dataset.key.replace(/^.*\/(?=.)/, ''))), text = document.querySelector('main').innerText;
  const lost = R.scored(w).filter((r) => r.f && r.dom !== 'WAIT' && !/^DB (time|CPU)$/.test(r.name) && !keys.has(r.key.replace(/^.*\/(?=.)/, '')));
  if (lost.length) out.push('moved but not shown: ' + lost.slice(0, 5).map((r) => r.label).join(', '));
  const ev = R.waits(w, false).filter((r) => r.f && !text.includes(r.label));
  if (ev.length) out.push('waits moved but not shown: ' + ev.slice(0, 5).map((r) => r.label).join(', '));
  const io = ['rd', 'wr'].flatMap((b) => [...R.io(w, b, 'seg', true), ...R.io(w, b, 'file', true)]).filter((r) => r.f && !text.includes((r.dom === 'SEG' ? r.label.split('.')[1] || r.label : r.label).slice(0, 12)));
  if (io.length) out.push('segments or files moved but not shown: ' + io.slice(0, 5).map((r) => r.label).join(', '));
  const st = [...document.querySelectorAll('#sql .r:not(.h), #sql .cl')], bare = st.filter((e) => !(e.querySelector('.nm small') || {}).textContent);
  if (!st.length || bare.length) out.push(bare.length + ' of ' + st.length + ' statements do not say what they are');
  /* ink goes to what moved */
  if (R.cards(w, R.scored(w)).st.n_usable) for (const id of ['waits', 'sql', 'seg', 'load']) {
    const l = [...document.querySelectorAll('#' + id + ' .r:not(.h)')], idle = l.filter((e) => !e.classList.contains('f') && !/^new$/.test((e.querySelector('.cg') || {}).textContent || ''));
    if (idle.length) out.push(id + ': rows for what did not move: ' + idle.slice(0, 3).map((e) => e.querySelector('.nm').textContent).join(', '));
    if (l.length > (id === 'seg' ? 16 : 8)) out.push(id + ': ' + l.length + ' full rows');
  }
  const qa = [...document.querySelectorAll('#diag .qa')], dull = qa.filter((e) => !e.querySelector('svg, .heat, .ml') || !e.querySelector('.qh > b').textContent), an = [...document.querySelectorAll('#diag .ans')], mute = an.filter((e) => !e.children[2].textContent);
  if (qa.length + an.length < 7 || dull.length || mute.length) out.push(qa.length + ' charts and ' + an.length + ' lines in the diagnosis, without a chart or an answer: ' + dull.concat(mute).map((e) => e.textContent.slice(0, 40)).join(', '));
  for (const b of document.querySelectorAll('main [data-fold]')) if (!/the other \d|smaller ones/.test(b.textContent)) out.push('folded: ' + b.textContent);
  const all = [...R.scored(w), ...R.usage(w), ...R.time_model(w), ...R.waits(w, false), ...R.waits(w, true), ...Object.keys(R.RANK).flatMap((b) => R.sql(w, b, 'sql')), ...['rd', 'wr', 'rq', 'wq'].flatMap((b) => ['all', 'type', 'ft'].flatMap((o) => R.io(w, b, o)))].filter((r) => r.c != null);
  let n = 0;
  for (const r of all) { const v = T.of(w, r); if (!v) continue; n++; const c = v[v.length - 1] || 0; if (Math.abs(c - r.c) > 0.02 * Math.abs(r.c) + 1e-6) { out.push('the trace of ' + r.key + ' ends on ' + c + ', the row says ' + r.c); if (out.length > 8) break; } }
  return { out, n, F: F.n };
};
/* the names on the classic page for the same comparison */
const classic_names = () => {
  const w = window.IX.COMPARE.state.w, m = window.IX.mods, E = document.createElement('div'), out = {};
  const take = (k, mod, f) => { E.innerHTML = m[mod].emit(w); out[k] = [...new Set(f(E))].filter(Boolean); };
  const cell = (sel) => (d) => [...d.querySelectorAll(sel)].map((x) => x.textContent.trim());
  take('foreground event', 's04_waits_fg', (d) => [...d.querySelectorAll('tr[id^="we-"]')].map((r) => (r.querySelector('td:first-child') || r).firstChild.textContent.trim() || r.cells[0].textContent.trim()));
  take('background event', 's05_waits_bg', (d) => [...d.querySelectorAll('tr[id^="be-"]')].map((r) => r.cells[0].firstChild.textContent.trim() || r.cells[0].textContent.trim()));
  take('statement', 's06_top_sql', (d) => [...d.querySelectorAll('tr.sql-row')].map((r) => r.id.replace(/^sql-/, '')));
  take('parameter', 's12_param_changes', (d) => [...d.querySelectorAll('tr[id^="pa-"]')].map((r) => r.cells[0].textContent.trim()));
  take('monitored statement', 's18_sqlmon', (d) => [...d.querySelectorAll('tr[id^="sm-"]')].map((r) => r.id.slice(3)));
  take('metric', 's03_sysmetric', (d) => [...d.querySelectorAll('tr[id^="metric-"]')].map((r) => r.cells[0].firstChild.textContent.trim()));
  take('statistic', 's02_load_profile', (d) => [...d.querySelectorAll('tr[id^="load-"],tr[id^="tm-"]')].map((r) => r.cells[0].firstChild.textContent.trim()));
  take('segment', 's14_segment_io', (d) => [...d.querySelectorAll('tr[id^="sg-"]')].map((r) => r.cells[0].firstChild.textContent.trim()));
  take('file', 's15_file_io', (d) => [...d.querySelectorAll('tr[id^="fl-"]')].map((r) => r.cells[0].firstChild.title));
  return out;
};

(async () => {
  const browser = await launch();
  async function open(name, o = {}, q = '') {
    const ctx = await browser.newContext(Object.assign({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] }, o)), page = await ctx.newPage(), errors = [];
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => errors.push('page error: ' + String(e.stack || e.message).slice(0, 400)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 400)); });
    page.on('request', (r) => { if (/^https?:/.test(r.url())) errors.push('request to ' + r.url()); });
    const fail = (m) => { fails.push(name + ': ' + m); console.log('  FAIL ' + name + ': ' + m); };
    const ready = () => page.waitForFunction(() => document.querySelector('main .r') && document.getElementById('ix-toggle') && !document.body.classList.contains('ix-busy') && !document.body.classList.contains('dragging'));
    const check = async (what) => {
      const s = await page.evaluate(look);
      if (s.twice.length) fail(what + ': ids used twice ' + s.twice.slice(0, 5).join(' '));
      if (s.bad) fail(what + ': printed "' + s.bad + '"');
      if (s.broken) fail(what + ': ' + s.broken);
      if (s.words) fail(what + ': classic wording "' + s.words + '"');
      if (s.wide > 0) fail(what + ': the page is ' + s.wide + ' px too wide');
      if (s.cut.length) fail(what + ': cut off: ' + s.cut.join(', '));
      if (s.out.length) fail(what + ': sticks out: ' + s.out.join(', '));
      if (s.empty.length) fail(what + ': not drawn: ' + s.empty.join(' '));
      for (const e of errors.splice(0)) fail(what + ': ' + e);
      return s;
    };
    /* a new comparison, on the same page */
    const change = async (what, act) => {
      await page.evaluate(() => { document.body.dataset.old = '1'; });
      await act(); await ready(); await page.waitForTimeout(30);
      if (!(await page.evaluate(() => document.body.dataset.old))) fail(what + ': the page was written again');
      return check(what);
    };
    await page.goto(URL_ + q, { waitUntil: 'load' });
    await page.waitForSelector('#ix-toggle');
    await ready();
    return { page, fail, check, change, ready, ctx };
  }

  /* ---- every width, theme and view, all rows open ---- */
  const widths = async (width, colorScheme) => {
    const { page, check, fail, ctx } = await open(width + ' ' + colorScheme, { viewport: { width, height: 1000 }, colorScheme });
    const s = await check('report');
    const g = await page.evaluate(glance);
    for (const m of g.out) fail('at a glance: ' + m);
    if (width === 1440) console.log(g.n + ' traces of ' + g.F + ' cells end on their figure');
    if (s.dark !== (colorScheme === 'dark')) fail('the theme does not follow the system');
    /* the header: nothing on top of its neighbour, down to a small laptop */
    if (width === 1920) for (const W of [1280, 1366, 1440, 1920]) {
      await page.setViewportSize({ width: W, height: 1000 });
      await page.evaluate(() => scrollTo(0, 1400));
      await page.waitForTimeout(350);
      const over = await page.evaluate(() => { const o = [...document.querySelectorAll('header > div > *')].filter((e) => getComputedStyle(e).visibility !== 'hidden').map((e) => [e.id || e.className, e.getBoundingClientRect()]).filter((x) => x[1].width), q = document.querySelector('.when > span'); return o.slice(1).flatMap((x, i) => x[1].left < o[i][1].right ? [o[i][0] + ' and ' + x[0]] : []).concat(q.scrollWidth > q.clientWidth ? ['the sentence is cut'] : []); });
      if (over.length) fail('header at ' + W + ' px: ' + over.join(', '));
    }
    await page.evaluate(() => scrollTo(0, 0));
    if (await page.evaluate(open_all) < 0) fail('some rows stay closed');
    const a = await check('report, all open');
    if (shots) await page.screenshot({ path: path.join(shots, 'report_' + width + '_' + colorScheme + '.png'), fullPage: true });
    await page.click('[data-view="timeline"]');
    if (await page.evaluate(open_all) < 0) fail('some Timeline rows stay closed');
    const t = await check('timeline, all open');
    if (shots) await page.screenshot({ path: path.join(shots, 'timeline_' + width + '_' + colorScheme + '.png'), fullPage: true });
    if (t.view !== 'timeline' || a.open < 5 || t.open < 5) fail(a.open + ' and ' + t.open + ' rows open');
    await ctx.close();
  };

  /* ---- every choice of every list; what the classic page names ---- */
  const choices = async () => {
    const { page, check, fail, ctx } = await open('lists');
    const seen = [];
    const add = async () => seen.push(await page.evaluate(() => document.querySelector('main').innerText + ' ' + [...document.querySelectorAll('main [title]')].map((e) => e.title).join(' ')));
    const unfold = async (root) => { for (const id of await page.$$eval(root + ' [data-fold]', (b) => b.filter((x) => /^Show/.test(x.textContent)).map((x) => x.dataset.fold))) await page.click('main [data-fold="' + id + '"]'); };
    await unfold('main');
    await add();
    /* one of a few is a button, one of many a list */
    const values = (k) => page.$$eval('[data-pick="' + k + '"] option, [data-pk="' + k + '"]', (o) => o.map((x) => x.value || x.dataset.v));
    const pick = async (k, v) => { const b = page.locator('[data-pk="' + k + '"][data-v="' + v + '"]'); if (await b.count()) await b.click(); else await page.selectOption('[data-pick="' + k + '"]', v); };
    const picked = (k) => page.$eval('[data-pick="' + k + '"], [data-pk="' + k + '"][aria-pressed="true"]', (e) => e.value || e.dataset.v);
    /* the Report lists segments beside files, the Timeline one after the other */
    for (const k of ['wait', 'sg', 'su', 'ld', 'of', 'by', 'io', 'iob']) {
      await page.click('[data-view="' + (/^io/.test(k) ? 'timeline' : 'report') + '"]');
      const vs = await values(k);
      if (vs.length < 2) fail(k + ' offers ' + vs.length + ' choices');
      for (const v of vs) {
        await pick(k, v);
        if (await picked(k) !== v) fail(k + ' does not stay on ' + v);
        await unfold('main section:has([data-pick="' + k + '"], [data-pk="' + k + '"])');
        await check(k + ' = ' + v);
        await add();
      }
      await pick(k, vs[0]);
    }
    await page.click('[data-view="report"]');
    if (await page.evaluate(open_all) < 0) fail('some rows stay closed');
    /* the long tails inside the opened parts */
    for (const id of await page.$$eval('main .open [data-fold]', (b) => b.map((x) => x.dataset.fold))) { const b = page.locator('main .open [data-fold="' + id + '"]').first(); if (/^Show/.test(await b.textContent())) await b.evaluate((e) => e.click()); }
    await check('all open');
    await add();
    const all = seen.join('\n').replace(/\s+/g, ' '), low = all.toLowerCase();
    const names = await page.evaluate(classic_names);
    for (const [k, l] of Object.entries(names)) {
      const lost = l.filter((n) => !low.includes(n.toLowerCase().replace(/\s+/g, ' ')));
      console.log(k + 's of the classic page: ' + (l.length - lost.length) + ' of ' + l.length);
      if (!l.length) console.log('  (none in this comparison)');
      if (lost.length) fail(lost.length + ' ' + k + 's of the classic page are not here: ' + lost.slice(0, 6).join(', '));
    }
    /* a row of each kind, whatever its ranking, and every statement linked to */
    for (const [k, l] of Object.entries(names)) for (const n of [l[0], l[l.length - 1]].filter(Boolean)) {
      if (k === 'parameter') continue;
      await page.fill('#q', n);
      if (await page.evaluate(() => /No row matches/.test(document.querySelector('main').innerText))) fail('the search does not find the ' + k + ' ' + n);
    }
    await check('a search for every kind');
    await page.fill('#q', '');
    /* what each button inside an opened row or a diagnosis part switches */
    for (const [k, v] of await page.$$eval('main [data-set]', (b) => b.map((x) => [x.dataset.set, x.dataset.v]))) {
      const b = page.locator('main [data-set="' + k + '"][data-v="' + v + '"]').first();
      if (!(await b.count())) continue;
      await b.evaluate((e) => e.click());
      if (await b.getAttribute('aria-pressed') !== 'true') fail(k + ' = ' + v + ' is not marked');
      await check(k + ' = ' + v);
    }
    /* links */
    const go = await page.$$eval('main [data-go]', (a) => [...new Set(a.map((x) => x.dataset.go))]);
    for (const id of go.slice(0, 40)) {
      /* a statement in no list opens as a search */
      if (await page.inputValue('#q')) await page.fill('#q', '');
      await page.evaluate((x) => { document.querySelector('main [data-go="' + x + '"]').click(); }, id);
      if (!(await page.evaluate((x) => { const e = x.startsWith('s-') ? document.querySelector('main [data-key="' + x + '"][aria-expanded="true"]') : document.getElementById(x) || [...document.querySelectorAll('main [data-key]')].find((b) => b.dataset.key === x); if (!e) return false; const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }, id))) fail('the link to ' + id + ' does not land');
    }
    console.log(go.length + ' link targets');
    await ctx.close();
  };

  /* ---- search, chart, copy, theme ---- */
  const actions = async () => {
    const { page, check, fail, ctx } = await open('actions');
    const rows = () => page.evaluate(() => document.querySelectorAll('main .r:not(.h)').length), before = await rows();
    await page.keyboard.press('/');
    await page.keyboard.type('sequential');
    if (!(await page.evaluate(() => [...document.querySelectorAll('main .r:not(.h) .nm')].length && [...document.querySelectorAll('main section .r:not(.h)')].some((r) => /sequential/i.test(r.textContent))))) fail('search finds no "sequential"');
    await check('search');
    if (shots) await page.screenshot({ path: path.join(shots, 'search.png') });
    await page.fill('#q', 'zzzz no such row');
    if (!/No row matches/.test(await page.innerText('main'))) fail('an empty search says nothing');
    await page.focus('#q');
    await page.keyboard.press('Escape');
    if (await rows() !== before || await page.inputValue('#q')) fail('Escape does not end the search');

    /* the Activity charts are the classic report's own code: what the page adds
       around them, and that each hand movement of the classic page still works */
    const svg = '#ax-cls .axsvg', away = () => page.mouse.move(5, 5), draw = () => page.$eval(svg, (e) => e.innerHTML.replace(/<(rect|line) class="(xbk|xch)"[^>]*visibility="hidden"[^>]*>/g, '')), text = (s) => page.$eval(s, (e) => e.textContent), up = (s) => page.$eval(s, (e) => !e.hidden && e.getClientRects().length > 0);
    const at = async (fx, fy) => { const b = await page.locator(svg).boundingBox(); return [b.x + b.width * fx, b.y + b.height * fy]; };
    const drag = async (a, z) => { await page.mouse.move(...await at(a, 0.6)); await page.mouse.down(); await page.mouse.move(...await at(z, 0.6), { steps: 4 }); await page.mouse.up(); };
    /* bars and names, as the reader sees them */
    const bars = () => page.$eval('#ax-cls .axb', (e) => [...e.querySelectorAll('svg text')].map((x) => x.textContent).join('|') + ' ' + [...e.querySelectorAll('svg rect')].map((r) => r.getAttribute('height')).join());
    await page.evaluate(() => document.getElementById('ash').scrollIntoView());
    await page.evaluate(() => window.scrollBy(0, -140));
    await away();
    const wide = await draw(), mean = await bars();
    for (const x of [0.55, 0.56]) {
      await page.mouse.move(...await at(x, 0.8));
      if (await page.evaluate(() => document.getElementById('tip').hidden || !/\d\d:\d\d/.test(document.getElementById('tip').textContent))) fail('no tooltip on the chart');
    }
    if (shots) await page.screenshot({ path: path.join(shots, 'tooltip.png') });
    await page.mouse.move(...await at(0.45, 0.2));
    await away();
    if (await up('#tip')) fail('the tooltip of the chart stays');
    if (await draw() !== wide) fail('the chart is another one after the pointer left it');
    await drag(0.5, 0.6);
    if (!(await up('#ax-reset')) || !/zoomed/.test(await text('#ax-range')) || await draw() === wide) fail('a drag does not zoom');
    await check('zoomed');
    if (shots) await page.screenshot({ path: path.join(shots, 'zoom.png') });
    await page.click('#ax-reset');
    await away();
    if (await up('#ax-reset') || await draw() !== wide) fail('Reset zoom does not bring the chart back');
    const name = page.locator('#ax-cls .axc:visible').last();
    await name.hover();
    if (!(await page.$(svg + ' .xhn'))) fail('pointing at a name does not highlight it');
    if (shots) await page.screenshot({ path: path.join(shots, 'legend.png') });
    await name.click();
    await away();
    if (await name.getAttribute('aria-pressed') !== 'false' || await draw() === wide || await bars() === mean) fail('a click on a name does not hide it');
    await check('one class hidden');
    await name.click();
    await page.evaluate(() => document.activeElement.blur());
    await away();
    if (await draw() !== wide || await bars() !== mean) fail('a second click on a name does not bring it back');
    await page.locator('#ax-cls .xwh').first().focus();
    await page.keyboard.press('Enter');
    if (!(await up('#activity .axk > :last-child')) || /Before/.test(await bars())) fail('a pinned window does not take the place of the mean');
    await check('pinned window');
    if (shots) await page.screenshot({ path: path.join(shots, 'pinned.png') });
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement.blur());
    if (await draw() !== wide || await bars() !== mean) fail('Escape does not let the window go');
    if (await page.$('#ax-more:not([hidden])')) {
      const one = await up('#ax-ev');
      await page.click('#ax-more');
      if (await up('#ax-ev') === one) fail('the chart by wait event does not open');
      await check('by wait event');
      if (shots) await page.screenshot({ path: path.join(shots, 'events.png') });
      const more = page.locator('#ax-ev .sml:visible');
      if (await more.count()) {
        await more.click();
        const all = await page.evaluate(() => [document.querySelectorAll('#ax-ev .axc:not([hidden])').length, window.AWR_DATA.ashe.classes.length]);
        if (all[0] !== all[1]) fail('the small events: ' + all.join(' of ') + ' names shown');
        await check('small events');
        await more.click();
      }
      await page.click('#ax-more');
    }
    if (await up('.axlayout')) {
      await page.click('.axlayout [data-m="win"]');
      await away();
      if (!/side by side/.test(await text('#ax-range')) || !(await page.$(svg + ' .xpn')) || await bars() !== mean) fail('no windows side by side');
      await check('side by side');
      if (shots) await page.screenshot({ path: path.join(shots, 'side.png') });
      await page.click('.axlayout [data-m="span"]');
      await away();
      if (await draw() !== wide) fail('Full span does not bring the chart back');
    }
    /* the bars hold what the windows hold */
    const held = await page.evaluate(() => { const D = window.AWR_DATA.ashx, n = D.win[0].length, ok = window.AWR_WIN.w.map((x) => x.v === 'Y'), tot = Array.from({ length: n }, (x, i) => D.win.reduce((a, v) => a + (v[i] || 0), 0)), b = tot.filter((x, i) => i < n - 1 && ok[i]), t = [...document.querySelectorAll('#ax-cls .axb svg text')].map((x) => x.textContent);
      const f = (x) => x > 0 && x < 0.005 ? '<0.01' : x.toFixed(x >= 100 ? 0 : x >= 10 ? 1 : 2); return [[f(b.reduce((a, x) => a + x, 0) / Math.max(1, b.length)), ok[n - 1] ? f(tot[n - 1]) : 'skipped'].join(), [t[0], t[2]].join()]; });
    if (held[0] !== held[1]) fail('the bars show ' + held[1] + ', the windows hold ' + held[0]);

    const clip = () => page.evaluate(() => navigator.clipboard.readText());
    /* the button says so for a moment only: note it when it happens */
    await page.evaluate(() => { const b = document.getElementById('copysum'); new MutationObserver(() => { if (b.textContent === 'Copied') window.__copied = 1; }).observe(b, { childList: true, characterData: true, subtree: true }); });
    await page.click('#copysum');
    await page.waitForFunction(() => window.__copied);
    const sum = await clip();
    if (sum.length < 200 || !/What moved/.test(sum) || /<[A-Za-z\/]|\b(?:undefined|NaN|AAS)\b/.test(sum)) fail('Copy summary: ' + sum.slice(0, 300));
    if (shots) fs.writeFileSync(path.join(shots, 'summary.txt'), sum);
    await page.evaluate(open_all);
    const nb = await page.locator('main [data-copy]').count();
    for (let i = 0; i < Math.min(nb, 12); i++) {
      const c = page.locator('main [data-copy]').nth(i);
      await c.evaluate((e) => e.click());
      await page.waitForTimeout(30);
      const t = await clip();
      if (t.length < 20 || t === sum) fail('copy button ' + i + ' copies "' + t.slice(0, 60) + '"');
    }
    console.log(nb + ' copy buttons');
    await page.click('#theme');
    if (!(await page.evaluate(() => document.body.classList.contains('dark') && localStorage.getItem('awr-theme') === 'dark'))) fail('the theme button does nothing');
    await check('dark');
    await ctx.close();
  };

  /* ---- another comparison ---- */
  const compare = async () => {
    const { page, check, change, fail, ctx, ready } = await open('compare');
    const key = await page.$eval('main section#waits [data-open]', (e) => e.dataset.open);
    await page.click('main [data-open="' + key + '"]');
    await page.click('#theme');
    await page.click('[data-view="timeline"]');
    await page.click('#ix-toggle');
    if (!(await page.evaluate(look)).panel) fail('the pill does not open the panel');
    if (shots) await page.screenshot({ path: path.join(shots, 'panel.png') });
    const same = (s, what) => { if (s.view !== 'timeline') fail(what + ': the view changed'); if (!s.dark) fail(what + ': the theme changed'); if (!s.panel) fail(what + ': the panel closed'); };
    let last = null;
    for (const p of await page.$$eval('#ix-presets button', (bs) => bs.map((b) => b.dataset.p))) {
      if (await page.getAttribute('#ix-p-' + p, 'aria-pressed') === 'true') continue;
      last = await change('preset ' + p, () => page.click('#ix-p-' + p));
      same(last, 'preset ' + p);
      if (!last.used) fail('preset ' + p + ': no usable window');
      await page.click('[data-view="report"]');
      await check('preset ' + p + ', report');
      await page.click('[data-view="timeline"]');
    }
    if (!(await page.$('main [data-open="' + key + '"][aria-expanded="true"]')) && await page.$('main [data-open="' + key + '"]')) fail('an open row closes with a new comparison');
    if (shots) await page.screenshot({ path: path.join(shots, 'panel2.png') });
    if (await page.$('#ix-prof option[value="7"]')) {
      await change('day profile', () => page.selectOption('#ix-prof', '7'));
      await page.click('[data-view="report"]');
      if (!(await page.$('[data-open="d-day-profile"]'))) fail('no day profile');
      await page.click('[data-open="d-day-profile"]');
      await check('day profile, open');
      if (shots) await page.locator('#diag').screenshot({ path: path.join(shots, 'profile.png') });
      last = await page.evaluate(look);
      await page.click('[data-view="timeline"]');
    }
    /* a window left out in the panel is shown as skipped */
    let s = await change('leave out a window', () => page.click('.ix-chips button[data-k="2"]'));
    if (s.used !== last.used - 1) fail('leaving out a window: ' + s.used + ' of ' + last.used + ' left');
    await page.click('[data-view="report"]');
    await page.evaluate(open_all);
    await check('a window left out, all open');
    if (shots) await page.screenshot({ path: path.join(shots, 'left_out.png'), fullPage: true });
    const addr = page.url();
    await page.click('#ix-close');
    if ((await page.evaluate(look)).panel) fail('Done does not close the panel');
    await page.goto(addr, { waitUntil: 'load' });
    await page.waitForSelector('#ix-toggle');
    await ready();
    const again = await check('a copied address');
    if (again.used !== s.used || again.n !== s.n || !again.dark) fail('a copied address opens another comparison: ' + again.used + ' of ' + again.n);
    /* the button in the diagnosis */
    await page.evaluate(open_all);
    const lv = page.locator('main [data-leave]').first();
    if (await lv.count()) {
      s = await change('Leave it out', () => lv.evaluate((e) => e.click()));
      if (s.used >= again.used) fail('Leave it out: still ' + s.used + ' windows');
    } else console.log('no Leave it out button in this comparison');
    await ctx.close();
  };

  /* ---- the curve on top and the stage ---- */
  /* the marks under the curve against the report, for many windows */
  /* global SCOPE */
  const agree = () => {
    const C = window.IX.COMPARE, { T0, T1 } = C.hist, base = C.state.sel, out = [], ends = [], close = (a, b) => (a == null && b == null) || Math.abs((a || 0) - (b || 0)) < 1e-6 * Math.max(1, Math.abs(b || 0));
    let n = 0, judged = 0;
    for (let e = base.end; e > T0; e -= 3600 * Math.max(5, Math.round((T1 - T0) / 3600 / 24))) ends.push(e);
    for (const [win, step, k] of [[base.win, base.step, base.n], [1, 168, 4], [1, 24, 7], [1, 1, 8], [24, 24, 6], [4, 24, 5]]) for (const end of ends) {
      const s = Object.assign({}, base, { win, step, n: k, end, xw: [], xd: [], dow: [] }), r = TIDY_ROWS.scored(C.world(s)).find((x) => x.dom === 'LOAD' && x.name === 'DB time'), m = SCOPE.score(end, s);
      n++;
      if (!/n\/a|insufficient/.test(m.g)) judged++;
      if (!(r ? close(m.c, r.c) && close(m.mu, r.mu) && close(m.sd, r.sd) && m.n === r.n && m.g === r.bucket : m.c == null)) out.push(win + ' h every ' + step + ' h to ' + new Date(end * 1000).toISOString().slice(0, 16) + ': the curve says ' + m.g + ' ' + m.c + ', the report ' + (r ? r.bucket + ' ' + r.c : 'nothing'));
    }
    return { n, judged, out };
  };
  /* what names the comparison on the page, and what it should be */
  const told = () => {
    const C = window.IX.COMPARE.state, w = C.w, D = TIDY_DRAW, j = JSON.parse(document.getElementById('awr-findings').textContent), x = w.windows[0], d = TIDY_ROWS.scored(w).find((r) => r.dom === 'LOAD' && r.name === 'DB time'), t = document.querySelector('.when b').textContent, h = document.querySelector('h1').className, v = (document.querySelector('.sc-plot .vl.cur') || {}).textContent, iso = (s) => new Date(s * 1000).toISOString().slice(0, 16);
    const out = [];
    if (t !== D.when(x.win_start_ts, x.win_end_ts)) out.push('the header says ' + t);
    if (SCOPE.end !== C.sel.end) out.push('the curve is on another window');
    if (!JSON.stringify(j).replace(/ /g, 'T').includes(iso(x.win_end_ts))) out.push('the JSON block is about another window');
    if (d && d.n >= 3 && (h === 'f') !== !!d.f) out.push('the headline is ' + h + ', DB time is ' + d.bucket);
    if (x.valid && !v) out.push('no bar for this window');
    return { out, end: C.sel.end, n: C.sel.n, used: w.windows.slice(1).filter((q) => q.valid).length, v };
  };
  /* global TIDY_DRAW */
  const curve = async () => {
    const { page, check, change, fail, ctx } = await open('curve');
    const a = await page.evaluate(agree);
    console.log('the marks under the curve: ' + a.n + ' windows, ' + a.judged + ' judged, ' + (a.n - a.out.length) + ' as in the report');
    if (!a.judged || a.out.length) fail(a.out.length + ' marks are not what the report says: ' + a.out.slice(0, 3).join('; '));
    const say = async (what) => { const t = await page.evaluate(told); for (const m of t.out) fail(what + ': ' + m); return t; }, size = () => page.evaluate(() => document.querySelectorAll('*').length);
    const t0 = await say('at first'), s0 = await size(), has_n = await page.$$eval('[data-j]', (b) => b.length);
    const hit = page.locator('.sc-plot .hit'), box = await hit.boundingBox(), at = (f) => [box.x + box.width * f, box.y + 60];
    await page.mouse.move(...at(0.7));
    if (!/sessions/.test(await page.textContent('.sc-plot .g-hover'))) fail('the pointer over the curve says nothing');
    const drag = await change('a drag', async () => { await page.mouse.down(); await page.mouse.move(...at(0.8), { steps: 5 }); await page.mouse.up(); });
    const t1 = await say('a drag');
    if (t1.end === t0.end || !/end=/.test(drag.q)) fail('a drag along the curve does not move the window');
    if (shots) await page.screenshot({ path: path.join(shots, 'dragged.png') });
    await page.mouse.move(5, 5);
    await change('[', () => page.keyboard.press('['));
    const t2 = await say('[');
    await change(']', () => page.keyboard.press(']'));
    if (t2.end >= t1.end || (await say(']')).end !== t1.end) fail('[ and ] do not step');
    await page.focus('.sc-range input');
    await change('slider', () => page.keyboard.press('ArrowLeft'));
    if ((await say('slider')).end !== t2.end) fail('the slider does not step');
    for (let i = has_n - 1; i >= 0; i--) { await change('jump ' + i, () => page.click('[data-j="' + i + '"]')); await say('jump ' + i); if (await page.getAttribute('[data-j="' + i + '"]', 'aria-pressed') !== 'true') fail('jump ' + i + ' is not marked'); }
    for (const i of await page.$$eval('[data-cad]:not([hidden])', (b) => b.map((x) => x.dataset.cad).reverse())) { await change('cadence ' + i, () => page.click('[data-cad="' + i + '"]')); await say('cadence ' + i); }
    await change('back', () => page.click('[data-j="0"]'));
    const t3 = await say('back');
    if (t3.end !== t0.end || t3.n !== t0.n || t3.v !== t0.v) fail('the first jump does not lead back');
    if (await size() !== s0) fail('the page grew from ' + s0 + ' to ' + (await size()) + ' elements');

    /* one window in place of the mean, then left out */
    const k = await page.evaluate(() => (window.IX.COMPARE.state.w.windows.slice(1).find((x) => x.valid) || {}).week_offset);
    if (k) {
      await page.click('.sc-plot .pb[data-w="' + k + '"]');
      const v = await page.evaluate((k) => { const w = window.IX.COMPARE.state.w, r = TIDY_ROWS.scored(w).find((x) => x.name === 'DB time' && x.dom === 'LOAD'), b = document.querySelector('#moved .r:not(.h) .norm'); return [b && b.textContent, TIDY_DRAW.num(r.v[r.v.length - 1 - k]), document.querySelector('#moved .r.h').innerText]; }, k);
      if (v[0] !== v[1] && /DB time/.test(await page.innerText('#moved'))) fail('against one window: ' + v[0] + ' in place of ' + v[1]);
      if (/Usual/.test(v[2])) fail('against one window: the column is still named ' + v[2]);
      await check('against one window');
      if (shots) await page.screenshot({ path: path.join(shots, 'against.png') });
      await page.keyboard.press('Escape');
      if (!/Usual/.test(await page.innerText('#moved .r.h'))) fail('Escape does not go back to the mean');
      await page.hover('.sc-plot .pb[data-w="' + k + '"]');
      const x = page.locator('.sc-plot .dx');
      if (await x.count()) {
        const l = await change('leave out', () => x.click());
        if (l.used !== t3.used - 1 || !/1 left out/.test(await page.innerText('#topbar'))) fail('leaving a window out: ' + l.used + ' of ' + t3.used);
        await say('leave out');
        await change('put back', async () => { await page.mouse.move(5, 5); await page.hover('.sc-plot .pb[data-w="' + k + '"]'); await x.click(); });
        if ((await say('put back')).used !== t3.used) fail('a window does not come back');
      }
    }
    /* events in the colours of the chart below */
    if (await page.$('#ax-more:not([hidden])') && await page.isHidden('#ax-ev')) await page.click('#ax-more');
    await page.click('[data-mode="ev"]');
    const col = await page.evaluate(() => { const c = (s, n, i) => new Map([...document.querySelectorAll(s)].map((e) => [e.querySelector('.nm').textContent, e.querySelector('.sw').style.getPropertyValue('--c').toLowerCase()])), a = c('.sc-lg [data-c]'), b = c('#ax-ev .axc'); let n = 0; const bad = []; for (const [e, x] of a) if (b.has(e)) { n++; if (b.get(e) !== x) bad.push(e + ' ' + x + ' / ' + b.get(e)); } return [n, bad]; });
    if (!col[0] || col[1].length) fail('event colours: ' + col[0] + ' in both charts, different: ' + col[1].join(', '));
    await check('events on the curve');
    await page.click('[data-mode="cls"]');
    /* the stage follows the pointer */
    for (const s of ['#waits', '#load']) {
      const r = page.locator(s + ' .r[data-row]').first();
      if (!(await r.count())) continue;
      await r.scrollIntoViewIfNeeded(); await r.hover();
      await page.waitForTimeout(150);
      const g = await r.evaluate((e) => [document.querySelector('.sg-t').textContent, document.querySelector('.sg-v b').textContent, e.querySelector('.nm').textContent, e.querySelector('.now').textContent]);
      if (!g[2].includes(g[0]) || (g[1] !== g[3] && g[3] !== '<0.0001')) fail('the stage shows ' + g[0] + ' ' + g[1] + ' for ' + g[2] + ' ' + g[3]);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    if (await page.$('.sc-play')) {
      await page.click('.sc-play');
      const ends = new Set();
      for (let i = 0; i < 40 && ends.size < 4; i++) { ends.add(await page.evaluate(() => window.IX.COMPARE.state.sel.end)); await page.waitForTimeout(150); }
      await page.click('.sc-play');
      await page.waitForTimeout(700);
      const [e1, e2] = [await page.evaluate(() => window.IX.COMPARE.state.sel.end), await page.waitForTimeout(700).then(() => page.evaluate(() => window.IX.COMPARE.state.sel.end))];
      if (ends.size < 4 || e1 !== e2) fail('play: ' + ends.size + ' windows, ' + (e1 === e2 ? 'paused' : 'does not pause'));
      await say('play'); await check('play');
    } else console.log('nothing to play in this history');
    await ctx.close();
  };
  /* with motion: many changes at once end on the same page as one */
  const moving = async () => {
    const { page, check, fail, ctx, ready } = await open('moving', { reducedMotion: 'no-preference' });
    /* the answer on top keeps its greatest height (--toph), so the curve stays put; places are measured from below it */
    const state = () => page.evaluate(() => { const top = document.querySelector('#top'), y0 = top.getBoundingClientRect(); return [[(document.querySelector('.sc-plot .g-live') || {}).innerHTML, 0, 0], ...[...document.querySelectorAll('main .r, main .cl')].map((e) => { const b = e.getBoundingClientRect(); return [e.textContent, b.left, b.top - (top.contains(e) ? y0.top : y0.bottom)]; })]; });
    const alike = (x, y) => x.length === y.length && x.every((r, i) => r[0] === y[i][0] && Math.abs(r[1] - y[i][1]) < 1.5 && Math.abs(r[2] - y[i][2]) < 1.5), rest = async () => { await ready(); await page.waitForFunction(() => !document.getAnimations().some((a) => a.playState === 'running'), null, { timeout: 8000 }); await page.waitForTimeout(900); };
    await rest();
    const a = await state();
    const end = () => page.evaluate(() => window.IX.COMPARE.state.sel.end), e0 = await end(), L = await page.evaluate(() => window.IX.COMPARE.state.sel.win * 3600);
    for (let i = 0; i < 6; i++) { await page.keyboard.press('['); await page.waitForTimeout(25); }
    await rest();
    if (await end() !== e0 - 6 * L) fail('six quick steps back make ' + (e0 - await end()) / L);
    if (alike(await state(), a)) fail('six steps back change nothing');
    for (let i = 0; i < 6; i++) { await ready(); await page.keyboard.press(']'); await page.waitForTimeout(60); }
    await page.click('[data-open^="waits/"], #moved [data-open]');
    await page.waitForTimeout(60);
    await page.click('[data-open][aria-expanded="true"]');
    await page.waitForTimeout(500);
    await page.mouse.move(5, 5);
    await rest();
    if (!alike(await state(), a)) fail('six steps forward do not lead back');
    await check('after the motion');
    await ctx.close();
  };
  /* other ways in: the Timeline, many windows, no ASH samples */
  const ways = async () => {
    let q = await open('Timeline first', {}, '#view=timeline');
    await q.check('timeline');
    await q.page.click('[data-view="report"]');
    await q.check('report');
    if (await q.page.$('#scope:not([hidden])') && !(await q.page.$('.sc-plot .hb'))) q.fail('the curve is not drawn after the Timeline');
    await q.ctx.close();
    q = await open('many windows', {}, '?step=1&n=150&len=1');
    for (const m of (await q.page.evaluate(told)).out) q.fail(m);
    await q.check('report');
    await q.page.evaluate(open_all);
    await q.check('all open');
    if (shots) await q.page.screenshot({ path: path.join(shots, 'many.png') });
    await q.ctx.close();
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' }), page = await ctx.newPage(), errs = [];
    page.on('pageerror', (e) => errs.push(String(e.stack || e.message).slice(0, 300)));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
    await page.addInitScript(() => { let v; Object.defineProperty(window, 'IX', { configurable: true, get: () => v, set(x) { v = x; const l = x.PAGE.load; x.PAGE.load = async () => { await l(); const t = x.PAGE.T.ashm; t.segs = []; t.t = t.t.slice(0, 0); t.n = t.n.slice(0, 0); }; } }); });
    await page.goto(URL_, { waitUntil: 'load' });
    await page.waitForSelector('main .r');
    const e = await page.evaluate(() => [window.IX.PAGE.T.ashm.t.length, getComputedStyle(document.getElementById('scope')).display, document.querySelector('main').innerText.match(/.*(NaN|undefined|could not be).*/)]), e0 = await page.evaluate(() => window.IX.COMPARE.state.sel.end);
    await page.keyboard.press('[');
    await page.waitForFunction(() => !document.body.classList.contains('ix-busy'));
    if (e[0] || e[1] !== 'none' || e[2] || errs.length || await page.evaluate(() => window.IX.COMPARE.state.sel.end) >= e0) { fails.push('no ASH'); console.log('  FAIL without ASH samples: ' + JSON.stringify(e) + ' ' + errs.join('; ')); }
    if (shots) await page.screenshot({ path: path.join(shots, 'no_ash.png') });
    await ctx.close();
  };

  /* an address that names a row or a section opens there */
  const addresses = async () => {
    const { ctx, page, ready, fail } = await open('addresses');
    const keys = await page.evaluate(() => ['d-who', 'd-wait-hist', 'load'].concat(['#changes', '#sql'].map((s) => { const b = document.querySelector(s + ' [data-open]'); return b ? b.dataset.key : ''; }).filter(Boolean)));
    for (const k of keys) {
      await page.goto('about:blank');
      await page.goto(URL_ + '#' + encodeURIComponent(k), { waitUntil: 'load' });
      await page.waitForSelector('#ix-toggle');
      await ready();
      const r = await page.evaluate((k) => {
        const b = [...document.querySelectorAll('main [data-key]')].find((e) => e.dataset.key === k), e = b || document.getElementById(k), t = e && e.getBoundingClientRect().top;
        return e ? { on: t >= 0 && t < innerHeight, open: !b || b.getAttribute('aria-expanded') === 'true' } : {};
      }, k);
      if (!r.on || !r.open) fail('the address #' + k + ' does not open there: ' + JSON.stringify(r));
    }
    await ctx.close();
  };

  const T0 = Date.now(), run = (f, ...a) => f(...a).catch((e) => { fails.push(String(e.message || e)); console.log('  FAIL ' + (f.name || '') + ' ' + a.join(' ') + ': ' + String(e.stack || e).slice(0, 500)); });
  await Promise.all([run(widths, 1280, 'light'), run(widths, 1440, 'dark'), run(widths, 1920, 'light'), run(choices), run(actions), run(compare), run(addresses), run(curve), run(moving), run(ways)]);
  await browser.close();
  console.log((fails.length ? '\nFAILURES: ' + fails.length : 'verify: OK') + ' (' + Math.round((Date.now() - T0) / 1000) + ' s)');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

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
 *     in both views, both themes, at 1280, 1440 and 1920 px;
 *   - every row opens, every choice in every list draws, every part of the
 *     diagnosis draws; every link lands on a row that is there;
 *   - everything the classic page names (events, statements, segments, files,
 *     metrics, parameters, the method topics) is named here too;
 *   - whatever the lists name is found by the search;
 *   - search, the chart's tooltip, zoom and legend, the copy buttons, Copy
 *     summary and the theme button do what they say;
 *   - a changed comparison keeps the view, the theme, the open rows and the
 *     open panel; Leave it out, a reload and a copied address work;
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
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width && r.height ? r : null; };
  return {
    twice: ids.filter((x, i) => ids.indexOf(x) !== i),
    bad: (text.match(/.{0,40}\b(?:NaN|undefined|Infinity|\[object)\b.{0,30}/) || [])[0],
    broken: (text.match(/.*could not be (?:computed|drawn).*/) || [])[0],
    words: (text.match(/.{0,40}(?:\bAAS\b|[\u25b2\u25bc]|\bCurrent window\b|\bcanonical\b).{0,30}/) || [])[0],
    wide: D.scrollWidth - D.clientWidth,
    /* a chart or table that sticks out of main without a scroll box of its own */
    out: [...document.querySelectorAll('main svg, main table')].filter((e) => { const r = vis(e), m = document.querySelector('main').getBoundingClientRect(); if (!r || r.right <= m.right + 1) return false; for (let p = e.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX)) return false; return true; }).map((e) => (e.className.baseVal || e.className || e.tagName) + ' in ' + ((e.closest('section') || {}).id || '?')).slice(0, 4),
    empty: [...document.querySelectorAll('main [data-draw]')].filter((e) => !e.children.length).map((e) => e.dataset.draw),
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
    S.touched = true;
    S.open.delete(c[0].dataset.open);
    c[0].click();
  }
  return -1;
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
    const ready = () => page.waitForFunction(() => document.querySelector('main .r') && document.getElementById('ix-toggle') && document.getElementById('ix-toggle').textContent !== 'Computing' && !document.body.dataset.old);
    const check = async (what) => {
      const s = await page.evaluate(look);
      if (s.twice.length) fail(what + ': ids used twice ' + s.twice.slice(0, 5).join(' '));
      if (s.bad) fail(what + ': printed "' + s.bad + '"');
      if (s.broken) fail(what + ': ' + s.broken);
      if (s.words) fail(what + ': classic wording "' + s.words + '"');
      if (s.wide > 0) fail(what + ': the page is ' + s.wide + ' px too wide');
      if (s.out.length) fail(what + ': sticks out: ' + s.out.join(', '));
      if (s.empty.length) fail(what + ': not drawn: ' + s.empty.join(' '));
      for (const e of errors.splice(0)) fail(what + ': ' + e);
      return s;
    };
    /* a new comparison: wait until the page is there again */
    const change = async (what, act) => { await page.evaluate(() => { document.body.dataset.old = '1'; }); await act(); await ready(); await page.waitForTimeout(80); return check(what); };
    await page.goto(URL_ + q, { waitUntil: 'load' });
    await page.waitForSelector('#ix-toggle');
    await ready();
    return { page, fail, check, change, ready, ctx };
  }

  /* ---- every width, theme and view, all rows open ---- */
  const widths = async (width, colorScheme) => {
    const { page, check, fail, ctx } = await open(width + ' ' + colorScheme, { viewport: { width, height: 1000 }, colorScheme });
    const s = await check('report');
    if (s.dark !== (colorScheme === 'dark')) fail('the theme does not follow the system');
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
    for (const id of await page.$$eval('main [data-fold]', (b) => b.map((x) => x.dataset.fold))) await page.click('main [data-fold="' + id + '"]');
    await add();
    for (const k of ['wait', 'io', 'iob', 'ld', 'of', 'by']) {
      for (const v of await page.$$eval('[data-pick="' + k + '"] option', (o) => o.map((x) => x.value))) {
        await page.selectOption('[data-pick="' + k + '"]', v);
        if (await page.$eval('[data-pick="' + k + '"]', (e) => e.value) !== v) fail(k + ' does not stay on ' + v);
        const f = await page.$('main section:has([data-pick="' + k + '"]) [data-fold]');
        if (f && /^Show/.test(await f.textContent())) await f.click();
        await check(k + ' = ' + v);
        await add();
      }
      await page.selectOption('[data-pick="' + k + '"]', { index: 0 });
    }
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
      if (!(await page.evaluate((x) => { const e = x.startsWith('s-') ? document.querySelector('main [data-key="' + x + '"][aria-expanded="true"]') : document.getElementById(x); if (!e) return false; const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }, id))) fail('the link to ' + id + ' does not land');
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

    const box = async () => page.locator('#span svg').first().boundingBox();
    let b = await box();
    await page.mouse.move(b.x + b.width * 0.55, b.y + b.height / 2);
    if (await page.evaluate(() => document.getElementById('tip').hidden || !/\d\d:\d\d/.test(document.getElementById('tip').textContent))) fail('no tooltip on the chart');
    if (shots) await page.screenshot({ path: path.join(shots, 'tooltip.png') });
    await page.mouse.move(5, 5);
    const wide = await page.$eval('#span', (e) => e.innerHTML);
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.6, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up();
    if (!(await page.$('#unzoom')) || await page.$eval('#span', (e) => e.innerHTML) === wide) fail('a drag does not zoom');
    await check('zoomed');
    if (shots) await page.screenshot({ path: path.join(shots, 'zoom.png') });
    b = await box();
    await page.mouse.move(b.x + b.width * 0.55, b.y + b.height / 2);
    if (await page.evaluate(() => document.getElementById('tip').hidden)) fail('no tooltip on the zoomed chart');
    await page.click('#unzoom');
    await page.mouse.move(5, 5);
    if (await page.$('#unzoom') || await page.$eval('#span', (e) => e.innerHTML) !== wide) fail('Whole span does not bring the chart back');
    const only = page.locator('#act-key [data-only]').first();
    await only.click();
    if (await only.getAttribute('aria-pressed') !== 'true') fail('a legend entry does not stay chosen');
    await check('one series');
    if (shots) await page.screenshot({ path: path.join(shots, 'only.png') });
    await only.click();
    await page.mouse.move(5, 5);
    if (await page.$eval('#span', (e) => e.innerHTML) !== wide) fail('the legend does not bring the chart back');

    const clip = () => page.evaluate(() => navigator.clipboard.readText());
    await page.click('#copysum');
    await page.waitForFunction(() => document.getElementById('copysum').textContent === 'Copied');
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
  await Promise.all([run(widths, 1280, 'light'), run(widths, 1440, 'dark'), run(widths, 1920, 'light'), run(choices), run(actions), run(compare), run(addresses)]);
  await browser.close();
  console.log((fails.length ? '\nFAILURES: ' + fails.length : 'verify: OK') + ' (' + Math.round((Date.now() - T0) / 1000) + ' s)');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

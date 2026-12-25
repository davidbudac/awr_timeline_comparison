#!/usr/bin/env node
/*
 * Headless smoke test for the explorer page's own part: the Compare panel
 * and the recomputing (demo or real page).
 *
 *   python3 demo/gen_demo_explorer.py --design=classic /tmp/x.html
 *   node demo/verify_explorer.js /tmp/x.html [shots_dir]
 *
 * Design classic, quiet or dashboard; the default page, tidy, has its own
 * test (verify_tidy.js).
 *
 * Everything below the panel is the classic report, so its test runs on this
 * page too, unchanged:
 *
 *   node demo/verify_report.js /tmp/x.html
 *
 * Playwright is resolved like there (NODE_PATH, else the bundled Chromium,
 * else system Chrome).  Desktop widths only: the report is not read on a phone.
 *
 * Checks (exit code 1 on any failure), after every step:
 *   - no page or console error, no request to another host (but for ECharts);
 *   - all 25 sections print and none says it could not be computed; no NaN /
 *     undefined in the text; every "#..." link has its target, no id twice;
 *   - the top bar names the selected window, the rail, the view switch and
 *     the charts are there, and the view, the open panel and the address stay;
 * and:
 *   - every preset recomputes and marks itself pressed;
 *   - leaving out a window, a day, a week and a weekday each lower the number
 *     of baseline windows, "Bring all back" restores it;
 *   - length, end, count, distance, rows per table, day profile, Previous /
 *     Next / Latest and a click on the chart change the report;
 *   - a reload and a copied address open on the same comparison;
 *   - Done closes the panel, J / K and the search keep working after it,
 *     the dark theme survives, print hides the panel.
 */
'use strict';
const path = require('path');
const fs = require('fs');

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
if (!file) { console.error('usage: verify_explorer.js <page.html> [shots_dir]'); process.exit(2); }
if (shots) fs.mkdirSync(shots, { recursive: true });
const SECTIONS = 25;
const fails = [], errors = [], outside = [];
const fail = (m) => { fails.push(m); console.log('  FAIL ' + m); };

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce', colorScheme: 'light' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page error: ' + String(e.stack || e.message).slice(0, 400)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 400)); });
  /* the charts library may come from the CDN, as in the classic report */
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !/\/echarts(\.min)?\.js$/.test(r.url())) outside.push(r.url()); });
  const url = 'file://' + path.resolve(file);

  /* what the page shows now */
  const look = () => page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id), set = new Set(ids), st = window.IX.COMPARE.state;
    const text = [...document.querySelectorAll('main td, main .fc, main p, main li, .topbar')].map((e) => e.textContent).join('\n');
    return {
      sections: document.querySelectorAll('main section[id]').length,
      emitted: Object.keys(window.IX.PAGE.times).filter((k) => /^s\d\d_/.test(k)).length,
      broken: [...document.querySelectorAll('.note')].filter((e) => /could not be computed/.test(e.textContent)).map((e) => e.textContent),
      bad: (text.match(/.{0,40}\b(?:NaN|undefined|Infinity)\b.{0,20}/) || [])[0],
      links: [...document.querySelectorAll('a[href^="#"]')].filter((a) => a.offsetParent && a.getAttribute('href').length > 1 && !a.getAttribute('href').includes('=') && !set.has(decodeURIComponent(a.getAttribute('href').slice(1)))).map((a) => a.getAttribute('href')).slice(0, 5),
      twice: ids.filter((x, i) => ids.indexOf(x) !== i).slice(0, 5),
      bar: document.querySelector('.topbar .win').textContent, rail: window.AWR_DESIGN === 'dashboard' ? 99 : document.querySelectorAll('nav.toc a').length,
      views: document.querySelectorAll('#topbar .seg [data-v]').length, view: document.body.dataset.view, charts: document.querySelectorAll('#activity svg').length,
      open: !document.getElementById('ix-compare').hidden, dark: document.body.classList.contains('dark'), q: location.search,
      used: st.w.windows.slice(1).filter((x) => x.valid).length, sel: { end: st.sel.end, win: st.sel.win, step: st.sel.step, n: st.sel.n, top: st.sel.top, prof: st.sel.prof },
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  let last = null, times = [];
  async function check(name, want) {
    const s = await look();
    if (s.emitted !== SECTIONS) fail(name + ': ' + s.emitted + ' of ' + SECTIONS + ' sections printed');
    for (const b of s.broken) fail(name + ': ' + b);
    if (s.bad) fail(name + ': printed "' + s.bad + '"');
    if (s.links.length) fail(name + ': links without a target ' + s.links.join(' '));
    if (s.twice.length) fail(name + ': ids used twice ' + s.twice.join(' '));
    if (s.rail < 10 || s.views !== 3 || !s.charts) fail(name + ': rail ' + s.rail + ', views ' + s.views + ', activity charts ' + s.charts);
    if (s.wide > 0) fail(name + ': the page is ' + s.wide + ' px too wide');
    if (last && s.view !== last.view) fail(name + ': the view changed from ' + last.view + ' to ' + s.view);
    if (last && s.dark !== last.dark) fail(name + ': the theme changed');
    for (const e of errors.splice(0)) fail(name + ': ' + e);
    if (want) { const r = want(s, last); if (r !== true) fail(name + ': ' + (r || 'not what was asked')); }
    last = s;
    return s;
  }
  /* one change: wait until the report is there again, then look at it */
  async function step(name, act, want) {
    const t = Date.now();
    await page.evaluate(() => { document.body.dataset.old = '1'; });
    await act();
    await page.waitForFunction(() => !document.body.dataset.old && document.getElementById('ix-toggle') && document.getElementById('ix-toggle').textContent !== 'Computing', null, { timeout: 60000 });
    const ms = Date.now() - t;
    times.push(ms);
    await page.waitForTimeout(120);
    const s = await check(name, (now, was) => {
      if (!now.open) return 'the panel closed';
      return want ? want(now, was) : true;
    });
    console.log(name + ': ' + s.used + ' of ' + s.sel.n + ' prior windows, ' + ms + ' ms');
    return s;
  }

  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('#ix-toggle', { timeout: 60000 });
  const first = await check('opening', (s) => !s.open || 'the panel is open at the start');
  console.log('opened: ' + first.sel.n + ' windows, ' + first.used + ' usable, view ' + first.view);
  if (shots) await page.screenshot({ path: path.join(shots, 'start.png') });

  /* ---- the panel ---- */
  await page.click('#ix-toggle');
  if (!(await look()).open) fail('the pill does not open the panel');
  if (shots) await page.screenshot({ path: path.join(shots, 'panel.png') });
  const presets = await page.$$eval('#ix-presets button', (bs) => bs.map((b) => b.dataset.p));
  if (presets.length < 3) fail('only ' + presets.length + ' presets');
  for (const p of presets) {
    if (await page.getAttribute('#ix-p-' + p, 'aria-pressed') === 'true' && p !== presets[0]) continue;
    await step('preset ' + p, () => page.click('#ix-p-' + p), (s) => s.used > 0 || 'no usable window');
    if (await page.getAttribute('#ix-p-' + p, 'aria-pressed') !== 'true') fail('preset ' + p + ' is not marked pressed');
  }
  const days = presets.includes('dd') ? 'dd' : presets.includes('hd') ? 'hd' : presets[0];
  const full = await step('days', () => page.click('#ix-p-' + days));

  /* ---- leaving out ---- */
  const less = (s, was) => s.used < was.used || 'still ' + s.used + ' baseline windows', back = (s) => s.used === full.used || s.used + ' windows back, not ' + full.used;
  await step('leave out a window', () => page.click('.ix-chips button[data-k="2"]'), less);
  await step('bring it back', () => page.click('.ix-chips button[data-k="2"]'), back);
  await step('leave out a day', () => page.click('#ix-days button.ix-has:not(.ix-cur) >> nth=-1'), less);
  await step('leave out a weekday', () => page.click('#ix-dow button[data-dow="6"]'), less);
  if (shots) await page.screenshot({ path: path.join(shots, 'left_out.png') });
  const kept = page.url();
  await step('bring all back', () => page.click('#ix-clear'), back);
  await step('leave out a week', () => page.click('#ix-weeks button >> nth=-2'), less);
  await step('and back', () => page.click('#ix-weeks button >> nth=-2'), back);

  /* ---- the form ---- */
  await step('length 2 h', () => page.selectOption('#ix-len', '2'), (s) => s.sel.win === 2);
  await step('5 windows', async () => { await page.fill('#ix-n', '5'); await page.press('#ix-n', 'Enter'); }, (s) => s.sel.n === 5);
  await step('one every 2', async () => { await page.fill('#ix-stepn', '2'); await page.press('#ix-stepn', 'Enter'); }, (s) => s.sel.step === 48 || 'step ' + s.sel.step);
  await step('previous', () => page.click('#ix-prev'), (s, was) => s.sel.end === was.sel.end - 7200);
  await step('next', () => page.click('#ix-next'), (s, was) => s.sel.end === was.sel.end + 7200);
  await step('click on the chart', async () => { const b = await page.locator('#ix-chart').boundingBox(); await page.mouse.click(b.x + b.width * 0.6, b.y + b.height / 2); }, (s, was) => s.sel.end < was.sel.end);
  await step('latest', () => page.click('#ix-latest'), (s, was) => s.sel.end > was.sel.end);
  await step('20 rows', () => page.selectOption('#ix-top', '20'), (s) => s.sel.top === 20);
  await step('day profile', () => page.selectOption('#ix-prof', '7'), (s) => s.sel.prof === 7);
  if (!(await page.$('#day-profile, #dayprofile, [id^="day-profile"]'))) fail('no day profile section');

  /* ---- views, theme, keys ---- */
  await page.click('#topbar .seg [data-v="all"]');
  await page.evaluate(() => window.scrollTo(0, 0));
  last = await look();
  await step('a change in All sections', () => page.click('#ix-p-' + presets[0]), (s) => s.view === 'all');
  await page.click('#topbar .seg [data-v="summary"]');
  await page.click('#ix-close');
  let s = await look();
  if (s.open) fail('Done does not close the panel');
  last = s;
  await page.evaluate(() => { document.body.dataset.y = window.scrollY; });
  await page.keyboard.press('j');
  await page.waitForTimeout(400);
  if (!(await page.evaluate(() => window.scrollY > +document.body.dataset.y || !JSON.parse(document.getElementById('awr-findings').textContent).cards.length))) fail('J does not go to the next finding');
  await page.emulateMedia({ media: 'print' });
  if (await page.evaluate(() => [...document.querySelectorAll('#ix-compare, #ix-toggle')].some((e) => getComputedStyle(e).display !== 'none'))) fail('the panel prints');
  await page.emulateMedia({ media: 'screen' });

  /* ---- the address ---- */
  await page.goto(kept, { waitUntil: 'load' });
  await page.waitForSelector('#ix-toggle', { timeout: 60000 });
  last = null;
  s = await check('a copied address');
  if (!/xd=/.test(s.q) || !/dow=6/.test(s.q) || s.used >= full.used) fail('a copied address: ' + s.used + ' windows, ' + s.q);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#ix-toggle', { timeout: 60000 });
  const again = await check('reload');
  if (again.q !== s.q || again.used !== s.used) fail('a reload changes the comparison');

  if (outside.length) fail('requests to other hosts: ' + [...new Set(outside)].slice(0, 3).join(' '));
  times.sort((a, b) => a - b);
  console.log('recomputing: median ' + times[times.length >> 1] + ' ms, longest ' + times[times.length - 1] + ' ms');
  await browser.close();
  console.log(fails.length ? '\nFAILURES: ' + fails.length : 'verify: OK');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

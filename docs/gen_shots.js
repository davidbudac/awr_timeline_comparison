#!/usr/bin/env node
/*
 * gen_shots.js -- crops of the demo report for the website and the README.
 *
 *   NODE_PATH=<any node_modules with playwright> node docs/gen_shots.js [name ...]
 *
 * Writes docs/assets/shot_<name>.jpg and shot_<name>_dark.jpg from
 * docs/examples/demo_busy_db.html (shot_compare: demo_busy_db_explorer.html).  Run it after regenerating the demo when a
 * cropped part changed.  Docs-only tooling, like demo/ -- the toolkit never
 * needs it.
 */
var path = require('path');
var chromium = require('playwright').chromium;
var OUT = path.join(__dirname, 'assets');
var URL = 'file://' + path.join(__dirname, 'examples', 'demo_busy_db.html');
var LIVE = 'file://' + path.join(__dirname, 'examples', 'demo_busy_db_explorer.html');

/* sel: the element; to: cut below this element's bottom (inside sel);
   pad: extra space around it; h: at most this tall. */
var SHOTS = [
  { name: 'verdict',  view: 'summary',  sel: '#verdict', to: '#pills', pad: 28 },
  { name: 'io',       view: 'summary',  sel: '#f-io', to: '#f-io .fc-b' },
  { name: 'io_next',  view: 'summary',  sel: '#f-io .fc-hint', to: '#f-io .fc-hint', pad: 20, end: 0 },
  { name: 'plan',     view: 'summary',  sel: '#f-plan-7k2m9dx4qp1zb', to: '#f-plan-7k2m9dx4qp1zb .fc-b' },
  { name: 'dbtime',   view: 'summary',  sel: '#f-dbtime', to: '#f-dbtime .fc-b' },
  { name: 'activity', view: 'timeline', sel: '#activity', to: '#ax-cls', pad: 0 },
  { name: 'timeline', view: 'timeline', sel: '#tl', h: 640 },
  { name: 'page',     view: 'summary',  page: true }
];

(async function () {
  var only = process.argv.slice(2);
  var browser = await chromium.launch().catch(function () { return chromium.launch({ channel: 'chrome' }); });
  await Promise.all(['light', 'dark'].map(async function (theme) {
    var ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1.5, colorScheme: theme });
    var page = await ctx.newPage();
    await page.addInitScript(function (t) { localStorage.setItem('awr-theme', t); }, theme);
    await page.goto(URL);
    /* the file unpacks its page first */
    await page.waitForFunction(function () { return window.AWR_setView && document.readyState === 'complete'; });
    await page.addStyleTag({ content: '#to-top,.to-top,.totop{display:none!important}' });
    await page.waitForTimeout(1200);
    for (var i = 0; i < SHOTS.length; i++) {
      var s = SHOTS[i];
      if (only.length && only.indexOf(s.name) < 0) continue;
      var file = path.join(OUT, 'shot_' + s.name + (theme === 'dark' ? '_dark' : '') + '.jpg');
      await page.evaluate(function (s) {
        window.AWR_setView(s.view, false);
        [].forEach.call(document.querySelectorAll('body *'), function (e) {
          if (e.childElementCount < 2 && /^\W*Top$/.test(e.textContent) && getComputedStyle(e).position === 'fixed') e.style.display = 'none';
        });
        var e = s.sel && document.querySelector(s.sel);
        var card = e && e.closest('article.fc');
        if (card && window.AWR_fcOpen) window.AWR_fcOpen(card);
        window.scrollTo(0, 0);
      }, s);
      await page.waitForTimeout(500);
      if (s.page) { await page.screenshot({ path: file, type: 'jpeg', quality: 82 }); continue; }
      var clip = await page.evaluate(function (s) {
        var pad = s.pad || 0, r = document.querySelector(s.sel).getBoundingClientRect();
        var bottom = s.to ? document.querySelector(s.to).getBoundingClientRect().bottom + (s.end === 0 ? 0 : 14) : r.bottom;
        var h = Math.min(bottom - r.top, s.h || 1e6);
        return { x: r.left + scrollX - pad, y: r.top + scrollY - (s.to && pad ? 0 : pad), width: r.width + 2 * pad, height: h + (s.end === 0 ? 0 : s.to ? 1 : 2) * pad };
      }, s);
      await page.screenshot({ path: file, type: 'jpeg', quality: 82, clip: clip, fullPage: true });
    }
    if (only.length && only.indexOf('compare') < 0) return;
    await page.setViewportSize({ width: 1360, height: 1100 });
    await page.goto(LIVE);
    await page.waitForSelector('#ix-toggle');
    await page.waitForTimeout(1200);
    await page.click('#ix-toggle');
    await page.waitForTimeout(700);
    await page.locator('#ix-compare').screenshot({ path: path.join(OUT, 'shot_compare' + (theme === 'dark' ? '_dark' : '') + '.jpg'), type: 'jpeg', quality: 82 });
  }));
  await browser.close();
})().catch(function (e) { console.error(e); process.exit(1); });

#!/usr/bin/env node
/*
 * gen_shots.js -- crops of the demo report for the website and the README.
 *
 *   NODE_PATH=<any node_modules with playwright> node docs/gen_shots.js [name ...]
 *
 * Writes docs/assets/shot_<name>.jpg and shot_<name>_dark.jpg from the default
 * report, docs/examples/demo_busy_db_explorer.html (LIVE), and from the classic
 * one, docs/examples/demo_busy_db.html (SHOTS).  Run it after regenerating the
 * demo when a cropped part changed.  Docs-only tooling, like demo/ -- the toolkit never
 * needs it.
 */
var path = require('path');
var chromium = require('playwright').chromium;
var OUT = path.join(__dirname, 'assets');
var CLASSIC = 'file://' + path.join(__dirname, 'examples', 'demo_busy_db.html');
var LIVE = 'file://' + path.join(__dirname, 'examples', 'demo_busy_db_explorer.html');

/* sel: the element; to: cut below this element's bottom (inside sel);
   pad: extra space around it; h: at most this tall. */
var SHOTS = [
  { name: 'verdict',  view: 'summary',  sel: '#verdict', to: '#pills', pad: 28 },
  { name: 'io',       view: 'summary',  sel: '#f-io', to: '#f-io .fc-b' },
  { name: 'plan',     view: 'summary',  sel: '#f-plan-7k2m9dx4qp1zb', to: '#f-plan-7k2m9dx4qp1zb .fc-b' },
  { name: 'dbtime',   view: 'summary',  sel: '#f-dbtime', to: '#f-dbtime .fc-b' },
  { name: 'timeline', view: 'timeline', sel: '#tl', h: 640 }
];

/* the default page: hash opens it there; from / to: the first and the last
   element of the crop, a screenful without them, end: room below; open: a fold to open first */
var LIVES = [
  { name: 'page' },
  { name: 'answer',  from: '#top', to: '#activity' },
  { name: 'moved',   from: '#moved', to: '#moved .hint summary', end: 12 },
  { name: 'next',    from: '#moved .hint .say', to: '#moved .hint pre', open: '#moved .hint details', pad: 14, w: 860 },
  { name: 'changed', hash: '#c-7k2m9dx4qp1zb', from: '#changes', to: '#changes' },
  { name: 'windows', hash: '#view=timeline' },
  { name: 'compare', click: '#ix-toggle', from: '#ix-compare', to: '#ix-compare', pad: 0 }
];

(async function () {
  var only = process.argv.slice(2);
  var browser = await chromium.launch().catch(function () { return chromium.launch({ channel: 'chrome' }); });
  await Promise.all(['light', 'dark'].map(async function (theme) {
    var ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1.5, colorScheme: theme });
    var page = await ctx.newPage();
    await page.addInitScript(function (t) { localStorage.setItem('awr-theme', t); }, theme);
    await page.goto(CLASSIC);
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
      var clip = await page.evaluate(function (s) {
        var pad = s.pad || 0, r = document.querySelector(s.sel).getBoundingClientRect();
        var bottom = s.to ? document.querySelector(s.to).getBoundingClientRect().bottom + (s.end === 0 ? 0 : 14) : r.bottom;
        var h = Math.min(bottom - r.top, s.h || 1e6);
        return { x: r.left + scrollX - pad, y: r.top + scrollY - (s.to && pad ? 0 : pad), width: r.width + 2 * pad, height: h + (s.end === 0 ? 0 : s.to ? 1 : 2) * pad };
      }, s);
      await page.screenshot({ path: file, type: 'jpeg', quality: 82, clip: clip, fullPage: true });
    }
    for (i = 0; i < LIVES.length; i++) {
      s = LIVES[i];
      if (only.length && only.indexOf(s.name) < 0) continue;
      await page.setViewportSize({ width: 1360, height: s.click ? 1100 : 860 });
      await page.goto('about:blank');
      await page.goto(LIVE + (s.hash || ''));
      await page.waitForSelector('#ix-toggle');
      if (s.click) await page.click(s.click);
      await page.evaluate(function (s) {
        if (s.open) document.querySelector(s.open).open = true;
        document.activeElement.blur();
        if (s.from) document.querySelector('#topbar').style.visibility = 'hidden';
      }, s);
      await page.waitForTimeout(900);
      var opt = { path: path.join(OUT, 'shot_' + s.name + (theme === 'dark' ? '_dark' : '') + '.jpg'), type: 'jpeg', quality: 86 };
      if (s.from) {
        opt.fullPage = true;
        opt.clip = await page.evaluate(function (s) {
          var pad = s.pad == null ? 28 : s.pad, a = document.querySelector(s.from).getBoundingClientRect(), b = document.querySelector(s.to).getBoundingClientRect();
          return { x: a.left + scrollX - pad, y: a.top + scrollY - pad, width: (s.w || a.width) + 2 * pad, height: b.bottom - a.top + pad + (s.end || pad) };
        }, s);
      }
      await page.screenshot(opt);
    }
  }));
  await browser.close();
})().catch(function (e) { console.error(e); process.exit(1); });

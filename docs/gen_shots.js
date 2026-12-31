#!/usr/bin/env node
/*
 * gen_shots.js -- pictures of the demo reports for the website and the README.
 *
 *   NODE_PATH=<any node_modules with playwright> node docs/gen_shots.js [name ...]
 *
 * Writes docs/assets/shot_<name>.jpg and shot_<name>_dark.jpg from the default
 * report, docs/examples/demo_busy_db_explorer.html, and, for the names that
 * start with classic_, from the same run in the classic look,
 * demo_busy_db_explorer_classic.html.  Run it after regenerating the demo when
 * a pictured part changed.  Docs-only tooling, like demo/ -- the toolkit never
 * needs it.
 *
 * page / finding / windows and their classic_ twins are one screen each, all of
 * the same size: the home page swaps them in one frame.
 */
var path = require('path');
var chromium = require('playwright').chromium;
var OUT = path.join(__dirname, 'assets'), EX = 'file://' + path.join(__dirname, 'examples') + '/demo_busy_db_explorer';
var IO = '#moved [data-open="f-IO"]', PLAN = '#sql [data-open="s-7k2m9dx4qp1zb"]';

/* the box around some elements, in page coordinates */
function box(p, sels, pad) {
  return p.evaluate(function (a) {
    var r = a[0].map(function (q) { return document.querySelector(q).getBoundingClientRect(); }), pad = a[1] || 0;
    var x = Math.min.apply(null, r.map(function (b) { return b.left; })) - pad, y = Math.min.apply(null, r.map(function (b) { return b.top; })) + scrollY - pad;
    return { x: x, y: y, width: Math.max.apply(null, r.map(function (b) { return b.right; })) + pad - x, height: Math.max.apply(null, r.map(function (b) { return b.bottom; })) + scrollY + pad - y };
  }, [sels, pad]);
}
/* scroll an element to this many pixels below the top of the screen */
async function go(p, sel, off) {
  await p.evaluate(function (a) { window.scrollTo({ top: document.querySelector(a[0]).getBoundingClientRect().top + scrollY - a[1], behavior: 'instant' }); }, [sel, off]);
  await p.waitForTimeout(600);
}
async function press(p, sel) { await p.click(sel); await p.waitForTimeout(700); }
/* a list and the panel beside it, which shows the row under the pointer */
async function list(p, sec, row) {
  await press(p, row); await go(p, sec, 110); await p.hover(row); await p.waitForTimeout(700);
  var c = await box(p, [sec], 14), d = await box(p, ['#side'], 14);
  return { x: c.x, y: c.y, width: d.x + d.width - c.x, height: c.height };
}

/* each returns the part to picture; nothing = the screen as it is */
var SHOTS = {
  page: async function () {},
  finding: async function (p) { await press(p, IO); await go(p, '#moved', 110); await p.hover(IO); await p.waitForTimeout(700); },
  windows: async function (p) { await press(p, '[data-view="timeline"]'); },
  answer: async function (p) { return box(p, ['#top', '#scope'], 20); },
  moved: async function (p) { var c = await list(p, '#moved', IO); c.height = (await box(p, ['#moved summary'])).y + 30 - c.y; return c; },
  changed: async function (p) { var c = await list(p, '#sql', PLAN); c.height = Math.min(c.height, 722); return c; },
  who: async function (p) { await press(p, '[data-open="d-who"]'); await p.evaluate(function () { document.activeElement.blur(); }); var c = await box(p, ['#diag'], 0); c.height = Math.min(c.height, 760); return c; },
  compare: async function (p) { await press(p, '#ix-toggle'); return box(p, ['#ix-compare']); },
  next: async function (p) {
    await press(p, IO); await press(p, '#moved >> text=Next step');
    return p.evaluate(function () {
      var e = [].find.call(document.querySelectorAll('#moved button, #moved summary'), function (x) { return /Next step/.test(x.textContent); }), d = e.closest('details');
      var up = d.previousElementSibling.getBoundingClientRect(), pre = d.querySelector('pre').getBoundingClientRect();
      return { x: up.left - 16, y: up.top + scrollY - 12, width: Math.min(888, document.querySelector('#moved').getBoundingClientRect().right - up.left + 4), height: pre.bottom - up.top + 28 };
    });
  },
  classic_page: async function () {},
  classic_finding: async function (p) { await p.evaluate(function () { location.hash = '#f-io'; }); await p.waitForTimeout(700); await go(p, '#f-io', 80); },
  classic_windows: async function (p) { await p.evaluate(function () { window.AWR_setView('timeline', false); }); await p.waitForTimeout(700); await go(p, '#tl', 62); }
};

(async function () {
  var only = process.argv.slice(2), jobs = [];
  Object.keys(SHOTS).forEach(function (n) { if (!only.length || only.indexOf(n) >= 0) jobs.push([n, 'light'], [n, 'dark']); });
  var browser = await chromium.launch().catch(function () { return chromium.launch({ channel: 'chrome' }); });
  async function one(name, theme) {
    var old = /^classic_/.test(name), ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1.5, colorScheme: theme, reducedMotion: 'reduce' }), p = await ctx.newPage();
    await p.addInitScript(function (t) { localStorage.setItem('awr-theme', t); }, theme);
    await p.goto(EX + (old ? '_classic' : '') + '.html');
    /* the file unpacks its page first */
    await p.waitForSelector(old ? '#verdict' : '.sc-plot svg', { timeout: 30000 });
    await p.waitForTimeout(1000);
    var clip = await SHOTS[name](p);
    /* the classic look's floating Top button */
    if (old) await p.evaluate(function () { [].forEach.call(document.querySelectorAll('body *'), function (e) { if (e.childElementCount < 2 && /^\W*Top$/.test(e.textContent) && getComputedStyle(e).position === 'fixed') e.style.display = 'none'; }); });
    var opt = { path: path.join(OUT, 'shot_' + name + (theme === 'dark' ? '_dark' : '') + '.jpg'), type: 'jpeg', quality: 86 };
    if (clip) { opt.clip = clip; opt.fullPage = true; }
    if (!/finding|moved|changed/.test(name)) await p.mouse.move(1, 859);
    await p.screenshot(opt);
    await ctx.close();
    console.log(path.basename(opt.path));
  }
  /* a few pages at a time */
  while (jobs.length) await Promise.all(jobs.splice(0, 6).map(function (j) { return one(j[0], j[1]); }));
  await browser.close();
})().catch(function (e) { console.error(e); process.exit(1); });

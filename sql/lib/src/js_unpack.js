/* js_unpack: opens the packed elements of a report (format: sql/lib/pack.plsql). */
window.AWR_Z = (function () {
  'use strict';
  const EXC = {};
  /* what a packed element holds: base 94, 11 characters for 9 bytes, a dot at every line end */
  function bytes(el) {
    const n = +el.dataset.n, out = new Uint8Array(Math.ceil(n / 9) * 9), M = 78074896, K = 16777216;
    let o = 0;
    for (const s of el.textContent.split('\n')) {
      for (let p = 0; p + 11 <= s.length; p += 11) {
        let t = 0, c = 0, x;
        for (let i = p; i < p + 7; i++) { x = s.charCodeAt(i); t = t * 94 + x - (x > 60 ? 33 : 32); }
        for (let i = p + 7; i < p + 11; i++) { x = s.charCodeAt(i); c = c * 94 + x - (x > 60 ? 33 : 32); }
        /* t * M + c has 72 bits: three times 24 */
        const lo = (t % K) * M + c, hi = Math.floor(t / K) * M + Math.floor(lo / K);
        for (const v of [Math.floor(hi / K), hi % K, lo % K]) { out[o++] = v >> 16; out[o++] = v >> 8; out[o++] = v; }
      }
    }
    if (o !== out.length) throw new Error('the file is cut off or was changed');
    return out.subarray(0, n);
  }
  async function gunzip(el) {
    if (!window.DecompressionStream) throw new Error('this browser cannot unpack the data; it needs Chrome or Edge 80, Firefox 113 or Safari 16.4 or newer');
    return new Uint8Array(await new Response(new Blob([bytes(el)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }
  /* a column: next() is a number, null, or EXC for one that is in the text;
     next(1) keeps a number over 2 ** 53 exact, as a BigInt */
  function column(a, b) {
    let i = 0, j = 0;
    const nib = () => { const v = b[j >> 1]; return j++ & 1 ? v & 15 : v >> 4; };
    return { n: a.length, next(big) {
      const t = a[i++], more = t >> 4;
      let v = t & 15;
      if (!v && more) return more === 15 ? null : EXC;
      if (more < 13) { for (let k = 0; k < more; k++) v = v * 16 + nib(); return v; }
      let s = '0x' + v.toString(16);
      for (let k = 0; k < more; k++) s += nib().toString(16);
      return big ? BigInt(s) : Number(BigInt(s));
    } };
  }
  /* the text as it was: first the numbers, then the repeats */
  function text(z, total, cols) {
    const lit = new Uint8Array(total), out = new Uint8Array(total), num = cols[0], run = cols[1], dist = cols[2], len = cols[3];
    let n = 0, i = 0, o = 0, d = 0;
    for (let k = 0; k < z.length; k++) {
      if (z[k] !== 1) lit[n++] = z[k];
      else for (const c of String(num.next())) lit[n++] = c.charCodeAt(0);
    }
    for (let k = 0; k < run.n; k++) {
      const r = run.next();
      out.set(lit.subarray(i, i + r), o);
      i += r; o += r;
      d = dist.next() || d;
      const l = len.next() + 40;
      if (d >= l) out.copyWithin(o, o - d, o - d + l);
      else for (let q = o; q < o + l; q++) out[q] = out[q - d];
      o += l;
    }
    out.set(lit.subarray(i, n), o);
    return new TextDecoder().decode(out);
  }
  /* an element: its text, and its columns after the four of the text */
  async function open(el) {
    const u = await gunzip(el), at = (a, b) => String.fromCharCode.apply(null, u.subarray(a, b)), end = u.length - 8;
    const dir = at(end - +at(end, u.length), end).split(' ').map(Number), cols = [];
    let p = dir[1];
    for (let i = 2; i < dir.length; i += 2) cols.push(column(u.subarray(p, p += dir[i]), u.subarray(p, p += dir[i + 1])));
    return { text: text(u.subarray(0, dir[1]), dir[0], cols), cols: cols.slice(4) };
  }
  /* backslash + 4 hex digits is a character */
  const unesc = (s) => s.indexOf('\\') < 0 ? s : s.replace(/\\([0-9A-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  function run(js) { const s = document.createElement('script'); s.textContent = js; document.head.appendChild(s); s.remove(); }
  const $ = (id) => document.getElementById(id);
  /* the last line of the file starts it all: is it there? */
  let begun = false;
  document.addEventListener('DOMContentLoaded', () => { if (!begun) fail(new Error('the file is cut off, or the run that wrote it stopped before the end')); });

  /* the page, and before it the charts library when run_awr_trend.sh put it into the file */
  async function page() {
    begun = true;
    const lib = $('awr-lib');
    if (lib) run(new TextDecoder().decode(await gunzip(lib)));
    return unesc((await open($('awr-page'))).text);
  }
  function fail(e) {
    if (window.console) console.error(e);
    const m = $('awr-boot');
    if (m) { m.className = 'awr-fail'; m.textContent = 'This report cannot be shown: ' + (e && e.message || e) + '.'; }
  }
  async function show() {
    try {
      const h = await page();
      document.open();
      document.write(window.echarts ? h : h.replace('</head><body>', '</head><body class="no-charts">'));
      document.close();
    } catch (e) { fail(e); }
  }
  /* the explorer report: the pieces of the classic page into AWR_TPL, then the page script */
  async function explore() {
    try {
      const t = (await page()).split(/^<!--ix ([\w-]+)-->\n/m);
      window.AWR_TPL = {};
      for (let i = 1; i < t.length; i += 2) window.AWR_TPL[t[i]] = t[i + 1];
      run(window.AWR_TPL.meta);
      run(window.AWR_TPL.app);
    } catch (e) { fail(e); }
  }
  return { EXC, open, unesc, run, page, show, explore, fail };
})();

/* Builds and shows the page.  The file as SQL*Plus wrote it holds, besides
   this script, the classic report's own head, scripts and footer in
   <template> elements and the AWR rows in packed data parts.  For a selection
   the classic sections (mods) print their HTML from those rows, and the
   document is replaced by the complete classic report: document.open() drops
   the old document with all its listeners, the parser runs every script in
   the order awr_trend.sql emits them, DOMContentLoaded fires again.  This
   script, its data and window.echarts live on in the window object. */
const PAGE = (function () {
  /* the visual order of awr_trend.sql; 17 last, it moves itself into the head */
  const ORDER = ['s00_params', 's08_overview', 's09_ash_timeline', 's07_summary', 's20_load_response', 's28_release_delta', 's29_who', 's01_windows',
    's26_window_similarity', 's16_day_profile', 's25_onset', 's30_host_memory', 's02_load_profile', 's03_sysmetric', 's04_waits_fg', 's22_wait_histogram',
    's05_waits_bg', 's06_top_sql', 's11_top_sql_ash_breakdown', 's18_sqlmon', 's14_segment_io', 's15_file_io', 's12_param_changes', 's19_reference', 's17_narrative'];
  const T = {}, tpl = {}, times = {};
  let head = '';

  /* text of a data part: base64 of gzip */
  async function text_of(el) {
    const b = atob(el.textContent.replace(/\s+/g, '')), a = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return new Response(new Blob([a]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  async function load() {
    const parts = [...document.querySelectorAll('script.awr-part')], t0 = performance.now();
    if (!parts.length) throw new Error('the file holds no data');
    for (const s of await Promise.all(parts.map(text_of))) WORLD.parse(s, T);
    for (const t of document.querySelectorAll('template[id^="ix-"]')) tpl[t.id.slice(3)] = t.innerHTML;
    head = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">\n' + '<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>'
      + document.title.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</title>\n' + tpl.head + '</head>';
    for (const n of ['snap', 'stat', 'sql', 'ashm']) if (!T[n]) throw new Error('the data part with "' + n + '" is missing');
    times.load = performance.now() - t0;
  }
  /* what a section prints; one that fails says so in its place */
  function section(n, w) {
    const t0 = performance.now();
    try {
      return mods[n].emit(w);
    } catch (e) {
      if (window.console) console.error('section ' + n, e);
      return '<section class="vw in-s in-t in-a"><h2>' + HL.esc(n.slice(4).replace(/_/g, ' ')) + '</h2><p class="note">This section could not be computed: ' + HL.esc(String(e && e.message || e)) + '.</p></section>';
    } finally {
      times[n] = performance.now() - t0;
    }
  }
  /* another look (design tidy: tidy.plsql sets window.IX.look) fills an empty page itself */
  const look = () => window.IX && window.IX.look;
  function html(w) {
    if (look()) return head + '<body>' + tpl.libs + tpl.foot + '</body></html>';
    const lib = (s) => s.replace(/<script data-lib="(\w+)"><\/script>/g, (m, n) => tpl['lib-' + n] || '');
    return head + '<body' + (window.echarts ? '' : ' class="no-charts"') + '>\n' + tpl.libs + ORDER.map((n) => lib(section(n, w))).join('\n') + '</main>' + tpl.foot + '</body></html>';
  }
  function show(w) {
    const h = html(w), t0 = performance.now(), y = window.scrollY, view = document.body.dataset.view;
    if (window.echarts) for (const el of document.querySelectorAll('[_echarts_instance_]')) { const c = echarts.getInstanceByDom(el); if (c) c.dispose(); }
    /* what the sections left in the window would be added to */
    for (const k of Object.keys(window)) if (k.startsWith('AWR_') && k !== 'AWR_META') { window[k] = undefined; delete window[k]; }
    document.open();
    document.write(h);
    document.close();
    if (look()) look().start(w);
    if (view && document.body.dataset.view !== view && window.AWR_setView) window.AWR_setView(view);
    if (y) window.scrollTo(0, y);
    times.write = performance.now() - t0;
  }
  return { T, times, load, html, show };
})();

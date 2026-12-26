/* Tidy, what an opened row shows: a value in every window, a statement, a
   finding's evidence, an answer of the diagnosis.  Where the classic section
   already words or tabulates something, its text or table is taken from what
   that section prints and only restyled, so both looks say the same. */
const TIDY_PARTS = (function () {
  const R = TIDY_ROWS, D = TIDY_DRAW, { esc, num, chg, dm, hm, ddm, color } = D;

  /* ---- what the classic sections print ---- */
  const html = (w, m) => w.once('tidy html ' + m, () => mods[m].emit(w));
  const doc = (w, m) => w.once('tidy doc ' + m, () => new DOMParser().parseFromString(html(w, m).replace(/<script\b[\s\S]*?<\/script>/g, ''), 'text/html'));
  /* the value a section assigns to AWR_DATA.<key>, a literal with holes and bare numbers like .5 */
  function payload(w, m, key) {
    return w.once('tidy data ' + key, () => {
      const s = html(w, m), at_ = new RegExp('[.]' + key + '\\s*=\\s*(?=[{])').exec(s);
      if (!at_) return null;
      const a = at_.index + at_[0].length;
      let i = a, d = 0, q = '';
      for (; i < s.length; i++) {
        const c = s[i];
        if (q) { if (c === '\\') i++; else if (c === q) q = ''; } else if (c === '"' || c === "'") q = c;
        else if (c === '{' || c === '[') d++; else if ((c === '}' || c === ']') && --d === 0) break;
      }
      return Function('return ' + s.slice(a, i + 1))();
    });
  }

  /* ---- names of windows ---- */
  const lab = (w, k) => { const t = w.start_of(k); return w.step_hours % 24 ? dm(t) + ' ' + hm(t) : dm(t); };
  const marks = (w) => w.once('tidy marks', () => R.marks(w, R.windows(w)));
  /* the marker on the edge before window k, at or before its start */
  const mark_at = (w, k) => marks(w).filter((m) => m.k === w.weeks_back - k && m.t <= w.start_of(k)).pop();
  const link = (id, text) => '<a href="#sql" data-go="s-' + id + '"><code>' + esc(text || id) + '</code></a>';

  /* ---- classic markup in this page's clothes ---- */
  const GONE = '.c-band,.trend,.bd-ax,.xlink,.copy-btn,.who-bar,.c-z,.sqd-pc,svg,button,script,style,i[aria-hidden],[hidden]:not([data-mk-at])';
  /* this page names a window by its date, not by its offset */
  const OFF = /\u2212(\d[\d.]*[a-z]+)/;
  function dated(w, s) {
    if (!OFF.test(s)) return s;
    const k = w.once('tidy off', () => new Map(w.offset_labels.map((l, i) => [l, i + 1]))), o = OFF.source;
    return s.replace(RegExp(o + ' to ' + o + ', ', 'g'), '').replace(RegExp(o + ' \\(([A-Z][a-z]{2} \\d[^)]*)\\)', 'g'), (x, l, d) => k.has(l) ? d : x).replace(RegExp(o, 'g'), (x, l) => k.has(l) ? lab(w, k.get(l)) : x);
  }
  /* this page says now and this window, and signs its changes */
  const wording = (s) => s.replace(/\u25b2\s*(?=[\d.])/g, '+').replace(/\u25bc\s*(?=[\d.])/g, '\u2212').replace(/[\u25b2\u25bc]\s*/g, '').replace(/(^|\s)-(?=\d)/g, '$1\u2212')
    .replace(/\b([Tt])he Current window\b/g, (x, t) => (t === 'T' ? 'T' : 't') + 'his window').replace(/\bCurrent window\b/g, 'this window').replace(/(^\s*|[.:] )Current(?=[:,] )/g, '$1Now').replace(/\b(?:([Tt])he )?Current(?:'s|\u2019s| (share|value|plan)\b)/g, (x, t, n) => (t === 'T' ? 'T' : 't') + 'his window\u2019s' + (n ? ' ' + n : ''))
    .replace(/\b(\d+) Current waits\b/g, '$1 waits in this window').replace(/(^\s*|[.:] )Current(?= [a-z])/g, '$1This window').replace(/\bCurrent\b/g, 'this window').replace(/\bAAS\b/g, 'active sessions').replace(/\b1 metric changes bucket/g, '1 metric is judged differently').replace(/\bmetrics change bucket/g, 'metrics are judged differently').replace(/\bno metric changes bucket/g, 'no metric is judged differently').replace(/\s+([,.;])(?=\s|$)/g, '$1');
  function soft(w, e) {
    for (const x of e.querySelectorAll('[data-mk-at]')) { const m = mark_at(w, +x.dataset.mkAt); x.replaceWith(m ? (x.dataset.mkPre || ' ') + m.l : ''); }
    for (const x of e.querySelectorAll(GONE)) x.remove();
    for (const x of [...e.querySelectorAll('a')]) {
      const m = x.dataset.ent === 'sql' && /([0-9a-z]{13})$/.exec(x.getAttribute('href') || '');
      if (m) x.outerHTML = linked(w, m[1], x.textContent); else x.replaceWith(...x.childNodes);
    }
    e.normalize();
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), texts = [];
    while (walk.nextNode()) texts.push(walk.currentNode);
    for (const t of texts) if (!t.parentElement.closest('code,pre')) t.data = dated(w, wording(t.data));
    for (const x of e.querySelectorAll('*')) {
      const n = x.classList.contains('num');
      if (x.dataset.go) continue;
      for (const a of ['class', 'style', 'id', 'role', 'aria-label', 'tabindex']) x.removeAttribute(a);
      if (n) x.className = 'n';
    }
    return e;
  }
  const soften = (w, h) => { const t = document.createElement('div'); t.innerHTML = h; return soft(w, t).innerHTML; };
  function table(w, el) {
    const t = el.cloneNode(true), head = [...t.querySelectorAll('thead th')].map((h, i) => h.matches(GONE) ? i : -1).filter((i) => i >= 0);
    for (const o of t.querySelectorAll('[data-w]')) {
      const c = o.tagName === 'TR' ? o.children[0] : o, x = c.textContent.trim(), k = +o.dataset.w, th = c.tagName === 'TH';
      if (/^Cur(rent)?\b/.test(x)) c.textContent = th ? 'Now' : 'Now, ' + lab(w, k); else if (/^\u2212\d/.test(x)) c.textContent = lab(w, k);
    }
    const cap = t.querySelector('caption');
    if (cap) cap.remove();
    soft(w, t);
    /* long words wrap, values and names do not */
    for (const c of t.querySelectorAll('tbody td')) if (c.textContent.length > 30) c.classList.add('w');
    const wide = t.rows[0] && t.rows[0].cells.length > 7;
    if (head.length && !t.querySelector('tbody td[colspan]')) for (const c of t.querySelectorAll('td:empty')) c.innerHTML = '&nbsp;';
    return '<div class="scroll"><table class="mini txt' + (wide ? ' wd' : '') + '">' + t.innerHTML.replace(/\s*data-(?!go)[\w-]+="[^"]*"/g, '') + '</table></div>' + (cap ? para(soften(w, cap.innerHTML), 'dim') : '');
  }
  const titled = (t, body, copy = true) => '<div class="tt"><h3>' + t + '</h3>' + (copy ? '<button type="button" class="lk" data-copy="table">Copy table</button>' : '') + '</div>' + body;
  const code_block = (t, s) => '<div class="tt"><h3>' + t + '</h3><button type="button" class="lk" data-copy="pre">Copy</button></div><pre>' + esc(s) + '</pre>';
  const para = (h, c) => '<p class="' + (c || 'say') + '">' + h + '</p>';
  /* classic rows that carry their windows as a list: rows of this page */
  function spark_rows(el, pre, unit) {
    return [...el.querySelectorAll('tbody tr,tfoot tr')].map((tr) => {
      const s = tr.querySelector('[data-spark]');
      if (!s) return null;
      const t = tr.children[0], tip = t.querySelector('[title]');
      return R.row({ key: pre + (tr.id || t.textContent), dom: 'X', name: t.textContent.trim(), label: t.textContent.trim(), unit: unit == null ? tr.children[1].textContent.trim() : unit, tip: tip && tip.title }, s.dataset.spark.split(',').map((x) => x === '' ? null : +x).reverse());
    }).filter(Boolean);
  }
  /* the one-line answer of a section */
  function answer(w, m, id) {
    const x = new RegExp('AWR_ls\\("' + id + '",("(?:[^"\\\\]|\\\\.)*")\\)').exec(html(w, m));
    if (!x) return '';
    const h = soften(w, JSON.parse(x[1]));
    return /^[a-z][a-z]/.test(h) ? h[0].toUpperCase() + h.slice(1) : h;
  }

  /* ---- one value per window ---- */
  const exact = (x) => typeof x === 'number' ? ' title="' + +x.toPrecision(12) + '"' : '';
  /* cols: [{l, v: oldest first, t: text}]; few windows across, many down in blocks */
  function windows_table(w, cols, stats) {
    const n = w.weeks_back + 1, W = R.windows(w), cell = (c, i) => c.v[i] == null ? '<td class="no" title="' + esc(W[i].ok ? 'AWR holds no value for this window' : 'Skipped: ' + (W[i].why || 'no usable snapshots')) + '">' + (W[i].ok ? 'none' : 'skipped') + '</td>' : '<td' + exact(c.v[i]) + '>' + (c.t ? esc(c.v[i]) : num(c.v[i])) + '</td>';
    if (n <= 10) {
      const st = (c) => { if (!stats || c.t) return '<td></td><td></td>'; const [m, s] = HL.mean_sd(c.v.slice(0, -1)); return '<td' + exact(m) + '>' + num(m) + '</td><td' + exact(s) + '>' + num(s) + '</td>'; };
      return '<div class="scroll"><table class="mini win"><thead><tr><th></th>' + W.map((x) => '<th>' + lab(w, x.k) + '</th>').join('') + (stats ? '<th>Mean before</th><th>Std deviation</th>' : '') + '</tr></thead><tbody>'
        + cols.map((c) => '<tr><td>' + esc(c.l) + '</td>' + W.map((x, i) => cell(c, i).replace('<td', i === n - 1 ? '<td data-now' : '<td')).join('') + (stats ? st(c) : '') + '</tr>').join('') + '</tbody></table></div>';
    }
    const per = Math.max(10, Math.ceil(n / 4)), order = range(n - 1, -1, -1);
    return '<div class="blocks scroll">' + range(0, Math.ceil(n / per)).map((b) => '<table class="mini"><thead><tr><th>Window</th>' + cols.map((c) => '<th>' + esc(c.l) + '</th>').join('') + '</tr></thead><tbody>'
      + order.slice(b * per, (b + 1) * per).map((i) => '<tr' + (i === n - 1 ? ' data-now' : '') + '><td>' + lab(w, W[i].k) + '</td>' + cols.map((c) => cell(c, i)).join('') + '</tr>').join('') + '</tbody></table>').join('') + '</div>';
  }
  /* why a row is red, blue or neither */
  function why(w, r) {
    const z = r.z == null ? '' : Math.abs(r.z) >= 100 ? 'more than 100' : Math.abs(r.z).toFixed(1), side = r.z >= 0 ? 'above' : 'below', far = z ? z + ' standard deviations ' + side + ' the mean of the windows before' : '';
    const of = { large: 'A large move: ' + far + '.', moderate: 'A moderate move: ' + far + '.', improved: 'Moved in the good direction: ' + far + '.', noted: 'It moved, ' + far + ', but this figure is context and never counts as moved.',
      'flat baseline': 'The windows before all had the same value.', 'insufficient history': 'Fewer than 3 windows before hold a value, so it is not judged.' };
    const wide = r.z != null && Math.abs(r.z) > 2;
    let s = r.twin && r.f === false && ['large', 'moderate'].includes(r.bucket) ? 'It moved, ' + far + ', and repeats a figure already counted under another name.' : of[r.bucket] || (r.c == null ? 'No value in this window.' : r.bucket == null ? 'Shown for context, not judged' + (far ? ': ' + far : '') + '.' : wide ? 'Outside its normal range, ' + far + ', but too small a change to matter.' : 'Inside its normal range' + (far ? ', ' + far : '') + '.');
    if (r.bg) s += ' ' + (r.bg === 'background only' ? 'The' : 'Most of the') + ' time is spent by background processes, so it adds ' + (r.bg === 'background only' ? 'nothing' : 'little') + ' to DB time.';
    return s;
  }
  /* what it did hour by hour up to the end of this window */
  const history = (r, l) => D.has_trace(r) ? '<div class="trc">' + (l ? '<p class="axt">' + l + '</p>' : '') + D.trace_head(600) + D.trace(r, 60, 600) + '</div>' : '';
  function detail_in(w, r) {
    const n = w.weeks_back, cols = [{ l: r.unit ? r.unit[0].toUpperCase() + r.unit.slice(1) : 'Value', v: r.v }];
    if (r.waits) { cols.push({ l: 'Waits', v: r.waits }); if (r.unit !== 'ms') cols.push({ l: 'ms per wait', v: r.v.map((x, i) => x != null && r.waits[i] ? x * w.windows[n - i].dur_sec * 1000 / r.waits[i] : null) }); }
    if (r.peak && r.peak.some((x) => x != null)) cols.push({ l: 'Highest minute', v: r.peak });
    const awr = r.dom === 'X' ? r.tip : r.full && r.full !== r.label ? '<code>' + esc(r.full) + '</code>' : r.name !== r.label && !/^Wait class/.test(r.name) ? 'In AWR: <code>' + esc(r.name) + '</code>' : '';
    return para(why(w, r) + (r.n > 1 && r.mu != null ? ' Normal range ' + D.range(r) + '.' : '') + (awr ? ' ' + awr + (/[.>]$/.test(awr) ? '' : '.') : '')) + history(r) + (n > 9 ? '<div data-draw="line" data-r="' + esc(r.key) + '" style="min-height:64px"></div>' : '') + windows_table(w, cols, true)
      + (n > 9 ? para('Mean of the windows before ' + num(r.mu) + ', standard deviation ' + num(r.sd) + ', from ' + r.n + ' windows.', 'dim') : '');
  }
  /* a segment or a file: its reads and its writes */
  const io_detail = (w, r) => '<div class="open">' + (why(w, r) === why(w, r.wr) ? para('<b>Reads and writes.</b> ' + why(w, r)) : para('<b>Reads.</b> ' + why(w, r)) + para('<b>Writes.</b> ' + why(w, r.wr))) + (r.full && r.full !== r.label ? para('<code>' + esc(r.full) + '</code>', 'dim') : '') + '<div class="trcs">' + history(r, 'Reads') + history(r.wr, 'Writes') + '</div>' + windows_table(w, [{ l: 'Reads, ' + r.unit, v: r.v }, { l: 'Writes, ' + r.wr.unit, v: r.wr.v }], true) + '</div>';
  const detail = (w, r) => '<div class="open">' + detail_in(w, r) + '</div>';

  /* ---- a statement ---- */
  const PART = [[2, 'CPU', 'CPU'], [3, 'I/O wait', 'User I/O'], [4, 'Concurrency wait', 'Concurrency'], [5, 'Application wait', 'Application'], [6, 'Cluster wait', 'Cluster'], [7, 'Other', 'Other']];
  /* the rows of a statement: what it cost in total and per run */
  function sql_rows(w, id) {
    const tr = { run: (t, i) => t.ela[i] / 1e3, ex: (t, i) => t.execs[i] * 3600, cpu: (t, i) => t.cpu[i] / 1e3, gets: (t, i) => t.gets[i], reads: (t, i) => t.reads[i], rows: (t, i) => t.rows[i] };
    const a = R.agg(w), info = w.sql_info(id), one = (key, label, unit, fn, plain) => R.row(Object.assign({ key: 'S|' + id + '|' + key, dom: 'SQL', name: id, label, unit, tr: { tab: 'sql', g: (g) => g[0] === id, f: tr[key], d: key === 'ex' ? null : (t, i) => t.execs[i] } }, plain ? {} : { score: (c, mu, sd, n) => ['SQL', id, null, c, mu, sd, n] }),
      w.windows.map((x, k) => { const s = x.valid && a.get(k) && a.get(k).get(id); return s ? fn(s, x) : null; }));
    const per = (f) => (s) => s.execs > 0 ? f(s) / s.execs : null;
    const rows = [one('run', 'Elapsed per run', 'ms', per((s) => s.ela / 1e3)), one('ex', 'Executions', 'per hour', (s, x) => x.dur_sec > 0 ? s.execs * 3600 / x.dur_sec : null, true), one('cpu', 'CPU per run', 'ms', per((s) => s.cpu / 1e3)),
      one('gets', 'Buffer gets per run', '', per((s) => s.gets)), one('reads', 'Physical reads per run', 'blocks', per((s) => s.reads)), one('rows', 'Rows per run', '', per((s) => s.rows), true)];
    return { rows, info };
  }
  function split(w, id) {
    const a = R.agg(w), ex = new Map();
    let wn = 0, wsx = 0;
    for (let k = 0; k <= w.weeks_back; k++) { const s = a.get(k) && a.get(k).get(id); if (s) { ex.set(k, s.execs); if (k) { wn++; wsx += s.execs || 0; } } }
    const t = document.createElement('div');
    t.innerHTML = mods.s06_top_sql._split_block(w, id, a, ex, wn, wsx).join('');
    const q = t.firstElementChild, mode = q.dataset.sqx;
    if (mode === 'nocur') return '';
    const cx = mode === 'tot' ? 1 : +q.dataset.cx, px = mode === 'tot' ? wn : +q.dataset.px, some = px > 0 && mode !== 'new';
    const v = PART.map(([k, l, c]) => { const x = q.querySelector('tr[data-k="' + k + '"]'); return { l, c, now: +x.dataset.xc / cx / 1e3, was: some ? +x.dataset.xp / px / 1e3 : null }; }).filter((x) => x.now > 0 || x.was > 0);
    const T0 = sum(v.map((x) => x.was || 0)), T1 = sum(v.map((x) => x.now)), mx = Math.max(T0, T1) || 1, rise = some && T1 > T0 ? T1 - T0 : 0;
    const bar = (l, key, tot) => '<div class="tb"><span>' + l + '</span><span class="tb-b">' + v.map((x) => '<i title="' + esc(x.l) + ' ' + num(x[key]) + ' ms" style="--c:' + color(x.c) + ';width:' + (100 * (x[key] || 0) / mx).toFixed(2) + '%"></i>').join('') + '</span><b>' + num(tot) + ' ms</b></div>';
    const rd = q.querySelector('.sqx-rd');
    return titled(mode === 'tot' ? 'Where the time went, whole window' : 'Where the time of a run went', (some ? bar('Before', 'was', T0) : '') + bar('Now', 'now', T1)
      + '<table class="mini parts"><thead><tr><th></th><th>Before</th><th>Now</th><th>Share of the rise</th></tr></thead><tbody>' + v.map((x) => '<tr><td>' + D.swatch(color(x.c), x.l) + '</td><td>' + (x.was == null ? 'none' : num(x.was)) + '</td><td>' + num(x.now) + '</td><td>' + (rise ? String(Math.round((x.now - x.was) / rise * 100)).replace('-', '\u2212') + '%' : '') + '</td></tr>').join('') + '</tbody></table>')
      + (rd ? para(soften(w, rd.innerHTML.replace(/^<b>Reads as:<\/b>\s*/, ''))) : '') + (mode === 'tot' ? para('No run finished in this window, so these are totals.', 'dim') : '');
  }
  /* long one-line statements get a line per clause */
  const lines_of = (s) => /\n/.test(s.trim()) ? s : s.replace(/\s(FROM|WHERE|ORDER BY|GROUP BY|HAVING|AND|LEFT JOIN|INNER JOIN|JOIN|SET|VALUES|UNION)\s/g, '\n$1 ');
  const next_step = (t, q) => '<details class="det"><summary>' + t + '</summary>' + code_block('In SQL*Plus', q) + '</details>';
  const plan_step = (w, id, p) => para(soften(w, HL.HINT_TEXT.PLAN)) + next_step('Compare the two plans, a read-only query', HL.hint_fill(HL.HINT_SQL.PLAN, w.dbid, null, null, 0, id, p.was, p.now, undefined, undefined, undefined, w.dbid_list));
  const monitored = (w) => w.meta.sqlmon === 'N' ? [] : [...doc(w, 's18_sqlmon').querySelectorAll('tr[id^="sm-"]')].map((x) => x.id.slice(3));
  /* every statement the page can open: those AWR or SQL Monitor holds something of */
  const statements = (w) => w.once('tidy ids', () => { w.sql_info(''); w.sql_text(''); return new Set([...w.T.$info.keys(), ...w.T.$text.keys(), ...monitored(w)]); });
  const linked = (w, id, text) => statements(w).has(id) ? link(id, text) : '<code>' + esc(text || id) + '</code>';
  const stamp = (s) => { const t = R.t_of(s); return dm(t) + ' ' + hm(t); };
  function stmt(w, id, tr) {
    const { rows, info } = sql_rows(w, id), W = R.windows(w), a = R.agg(w), text = w.sql_text(id) || '', len = w.sql_len(id), plan = R.new_plan(w, id), pv = R.plans_of(w, id).slice().reverse();
    const at_ = (f) => W.map((x) => { const s = x.ok && a.get(x.k) && a.get(x.k).get(id); return s ? f(s) : null; }), ash = w.ash_sql().get(id), plans = w.sql_plans(id).filter((p, i, l) => p.phv > 0 || l.every((x) => !(x.phv > 0)));
    let mon = null;
    if (w.meta.sqlmon !== 'N') { const m = doc(w, 's18_sqlmon').getElementById('sm-' + id); mon = m && m.nextElementSibling && m.nextElementSibling.matches('.sqlmon-detail') ? m.nextElementSibling : null; }
    const drill = mon && mon.querySelector('pre'), ran = W.some((x) => x.ok && a.get(x.k) && a.get(x.k).has(id)), parts = split(w, id), seen = mon && [...mon.querySelectorAll('tbody td')].some((x) => x.cellIndex && /\d/.test(x.textContent));
    return '<div class="open">' + (ran ? rows.map((r) => tr(r, { sub: r.unit })).join('') : para('AWR kept no run of it in any of these windows.')) + '<div class="' + (parts ? 'two' : 'gap') + '">' + (parts ? '<div>' + parts + '</div>' : '') + '<div>'
      + code_block('Statement' + (info.schema ? ', schema ' + esc(info.schema) : ''), lines_of(text) || 'AWR holds no text for it') + (len > text.length ? para('The first ' + num(text.length) + ' of ' + num(len) + ' characters.', 'dim') : '') + '</div></div>'
      + (ash && ash.total ? '<h3 class="gap">Active sessions of this statement, by wait event</h3><div data-draw="ash" data-id="' + id + '" style="min-height:170px"></div><div class="key" data-key-of="' + id + '"></div>' : '')
      + (plan ? '<div class="gap">' + plan_step(w, id, plan) + '</div>' : '')
      + (!ran ? '' : '<div class="gap">' + titled('In every window', windows_table(w, [{ l: 'Executions', v: at_((s) => s.execs) }, { l: 'Elapsed, seconds', v: at_((s) => s.ela / 1e6) }, { l: 'CPU, seconds', v: at_((s) => s.cpu / 1e6) }, { l: 'Buffer gets', v: at_((s) => s.gets) }, { l: 'Physical reads', v: at_((s) => s.reads) }, { l: 'Rows', v: at_((s) => s.rows) }, { l: 'Plan', v: pv.map((x) => x ? String(x) : null), t: 1 }])) + '</div>')
      + (plans.length ? '<div class="two pls gap"><div>' + titled('Its plans, whole AWR history', '<table class="mini"><thead><tr><th>Plan</th><th>First seen</th><th>Last seen</th><th>Snapshots</th><th>Executions</th><th>ms per run</th><th>Gets per run</th></tr></thead><tbody>'
        + plans.map((p) => '<tr' + (p.phv === pv[pv.length - 1] ? ' data-now' : '') + '><td>' + (p.phv > 0 ? p.phv : 'no plan') + '</td><td>' + stamp(p.first) + '</td><td>' + stamp(p.last) + '</td><td>' + num(p.snaps) + '</td><td>' + num(p.execs) + '</td><td>' + (p.execs > 0 ? num(p.ela / p.execs / 1e3) : '') + '</td><td>' + (p.execs > 0 ? num(p.gets / p.execs) : '') + '</td></tr>').join('') + '</tbody></table>')
        + '</div><div><h3>ms per run since ' + dm(w.sql_points(id)[0] ? w.sql_points(id)[0].end : w.span_start) + ', by plan</h3><div data-draw="plans" data-id="' + id + '" style="min-height:150px"></div></div></div>' : '')
      + (mon ? '<div class="gap">' + (seen ? titled('Runs SQL Monitor captured', table(w, mon.querySelector('table'))) : para('SQL Monitor captured runs of it, all outside these windows.')) + (drill ? next_step('The full SQL Monitor report', drill.textContent) : '') + '</div>' : '') + '</div>';
  }

  /* ---- a finding's evidence: the rows under it ---- */
  function evidence(w, g, V) {
    const { S, C, ev, bg } = V, cls = g.startsWith('WAIT:') ? g.slice(5) : { NET: 'Network', COMMIT: 'Commit', IO: 'User I/O', WRITE: 'System I/O' }[g], lead = C.lead.get(g), out = [];
    const events = (c, max) => { const e = ev().filter((r) => r.cls === c && r.c != null), f = e.filter((r) => r.f || r.fresh); return (f.length ? f : e).slice(0, max); };
    if (g === 'DBTIME') {
      if (C.cpu) out.push({ kind: 'CPU', r: C.cpu, cls: 'CPU', name: 'DB CPU' });
      for (const r of sorted(S.filter((r) => r.dom === 'WAIT' && r.add != null && Math.abs(r.add) > 0.005), (r) => [-r.add, r.label])) out.push({ kind: 'Wait', r, cls: r.cls });
    }
    if (g === 'IO') {
      const top = R.sql(w, 'reads', 'sql').filter((r) => r.f || r.fresh)[0];
      if (top) {
        const e = R.sql_row(w, top.id, 'ela'), p = R.new_plan(w, top.id);
        out.push({ kind: 'SQL', r: top, name: link(top.id), sub: (p ? 'new plan, ' : '') + 'blocks/s', add: e.add, cls: 'User I/O' });
        out.push({ kind: '', r: sql_rows(w, top.id).rows[3], name: 'Buffer gets per run' });
      }
      const io = (of, kind) => { const r = R.io(w, 'rd', of).filter((x) => x.f).sort((a, b) => b.c - a.c)[0]; if (r) out.push({ kind, r, sub: r.sub }); };
      io('seg', 'Segment'); io('file', 'File');
    }
    const own = S.filter((r) => r !== lead && !r.twin && r !== C.cpu && r.f && HL.card_group(HL.metric_policy(r.dom, r.name, r.cls)[0]) === g);
    for (const r of own.filter((x) => x.dom === 'WAIT')) out.push({ kind: 'Wait', r, cls: r.cls });
    if (cls) for (const r of events(cls, 3)) out.push({ kind: 'Event', r, cls });
    if (cls && cls !== 'User I/O' && !events(cls, 1).some((r) => r.f)) for (const r of bg().filter((x) => x.cls === cls && x.f && !out.some((o) => o.r.name === x.name)).slice(0, 2)) out.push({ kind: 'Event', r, sub: 'background', cls });
    for (const r of own.filter((x) => x.dom !== 'WAIT')) out.push({ kind: 'Metric', r, sub: r.unit });
    const h = V.hint(g), x = w.windows[0], T = (t) => strftime(t, '%Y-%m-%d %H:%M:%S');
    const q = h && HL.HINT_SQL[h] && x.valid ? HL.hint_fill(HL.HINT_SQL[h], x.dbid, x.begin_snap_id, x.end_snap_id, w.inst_num, undefined, undefined, undefined, undefined, T(x.win_start_ts), T(x.win_end_ts)) : null;
    return { rows: out, hint: h ? para(soften(w, HL.HINT_TEXT[h])) + (q ? next_step('Next step, a read-only query', q) : '') : '' };
  }
  /* busiest minute and CPU capacity: from the activity payload */
  function capacity(w) {
    const x = payload(w, 's09_ash_timeline', 'ashx');
    if (!x) return [];
    const out = [], cpu = x.cpu && x.cpu.cur;
    if (x.pk) out.push({ kind: 'Peak', r: R.row({ key: 'X|peak', dom: 'X', name: 'peak', label: 'Busiest minute', unit: 'active sessions', at: x.pk.map((p) => p[2]), tip: 'The minute with the most active sessions in each window.' }, x.pk.map((p) => p[1]).reverse()), sub: x.pk[x.pk.length - 1][2] ? 'at ' + x.pk[x.pk.length - 1][2].slice(11) : '' });
    if (cpu && cpu.n > 0 && cpu.used != null) {
      const over = cpu.ash != null && cpu.ash - cpu.used >= 0.5 && cpu.ash - cpu.used >= 0.1 * cpu.used ? cpu.ash - cpu.used : 0;
      out.push({ kind: 'CPU', r: R.row({ key: 'X|cap', dom: 'X', name: 'cap', label: 'CPU used', unit: '% of cpu_count', tip: 'DB CPU as a share of cpu_count, the CPU threads the database may use.' }, x.cpu.used.map((u, i) => u != null && x.cpu.n[i] > 0 ? 100 * u / x.cpu.n[i] : null).reverse()), sub: '% of cpu_count ' + cpu.n + (over ? ', about ' + num(over) + ' sessions waited for a CPU' : '') });
    }
    return out;
  }

  /* ---- an answer in a few words; the whole of it is in the opened part ---- */
  const aside = (t) => t.replace(/\s*\((no odd one out|\+\d+ more|\d+ changed only in volume)\)/g, '');
  const first_part = (t) => aside(t.split(/;\s/)[0]);
  /* what is as it should be is left out */
  const host_brief = (t) => t.split(/;\s/).filter((x, i) => !i || !/^(no |buffer cache [\d.]+ \w+$|peak temp )/.test(x.trim())).join(', ');
  function who_brief(t) {
    const x = /; (\w+) (.+?) \+[\d.]+(?:<\/b>)? \((?:<b>)?(\d+)%/.exec(t);
    return x ? x[3] + '% of the rise is ' + x[1] + ' ' + x[2] : first_part(t);
  }
  /* ---- diagnosis: one question a row ---- */
  const seg = (name, val, opts, cap) => '<span class="seg" role="group" aria-label="' + esc(cap || name) + '">' + opts.map(([v, l]) => '<button type="button" data-set="' + name + '" data-v="' + esc(v) + '" aria-pressed="' + (String(v) === String(val)) + '">' + esc(l) + '</button>').join('') + '</span>';
  const LR = ['User calls', 'Executions', 'Logical reads'];
  const ASK = [
    { id: 'load-response', m: 's20_load_response', t: 'Load vs response time', news: /slower|faster/, thumb: (w) => payload(w, 's20_load_response', 'loadresp') ? '<div data-draw="scatter" data-mini="1" style="min-height:170px"></div>' : '', body(w, S) {
      const d = payload(w, this.m, 'loadresp'), e = doc(w, this.m), t = [...e.querySelectorAll('#load-response table')];
      if (!d) return notes(w, this.m);
      const p = S.lr == null ? d.def : S.lr, q = d.p[p];
      return '<div class="ctl">' + seg('lrx', p % 3, LR.map((l, i) => [i, l]), 'Load') + seg('lry', Math.floor(p / 3), [[0, 'Time per call'], [1, 'DB time per unit']], 'Response') + '</div>' + para(soften(w, q.r)) + '<p class="axt">' + esc(q.yl) + ', one dot per snapshot interval; the line is what is usual at that load</p><div data-draw="scatter" style="min-height:300px"></div>'
        + t.map((x, i) => '<div class="gap">' + titled(i ? 'Every measure, each window' : 'User calls and response, each window', table(w, x)) + '</div>').join('');
    } },
    { id: 'release-delta', m: 's28_release_delta', t: 'Before and after a release', answer: release_answer, body: release },
    { id: 'who', m: 's29_who', t: 'Who added the load', news: 1, brief: who_brief, thumb: who_thumb, body(w, S, tr, head) {
      const e = doc(w, this.m), rd = e.querySelector('.who-rd'), dims = [...e.querySelectorAll('.who-dim')];
      if (!dims.length) return notes(w, this.m);
      const rise = Math.max(0.01, ...[...e.querySelectorAll('.who-tot')].map((x) => +x.dataset.rise));
      return para(soften(w, rd.innerHTML.replace(/^<b>Reads as:<\/b>\s*/, ''))) + '<div class="scope">' + dims.map((d) => {
        const rows = spark_rows(d, 'W|', 'active sessions').filter((r) => r.label !== 'All foreground'), h = d.querySelector('h3').firstChild.textContent, few = rows.filter((r, i) => i < 3 || Math.abs(r.c - (r.mu || 0)) > 0.02 * rise), rest = rows.length - few.length, all = S.fold.has('who' + h);
        return head(esc(h), 'Active sessions added') + (all ? rows : few).map((r) => { r.add = (r.c || 0) - (r.mu || 0); return tr(r, { rise, ink: 1 }); }).join('') + (rest ? '<button type="button" class="more" data-fold="who' + esc(h) + '" data-key="m-who' + esc(h) + '">' + (all ? 'Hide' : 'Show') + ' the other ' + rest + '</button>' : '<div class="air"></div>');
      }).join('') + '</div>';
    } },
    { id: 'day-profile', m: 's16_day_profile', t: 'Hour by hour, last 24 hours', news: /day-wide/, off: (w) => !(w.profile_days > 0), thumb: (w) => payload(w, 's16_day_profile', 'dayProfile') ? '<div data-draw="day" data-mini="1"></div>' : '', body(w) {
      const d = payload(w, this.m, 'dayProfile'), e = doc(w, this.m), t = [...e.querySelectorAll('table')];
      return (d ? '<p class="axt">Each hour against the same hour of the ' + d.ndays + ' days before, change in percent; a number marks an hour that moved</p><div data-draw="day"></div>' : notes(w, this.m)) + t.map((x, i) => '<div class="gap">' + titled(t.length > 1 && !i ? 'Shifts that last all day' : 'Every hour', table(w, x)) + '</div>').join('');
    } },
    { id: 'onset', m: 's25_onset', t: 'Trend breaks', news: 1, brief: first_part, thumb(w) { const d = payload(w, this.m, 'onset'), m = d && d.m[d.lead || 0]; return m ? '<p class="axt">' + esc(m.u) + '</p><div data-draw="trend" data-mini="1" data-i="' + (d.lead || 0) + '" style="min-height:150px"></div>' : ''; }, body(w) {
      const d = payload(w, this.m, 'onset'), e = doc(w, this.m), rd = e.querySelector('.onset-rd'), t = e.querySelector('table.onset-tbl');
      return (rd ? para(soften(w, rd.innerHTML.replace(/^<b>Reads as:<\/b>\s*/, ''))) : '') + (d ? '<div class="two eq">' + d.m.map((m, i) => '<div><h3>' + esc(m.n) + ' <small>' + esc(m.u) + (m.on ? ', ' + (m.on[2] > 0 ? 'above' : 'below') + ' its normal since ' + ddm(on_at(d, m.on[0])) + ' ' + hm(on_at(d, m.on[0])) : '') + '</small></h3><div data-draw="trend" data-i="' + i + '" style="min-height:120px"></div></div>').join('') + '</div>' : notes(w, this.m)) + (t ? '<div class="gap">' + titled('Every break found', table(w, t)) + '</div>' : '');
    } },
    { id: 'host-memory', m: 's30_host_memory', t: 'Host and memory', news: 1, brief: host_brief, thumb: host_thumb, body(w, S, tr, head) {
      const e = doc(w, this.m), rd = e.querySelector('.hm-rd'), all = S.fold.has('host');
      let more = 0;
      const h = [...e.querySelectorAll('table.hm-tbl:not(.hm-sq)')].map((t) => {
        const rows = spark_rows(t, 'H|'), first = all ? rows : rows.filter((r, i) => i < 3 || (r.z != null && Math.abs(r.z) > 2 && r.mu && Math.abs(r.c / r.mu - 1) > 0.05));
        more += rows.length - first.length;
        return head(esc(before(t, 'H3') || '')) + first.map((r) => tr(r, { sub: r.unit })).join('') + '<div class="air"></div>';
      }).join('');
      return (rd ? para(soften(w, rd.innerHTML.replace(/^<b>Reads as:<\/b>\s*/, ''))) : '') + '<div class="scope">' + h + '</div>' + (more || all ? '<button type="button" class="more" data-fold="host" data-key="m-host">' + (all ? 'Show the first ones only' : 'Show the other ' + more) + '</button>' : '')
        + notes(w, this.m) + [...e.querySelectorAll('table.hm-sq,table#hm-rs')].map((t) => '<div class="gap">' + titled(esc(t.id === 'hm-sq-t' ? 'Statements by temp' : t.id === 'hm-sq-p' ? 'Statements by PGA' : 'Resize operations in this window'), table(w, t)) + '</div>').join('');
    } },
    { id: 'wait-hist', m: 's22_wait_histogram', t: 'Wait latency', news: 1, brief: first_part, thumb: hist_thumb, body(w, S) {
      const d = payload(w, this.m, 'waithist'), e = doc(w, this.m), t = e.querySelector('table'), by = S.wh || 'c';
      if (!d) return notes(w, this.m);
      return '<div class="ctl">' + seg('wh', by, [['c', 'Share of the waits'], ['t', 'Share of the time']], 'Bars show') + '<div class="key">' + D.swatch('var(--bar)', 'Mean of the windows before') + D.swatch('var(--ink)', 'Now') + '</div></div><div class="two eq">'
        + d.ev.map((v, i) => { const a = e.querySelector('article[data-i="' + i + '"]'), s = a && a.querySelector('.whs'), k = a && a.querySelector('.whw'); return '<div><h3>' + esc(v.n) + ' <small>' + esc(v.cl) + '</small></h3>' + (s ? para(soften(w, s.innerHTML).replace(/\s*(\u00b7|&middot;)\s*/g, ', ').replace(/&rarr;|\u2192/g, 'to'), 'dim') : '') + '<div data-draw="hist" data-i="' + i + '" style="min-height:130px"></div>' + (k ? para(soften(w, k.innerHTML.replace(/<i>.*?<\/i>/g, '').replace(/<\/span>/, ':</span>')).replace(/\s*(\u00b7|&middot;)\s*/g, ', '), 'dim') : '') + '</div>'; }).join('') + '</div>' + (t ? '<details class="det gap"><summary>The counts behind the bars</summary>' + titled('Waits per duration', table(w, t)) + '</details>' : '');
    } },
    { id: 'win-sim', m: 's26_window_similarity', t: 'Is the baseline sound', news: /^(?!.*alike)/, thumb: (w) => payload(w, 's26_window_similarity', 'winsim') ? '<div data-draw="matrix" data-mini="1"></div>' : '', body(w) {
      const d = payload(w, this.m, 'winsim'), e = doc(w, this.m), rd = e.querySelector('.winsim-rd'), t = [...e.querySelectorAll('table')], cap = [...e.querySelectorAll('.winsim-cap')].find((x) => /^\s*Threshold/.test(x.textContent));
      const sug = d && d.sug ? d.sug.map((s) => { const ks = s.drop || [s.k]; return '<div class="ans def"><span>Without ' + ks.map((k) => lab(w, k)).join(', ') + '</span><span>' + (s.chg ? num(s.chg) + (s.chg === 1 ? ' metric is' : ' metrics are') + ' judged differently' : 'Nothing is judged differently') + ', ' + (s.ca === d.cb ? 'still ' : '') + s.ca + (s.ca === 1 ? ' finding' : ' findings') + (s.ca === d.cb ? '' : ' instead of ' + d.cb) + '. <button type="button" class="lk" data-leave="' + ks.join(',') + '">Leave it out</button></span></div>'; }).join('') : '';
      return (rd ? para(soften(w, rd.innerHTML.replace(/^<b>Reads as:<\/b>\s*/, ''))) : '') + (sug ? '<h3 class="gap">What if a window is left out</h3>' + sug : '') + (d ? '<h3 class="gap">How far apart the windows are</h3><div data-draw="matrix"></div>' : notes(w, this.m)) + (t[0] ? '<div class="gap">' + titled('Each window', table(w, t[0])) + (cap ? para(soften(w, cap.innerHTML), 'dim') : '') + '</div>' : '');
    } },
    { id: 'sqlmon', m: 's18_sqlmon', t: 'SQL Monitor', off: (w) => w.meta.sqlmon === 'N', body(w, S) {
      const e = doc(w, this.m), t = e.getElementById('sqlmon-pool');
      if (!t) return notes(w, this.m);
      const c = t.cloneNode(true);
      for (const x of c.querySelectorAll('.sqlmon-detail')) x.remove();
      /* statements without a run in this window, and those past the top */
      const tail = [...c.querySelectorAll('tr[data-tail]')], all = S.fold.has('mon');
      for (const x of tail) if (all || tail.length < 6) x.hidden = false; else x.remove();
      for (const x of c.querySelectorAll('tbody tr')) { const q = x.children[0], id = /([0-9a-z]{13})/.exec(q.textContent); if (id) q.innerHTML = '<a data-ent="sql" href="#' + id[1] + '">' + id[1] + '</a>'; }
      return '<p class="axt">Every captured run in the whole span, by how long it took; runs in this window are dark</p><div data-draw="mon" style="min-height:260px"></div><div class="gap">' + titled('Statements with captured runs', table(w, c)) + (tail.length < 6 ? '' : '<button type="button" class="more" data-fold="mon" data-key="m-mon">' + (all ? 'Hide' : 'Show') + ' the ' + tail.length + ' further down, mostly without a run in this window</button>') + '</div>' + para('Only finished runs that took long enough or ran in parallel are captured, so this is a sample.', 'dim');
    } }
  ];
  const before = (t, tag) => { for (let x = t.closest('.hm-tw') || t; x; x = x.previousElementSibling) if (x.tagName === tag) return x.textContent; return ''; };
  const notes = (w, m) => [...doc(w, m).querySelectorAll('section p.note:not([class*="nojs"])')].map((x) => para(soften(w, x.innerHTML), 'dim')).join('') || '';
  const on_at = (d, i) => R.t_of(d.t1) - (d.nb - i) * d.bm * 60;

  /* does the classic section open by itself: it does when it has something to say */
  const opens = (w, a) => new RegExp('<section[^>]*id="' + a.id + '"[^>]*\\blopen\\b').test(html(w, a.m));
  const has_news = (w, a, t) => a.news === 1 ? opens(w, a) : a.news ? a.news.test(t.replace(/<[^>]*>/g, '')) : false;

  /* ---- what an answer shows before it is opened: its main numbers ---- */
  const short = (l, v, c, x) => '<div class="ml"><span title="' + esc(l) + '">' + esc(l) + '</span>' + (x || '') + '<span class="n now">' + v + '</span><span class="n chg' + c + '</span></div>';
  /* the value of every dimension that added most, with its share of the rise */
  function who_thumb(w) {
    const out = [...doc(w, 's29_who').querySelectorAll('.who-dim')].map((d) => {
      const t = [...d.querySelectorAll('tbody tr[data-rise]')].filter((x) => x.dataset.ph !== 'O').sort((a, b) => b.dataset.rise - a.dataset.rise)[0];
      if (!t || !(+t.dataset.rise > 0)) return '';
      const q = Math.min(100, +t.dataset.shr || 0), n = t.children[0].textContent.trim();
      return '<div class="ml sh"><span class="dim">' + esc(d.querySelector('h3').firstChild.textContent.trim()) + '</span><span title="' + esc(n) + '">' + esc(n) + '</span><span class="n">' + D.plus(+t.dataset.rise) + '</span><span class="shb" title="' + Math.round(q) + '% of the rise"><i style="width:' + q.toFixed(1) + '%"></i></span></div>';
    }).join('');
    return out ? '<div class="mls">' + out + '</div>' : '';
  }
  const HOST = ['hm-busy', 'hm-iowait', 'hm-load', 'hm-freemem', 'hm-bc', 'hm-pgaalloc', 'hm-tmppk'];
  function host_thumb(w) {
    const rows = new Map([...doc(w, 's30_host_memory').querySelectorAll('table.hm-tbl:not(.hm-sq)')].flatMap((t) => spark_rows(t, 'H|')).map((r) => [r.key.slice(2), r]));
    const out = HOST.map((k) => rows.get(k)).filter((r) => r && r.c != null).map((r) => short(r.label.replace(/ \((end of window|ASH)\)/, ''), num(r.c) + ' <small>' + esc(r.unit === 'processes' ? '' : r.unit) + '</small>', '">' + chg(r.c, r.mu), D.trace(r, 22, 84))).join('');
    return out ? '<div class="mls hst">' + out + '</div>' : notes(w, 's30_host_memory');
  }
  /* the event the answer names, else the one whose waits moved most between the durations */
  function hist_thumb(w) {
    const d = payload(w, 's22_wait_histogram', 'waithist');
    if (!d || !d.ev.length) return notes(w, 's22_wait_histogram');
    const off = (e) => { const s = sum(e.cc); return s && sum(e.mc) > 0 ? sum(e.cc.map((x, i) => Math.abs(x / s - e.mc[i]))) : 0; }, t = answer(w, 's22_wait_histogram', 'wait-hist').replace(/<[^>]*>/g, ''), named = d.ev.findIndex((e) => t.startsWith(esc(e.n) + ':')), i = named >= 0 ? named : max_by(range(d.ev.length), (k) => off(d.ev[k]));
    return '<p class="axt">' + (named >= 0 ? 'Share' : esc(d.ev[i].n) + ', share') + ' of its waits</p><div data-draw="hist" data-mini="1" data-i="' + i + '" style="min-height:150px"></div><div class="key">' + D.swatch('var(--bar)', 'Before') + D.swatch('var(--ink)', 'Now') + '</div>';
  }

  /* 28: the windows before an instant against those after it */
  function splits(w) {
    const W = R.windows(w).filter((x) => x.ok), cut = (t) => ({ b: W.filter((x) => x.t1 <= t), a: W.filter((x) => x.t0 >= t) }), ok = (s) => s.b.length >= 2 && s.a.length >= 1;
    return marks(w).slice().reverse().map((m) => ({ v: 'm' + m.t, t: m.t, l: m.l + ', ' + dm(m.t) })).concat(W.slice(1).reverse().map((x) => ({ v: 'w' + x.t0, t: x.t0, l: 'the window of ' + lab(w, x.k) }))).map((s) => Object.assign(s, cut(s.t))).filter(ok);
  }
  function release_rows(w, S) {
    const all = splits(w), s = all.find((x) => x.v === S.rel) || all[0];
    if (!s) return null;
    const ka = new Set(s.a.map((x) => x.k)), kb = new Set(s.b.map((x) => x.k)), W = R.windows(w), pick = (r, set) => r.v.filter((x, i) => set.has(W[i].k) && x != null);
    const base = R.scored(w).filter((r) => !r.twin), after = new Map(base.map((r) => [r.key, D.mean(pick(r, ka))])), waits = sum(base.filter((r) => r.dom === 'WAIT').map((r) => after.get(r.key) || 0));
    const rows = base.map((r) => {
      const b = pick(r, kb), c = after.get(r.key);
      if (b.length < 2 || c == null) return null;
      /* the rule of the findings with the after mean in place of now; 2 windows are enough here */
      const o = R.row({ key: 'R|' + r.key, dom: r.dom, name: r.name, label: r.label, unit: r.unit, cls: r.cls, src: r.src, tr: r.tr }, [c].concat(b)), k = HL.metric_scale(r.dom, r.name);
      o.bucket = HL.policy_bucket(r.dom, r.name, null, c / k, o.mu / k, o.sd / k, Math.max(3, o.n), r.dom === 'WAIT' ? (waits > 0 ? c / waits : 0) : null);
      o.f = R.MOVED.includes(o.bucket); o.good = o.bucket === 'improved';
      if (r.dom === 'WAIT') { const v = R.foreground(w, r.cls).reverse(), g = (set) => D.mean(v.filter((x, i) => set.has(W[i].k) && x != null)); o.add = g(ka) - g(kb); o.bg = R.background(Object.assign({ c }, o)); } else if (o.unit === 'active sessions') o.add = c - o.mu;
      return o;
    }).filter(Boolean);
    return { all, s, list: sorted(rows, (r) => [r.f ? 0 : r.good ? 1 : 2, -Math.abs(r.mu > 0 ? Math.log((r.c || 1e-9) / r.mu) : 9)]) };
  }
  function release_answer(w, S) {
    const q = release_rows(w, S);
    if (!q) return 'Needs two complete windows before a release and one after it';
    const f = q.list.filter((r) => r.f).length, g = q.list.filter((r) => r.good).length;
    return (f ? f + ' of ' + q.list.length + ' metrics got worse or changed' : 'No metric got worse') + (g ? ', ' + g + ' improved,' : '') + ' after ' + esc(q.s.l);
  }
  function release(w, S, tr, head) {
    const q = release_rows(w, S);
    if (!q) return para('A split needs at least two complete windows before it and one after it.');
    const { all, s, list } = q, mv = list.filter((r) => r.f || r.good), op = S.fold.has('rel'), show = (r) => tr(r, { sub: r.unit === 'active sessions' ? '' : r.unit, flat: 1 });
    return '<div class="ctl"><label>Split at <select data-pick="rel" data-key="p-rel">' + all.map((x) => '<option value="' + x.v + '"' + (x === s ? ' selected' : '') + '>' + esc(x.l) + '</option>').join('') + '</select></label><span class="dim">' + s.b.length + ' windows before, ' + s.a.length + ' after' + '</span></div>'
      + '<div class="scope">' + head('Metric', 'Active sessions added', 'Before', 'After') + (mv.map(show).join('') || para('Nothing moved.')) + (op ? list.filter((r) => !mv.includes(r)).map(show).join('') : '') + '</div>'
      + (list.length > mv.length ? '<button type="button" class="more" data-fold="rel" data-key="m-rel">' + (op ? 'Hide' : 'Show') + ' the other ' + (list.length - mv.length) + '</button>' : '');
  }

  return { html, doc, payload, lab, marks, mark_at, link, soft, soften, table, titled, has_news, aside, code_block, para, spark_rows, answer, windows_table, why, detail, detail_in, io_detail, sql_rows, stmt, monitored, statements, evidence, capacity, seg, ASK, notes, on_at, LR };
})();

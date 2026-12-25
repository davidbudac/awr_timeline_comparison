/* Tidy, the page: what is open and chosen, the sections of the Report and the
   Timeline, search, and the events.  PAGE.show() writes a document that holds
   the styles, the markers and the footer, then calls start(w), which draws the
   page into it; the choices in S outlive that, so a changed comparison keeps
   what was open. */
const TIDY_PAGE = (function () {
  const R = TIDY_ROWS, D = TIDY_DRAW, P = TIDY_PARTS, CH = TIDY_CHARTS, { esc, num, chg, dm, hm, ddm, color } = D;
  const $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const S = { view: 'report', q: '', open: new Set(), touched: false, fold: new Set(), wait: 'ev', by: 'ela', of: 'sql', io: 'all', iob: 'rd', ld: 'lm', lr: null, wh: 'c', rel: null, act: 'cls', only: null, zoom: null };
  let w = null, V = null, G = null, CTX = '', RISE = 1, SPAN = null, drag = null;
  const REG = new Map(), HOV = new Map();
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* storage off */ } return null; };

  /* ---- one comparison ---- */
  function facts() {
    return w.once('tidy facts', () => {
      const rows = R.scored(w), W = R.windows(w), C = R.cards(w, rows), found = mods.s07_summary.compute_findings(w), of = (n) => found.find((f) => f.domain === 'LOAD' && f.name === n) || null;
      const evs = () => w.once('tidy s07ev', () => mods.s07_summary._events(w)), first = C.order.find((g) => g !== 'DBTIME');
      return { S: rows, W, C, M: P.marks(w), words: D.words(w), first: first ? 'f-' + first : null, ev: () => w.once('tidy ev', () => R.waits(w, false)), bg: () => w.once('tidy bg', () => R.waits(w, true)), hint: (g) => mods.s07_summary._pick_hint(g, found, evs(), of('DB time'), of('DB CPU')) };
    });
  }
  const is_open = (k) => S.open.has(k) || (!S.touched && V && k === V.first);
  function flip(k) { if (!S.touched) { S.touched = true; if (V.first) S.open.add(V.first); } if (!S.open.delete(k)) S.open.add(k); }

  /* ---- the one row ---- */
  const TW = (c) => '<svg class="tw' + (c || '') + '" width="18" height="12" aria-hidden="true"><path d="M3 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
  const code = (s) => '<code>' + esc(s) + '</code>';
  const bar_ = (from, add, c, rise) => add > 0.005 ? '<span class="wf"><u><i style="left:' + (Math.min(1, from / rise) * 100).toFixed(2) + '%;width:' + (Math.max(0, Math.min(add, rise - from)) / rise * 100).toFixed(2) + '%;--c:' + (c || 'var(--ink)') + '"></i></u><em>' + D.plus(add) + '</em></span>' : '';
  const added = (r, from) => r.bg ? '<span class="norm">' + r.bg + '</span>' : bar_(from || 0, r.add || 0, r.cls ? color(r.cls) : null, RISE);
  const full = (x) => typeof x === 'number' ? ' title="' + +x.toPrecision(12) + '"' : '';
  const absent = (i) => V.W[i].ok ? '<span class="no" title="AWR holds no value for this window">none</span>' : '<span class="no" title="Skipped: ' + esc(V.W[i].why || 'no usable snapshots') + '">skipped</span>';
  function tr(r, o = {}) {
    REG.set(r.key, r);
    const name = o.name || esc(r.label), key = o.flat || /<a /.test(name) ? null : o.key || CTX + '/' + r.key, op = key != null && is_open(key), tl = S.view === 'timeline', t = key != null ? 'button' : 'div', n = r.v.length;
    const nm = '<span class="nm" title="' + esc(o.tip || r.tip || (r.full || r.label) + (r.sub ? ', ' + r.sub : '')) + '">' + (key != null ? TW(o.main ? '' : ' hang') : '') + (o.kind != null ? '<span class="kd">' + (o.kind || '&nbsp;') + '</span>' : '') + (o.lvl ? '<span style="padding-left:' + o.lvl * 14 + 'px"></span>' : '') + name + (o.sub ? '<small>' + esc(o.sub) + '</small>' : '') + '</span>';
    const change = '<span class="n chg">' + chg(r.c, r.mu) + '</span>', now = r.c == null ? absent(n - 1) : num(r.c);
    let mid;
    if (!tl) mid = '<span class="n norm" title="' + (r.n ? 'mean ' + +(r.mu || 0).toPrecision(12) + ', standard deviation ' + +(r.sd || 0).toPrecision(12) + ', ' + r.n + (r.n === 1 ? ' window' : ' windows') : 'no value in any window before') + '">' + D.range(r) + '</span><span class="n now"' + full(r.c) + '>' + now + '</span>' + change + D.dist(r, o.kind != null ? 18 : 22) + '<span class="ad">' + (o.wf != null ? o.wf : r.f || o.ink ? (o.ink ? bar_(0, r.add || 0, null, o.rise) : added(r)) : '') + '</span>';
    else if (G.narrow) mid = '<span class="gx" data-r="' + esc(r.key) + '">' + D.line(r, G.lw, 34, G.x) + '</span><span class="n now"' + full(r.c) + '>' + now + '</span>' + change;
    else mid = r.v.map((x, i) => '<span class="c' + (i === n - 1 ? ' cur' : '') + G.mk(i) + '"' + full(x) + ' style="grid-column:' + (i + 2) + '">' + (x == null ? absent(i) : num(x)) + '</span>').join('') + D.line(r, G.cw * n, 30, G.x) + change;
    return '<' + t + ' class="r' + (r.f ? ' f' : r.good ? ' good' : '') + '"' + (key != null ? ' type="button" data-open="' + esc(key) + '" data-key="' + esc(key) + '" aria-expanded="' + op + '"' : '') + '>' + nm + mid + '</' + t + '>' + (op ? body_of(key, () => o.body ? o.body() : P.detail(w, r)) : '');
  }
  function body_of(key, fn) {
    const c = CTX;
    CTX = key;
    try { return fn(); } catch (e) { if (window.console) console.error(e); return '<div class="open"><p class="say">This part could not be computed: ' + esc(e.message) + '.</p></div>'; } finally { CTX = c; }
  }
  const head = (n, add, a = 'Normal range', b = 'Now') => S.view === 'timeline' ? '' : '<div class="r h"><span>' + n + '</span><span class="n">' + a + '</span><span class="n">' + b + '</span><span class="n">Change</span>' + D.axis() + '<span>' + (add || '') + '</span></div>';
  const cap = (t, note, ctl) => '<div class="cap"><h2>' + t + '</h2><p>' + (note || '') + '</p>' + (ctl ? '<span class="pick">' + ctl + '</span>' : '') + '</div>';
  const pick = (k, opts, label) => '<select data-pick="' + k + '" data-key="p-' + k + '" aria-label="' + esc(label) + '">' + opts.map(([v, l]) => '<option value="' + v + '"' + (S[k] === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
  const hit = (s) => !S.q || s.toLowerCase().includes(S.q);
  const words_of = (r) => [r.label, r.name, r.full, r.sub, r.cls].filter(Boolean).join(' ');

  /* a list: the moved rows, the rest behind one button */
  function list(id, title, first, rows, opt, ctl, what) {
    const c0 = CTX;
    CTX = id;
    try {
      if (S.q) {
        rows = rows.filter((r) => hit(words_of(r) + ' ' + title + (r.id ? ' ' + (w.sql_text(r.id) || '') : '')));
        return rows.length ? '<section id="' + id + '">' + cap(title, rows.length + (rows.length === 1 ? ' row' : ' rows') + (rows.length > 100 ? ', the first 100 shown' : '')) + head(first, rows.some((r) => r.add > 0.005 || r.bg) ? 'Active sessions added' : '') + rows.slice(0, 100).map((r) => tr(r, opt(r))).join('') + '</section>' : '';
      }
      const mv = rows.filter((r) => r.f || r.good), top = mv.length ? mv : rows.slice(0, 5), rest = rows.filter((r) => !top.includes(r)), op = S.fold.has(id), nf = rows.filter((r) => r.f).length;
      return '<section id="' + id + '">' + cap(title, rows.length ? !V.C.st.n_usable ? 'Too few windows before to judge ' + (rows.length === 1 ? 'it' : 'these ' + rows.length) : (nf ? nf + ' of ' + rows.length : 'None of ' + rows.length) + ' moved' : 'AWR holds no ' + what + ' for these windows', ctl) + (rows.length ? head(first, top.some((r) => r.f && (r.add > 0.005 || r.bg)) ? 'Active sessions added' : '') : '') + top.map((r) => tr(r, opt(r))).join('') + (op ? rest.map((r) => tr(r, opt(r))).join('') : '')
        + (rest.length ? '<button type="button" class="more" data-fold="' + id + '" data-key="m-' + id + '">' + (op ? 'Hide' : 'Show') + ' the other ' + rest.length + '</button>' : '') + '</section>';
    } finally { CTX = c0; }
  }

  /* ---- the four lists ---- */
  const WAIT = [['ev', 'Events'], ['cls', 'Wait classes'], ['bg', 'Background events'], ['ms', 'Average wait']], LD = [['lm', 'Load and metrics'], ['tm', 'Time model'], ['us', 'Utilization']];
  const OFN = { all: 'Segments and files', seg: 'Segments', type: 'Segment types', file: 'Files', ft: 'File types' };
  const ratio = (r) => r.mu > 0 && r.c != null ? Math.abs(Math.log((r.c || 1e-9) / r.mu)) : r.c > 0 ? 99 : -1;
  const lists = {
    waits: {
      t: 'Waits', rows: (k = S.wait) => k === 'ev' ? V.ev() : k === 'cls' ? V.S.filter((r) => r.dom === 'WAIT') : k === 'bg' ? V.bg() : w.once('tidy ms', () => R.waits(w, false, true)),
      all: () => V.ev().concat(V.bg().map((r) => Object.assign({}, r, { sub: r.cls + ', background' })), V.S.filter((r) => r.dom === 'WAIT').map((r) => Object.assign({}, r, { sub: 'wait class' }))),
      html(rows) { const ms = S.wait === 'ms' && !S.q; return list('waits', 'Waits', S.wait === 'cls' ? 'Wait class' : 'Event', rows, (r) => ({ sub: r.sub }), pick('wait', WAIT, 'Which waits'), 'waits').replace('</p><span class="pick">', (ms ? ', in milliseconds per wait' : '') + '</p><span class="pick">'); }
    },
    sql: {
      t: 'Statements', rows: () => w.once('tidy sql ' + S.by + S.of, () => R.sql(w, S.by, S.of)), all: () => w.once('tidy sql all', () => R.sql(w, 'ela', 'sql', [...P.statements(w)])),
      html(rows) {
        const one = { sql: 'Statement', schema: 'Schema', module: 'Module', action: 'Action' }[S.of], u = R.RANK[S.q ? 'ela' : S.by].u;
        return list('sql', 'Statements', one + ', ' + u, rows, (r) => r.id ? { name: code(r.id), sub: r.sub, key: 's-' + r.id, main: 1, tip: (w.sql_text(r.id) || r.id).slice(0, 400), body: () => P.stmt(w, r.id, tr) } : {}, '<span>Top ' + w.top_n + '</span>' + pick('of', Object.entries(R.OF), 'What is ranked') + '<span>by</span>' + pick('by', Object.entries(R.RANK).map(([k, d]) => [k, d.t]), 'Ranked by'), 'statements');
      }
    },
    seg: {
      t: 'Segments and files', rows: () => w.once('tidy io ' + S.iob + S.io, () => R.io(w, S.iob, S.io)), all: () => w.once('tidy io all', () => R.io_all(w)),
      html: (rows) => list('seg', 'Segments and files', { all: 'Segment or file', seg: 'Segment', type: 'Segment type', file: 'File', ft: 'File type' }[S.io], rows, (r) => ({ sub: r.sub }), pick('io', Object.entries(OFN), 'What is listed') + '<span>by</span>' + pick('iob', Object.entries(R.IO).map(([k, d]) => [k, d[2]]), 'Ranked by'), 'segment or file reads')
    },
    load: {
      t: 'Load and metrics', rows: () => S.ld === 'tm' ? w.once('tidy tm', () => R.time_model(w)) : S.ld === 'us' ? w.once('tidy us', () => R.usage(w)) : lm(), all: () => lm().concat(w.once('tidy tm', () => R.time_model(w)), w.once('tidy us', () => R.usage(w))),
      html(rows) { const tm = S.ld === 'tm' && !S.q; return list('load', 'Load and metrics', tm ? 'Part of DB time' : 'Metric', rows, (r) => ({ sub: r.dom === 'TIME' ? r.sub : r.unit, lvl: tm ? r.lvl : 0, tip: r.name }), pick('ld', LD, 'Which figures'), 'figures'); }
    }
  };
  /* DB time and DB CPU head the findings of the Report, so only the Timeline repeats them */
  const lm = () => sorted(V.S.filter((r) => r.dom !== 'WAIT' && (S.view === 'timeline' || S.q || (r !== V.C.dbt && r !== V.C.cpu))), (r) => [r === V.C.dbt ? 0 : r === V.C.cpu ? 1 : r.f ? 2 : r.good ? 3 : r.twin ? 5 : 4, -ratio(r), r.label]);

  /* ---- findings ---- */
  function moved() {
    const { C } = V, d = C.dbt, rows = [];
    let acc = 0;
    const sub = (g, from, lead) => () => {
      const e = P.evidence(w, g, V);
      let a = from;
      const body = e.rows.map((x) => { const o = { kind: x.kind, name: x.name, sub: x.sub, wf: x.add != null ? bar_(0, x.add, x.cls && color(x.cls), RISE) : x.r.add != null ? added(x.r, a) : '' }; if (g !== 'DBTIME' && x.kind === 'Event') a += Math.max(0, x.r.add || 0); return tr(x.r, o); }).join('');
      return '<div class="sub">' + body + (g === 'DBTIME' ? P.capacity(w).map((x) => tr(x.r, { kind: x.kind, sub: x.sub })).join('') : '') + (e.hint ? '<div class="hint">' + e.hint + '</div>' : '') + '<div class="hint">' + (lead.label === HL.card_label(g) ? '' : '<h3>' + esc(lead.label) + '</h3>') + P.detail_in(w, lead) + '</div></div>';
    };
    if (d) rows.push(tr(d, { key: 'f-DBTIME', main: 1, name: '<b>DB time</b>', sub: 'active sessions', wf: d.add > 0.005 ? bar_(0, d.add, null, RISE) : '', body: sub('DBTIME', 0, d) }));
    for (const g of C.order) {
      if (g === 'DBTIME') continue;
      const r = C.lead.get(g), imp = C.imp.get(g), label = HL.card_label(g).replace(/ waits$/, ''), cls = g.startsWith('WAIT:') ? g.slice(5) : { NET: 'Network', COMMIT: 'Commit', IO: 'User I/O', WRITE: 'System I/O', CPU: 'CPU' }[g];
      const e = r.dom === 'WAIT' ? V.ev().find((x) => x.cls === r.cls && x.f) : null, note = r.dom === 'WAIT' ? (e ? e.label : r.label === label ? '' : r.label) : [r.label === label ? '' : r.label, r.unit].filter(Boolean).join(', ');
      const wf = imp > 0.005 ? bar_(acc, imp, color(cls), RISE) : r.bg ? '<span class="norm">' + r.bg + '</span>' : '';
      rows.push(tr(r, { key: 'f-' + g, main: 1, name: '<b>' + esc(label) + '</b>', sub: note, wf, body: sub(g, acc, r) }));
      if (imp > 0 && g !== 'CPU') acc += imp;
    }
    return { n: C.order.length, html: rows.join('') };
  }

  /* ---- plans and parameters ---- */
  function changes() {
    const all = R.changes(w).filter((c) => (c.kind === 'plan' || c.at != null || new Set(c.v).size > 1) && hit(c.name + ' what changed ' + (c.id ? (w.sql_text(c.id) || '') : ''))), n = V.W.length;
    if (!all.length) return S.q ? { n: 0, html: '' } : { n: 0, html: '<section id="changes">' + cap('What changed', 'No plan and no parameter differs between these windows') + '</section>' };
    const since = (c) => { if (c.at == null) return 'inside every window'; const m = V.M.filter((q) => q.k === c.at && q.t <= V.W[c.at].t0).pop(); return m ? m.l + ', ' + dm(m.t) : P.lab(w, V.W[c.at].k); };
    const step = (c) => { const X = (i) => 4 + (D.CW - 10) * i / Math.max(1, n - 1), x = X((c.at == null ? n - 1 : c.at) - 0.5), e = D.CW - 6; return '<span class="gd0">' + D.svg(D.CW, 20, '<path class="hs" d="M4 15H' + x.toFixed(1) + '"/><path class="st" d="M' + x.toFixed(1) + ' 15V5H' + e + '"/><circle class="now" cx="' + e + '" cy="5" r="3.5"/>') + '</span>'; };
    const row = (c) => {
      const key = 'c-' + c.name, op = is_open(key), nm = '<span class="nm" title="' + esc(c.name) + '">' + TW() + (c.kind === 'plan' ? 'Plan of ' + code(c.id) : esc(c.name)) + '</span>', val = (x) => x == null ? 'unknown' : esc(x);
      let mid;
      if (S.view === 'timeline') {
        const L = G.narrow ? G.lw : G.cw * n, seg = [], need = (x) => String(x == null ? 'unknown' : x).length * 8 + 12;
        for (let a = 0, i = 1; i <= n; i++) if (i === n || c.v[i] !== c.v[a]) {
          const x0 = L * a / n, x1 = L * i / n, last = i === n, fit = x1 - x0 >= need(c.v[a]), t = c.raw && c.raw[a] != null ? esc(c.raw[a]) : val(c.v[a]);
          /* a value wider than its windows: now ends at the edge, or stands in the Now column; an older one is in the tooltip */
          seg.push('<span class="sg' + (last ? ' cur' : '') + '" style="left:' + x0.toFixed(1) + 'px;width:' + (x1 - x0).toFixed(1) + 'px" title="' + t + '">' + (fit && !(last && G.narrow) ? val(c.v[a]) : '') + '<i></i></span>' + (last && !fit && !G.narrow ? '<span class="sg cur" style="right:0" title="' + t + '">' + val(c.v[a]) + '</span>' : ''));
          a = i;
        }
        mid = '<span class="sgs" style="height:34px">' + seg.join('') + '</span>' + (G.narrow ? '<span class="n now" style="grid-column:3/-1" title="' + val(c.now) + '">' + val(c.now) + '</span>' : '<span></span>');
      } else mid = '<span class="n norm">' + val(c.was) + '</span><span class="n now wide">' + val(c.now) + '</span>' + step(c) + '<span class="norm">' + esc(since(c)) + '</span>';
      return '<button type="button" class="r" data-open="' + esc(key) + '" data-key="' + esc(key) + '" aria-expanded="' + op + '">' + nm + mid + '</button>' + (op ? body_of(key, () => change_body(c)) : '');
    };
    return { n: all.length, html: '<section id="changes">' + cap('What changed', all.length + (all.length === 1 ? ' plan or parameter' : ' plans and parameters')) + (S.view === 'timeline' ? '' : '<div class="r h"><span>Plan or parameter</span><span class="n">Before</span><span class="n wide">Now</span><span>' + n + ' windows</span><span>Since</span></div>') + all.map(row).join('') + '</section>' };
  }
  function change_body(c) {
    if (c.kind === 'param') return '<div class="open">' + P.windows_table(w, [{ l: 'Value', v: c.raw, t: 1 }]) + '</div>';
    const p = R.new_plan(w, c.id), r = R.sql_row(w, c.id, 'pela');
    return '<div class="open">' + P.para('Statement ' + P.link(c.id) + ' ran with plan ' + p.now + ' in this window; most windows before used ' + p.was + '.') + tr(Object.assign(r, { key: 'C|' + c.id }), { name: 'Elapsed per run', sub: 'ms', flat: 1 }) + '<div class="gap">' + P.windows_table(w, [{ l: 'Plan', v: c.v, t: 1 }]) + '</div></div>';
  }

  /* ---- diagnosis ---- */
  function diagnosis() {
    const rows = P.ASK.filter((a) => !(a.off && a.off(w)) && /<section/.test(P.html(w, a.m))).map((a) => {
      const k = 'd-' + a.id, op = is_open(k);
      let t = '';
      try { t = a.answer ? a.answer(w, S) : P.answer(w, a.m, a.id); } catch (e) { if (window.console) console.error(e); }
      return '<button type="button" class="ans" data-open="' + k + '" data-key="' + k + '" aria-expanded="' + op + '">' + TW() + '<span>' + a.t + '</span><span>' + (t || 'Open for the numbers') + '</span></button>' + (op ? body_of(k, () => '<div class="open">' + a.body(w, S, tr, head) + '</div>') : '');
    });
    return '<section id="diag">' + cap('Diagnosis', 'Each question with its answer') + rows.join('') + '</section>';
  }

  /* ---- how it is compared ---- */
  const TOPICS = ['Scoring', 'Load profile', 'Time model', 'System metrics', 'Peaks', 'CPU capacity', 'Wait events', 'Top SQL', 'Where the time went', 'Segment and file I/O', 'Parameters', 'SQL Monitor', 'Load vs response time', 'Before and after a release', 'Who added the load', 'Day profile', 'Trend breaks', 'Host and memory', 'Wait latency histograms', 'Window similarity'];
  /* notes on the classic page's own layout stay out; topics that are mostly such notes are worded here */
  const LAYOUT = /\b(cards?|tabs?|JavaScript|JS off|muted|hover|verdict|the Summary|table notes|table lists|remembered)\b/;
  const about = (h) => h.split(/(?<=[.])\s+(?=[A-Z<])/).filter((s) => !LAYOUT.test(s)).join(' ');
  const OWN = {
    Scoring: 'z is the change against the mean of the windows before, in standard deviations; a deviation under 2% of the mean counts as 2%. Past 3 the move is large, past 2 moderate, but only when it matters: every metric has its own least change, least size and bad direction (' + code('sql/lib/metric_policy.plsql') + '). A move in the good direction is improved; a figure that is only context never counts. A figure that repeats another one is not counted twice. With fewer than 3 values before, nothing is judged. A metric that did not change still falls outside 2 (3) deviations with this chance: ' + [3, 4, 6, 8, 12, 26, 52].map((n) => n + ' windows ' + HL.conf_mod(n) + '% (' + HL.conf_large(n) + '%)').join(', ') + '.',
    'Time model': code('DBA_HIST_SYS_TIME_MODEL') + ', the end snapshot minus the begin snapshot, over the seconds between them, summed across instances. Two trees: DB time holds DB CPU, SQL execution, parsing, PL/SQL, Java, connection management, sequence loads and rebinds; background elapsed time is outside DB time. The parts overlap and need not add up to their parent, so never add them up. A part that is zero in every window is left out. Not judged.',
    'System metrics': code('DBA_HIST_SYSMETRIC_SUMMARY') + ', averaged over each window. Rates and counters are summed across instances, ratios and latencies averaged. The figures under Utilization describe usage and are never judged.',
    'Wait events': 'Foreground from ' + code('DBA_HIST_SYSTEM_EVENT') + ', background from ' + code('DBA_HIST_BG_EVENT_SUMMARY') + ', idle events left out. The average wait is the time waited over the number of waits. When five or more events moved together by about the same factor, that is one shift, and none of them counts as large.',
    'Load profile': code('DBA_HIST_SYSSTAT') + ', the end snapshot minus the begin snapshot, over the seconds between them, summed across instances.',
    Peaks: 'Every other number is an average over the window, so a stall of five minutes reads as a mild rise. The highest minute of a metric is the largest ' + code('MAXVAL') + ' of ' + code('DBA_HIST_SYSMETRIC_SUMMARY') + ' in the window; with several instances it is the largest single instance, so it can be lower than a summed average. The busiest minute comes from ASH: the samples of that minute over 6, all sessions. Neither is judged.',
    'CPU capacity': code('cpu_count') + ' is the number of CPU threads the instance may use, or its instance-caging limit, summed over the instances; not the cores of the host, and not what other databases or programs on it take. DB CPU counts only CPU actually used, while ASH also counts a session waiting in the run queue as on CPU. So ASH on CPU clearly above DB CPU, by 10% and half a session or more, means sessions were waiting for a CPU. Not judged.',
    'Top SQL': 'The top statements of each window from ' + code('DBA_HIST_SQLSTAT') + ', by the total of the window or per run. Per run is the total over the runs that finished in that window; a statement without a finished run there has no value and no rank. The rise is now minus the mean of the windows before, where a window that never captured the statement is left out. Every value is over the real length of its window, so windows of different length compare.',
    'Where the time went': 'The elapsed time of a run split into CPU, I/O, concurrency, application and cluster wait, all from ' + code('DBA_HIST_SQLSTAT') + '; Other is what the five leave. They are separate timers, so they can overlap or leave a remainder, and the time of parallel servers is included. Before is the total of the windows before over their runs. The share of the rise is the change of the part over the change of the elapsed time. The sentence under it appears when a run takes at least 1.5 times as long as before: more buffer gets for the same rows point at the plan, more rows at the data, one wait with 60% of the rise at that wait, and the same work with slower I/O at the storage.',
    'SQL Monitor': 'Runs kept by SQL Monitor in ' + code('DBA_HIST_REPORTS') + '. Only finished runs that took long enough or ran in parallel are kept, so a missing statement was not necessarily fast and a count is not a number of executions. A run belongs to the window it started in. The table is judged on the longest run of each window.',
    'Window similarity': 'Every metric that is large enough to matter in at least one window, scaled as (value \u2212 median) over the spread; the spread is 1.4826 times the median absolute deviation, at least 2% of the median. The distance between two windows is the mean difference of the metrics both have, each capped at 5, so one metric cannot decide alone. A window is odd when its median distance to the other windows before is above the median of those distances by 3 deviations and by half. Odd windows that are alike form a group: a change or an episode, not one odd window. Leaving windows out judges every metric again by the same rule as the findings.',
    Parameters: 'Initialization parameters from ' + code('DBA_HIST_PARAMETER') + ' whose value differs between the compared windows, read at the end snapshot of each window. In a container database the lowest container counts.'
  };
  function method() {
    const ok = V.W.filter((x) => x.ok).length, n = V.W.length, bad = V.W.filter((x) => !x.ok), def = (a, b) => '<div class="ans def"><span>' + a + '</span><span>' + b + '</span></div>';
    const more = (k, t, fn) => { const op = is_open(k); return '<button type="button" class="ans" data-open="' + k + '" data-key="' + k + '" aria-expanded="' + op + '">' + TW() + '<span>' + t[0] + '</span><span>' + t[1] + '</span></button>' + (op ? body_of(k, () => '<div class="open">' + fn() + '</div>') : ''); };
    const conf = HL.conf_mod(ok - 1);
    return '<section id="method">' + cap('How this is compared', '')
      + def('Normal range', 'Mean of the windows before, plus and minus 2 standard deviations; a deviation under 2% of the mean counts as 2%.')
      + def('Moved', 'Outside the normal range and large enough to matter; its change is printed in red, or in blue when it moved in the good direction.' + (conf ? ' With ' + (ok - 1) + ' windows before, about ' + Math.round(conf) + '% of the figures that did not really change still fall outside.' : ''))
      + (S.view === 'timeline' ? def('Lines', 'The grey band is the normal range. A triangle means the value is off the scale.') : def('Change chart', 'Every row shares one scale: ' + D.TIMES + '1 is the normal mean, the grey block the normal range, the dot is now. Each doubling is the same distance.'))
      + def('Active sessions added', 'Now minus the normal mean, for everything measured as time. The bars share one scale: the full width is the rise in DB time. Waits count the time of user sessions only.')
      + more('m-win', ['Windows', ok + ' of ' + n + ' complete' + (bad.length ? ', ' + bad.length + (bad.some((x) => x.out) ? ' left out or skipped' : ' skipped') : '') + '. The snapshots behind each one, and the commands for full AWR reports'], () => { const e = P.doc(w, 's01_windows'); return P.titled('Snapshots', P.table(w, e.getElementById('windows-table'))) + '<div class="gap">' + P.code_block('Full AWR reports of these windows, in SQL*Plus', e.getElementById('awr-report-sql').textContent.trim()) + '</div>'; })
      + more('m-src', ['Where it comes from', 'The AWR views and the arithmetic behind each figure'], () => { const e = P.doc(w, 's19_reference'), run = e.querySelector('.ab-meta'); return [...e.querySelectorAll('dl.notes dt')].filter((x) => TOPICS.includes(x.textContent)).map((x) => def(esc(x.textContent), OWN[x.textContent] || P.soften(w, about(x.nextElementSibling.innerHTML)))).join('') + (run ? P.para(P.soften(w, run.innerHTML), 'dim gap') : ''); }) + '</section>';
  }

  /* ---- the sentence on top ---- */
  const times = (r) => { const q = r.c / r.mu; return q >= 2 ? (q >= 9.95 ? Math.round(q).toLocaleString('en-US') : q.toFixed(1)) + ' times normal' : q >= 1 ? 'up ' + Math.round((q - 1) * 100) + '%' : 'down ' + Math.round((1 - q) * 100) + '%'; };
  const and = (a) => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
  function sentence() {
    const { C, W } = V, d = C.dbt, c = C.cpu, now = W[W.length - 1], other = C.order.filter((g) => g !== 'DBTIME').map((g) => HL.card_label(g).replace(/ waits$/, ''));
    if (!now.ok) return ['This window cannot be read', 'AWR has no usable snapshots for it: ' + esc(now.why || 'none taken') + '. Pick another one with Change.'];
    if (!C.st.n_usable) return ['Too few windows before to judge this one', 'At least 3 complete windows are needed; ' + W.slice(0, -1).filter((x) => x.ok).length + ' of ' + (W.length - 1) + ' are. The values below are real, only the judgement is missing.'];
    let h;
    if (d && d.f && d.c > d.mu) {
      const s = c && c.add != null && d.add > 0 ? 1 - c.add / d.add : null;
      h = 'DB time is ' + times(d) + (s == null ? '' : s > 0.95 ? ', and all of the rise is wait' : s > 0.55 ? ', and ' + Math.round(s * 100) + '% of the rise is wait' : s > 0.45 ? ', half of the rise is CPU and half is wait' : s > 0.05 ? ', and ' + Math.round((1 - s) * 100) + '% of the rise is CPU' : ', and all of the rise is CPU');
    } else if (d && (d.f || d.good)) h = 'DB time is ' + times(d) + (other.length ? ', but ' + and(other.slice(0, 2)) + ' moved' : '');
    else h = other.length ? 'DB time is as usual, but ' + and(other.slice(0, 2)) + ' moved' : 'Nothing moved, DB time is as usual';
    const p = [], g = C.order.find((x) => x !== 'DBTIME'), n17 = P.doc(w, 's17_narrative');
    if (g) {
      const r = C.lead.get(g), io = n17.querySelector('[data-vx-src="io"]'), wait = r.dom === 'WAIT', l = wait ? r.label + ' waits' : r.label, one = !/[^s]s$/.test(l);
      if (r.mu > 0) p.push(esc(l) + (one ? ' is ' : ' are ') + times(r) + (g === 'IO' && io ? P.soften(w, io.innerHTML).replace('most of it on', one ? 'most of it on' : 'most of them on') : '') + '.'); else if (r.c > 0) p.push(esc(l) + (one ? ' is ' : ' are ') + 'new in this window.');
    }
    const b = n17.querySelector('.because-src');
    if (b) p.push(P.soften(w, b.innerHTML));
    return [h, p.join(' ')];
  }
  function notes() {
    const out = [], n17 = P.doc(w, 's17_narrative'), clean = (h) => P.soften(w, h).replace(/\s*(\u00b7|&middot;)\s*/g, ', ').replace(/\s*(\u2192|&rarr;)\s*/g, ' to ');
    const pick_ = (e) => { const c = e.cloneNode(true); for (const x of c.querySelectorAll('.go')) x.remove(); const h = c.querySelector('.hl'); if (h) { const t = h.textContent.replace(/:$/, ''); h.remove(); return '<b>' + esc(t) + ':</b> ' + clean(c.innerHTML).trim(); } return clean(c.innerHTML); };
    const pills = [...n17.querySelectorAll('.pills-src li')].filter((x) => !/plan change|parameter/.test(x.textContent)).map((x) => x.textContent.trim());
    for (const x of n17.querySelectorAll('.notes-src li:not([data-dup])')) out.push(pick_(x));
    if (pills.length) out.push('<b>SQL Monitor:</b> ' + esc(pills.join(', ')) + '.');
    const before = V.W.slice(0, -1).filter((x) => x.ok).length;
    if (V.C.st.n_usable && HL.conf_verdict(before)) out.push('<b>Few windows before:</b> with only ' + before + ', about 1 in ' + Math.round(100 / HL.conf_mod(before)) + ' figures that did not really change still looks moved. Read a small move that stands alone as a hint.');
    for (const x of P.doc(w, 's00_params').querySelectorAll('.snapnote')) out.push(pick_(x));
    for (const x of P.doc(w, 's26_window_similarity').querySelectorAll('li.hn-base')) out.push(pick_(x));
    return out;
  }

  /* ---- active sessions over the whole span ---- */
  const EV_MAX = 14;
  function act_series() {
    return w.once('tidy act ' + S.act, () => {
      const a = w.ash();
      if (S.act === 'cls') return [...a.cls].map(([c, x]) => ({ l: c, c: color(c), n: x.n })).sort((x, y) => D.by_class(x.l, y.l));
      const top = sorted([...a.ev.keys()], (e) => [-a.ev.get(e).total, e]), few = top.slice(0, EV_MAX), c = D.event_colors(few.map((e) => e === 'CPU' ? 'CPU' : a.ev.get(e).cls)), s = few.map((e, i) => ({ l: e, c: c[i], n: a.ev.get(e).n }));
      if (top.length > EV_MAX) { const n = new Int32Array(a.all.length); n.set(a.all); for (const x of s) for (let i = 0; i < n.length; i++) n[i] -= x.n[i]; s.push({ l: 'Other events', c: 'var(--bar)', n }); }
      return s;
    });
  }
  const act_key = () => '<div class="key" id="act-key">' + act_series().map((s) => '<button type="button" data-only="' + esc(s.l) + '" aria-pressed="' + (S.only === s.l) + '" title="Show only ' + esc(s.l) + '"><i class="sw" style="--c:' + s.c + '"></i>' + esc(s.l) + '</button>').join('') + '</div>';
  function activity() {
    return '<section id="activity"><div class="axh"><p class="axt" id="act-cap"></p>' + P.seg('act', S.act, [['cls', 'By wait class'], ['ev', 'By wait event']], 'Colours show') + '</div><div data-draw="span" id="span" style="height:236px"></div>' + act_key() + '</section>';
  }
  function draw_span(el) {
    const n = Math.round((w.target_end - w.span_start) / 60), z = S.zoom && S.zoom.id === w.span_start + '|' + n ? S.zoom : null, s = act_series();
    if (S.only && !s.some((x) => x.l === S.only)) S.only = null;
    SPAN = D.area(el, { s, t0: w.span_start, cell: 60, a: z ? z.a : 0, b: z ? z.b : n, h: 236, W: V.W, marks: V.M, zoomed: !!z, only: S.only });
    if (!SPAN) return;
    HOV.set(el, SPAN);
    const m = SPAN.kb, step = m >= 60 ? (m === 60 ? 'hour by hour' : 'every ' + m / 60 + ' hours') : m === 1 ? 'minute by minute' : 'every ' + m + ' minutes';
    $('#act-cap').innerHTML = (S.only ? esc(S.only) + ', average' : 'Average') + ' active sessions, ' + step + (z ? ', ' + D.when(w.span_start + z.a * 60, w.span_start + z.b * 60) + ' <button type="button" class="lk" id="unzoom">Whole span</button>' : '');
    for (const b of $$('#act-key button')) b.setAttribute('aria-pressed', b.dataset.only === S.only);
  }

  /* ---- Timeline: every window a column ---- */
  function geometry(mw) {
    const n = V.W.length, ch = 68, nw0 = 200, narrow = (mw - nw0 - ch) / n < 46, nw = narrow ? 300 : Math.max(nw0, Math.min(320, mw - n * 64 - ch)), lw = mw - nw - ch - 84, cw = (mw - nw - ch) / n, pad = n > 9 ? 9 : 11, at_ = new Set(V.M.map((m) => m.k));
    return { narrow, nw, cw, ch, lw, pad, n, mw, mk: (i) => at_.has(i) ? ' m' : '', x: narrow ? (i) => 5 + (lw - 12) * i / (n - 1) : (i) => cw * i + pad, edge: narrow ? (k) => nw + 5 + (lw - 12) * (k - 0.5) / (n - 1) : (k) => nw + k * cw };
  }
  function ruler() {
    const { W, M, words } = V, { nw, cw, n, mw } = G, ms = M.filter((m, i) => !M.some((q, j) => j > i && q.k === m.k)), many = (m) => { const all = M.filter((q) => q.k === m.k); return m.l + (all.length > 1 ? ' +' + (all.length - 1) : ''); };
    const flags = ms.map((m, i) => { const X = G.edge(m.k), l = many(m), t = l.length * 7.1 + 10, next = ms[i + 1] ? G.edge(ms[i + 1].k) : mw, a = X + t < next || X - t < nw; return '<span class="fl ' + (a ? 'a' : 'z') + '" style="' + (a ? 'left:' + X.toFixed(1) + 'px' : 'right:' + (mw - X).toFixed(1) + 'px') + '" title="' + esc(M.filter((q) => q.k === m.k).map((q) => q.l + ', ' + ddm(q.t) + ' ' + hm(q.t)).join('; ')) + '">' + esc(l) + '</span>'; }).join('');
    const lab = (x, i) => { const day = dm(x.t0), same = i && dm(W[i - 1].t0) === day; return words.hours ? '<span class="d2"><small>' + (same ? '&nbsp;' : day) + '</small>' + hm(x.t0) + '</span>' : cw < 72 ? day : ddm(x.t0); };
    let cols;
    if (G.narrow) {
      const every = Math.max(1, Math.ceil(n * 62 / G.lw));
      cols = '<span class="gx rl">' + W.map((x, i) => (n - 1 - i) % every ? '' : '<span style="left:' + G.x(i).toFixed(1) + 'px"' + (i === n - 1 ? ' class="k"' : '') + '>' + (words.hours ? (i && dm(W[Math.max(0, i - every)].t0) === dm(x.t0) ? hm(x.t0) : dm(x.t0) + ' ' + hm(x.t0)) : dm(x.t0)) + '</span>').join('') + '</span><span class="n">Now</span>';
    } else cols = W.map((x, i) => '<span class="c' + (i === n - 1 ? ' cur' : '') + (x.ok ? '' : ' off') + G.mk(i) + '" style="grid-column:' + (i + 2) + '" title="' + esc(D.when(x.t0, x.t1) + (x.ok ? '' : ', skipped: ' + (x.why || ''))) + '">' + lab(x, i) + '</span>').join('');
    return '<div class="ruler">' + flags + '<div class="r"><span></span>' + cols + '<span class="n">Change</span></div></div>';
  }
  function act_row() {
    const x = P.payload(w, 's09_ash_timeline', 'ashx');
    if (!x) return '';
    const cls = x.classes.map((c, i) => ({ c, v: x.win[i] })).sort((a, b) => D.by_class(a.c, b.c)), n = V.W.length, tot = V.W.map((q, i) => q.ok ? sum(cls.map((c) => c.v[i] || 0)) : null), mx = Math.max(...tot.map((t) => t || 0), 0.01), H = 104;
    const stack = (i, bx, bw) => { let y = H + 18; return cls.map((c) => { const h = (c.v[i] || 0) / mx * H; y -= h; return h > 0.05 ? '<rect x="' + bx.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" style="fill:' + color(c.c) + '"/>' : ''; }).join(''); };
    const tip = (i) => esc(P.lab(w, V.W[i].k) + ': ' + cls.filter((c) => c.v[i] >= 0.005).map((c) => c.c + ' ' + num(c.v[i])).join(', '));
    let cols;
    if (G.narrow) { const s = (G.lw - 12) / n, bw = Math.max(1, s - (s > 4 ? 1.5 : 0.3)); cols = '<span class="gx">' + D.svg(G.lw, H + 18, tot.map((t, i) => t == null ? '' : '<g><title>' + tip(i) + '</title>' + stack(i, 5 + s * i, bw) + '</g>').join('')) + '</span><span class="n now">' + num(tot[n - 1]) + '</span>'; }
    else { const bw = Math.min(56, G.cw - 14); cols = V.W.map((q, i) => '<span class="c' + (i === n - 1 ? ' cur' : '') + G.mk(i) + '" title="' + (tot[i] == null ? '' : tip(i)) + '">' + (tot[i] == null ? '<span class="no">skipped</span>' : '<svg width="' + bw.toFixed(1) + '" height="' + (H + 18) + '" font-size="13">' + stack(i, 0, bw) + '<text class="k" x="0" y="' + (H + 12 - tot[i] / mx * H).toFixed(1) + '">' + num(tot[i]) + '</text></svg>') + '</span>').join(''); }
    const before = D.known(tot.slice(0, -1));
    return '<section id="activity"><div class="r act"><span class="nm"><b>Active sessions</b><br><span class="norm">by wait class, each window</span></span>' + cols + '<span class="n chg">' + chg(tot[n - 1], D.mean(before)) + '</span></div><div class="key">' + cls.map((c) => D.swatch(color(c.c), c.c)).join('') + '</div></section>';
  }

  /* ---- the page ---- */
  const NAMES = { waits: 'Waits', sql: 'Statements', seg: 'Segments and files', load: 'Load and metrics' };
  function render() {
    const M = $('main'), tl = S.view === 'timeline', q = !!S.q, L = {}, focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    REG.clear(); HOV.clear(); SPAN = null; CTX = '';
    V = facts();
    for (const k of Object.keys(lists)) L[k] = q ? lists[k].all() : lists[k].rows();
    RISE = V.C.dbt && V.C.dbt.add > 0.01 ? V.C.dbt.add : Math.max(0.01, sum(V.ev().map((r) => Math.max(0, r.add || 0))));
    const mw = M.clientWidth, wide = mw >= 1100;
    D.fit(wide, [].concat(...Object.values(L), V.S.filter((r) => r.f)));
    G = geometry(mw);
    M.className = tl ? 'tl' + (G.narrow ? ' nar' : '') + (G.n > 9 ? ' many' : '') : wide ? '' : 'sm';
    M.style.cssText = tl ? '--nw:' + G.nw + 'px;--cw:' + G.cw.toFixed(3) + 'px;--ch:' + G.ch + 'px;--w:' + G.n + ';--pad:' + G.pad + 'px' : D.grid();
    const ch = changes(), sec = (ks) => ks.map((k) => lists[k].html(L[k])).join(''), cnt = (k) => L[k].filter((r) => r.f).length;
    let h, nav;
    if (q) {
      const found = ch.html + sec(['waits', 'seg', 'load', 'sql']);
      h = (tl ? ruler() : '') + (found || '<section>' + cap('No row matches', 'Try part of an event, segment, metric, module or statement') + '</section>');
      nav = [];
    } else if (tl) {
      const o = ['load', 'waits', 'sql', 'seg'];
      h = ruler() + act_row() + ch.html + sec(o);
      nav = [['activity', 'Active sessions'], ['changes', 'What changed'], 0].concat(o.map((k) => [k, NAMES[k], cnt(k)]));
    } else {
      const f = moved(), o = ['waits', 'sql', 'seg', 'load'];
      h = activity() + '<section id="moved">' + cap('What moved', f.n ? 'Ordered by the active sessions each one added' : V.C.st.n_usable ? 'Nothing moved outside its normal range' : 'Too few windows before to judge') + head('Finding', 'Active sessions added') + f.html + '</section>' + ch.html + sec(o) + diagnosis() + method();
      nav = [['activity', 'Active sessions'], ['moved', 'What moved', f.n], ['changes', 'What changed'], 0].concat(o.map((k) => [k, NAMES[k], cnt(k)]), [0, ['diag', 'Diagnosis'], ['method', 'How this is compared']]);
    }
    $('#top').hidden = tl || q;
    $('#body').innerHTML = h;
    $('nav').innerHTML = nav.map((x) => x ? '<a href="#' + x[0] + '" data-go="' + x[0] + '">' + x[1] + (x[2] ? '<i>' + x[2] + '</i>' : '') + '</a>' : '<hr>').join('');
    draw(M);
    spy();
    if (focus) { const e = document.querySelector('[data-key="' + CSS.escape(focus) + '"]'); if (e) e.focus({ preventScroll: true }); }
  }
  function draw(root) {
    for (const el of $$('[data-draw]', root)) {
      try { if (el.dataset.draw === 'span') draw_span(el); else { const g = CH[el.dataset.draw](el, w, S, REG); if (g && g.at) HOV.set(el, g); } } catch (e) { if (window.console) console.error(e); el.innerHTML = '<p class="axt">This chart could not be drawn: ' + esc(e.message) + '.</p>'; }
    }
  }
  function spy() {
    const a = $$('main section[id]');
    if (!a.length) return;
    let c = a[0];
    for (const s of a) if (s.getBoundingClientRect().top < 180) c = s;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) c = a[a.length - 1];
    for (const n of $$('nav a')) n.classList.toggle('on', n.dataset.go === c.id);
  }
  /* jump to a section, a statement or any other row by its key; a row is shown
     and opened first.  The address can name one too: page.html#d-who */
  function go(id) {
    let e;
    const row_of = () => $$('main [data-key]').find((b) => b.dataset.key === id);
    const show = (b) => { if (b) { window.scrollTo(0, b.getBoundingClientRect().top + window.scrollY - 140); b.focus({ preventScroll: true }); } };
    if (id.startsWith('s-')) {
      const sid = id.slice(2), has = () => lists.sql.rows().some((r) => r.id === sid);
      S.open.add(id); S.q = ''; $('#q').value = ''; S.of = 'sql';
      if (!has()) { const b = Object.keys(R.RANK).find((k) => R.sql(w, k, 'sql').some((r) => r.id === sid)); if (b) S.by = b; }
      const row = lists.sql.rows().find((r) => r.id === sid);
      if (!row) { S.q = sid; $('#q').value = sid; } else if (!row.f && !row.good) S.fold.add('sql');
      render();
      show(row_of());
      return;
    }
    if (row_of()) { S.open.add(id); render(); show(row_of()); return; }
    e = document.getElementById(id);
    if (e) window.scrollTo(0, id === 'activity' ? 0 : e.getBoundingClientRect().top + window.scrollY - (S.view === 'timeline' ? 156 : 84));
  }

  /* ---- shell ---- */
  function shell() {
    const now = V.W[V.W.length - 1], [h, l] = sentence(), ns = notes(), json = /<script type="application\/json" id="awr-findings">[\s\S]*?<\/script>/.exec(P.html(w, 's07_summary'));
    return '<header id="topbar"><div><b title="' + esc(w.host_name + ', Oracle ' + w.db_version + ', DBID ' + w.dbid_list) + '">' + esc(w.db_name) + '</b><span class="when win"><span><b>' + D.when(now.t0, now.t1) + '</b> against ' + V.words.before + '</span></span>'
      + '<span class="views" role="group" aria-label="View"><button type="button" data-view="report">Report</button><button type="button" data-view="timeline">Timeline</button></span><input id="q" type="search" placeholder="Search rows, press /" aria-label="Search rows" autocomplete="off" spellcheck="false">'
      + '<span class="tools"><button type="button" id="copysum" title="Copy the findings as text">Copy summary</button><button type="button" id="theme"></button></span></div></header>'
      + '<div class="body"><nav aria-label="Sections"></nav><main><div id="top"><h1>' + h + '</h1><p class="lede">' + l + '</p><ul id="narrative-slot" class="notes"' + (ns.length ? '' : ' hidden') + '>' + ns.map((x) => '<li>' + x + '</li>').join('') + '</ul></div><div id="body"></div></main></div><div id="tip" hidden></div>' + (json ? json[0] : '');
  }
  function theme(t) {
    document.documentElement.dataset.theme = t;
    document.body.classList.toggle('dark', t === 'dark');
    $('#theme').textContent = t === 'dark' ? 'Light' : 'Dark';
  }
  function show_view(v) {
    S.view = v;
    for (const b of $$('.views button')) b.setAttribute('aria-pressed', b.dataset.view === v);
    try { history.replaceState(null, '', location.pathname + location.search + (v === 'timeline' ? '#view=timeline' : '')); } catch (e) { /* not on this address */ }
  }
  const tsv = (t) => [...t.rows].map((r) => [...r.cells].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join('\t')).join('\n');
  function copy(text, b) {
    const l = b.textContent, done = () => { b.textContent = 'Copied'; setTimeout(() => { if (b.isConnected) b.textContent = l; }, 1600); };
    const old = () => { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select(); try { document.execCommand('copy'); done(); } finally { t.remove(); } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, old); else old();
  }
  function summary() {
    const { C, W, words, M } = V, now = W[W.length - 1], t = (h) => { const e = document.createElement('div'); e.innerHTML = h; return e.textContent.replace(/\s+/g, ' ').trim(); }, [h, l] = sentence(), out = [w.db_name + ' on ' + w.host_name + ', ' + D.when(now.t0, now.t1) + ' against ' + words.before, '', h + '.', t(l)].filter((x, i) => i < 3 || x);
    const line = (name, r, imp) => '- ' + name + ': ' + num(r.c) + (r.unit ? ' ' + r.unit : '') + ', normal ' + D.range(r) + ' (' + chg(r.c, r.mu) + ')' + (imp > 0.005 ? ', ' + D.plus(imp) + ' active sessions' : '');
    out.push('', 'What moved');
    if (C.order.length) for (const g of C.order) { const r = C.lead.get(g), n = HL.card_label(g).replace(/ waits$/, ''); out.push(line(n === r.label ? n : n + ', ' + r.label, r, C.imp.get(g))); } else out.push('- Nothing');
    const cs = R.changes(w).filter((c) => c.kind === 'plan' || c.at != null);
    if (cs.length) { out.push('', 'What changed'); for (const c of cs) { const m = c.at == null ? null : M.filter((q) => q.k === c.at && q.t <= W[c.at].t0).pop(); out.push('- ' + (c.kind === 'plan' ? 'Plan of ' + c.id : c.name) + ': ' + (c.was == null ? 'unknown' : c.was) + ' to ' + c.now + (c.at == null ? '' : ', since ' + (m ? m.l : P.lab(w, W[c.at].k)))); } }
    const ns = $$('#narrative-slot li').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
    if (ns.length) out.push('', 'Notes', ...ns.map((x) => '- ' + x));
    const f = $('footer');
    return out.concat(f ? ['', f.textContent.replace(/\s+/g, ' ').trim()] : []).join('\n');
  }

  /* ---- events ---- */
  function click(e) {
    const a = e.target.closest('[data-go]');
    if (a) { e.preventDefault(); go(a.dataset.go); return; }
    const b = e.target.closest('main button,#topbar button');
    if (!b || b.id === 'ix-toggle') return;
    const d = b.dataset;
    if (d.open) { if (String(window.getSelection())) return; flip(d.open); render(); }
    else if (d.fold) { if (!S.fold.delete(d.fold)) S.fold.add(d.fold); render(); }
    else if (d.view) { show_view(d.view); render(); window.scrollTo(0, 0); }
    else if (d.set) { const v = d.v; if (d.set === 'lrx' || d.set === 'lry') { const p = S.lr == null ? P.payload(w, 's20_load_response', 'loadresp').def : S.lr; S.lr = d.set === 'lrx' ? +v + 3 * Math.floor(p / 3) : p % 3 + 3 * +v; } else { S[d.set] = v; if (d.set === 'act') S.only = null; } render(); }
    else if (d.only) { S.only = S.only === d.only ? null : d.only; draw_span($('#span')); }
    else if (b.id === 'unzoom') { S.zoom = null; draw_span($('#span')); }
    else if (d.leave) COMPARE.change({ xw: [...new Set(COMPARE.state.sel.xw.concat(d.leave.split(',').map(Number)))].sort((x, y) => x - y) });
    else if (d.copy) { const box = b.closest('.tt').parentElement, x = b.closest('.tt').nextElementSibling; copy(d.copy === 'pre' ? (x.matches('pre') ? x : $('pre', x)).textContent : (x.matches('table') ? [x] : $$('table', x).length ? $$('table', x) : $$('table', box)).map(tsv).join('\n'), b); }
    else if (b.id === 'copysum') copy(summary(), b);
    else if (b.id === 'theme') { const t = document.body.classList.contains('dark') ? 'light' : 'dark'; theme(t); store('awr-theme', t); }
  }
  const hair = (g, d) => { const h = $('.hair', g.el); if (h) h.setAttribute('d', d); };
  function tip_at(e, html) {
    const t = $('#tip');
    t.innerHTML = html; t.hidden = false;
    const tw = t.offsetWidth;
    t.style.left = (e.clientX + 16 + tw > window.innerWidth ? e.clientX - tw - 16 : e.clientX + 16) + 'px';
    t.style.top = Math.min(e.clientY + 12, window.innerHeight - t.offsetHeight - 8) + 'px';
  }
  function move(e) {
    if (!(e.target instanceof Element)) return;
    const t = $('#tip'), el = e.target.closest('[data-draw]'), g = el && HOV.get(el), row = !g && S.view === 'timeline' && e.target.closest('.gx[data-r]');
    if (drag && SPAN) {
      const x = Math.max(SPAN.o.a, Math.min(SPAN.o.b, SPAN.cell_at(e.clientX - SPAN.el.getBoundingClientRect().left))), p = $('.pick', SPAN.el), px = (c) => D.LEFT + SPAN.pw * (c - SPAN.o.a) / SPAN.cells;
      drag.b = x; p.setAttribute('x', Math.min(px(drag.a), px(x))); p.setAttribute('width', Math.abs(px(x) - px(drag.a)));
      return;
    }
    for (const q of HOV.values()) if (q !== g) hair(q, '');
    if (row) {
      const r = REG.get(row.dataset.r), i = Math.max(0, Math.min(G.n - 1, Math.round((e.clientX - row.getBoundingClientRect().left - 5) / ((G.lw - 12) / (G.n - 1)))));
      if (r) tip_at(e, '<div class="t"><span>' + P.lab(w, V.W[i].k) + '</span><span>' + (r.v[i] == null ? (V.W[i].ok ? 'none' : 'skipped') : num(r.v[i])) + '</span></div>' + (r.mu ? '<div>Mean before<span>' + num(r.mu) + '</span></div>' : ''));
      return;
    }
    const i = g ? g.at(e.clientX - el.getBoundingClientRect().left) : -1;
    if (i < 0) { if (!t.hidden) { t.hidden = true; if (g) hair(g, ''); } return; }
    hair(g, 'M' + g.x(i).toFixed(1) + ' 24V' + g.B);
    const v = g.o.s.map((s, k) => [s, g.val[k][i]]).filter((x) => x[1] >= 0.005 && (!g.o.only || g.o.only === x[0].l)).sort((a, b) => b[1] - a[1]), at_ = g.time(i);
    tip_at(e, '<div class="t"><span>' + ddm(at_) + ', ' + hm(at_) + '</span><span>' + num(g.tot[i]) + '</span></div>' + v.slice(0, 14).map(([s, x]) => '<div><i class="sw" style="--c:' + s.c + '"></i>' + esc(s.l) + '<span>' + num(x) + '</span></div>').join(''));
  }
  /* drag across the chart: zoom to that stretch, at least 10 minutes */
  function down(e) {
    if (e.button || !SPAN || !(e.target instanceof Element) || e.target.closest('[data-draw]') !== SPAN.el) return;
    const x = SPAN.cell_at(e.clientX - SPAN.el.getBoundingClientRect().left);
    drag = { a: x, b: x, x: e.clientX };
    $('#tip').hidden = true;
    e.preventDefault();
  }
  function up(e) {
    if (!drag) return;
    const d = drag, a = Math.floor(Math.min(d.a, d.b)), b = Math.ceil(Math.max(d.a, d.b));
    drag = null;
    if (Math.abs(e.clientX - d.x) < 5 || !SPAN) { if (SPAN) $('.pick', SPAN.el).setAttribute('width', 0); return; }
    const n = Math.round((w.target_end - w.span_start) / 60), m = Math.max(0, 10 - (b - a)) / 2, z0 = Math.max(0, Math.floor(a - m)), z1 = Math.min(n, Math.ceil(b + m));
    S.zoom = { id: w.span_start + '|' + n, a: z0, b: z1 };
    draw_span(SPAN.el);
  }
  function key(e) {
    const q = $('#q'), typing = /^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement || {}).tagName);
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); q.focus(); q.select(); }
    else if (e.key === 'Escape' && document.activeElement === q && q.value) { q.value = ''; S.q = ''; render(); }
    else if (e.key === 'Escape' && drag) { drag = null; $('.pick', SPAN.el).setAttribute('width', 0); }
  }
  function start(world) {
    w = world; V = facts();
    document.body.insertAdjacentHTML('afterbegin', shell());
    theme(store('awr-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    const h = decodeURIComponent(location.hash.slice(1));
    show_view(h === 'view=timeline' ? 'timeline' : h.startsWith('view=') ? 'report' : S.view);
    $('#q').value = S.q;
    render();
    document.addEventListener('click', click);
    document.addEventListener('mousemove', move);
    document.addEventListener('mousedown', down);
    document.addEventListener('mouseup', up);
    document.addEventListener('keydown', key);
    document.addEventListener('change', (e) => { const k = e.target.dataset && e.target.dataset.pick; if (k) { S[k] = e.target.value; S.fold.delete({ wait: 'waits', by: 'sql', of: 'sql', io: 'seg', iob: 'seg', ld: 'load' }[k]); render(); } });
    $('#q').addEventListener('input', (e) => { const v = e.target.value.trim().toLowerCase(); if (v === S.q) return; S.q = v; render(); window.scrollTo(0, 0); });
    window.addEventListener('scroll', spy, { passive: true });
    let tm = 0, last = window.innerWidth;
    window.addEventListener('resize', () => { clearTimeout(tm); tm = setTimeout(() => { if (window.innerWidth !== last) { last = window.innerWidth; render(); } }, 120); });
    if (h && !h.startsWith('view=')) go(h);
  }
  return { start, S };
})();
window.IX.look = TIDY_PAGE;

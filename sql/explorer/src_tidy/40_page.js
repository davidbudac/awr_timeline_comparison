/* Tidy, the page: what is open and chosen, the sections of the Report and the
   Timeline, search, and the events.  PAGE.show() writes a document that holds
   the styles, the markers and the footer, then calls start(w) once, which draws
   the page into it.  From then on (live) a changed comparison comes to
   update(w): the page stays, its rows travel to their new places, and what was
   open or chosen (S) stays so. */
const TIDY_PAGE = (function () {
  const R = TIDY_ROWS, D = TIDY_DRAW, P = TIDY_PARTS, CH = TIDY_CHARTS, { esc, num, chg, dm, hm, ddm, color } = D;
  const $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const S = { view: 'report', q: '', open: new Set(), fold: new Set(), wait: 'ev', by: 'ela', of: 'sql', io: 'all', iob: 'rd', sg: 'obj', su: 'vol', ld: 'lm', lr: null, wh: 'c', rel: null, pin: null, vs: null };
  let w = null, V = null, G = null, CTX = '', RISE = 1;
  const REG = new Map(), HOV = new Map();
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* storage off */ } return null; };

  /* ---- one comparison ---- */
  function facts() {
    return w.once('tidy facts', () => {
      const rows = R.scored(w), W = R.windows(w), C = R.cards(w, rows), found = mods.s07_summary.compute_findings(w), of = (n) => found.find((f) => f.domain === 'LOAD' && f.name === n) || null;
      const evs = () => w.once('tidy s07ev', () => mods.s07_summary._events(w));
      return { S: rows, W, C, M: P.marks(w), words: D.words(w), ev: () => w.once('tidy ev', () => R.waits(w, false)), bg: () => w.once('tidy bg', () => R.waits(w, true)), hint: (g) => mods.s07_summary._pick_hint(g, found, evs(), of('DB time'), of('DB CPU')) };
    });
  }
  const is_open = (k) => S.open.has(k);
  const flip = (k) => { if (!S.open.delete(k)) S.open.add(k); };

  /* ---- the one row ---- */
  const TW = (c) => '<svg class="tw' + (c || '') + '" width="18" height="12" aria-hidden="true"><path d="M3 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
  const code = (s) => '<code>' + esc(s) + '</code>';
  const bar_ = (from, add, c, rise) => add > 0.005 ? '<span class="wf"><u><i style="left:' + (Math.min(1, from / rise) * 100).toFixed(2) + '%;width:' + (Math.max(0, Math.min(add, rise - from)) / rise * 100).toFixed(2) + '%;--c:' + (c || 'var(--ink)') + '"></i></u><em>' + D.plus(add) + '</em></span>' : '';
  const added = (r, from) => r.bg ? '<span class="norm">' + r.bg + '</span>' : bar_(from || 0, r.add || 0, r.cls ? color(r.cls) : null, RISE);
  const full = (x) => typeof x === 'number' ? ' title="' + +x.toPrecision(12) + '"' : '';
  /* the figure as it fits the column; the tooltip has all of it */
  const fig = (x) => x > 0 && x < 0.0001 ? '&lt;0.0001' : num(x);
  const absent = (i) => V.W[i].ok ? '<span class="no" title="AWR holds no value for this window">none</span>' : '<span class="no" title="Skipped: ' + esc(V.W[i].why || 'no usable snapshots') + '">skipped</span>';
  const sw = (o) => o.sw ? '<i class="sw" style="--c:' + color(o.sw) + '"></i>' : '';
  function tr(r, o = {}) {
    REG.set(r.key, r);
    const name = o.name || esc(r.label), key = o.flat || /<a /.test(name) ? null : o.key || CTX + '/' + r.key, op = key != null && is_open(key), tl = S.view === 'timeline', t = key != null ? 'button' : 'div', n = r.v.length;
    const nm = '<span class="nm" title="' + esc(o.tip || r.tip || (r.full || r.label) + (r.sub ? ', ' + r.sub : '')) + '">' + (key != null ? TW(o.main ? '' : ' hang') : '') + (o.kind != null ? '<span class="kd">' + (o.kind || '&nbsp;') + '</span>' : '') + (o.lvl ? '<span style="padding-left:' + o.lvl * 14 + 'px"></span>' : '') + sw(o) + name + (o.sub ? '<small>' + esc(o.sub) + '</small>' : '') + '</span>';
    const vs = !tl && S.vs != null ? r.v[S.vs] : undefined, change = '<span class="n chg">' + chg(r.c, r.mu) + '</span>', now = r.c == null ? absent(n - 1) : fig(r.c);
    let mid;
    if (!tl) mid = '<span class="n norm' + (vs === undefined ? '' : ' b0') + '" title="' + (r.n > 1 ? 'normal range ' + D.range(r) + '; ' : '') + (r.n ? 'mean ' + +(r.mu || 0).toPrecision(12) + ', standard deviation ' + +(r.sd || 0).toPrecision(12) + ', ' + r.n + (r.n === 1 ? ' window' : ' windows') : 'no value in any window before') + '">' + (vs !== undefined ? (vs == null ? 'none' : fig(vs)) : r.n ? fig(r.mu) : 'none') + '</span><span class="n now"' + full(r.c) + '>' + now + '</span>' + D.dist(r, 24, vs) + '<span class="ad">' + (o.wf != null ? o.wf : r.f || o.ink ? (o.ink ? bar_(0, r.add || 0, null, o.rise) : added(r)) : '') + '</span>';
    else if (G.narrow) mid = '<span class="gx" data-r="' + esc(r.key) + '">' + D.line(r, G.lw, 34, G.x) + '</span><span class="n now"' + full(r.c) + '>' + now + '</span>' + change;
    else mid = r.v.map((x, i) => '<span class="c' + (i === n - 1 ? ' cur' : '') + G.mk(i) + '"' + full(x) + ' style="grid-column:' + (i + 2) + '">' + (x == null ? absent(i) : fig(x)) + '</span>').join('') + D.line(r, G.cw * n, 26, G.x) + change;
    return '<' + t + ' class="r' + (r.f ? ' f' : r.good ? ' good' : '') + '" data-row="' + esc(r.key) + '"' + (key != null ? ' type="button" data-open="' + esc(key) + '" data-key="' + esc(key) + '" aria-expanded="' + op + '"' : '') + '>' + nm + mid + '</' + t + '>' + (op ? body_of(key, () => o.body ? o.body() : P.detail(w, r)) : '');
  }
  /* a row in short, four to a line: a name and a value.  chg: with its change */
  function cell(r, o = {}, chg_) {
    REG.set(r.key, r);
    const key = o.key || CTX + '/' + r.key, op = is_open(key);
    return '<button type="button" class="cl' + (r.f ? ' f' : r.good ? ' good' : '') + (chg_ ? ' wc' : '') + '" data-row="' + esc(r.key) + '" data-open="' + esc(key) + '" data-key="' + esc(key) + '" aria-expanded="' + op + '" title="' + esc((o.tip || r.full || r.label) + (r.sub ? ', ' + r.sub : '') + (r.unit ? ', ' + r.unit : '') + (r.n ? '; normal range ' + D.range(r) + ', ' + chg(r.c, r.mu) : '')) + '"><span class="nm">' + sw(o) + (o.name || esc(r.label)) + (o.cs || o.sub ? '<small>' + esc(o.cs || o.sub) + '</small>' : '') + '</span><span class="n now"' + full(r.c) + '>' + (r.c == null ? absent(r.v.length - 1) : fig(r.c)) + '</span>' + (chg_ ? '<span class="n chg">' + chg(r.c, r.mu) + '</span>' : '') + '</button>'
      + (op ? '<div class="all">' + body_of(key, () => o.body ? o.body() : P.detail(w, r)) + '</div>' : '');
  }
  function body_of(key, fn) {
    const c = CTX;
    CTX = key;
    try { return fn(); } catch (e) { if (window.console) console.error(e); return '<div class="open"><p class="say">This part could not be computed: ' + esc(e.message) + '.</p></div>'; } finally { CTX = c; }
  }
  const vs_name = () => S.vs == null ? null : P.lab(w, V.W[S.vs].k);
  const head = (n, add, a = vs_name() || 'Usual', b = 'Now') => S.view === 'timeline' ? '' : '<div class="r h"><span>' + n + '</span><span class="n">' + a + '</span><span class="n">' + b + '</span><span class="gd">' + D.axis(vs_name()) + '</span><span>' + (add || '') + '</span></div>';
  const cap = (t, note, ctl) => '<div class="cap"><h2>' + t + '</h2><p>' + (note || '') + '</p>' + (ctl ? '<span class="pick">' + ctl + '</span>' : '') + '</div>';
  const pick = (k, opts, label) => opts.length <= 4 && S.view === 'report' && k !== 'of' ? '<span class="segm" role="group" aria-label="' + esc(label) + '" data-ink="' + k + '">' + opts.map(([v, l]) => '<button type="button" data-pk="' + k + '" data-v="' + v + '" aria-pressed="' + (S[k] === v) + '">' + esc(l) + '</button>').join('') + '</span>' : '<select data-pick="' + k + '" data-key="p-' + k + '" aria-label="' + esc(label) + '">' + opts.map(([v, l]) => '<option value="' + v + '"' + (S[k] === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
  const hit = (s) => !S.q || s.toLowerCase().includes(S.q);
  const words_of = (r) => [r.label, r.name, r.full, r.sub, r.cls].filter(Boolean).join(' ');

  /* a list: what moved, a row each, the first ROWS of them; the ones after that
     and what improved, a name, a value and the change; what did not move, a
     name and a value, the first CELLS of them.  The Timeline has one row for
     each.  o.all: a row for everything */
  const ROWS = 8, CELLS = 12;
  const more = (k, op, t) => '<button type="button" class="more" data-fold="' + k + '" data-key="m-' + k + '">' + (op ? 'Hide' : 'Show') + ' ' + t + '</button>';
  /* something new counts once it holds a hundredth of the rise */
  const is_new = (r) => (r.fresh || !r.mu) && r.unit === 'active sessions' && r.c >= 0.01 * RISE;
  function block(k, first, rows, opt, o = {}) {
    const judged = V.C.st.n_usable > 0, mv = rows.filter((r) => r.f || r.good || is_new(r)), op = S.fold.has(k);
    if (S.view === 'timeline') {
      const l = mv.concat(rows.filter((r) => !mv.includes(r))), few = op || l.length <= mv.length + 60 ? l : l.slice(0, mv.length + 60);
      return few.map((r) => tr(r, opt(r))).join('') + (l.length > few.length || op ? more(k, op, 'the other ' + (l.length - mv.length - 60)) : '');
    }
    const bad = mv.filter((r) => !r.good), top = o.all ? rows : judged ? bad.slice(0, ROWS) : rows.slice(0, ROWS), over = judged && !o.all ? bad.slice(ROWS).concat(mv.filter((r) => r.good)) : [], rest = rows.filter((r) => !top.includes(r) && !over.includes(r)), few = op || rest.length <= CELLS + 4 ? rest : rest.slice(0, CELLS), cells = (l, c) => l.length ? '<div class="cls4">' + l.map((r) => cell(r, opt(r), c)).join('') + '</div>' : '';
    return (top.length ? head(first, o.note) + top.map((r) => tr(r, Object.assign({ wf: '' }, opt(r)))).join('') : '') + (over.length ? '<p class="as">' + (over.some((r) => !r.good) ? 'Moved too' : 'Improved') + '</p>' + cells(over, 1) : '')
      + (rest.length ? '<p class="as">' + (top.length ? (judged ? 'The others' : 'Further down') : esc(first)) + '</p>' + cells(few) : '') + (rest.length > few.length || (op && rest.length > CELLS + 4) ? more(k, op, 'the other ' + (rest.length - CELLS)) : '');
  }
  const verdict = (nf, n, what) => !n ? 'AWR holds no ' + what + ' for these windows' : !V.C.st.n_usable ? 'Too few windows before to judge ' + (n === 1 ? 'it' : 'these ' + n) : (nf ? nf + ' of ' + n : 'None of ' + n) + ' moved';
  function list(id, title, first, rows, opt, ctl, what, o = {}) {
    const c0 = CTX;
    CTX = id;
    try {
      if (S.q) {
        rows = rows.filter((r) => hit(words_of(r) + ' ' + title + (r.id ? ' ' + (w.sql_text(r.id) || '') : '')));
        return rows.length ? '<section id="' + id + '">' + cap(title, rows.length + (rows.length === 1 ? ' row' : ' rows') + (rows.length > 100 ? ', the first 100 shown' : '')) + head(first) + rows.slice(0, 100).map((r) => tr(r, Object.assign({ wf: '' }, opt(r)))).join('') + '</section>' : '';
      }
      return '<section id="' + id + '" data-t="' + title + '">' + cap(title, verdict(rows.filter((r) => r.f).length, rows.length, what), ctl) + block(id, first, rows, opt, o) + '</section>';
    } finally { CTX = c0; }
  }
  /* the column on the right: whether one wait or one run took longer, or there
     were more of them, the one that changed most; nothing where the two hardly
     changed.  The opened row has both */
  const far = (c, m) => c > 0 && m > 0 && Math.abs(Math.log(c / m)) >= Math.log(1.15) ? Math.abs(Math.log(c / m)) : 0;
  const because = (l) => sorted(l.filter((x) => far(x[1], x[2])), (x) => -far(x[1], x[2])).filter((x, i) => !i || far(x[1], x[2]) >= Math.log(2)).map((x) => '<span title="' + esc(num(x[2]) + ' before, ' + num(x[1]) + ' now' + x[3]) + '">' + x[0] + ' <b>' + chg(x[1], x[2]) + '</b></span>');
  function why_wait(r) {
    const out = r.bg ? ['<span>' + r.bg.replace(' only', '') + '</span>'] : [];
    if (r.waits && r.unit !== 'ms') {
      const n = r.v.length, a = r.v.map((x, i) => x != null && r.waits[i] ? x * w.windows[n - 1 - i].dur_sec * 1000 / r.waits[i] : null), b = r.waits.map((x, i) => x == null ? null : x / w.windows[n - 1 - i].dur_sec), m = (v) => D.mean(D.known(v.slice(0, -1)));
      out.push(...because([['each wait', a[n - 1], m(a), ' ms'], ['waits', b[n - 1], m(b), ' a second']]));
    }
    return '<span class="why">' + out.slice(0, 1).join('') + '</span>';
  }
  const why_sql = (id) => w.once('tidy why ' + id, () => { const [run, ex] = P.sql_rows(w, id).rows; return '<span class="why">' + because([['each run', run.c, run.mu, ' ms'], ['runs', ex.c, ex.mu, ' an hour']]).slice(0, 1).join('') + '</span>'; });
  /* what a statement is, in two or three words: its verb and the tables it names first */
  const NOT_A_TABLE = /^(select|dual|table|set|of|nowait|wait|skip|the|values|lateral|xmltable|json_table)$/i;
  const gist = (id) => w.once('tidy gist ' + id, () => {
    const s = (w.sql_text(id) || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim(), verb = ((/^\(*\s*(\w+)/.exec(s) || [])[1] || '').toUpperCase(), last = (x, k) => x.replace(/"/g, '').split('.').slice(-k).join('.');
    if (/^(BEGIN|DECLARE|CALL)$/.test(verb)) { const m = /\b(?:BEGIN|CALL)\s+([\w$#.":]+)\s*[(;]/i.exec(s); return m ? 'PL/SQL ' + last(m[1], 2).toLowerCase() : 'PL/SQL block'; }
    const re = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+((?:[\w$#]+|"[^"]+")(?:\.(?:[\w$#]+|"[^"]+"))*)(\s*\()?/gi, out = [];
    for (let m; (m = re.exec(s)) && out.length < 2;) { const n = last(m[1], 1).toLowerCase(); if (!(m[2] && !/^(INSERT)$/.test(verb)) && !NOT_A_TABLE.test(n) && !out.includes(n)) out.push(n); }
    return out.length ? (verb === 'WITH' ? 'SELECT' : verb) + ' ' + (verb === 'SELECT' || verb === 'WITH' ? out : out.slice(0, 1)).join(', ') : s.slice(0, 44);
  });

  /* ---- the four lists ---- */
  const WAIT = [['ev', 'Events'], ['cls', 'Classes'], ['bg', 'Background'], ['ms', 'Average wait']], LD = [['lm', 'Load and metrics'], ['tm', 'Time model'], ['us', 'Utilization']];
  const OFN = { all: 'Segments and files', seg: 'Segments', type: 'Segment types', file: 'Files', ft: 'File types' };
  const ratio = (r) => r.mu > 0 && r.c != null ? Math.abs(Math.log((r.c || 1e-9) / r.mu)) : r.c > 0 ? 99 : -1;
  const lists = {
    waits: {
      t: 'Waits', rows: (k = S.wait) => k === 'ev' ? V.ev() : k === 'cls' ? V.S.filter((r) => r.dom === 'WAIT') : k === 'bg' ? V.bg() : w.once('tidy ms', () => R.waits(w, false, true)),
      all: () => V.ev().concat(V.bg().map((r) => Object.assign({}, r, { sub: r.cls + ', background' })), V.S.filter((r) => r.dom === 'WAIT').map((r) => Object.assign({}, r, { sub: 'wait class' }))),
      html(rows) { const ms = S.wait === 'ms' && !S.q; return list('waits', 'Waits', (S.wait === 'cls' ? 'Wait class' : 'Event') + (S.q ? '' : ms ? ', ms a wait' : ', active sessions'), rows, (r) => ({ sub: S.q || (S.view === 'timeline' && r.dom === 'EVENT') ? r.sub : '', sw: S.view === 'timeline' ? null : r.cls, tip: r.label + (r.cls && r.cls !== r.label ? ', ' + r.cls : ''), wf: S.view === 'timeline' ? '' : why_wait(r) }), pick('wait', WAIT, 'Which waits'), 'waits'); }
    },
    sql: {
      t: 'Statements', rows: () => w.once('tidy sql ' + S.by + S.of, () => R.sql(w, S.by, S.of)), all: () => w.once('tidy sql all', () => R.sql(w, 'ela', 'sql', [...P.statements(w)])),
      html(rows) {
        const one = { sql: 'Statement', schema: 'Schema', module: 'Module', action: 'Action' }[S.of], u = R.RANK[S.q ? 'ela' : S.by].u;
        return list('sql', 'Statements', one + ', ' + u, rows, (r) => r.id ? { name: code(r.id) + (S.view !== 'timeline' && R.new_plan(w, r.id) ? '<b class="tag">new plan</b>' : ''), sub: gist(r.id), key: 's-' + r.id, wf: why_sql(r.id), tip: (r.sub ? r.sub + ': ' : '') + (w.sql_text(r.id) || r.id).slice(0, 400), body: () => P.stmt(w, r.id, tr) } : {}, pick('of', Object.entries(R.OF), 'What is ranked') + '<span>by</span>' + pick('by', Object.entries(R.RANK).map(([k, d]) => [k, d.t]), 'Ranked by'), 'statements');
      }
    },
    seg: {
      t: 'Segments and files', rows: () => S.view === 'report' && !S.q ? storage_rows() : w.once('tidy io ' + S.iob + S.io, () => R.io(w, S.iob, S.io)), all: () => w.once('tidy io all', () => R.io_all(w)),
      html: (rows) => S.view === 'report' && !S.q ? storage(rows) : list('seg', 'Segments and files', { all: 'Segment or file', seg: 'Segment', type: 'Segment type', file: 'File', ft: 'File type' }[S.io], rows, (r) => ({ sub: r.sub }), pick('io', Object.entries(OFN), 'What is listed') + '<span>by</span>' + pick('iob', Object.entries(R.IO).map(([k, d]) => [k, d[2]]), 'Ranked by'), 'segment or file reads')
    },
    load: {
      t: 'Load and metrics', rows: () => S.ld === 'tm' ? w.once('tidy tm', () => R.time_model(w)) : S.ld === 'us' ? w.once('tidy us', () => R.usage(w)) : lm(), all: () => lm().concat(w.once('tidy tm', () => R.time_model(w)), w.once('tidy us', () => R.usage(w))),
      html(rows) { const tm = S.ld === 'tm' && !S.q; return list('load', 'Load and metrics', tm ? 'Part of DB time' : 'Metric', rows, (r) => ({ sub: r.dom === 'TIME' ? r.sub : short_unit(r.unit), lvl: tm ? r.lvl : 0, tip: r.name }), pick('ld', LD, 'Which figures'), 'figures', S.ld === 'lm' ? {} : { all: 1 }); }
    }
  };
  /* ---- segments and files: what is read, and what is written where that moved ---- */
  function storage_rows() {
    return w.once('tidy st ' + S.sg + S.su, () => {
      const rq = S.su === 'req', side = (of) => { const wr = new Map(R.io(w, rq ? 'wq' : 'wr', of, true).map((r) => [r.name, r])); return R.io(w, rq ? 'rq' : 'rd', of, true).map((r) => Object.assign(r, { wr: Object.assign(wr.get(r.name), { key: r.key + '|w', of: r }) })); };
      const l = (rows) => sorted(rows, (r) => [-((r.c || 0) + (r.wr.c || 0)), r.label]);
      return l(side(S.sg === 'type' ? 'type' : 'seg')).concat(l(side(S.sg === 'type' ? 'ft' : 'file')));
    });
  }
  /* owner.object.partition: the object, then what the partition's name adds to
     it; the full name is in the tooltip.  A long file name keeps its end */
  const io_name = (r) => {
    const p = r.dom === 'SEG' && S.sg === 'obj' && !/ /.test(r.label) ? r.label.split('.') : [r.label];
    if (p.length > 1) { let k = 0; const q = p[2] || '', b = p[1] + '_'; for (let i = 0; i < q.length && q[i] === b[i]; i++) if (q[i] === '_') k = i + 1; return esc(p[1]) + (q ? '<small>' + esc(q.slice(k).replace(/^\d{8,}_/, '')) + '</small>' : ''); }
    const n = r.label, k = n.length - 9;
    return n.length < 30 ? esc(n) : '<span class="mid"><span>' + esc(n.slice(0, k)) + '</span><span>' + esc(n.slice(k)) + '</span></span>';
  };
  function storage(rows) {
    const rq = S.su === 'req', ty = S.sg === 'type', c0 = CTX, part = (dom, t, unit) => {
      const l = rows.filter((r) => r.dom === dom);
      if (!l.length) return '<p class="as">AWR holds no ' + t.toLowerCase() + ' reads or writes for these windows</p>';
      return block('seg' + dom, t + ', ' + unit + ' read', l.concat(l.map((r) => r.wr).filter((r) => r.f)), (r) => ({ name: io_name(r) + (r.of ? '<small>writes</small>' : ''), tip: (r.full || r.label) + (r.kind ? ', ' + r.kind : ''), body: () => P.io_detail(w, r.of || r) }));
    };
    CTX = 'seg';
    try {
      return '<section id="seg">' + cap('Segments and files', verdict(rows.filter((r) => r.f || r.wr.f).length, rows.length, 'segment or file reads'), pick('sg', [['obj', 'One by one'], ['type', 'By type']], 'What is listed') + pick('su', [['vol', 'Volume'], ['req', 'Requests']], 'What is measured'))
        + part('SEG', ty ? 'Segment type' : 'Segment', rq ? 'requests/s' : 'blocks/s') + part('FILE', ty ? 'File type' : 'File', rq ? 'requests/s' : 'MB/s') + '</section>';
    } finally { CTX = c0; }
  }

  /* DB time and DB CPU head the findings of the Report, so only the Timeline repeats them */
  const FIRST = ['execute count', 'user calls', 'user commits', 'Session Count', 'Host CPU Utilization (%)', 'SQL Service Response Time', 'session logical reads', 'physical reads', 'physical writes', 'redo size', 'parse count (hard)', 'parse count (total)'], first_of = (r) => { const i = FIRST.indexOf(r.name); return i < 0 ? 99 : i; };
  const short_unit = (u) => ({ 'per second': '/s', 'bytes per second': 'B/s', 'ms per call': 'ms a call', 'active sessions': '' })[u] ?? u;
  const lm = () => sorted(V.S.filter((r) => r.dom !== 'WAIT' && (S.view === 'timeline' || S.q || (r !== V.C.dbt && r !== V.C.cpu))), (r) => [r === V.C.dbt ? 0 : r === V.C.cpu ? 1 : r.f ? 2 : r.good ? 3 : r.twin ? 5 : 4, r.f || r.good ? 0 : first_of(r), -ratio(r), r.label]);

  /* ---- findings ---- */
  const evidence = (g) => w.once('tidy evi ' + g, () => P.evidence(w, g, V)), capacity = () => w.once('tidy capa', () => P.capacity(w));
  function moved() {
    const { C } = V, d = C.dbt, rows = [];
    let acc = 0;
    const sub = (g, from, lead) => () => {
      const e = evidence(g);
      let a = from;
      const body = e.rows.map((x) => { const o = { kind: x.kind, name: x.name, sub: short_unit(x.sub), wf: x.add != null ? bar_(0, x.add, x.cls && color(x.cls), RISE) : x.r.add != null ? added(x.r, a) : '' }; if (g !== 'DBTIME' && x.kind === 'Event') a += Math.max(0, x.r.add || 0); return tr(x.r, o); }).join('');
      return '<div class="sub">' + body + (g === 'DBTIME' ? capacity().map((x) => tr(x.r, { kind: x.kind, sub: x.sub })).join('') : '') + (e.hint ? '<div class="hint">' + e.hint + '</div>' : '') + '<div class="hint">' + (lead.label === HL.card_label(g) ? '' : '<h3>' + esc(lead.label) + '</h3>') + P.detail_in(w, lead) + '</div></div>';
    };
    if (d) rows.push(tr(d, { key: 'f-DBTIME', main: 1, name: '<b>DB time</b>', sub: 'active sessions', wf: d.add > 0.005 ? bar_(0, d.add, null, RISE) : '', body: sub('DBTIME', 0, d) }));
    for (const g of C.order) {
      if (g === 'DBTIME') continue;
      const r = C.lead.get(g), imp = C.imp.get(g), label = HL.card_label(g).replace(/ waits$/, ''), cls = g.startsWith('WAIT:') ? g.slice(5) : { NET: 'Network', COMMIT: 'Commit', IO: 'User I/O', WRITE: 'System I/O', CPU: 'CPU' }[g];
      const e = r.dom === 'WAIT' ? V.ev().find((x) => x.cls === r.cls && x.f) : null, note = r.dom === 'WAIT' ? (e ? e.label : r.label === label ? '' : r.label) : [r.label === label ? '' : r.label, short_unit(r.unit)].filter(Boolean).join(', ').replace(', /s', '/s');
      const wf = imp > 0.005 ? bar_(acc, imp, color(cls), RISE) : r.bg ? '<span class="norm">' + r.bg + '</span>' : '';
      rows.push(tr(r, { key: 'f-' + g, main: 1, name: '<b>' + esc(label) + '</b>', sub: note, wf, body: sub(g, acc, r) }));
      if (imp > 0 && g !== 'CPU') acc += imp;
    }
    return { n: C.order.length, html: rows.join('') };
  }

  /* ---- plans and parameters ---- */
  function changes() {
    const all = R.changes(w).filter((c) => (c.kind === 'plan' || c.at != null || new Set(c.v).size > 1) && hit(c.name + ' what changed ' + (c.id ? (w.sql_text(c.id) || '') : ''))), n = V.W.length;
    const side = S.view === 'report' && !S.q;
    if (!all.length) return S.q ? { n: 0, html: '' } : side ? { n: 0, html: '<section><p class="dim">No plan and no parameter differs between these windows.</p></section>' } : { n: 0, html: '<section id="changes">' + cap('What changed', 'No plan and no parameter differs between these windows') + '</section>' };
    const since = (c) => { if (c.at == null) return 'inside every window'; const m = V.M.filter((q) => q.k === c.at && q.t <= V.W[c.at].t0).pop(); return m ? m.l : P.lab(w, V.W[c.at].k); }, one = new Set(all.map(since)).size === 1 && all[0].at != null ? since(all[0]) : null;
    const row = (c) => {
      const key = 'c-' + c.name, op = is_open(key), nm = '<span class="nm" title="' + esc(c.name) + '">' + (side ? '' : TW(' hang')) + (c.kind === 'plan' ? 'Plan of ' + code(c.id) : esc(c.name)) + '</span>', val = (x) => x == null ? 'unknown' : esc(x);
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
      } else if (side) mid = '<span class="n now" title="' + val(c.was) + ' before, ' + val(c.now) + ' now; since ' + esc(since(c)) + '">' + (c.kind === 'plan' ? 'new plan' : (String(c.was) + c.now).length > 24 ? 'new value' : val(c.was) + ' to ' + val(c.now)) + (one ? '' : '<small>' + esc(since(c)) + '</small>') + '</span>';
      else mid = '<span class="n norm" title="' + val(c.was) + '">' + val(c.was) + '</span><span class="n now" title="' + val(c.now) + '">' + val(c.now) + '</span><span class="norm">' + esc(since(c)) + '</span>';
      return '<button type="button" class="r' + (S.view === 'timeline' ? '' : side ? ' sd' : ' pp') + '" data-open="' + esc(key) + '" data-key="' + esc(key) + '" aria-expanded="' + op + '">' + nm + mid + '</button>' + (op ? body_of(key, () => change_body(c)) : '');
    };
    if (side) {
      const op = S.fold.has('side'), few = all.length > 6 && !op ? all.slice(0, 5) : all;
      return { n: all.length, html: '<section id="changes">' + cap('What changed', one ? 'since ' + esc(one) : '') + few.map(row).join('') + (all.length > 6 ? more('side', op, 'the other ' + (all.length - 5)) : '') + '</section>' };
    }
    return { n: all.length, html: '<section id="changes">' + cap('What changed', all.length + (all.length === 1 ? ' plan or parameter' : ' plans and parameters')) + (S.view === 'timeline' ? '' : '<div class="r h pp"><span>Plan or parameter</span><span class="n">Before</span><span class="n">Now</span><span>Since</span></div>') + all.map(row).join('') + '</section>' };
  }
  function change_body(c) {
    if (c.kind === 'param') return '<div class="open">' + P.windows_table(w, [{ l: 'Value', v: c.raw, t: 1 }]) + '</div>';
    const p = R.new_plan(w, c.id), r = R.sql_row(w, c.id, 'pela');
    return '<div class="open">' + P.para('Statement ' + P.link(c.id) + ' ran with plan ' + p.now + ' in this window; most windows before used ' + p.was + '.') + (S.view === 'report' && !S.q ? P.para('A run took ' + num(r.c) + ' ms, ' + (r.mu ? num(r.mu) + ' before (' + chg(r.c, r.mu) + ').' : 'with none before.')) : tr(Object.assign(r, { key: 'C|' + c.id }), { name: 'Elapsed per run', sub: 'ms', flat: 1 })) + '<div class="gap">' + P.windows_table(w, [{ l: 'Plan', v: c.v, t: 1 }]) + '</div></div>';
  }

  /* ---- diagnosis: what has something to say gets a picture, the rest a line ---- */
  function diagnosis() {
    const try_ = (fn) => { try { return fn() || ''; } catch (e) { if (window.console) console.error(e); return ''; } };
    const ask = P.ASK.filter((a) => !(a.off && a.off(w)) && /<section/.test(P.html(w, a.m))).map((a) => {
      const all = try_(() => a.answer ? a.answer(w, S) : P.answer(w, a.m, a.id)), t = all.replace(/\s*(\u2192|&rarr;)\s*/g, ' to '), news = !!t && P.has_news(w, a, t), pic = news && a.thumb ? try_(() => a.thumb(w, S)) : '', k = 'd-' + a.id;
      return { a, k, op: is_open(k), pic, t: P.aside(pic && a.brief ? a.brief(t) : t).replace(/\.$/, '') };
    });
    const btn = (x, c, h) => '<button type="button" class="' + c + '" data-open="' + x.k + '" data-key="' + x.k + '" aria-expanded="' + x.op + '">' + h + '</button>', body = (x) => x.op ? '<div class="all">' + body_of(x.k, () => '<div class="open">' + (x.pic ? '<h3>' + x.a.t + '</h3>' : '') + x.a.body(w, S, tr, head) + '</div>') + '</div>' : '';
    const pics = ask.filter((x) => x.pic), cols = pics.length === 3 || pics.length > 4 ? 3 : 2;
    return '<section id="diag">' + cap('Diagnosis', '') + (pics.length ? '<div class="qas" style="--q:' + cols + '">' + pics.map((x) => '<div class="qa">' + btn(x, 'qh', '<small>' + x.a.t + '</small><b>' + x.t + '</b>') + x.pic + '</div>' + body(x)).join('') + '</div>' : '')
      + ask.filter((x) => !x.pic).map((x) => btn(x, 'ans', TW() + '<span>' + x.a.t + '</span><span>' + x.t + '</span>') + body(x)).join('') + '</section>';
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
    const open_ = (k, t, fn) => { const op = is_open(k); return '<button type="button" class="ans" data-open="' + k + '" data-key="' + k + '" aria-expanded="' + op + '">' + TW() + '<span>' + t[0] + '</span><span>' + t[1] + '</span></button>' + (op ? body_of(k, () => '<div class="open">' + fn() + '</div>') : ''); };
    const conf = HL.conf_mod(ok - 1);
    return '<section id="method">' + cap('How this is compared', '')
      + open_('m-read', ['How to read this page', 'What normal, moved and active sessions added mean here'], () => def('Normal', 'The mean of the windows before. Its range is the mean plus and minus 2 standard deviations; a deviation under 2% of the mean counts as 2%.')
        + def('Moved', 'Outside the normal range and large enough to matter; red, or green when it moved in the good direction.' + (conf ? ' With ' + (ok - 1) + ' windows before, about ' + Math.round(conf) + '% of the figures that did not really change still fall outside.' : ''))
        + def('As usual', 'Within the normal range, or outside it by too little to matter. These are listed by name and value; a click shows the rest.')
        + (S.view === 'timeline' ? def('Lines', 'The grey band is the normal range. A triangle means the value is off the scale.') : def('Dots', 'Every row shares one scale: the line marked normal is the mean, the grey block the normal range, the dot is now. Each doubling is the same distance.'))
        + def('Active sessions added', 'Now minus the mean before, for everything measured as time. The bars share one scale: the full width is the rise in DB time. Waits count the time of user sessions only.')
        + def(D.trace_name(), 'In an opened row: what it did hour by hour up to the end of this window, from zero. This window is the coloured edge on the right, a line is a release, and a rare spike is cut off at the top.'))
      + open_('m-win', ['Windows', ok + ' of ' + n + ' complete' + (bad.length ? ', ' + bad.length + (bad.some((x) => x.out) ? ' left out or skipped' : ' skipped') : '') + '. The snapshots behind each one, and the commands for full AWR reports'], () => { const e = P.doc(w, 's01_windows'); return P.titled('Snapshots', P.table(w, e.getElementById('windows-table'))) + '<div class="gap">' + P.code_block('Full AWR reports of these windows, in SQL*Plus', e.getElementById('awr-report-sql').textContent.trim()) + '</div>'; })
      + open_('m-src', ['Where it comes from', 'The AWR views and the arithmetic behind each figure'], () => { const e = P.doc(w, 's19_reference'), run = e.querySelector('.ab-meta'); return [...e.querySelectorAll('dl.notes dt')].filter((x) => TOPICS.includes(x.textContent)).map((x) => def(esc(x.textContent), OWN[x.textContent] || P.soften(w, about(x.nextElementSibling.innerHTML)))).join('') + (run ? P.para(P.soften(w, run.innerHTML), 'dim gap') : ''); }) + '</section>';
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
    const p = [], g = C.order.find((x) => x !== 'DBTIME'), n17 = P.doc(w, 's17_narrative'), b = n17.querySelector('.because-src');
    const work = ['execute count', 'user calls'].map((n) => V.S.find((r) => r.dom === 'LOAD' && r.name === n)).filter((r) => r && r.mu > 0 && r.c != null), up = work.filter((r) => r.f || r.good);
    if (d && d.f && work.length) p.push(up.length ? esc(up[0].label) + ' are ' + times(up[0]) + '.' : 'The load is as usual.');
    if (b) p.push(P.soften(w, b.innerHTML).replace(/ in this window, after /, ' after '));
    else if (g) {
      const r = C.lead.get(g), l = r.dom === 'WAIT' ? r.label + ' waits' : r.label, one = !/[^s]s$/.test(l);
      if (r.mu > 0) p.push(esc(l) + (one ? ' is ' : ' are ') + times(r) + '.'); else if (r.c > 0) p.push(esc(l) + (one ? ' is ' : ' are ') + 'new in this window.');
    }
    return [h, p.join(' ').replace(/(\d) ([kMGT]?) ?(blocks|B)\b/g, (m) => m.replace(/ /g, '&nbsp;'))];
  }
  function notes() {
    const out = [], n17 = P.doc(w, 's17_narrative'), clean = (h) => P.soften(w, h).replace(/\s*(\u00b7|&middot;)\s*/g, ', ').replace(/\s*(\u2192|&rarr;)\s*/g, ' to ');
    const pick_ = (e) => { const c = e.cloneNode(true); for (const x of c.querySelectorAll('.go')) x.remove(); for (const x of c.querySelectorAll('.hn + .hs, .hn + .hw, .hs + .hw')) x.before(', '); const h = c.querySelector('.hl'); if (h) { const t = h.textContent.replace(/:$/, ''); h.remove(); return '<b>' + esc(t) + ':</b> ' + clean(c.innerHTML).trim(); } return clean(c.innerHTML); };
    for (const x of n17.querySelectorAll('.notes-src li:not([data-dup])')) out.push(pick_(x));
    const before = V.W.slice(0, -1).filter((x) => x.ok).length;
    if (V.C.st.n_usable && HL.conf_verdict(before)) out.push('<b>Only ' + before + ' windows before:</b> a small move on its own may be chance.');
    for (const x of P.doc(w, 's00_params').querySelectorAll('.snapnote')) out.push(pick_(x));
    for (const x of P.doc(w, 's26_window_similarity').querySelectorAll('li.hn-base')) out.push(pick_(x));
    return out;
  }

  /* ---- active sessions over the whole span ----
     The classic report's own charts (25_classic_chart.js) with its legend set
     beside two bars, before and now, so that every name has its value.  The
     section is made once and kept: a new render puts it back. */
  let CHART = null, ACT = null;
  function activity() {
    if (ACT) return '<i id="act-slot"></i>';
    const one = (id, l, label) => '<div class="axch" id="' + id + '"><h3 class="axt">' + l + '</h3><div class="axp"><svg class="axsvg" role="img" aria-label="' + label + '"></svg><div class="axbr" hidden></div></div><div class="axb"><svg data-draw="bars" font-size="13"></svg><div class="axlg" role="group" aria-label="' + l + ': point to highlight, click to show or hide"></div></div></div>';
    return '<section id="activity">' + cap('Active sessions', 'Drag across the chart to zoom') + '<div class="ashx" id="ashx" hidden><div class="axh"><p class="axt">Average active sessions, <span id="ax-range"></span></p><button type="button" class="lk" id="ax-reset" hidden>Reset zoom</button>'
      + '<span class="axk"><span><i class="kw"></i>compared window</span><span><i class="kw cur"></i>now</span><span><i class="kw pin"></i>pinned</span></span><span class="seg axlayout" role="group" aria-label="Chart layout" hidden><button type="button" data-m="win">Windows side by side</button><button type="button" data-m="span">Full span</button></span><button type="button" class="lk" id="ax-more" aria-controls="ax-ev" hidden></button></div>'
      + '<p id="ax-empty" class="axt" hidden>AWR holds no active session samples for this span.</p>'
      + one('ax-cls', 'By wait class', 'Active sessions by wait class over the whole span. Drag to zoom.') + one('ax-ev', 'By wait event', 'Active sessions by wait event over the whole span. Drag to zoom.') + '</div></section>';
  }
  function show_activity() {
    if (ACT) { $('#act-slot').replaceWith(ACT); CHART.redraw(); return; }
    ACT = $('#activity');
    const win = P.payload(w, 's00_params', 'AWR_WIN');
    window.AWR_DATA = { ashx: P.payload(w, 's09_ash_timeline', 'ashx'), ashe: P.payload(w, 's09_ash_timeline', 'ashe') };
    window.AWR_WIN = win;
    CHART = CLASSIC_CHART({ draw: bars, pin(x) { S.pin = x ? win.w.indexOf(x) : null; ACT.classList.toggle('pinned', !!x); } });
    CHART.start();
  }
  /* before and now, two bars on the baseline of the chart; every part is named
     beside the second one, by the legend button of the chart itself.  A pinned
     window takes the place of the mean. */
  const NAME = 20, BAR = 52;
  function bars(c) {
    const box = $('.axb', c.root), svg = $('svg', box), names = c.P.classes, ev = c.uid === 'ax-ev', last = V.W.length - 1, pin = S.pin == null ? null : S.pin, ok = V.W[last].ok, bottom = c.g.top + c.g.ph, X = [0, BAR + 22], LX = X[1] + BAR + 30;
    const v = names.map((n, k) => { const a = c.P.win[k]; return [pin == null ? D.mean(a.filter((x, i) => i < last && V.W[i].ok)) || 0 : a[pin] || 0, a[last] || 0]; });
    const lit = c.hl && c.hl.set, on = (k) => c.vis[k], sums = [0, 1].map((i) => sum(v.map((x, k) => on(k) ? x[i] : 0))), top = Math.max(...sums, 0.01), y = (t) => bottom - (c.g.ph - 14) * t / top, val = (x) => x > 0 && x < 0.005 ? '<0.01' : x.toFixed(x >= 100 ? 0 : x >= 10 ? 1 : 2);
    let o = '<path class="g" d="M0 ' + bottom + 'H' + (X[1] + BAR) + '"/>';
    const mid = [];
    X.forEach((x, i) => {
      let t = 0;
      names.forEach((n, k) => { if (!on(k)) return; const q = v[k][i]; if (i) mid[k] = (y(t) + y(t + q)) / 2; if (q > 0) o += '<rect x="' + x + '" y="' + y(t + q).toFixed(1) + '" width="' + BAR + '" height="' + Math.max(0.2, y(t) - y(t + q)).toFixed(1) + '" fill="' + c.cols[k] + '"' + (lit && !lit[k] ? ' opacity=".25"' : '') + '/>'; t += q; });
      o += '<text class="k" font-weight="600" x="' + (x + BAR / 2) + '" y="' + (y(t) - 6).toFixed(1) + '" text-anchor="middle">' + (i && !ok ? 'skipped' : esc(val(t))) + '</text><text' + (i ? ' class="k" font-weight="600"' : '') + ' x="' + (x + BAR / 2) + '" y="' + (bottom + 18) + '" text-anchor="middle">' + (i ? 'Now' : pin == null ? 'Before' : esc(P.lab(w, V.W[pin].k))) + '</text>';
    });
    /* the parts below 1.5% of the taller bar, and those without room, wait
       behind one line; the names go top of the stack first, moved apart where
       they would touch */
    const all = S.fold.has(c.uid), room = Math.floor((bottom + 22) / NAME), size = (k) => Math.max(...v[k]), by = names.map((n, k) => k).sort((a, b) => size(b) - size(a)), full = Math.max(...[0, 1].map((i) => sum(v.map((x) => x[i]))));
    let big = by.filter((k) => size(k) >= 0.015 * full);
    if (big.length > room || big.length < by.length) big = big.slice(0, room - 1);
    if (all || by.length - big.length === 1 && by.length <= room) big = by;
    const small = by.length - big.length, extra = small || all ? 1 : 0, list = big.slice().sort((a, b) => b - a).map((k) => ({ k, y: mid[k] == null ? bottom : mid[k] })), end = Math.max(bottom + 22, NAME * (list.length + extra));
    list.forEach((q, i) => { q.t = Math.max(i ? list[i - 1].t + NAME : 0, q.y - NAME / 2); });
    for (let i = list.length - 1, e = end - NAME * extra; i >= 0; i--) { list[i].t = Math.min(list[i].t, e - NAME); e = list[i].t; }
    if (c.vis.every(Boolean)) for (const q of list) if (v[q.k][1] > 0) o += '<path class="g" fill="none" d="M' + (X[1] + BAR + 3) + ' ' + q.y.toFixed(1) + 'h7L' + (LX - 12) + ' ' + (q.t + NAME / 2).toFixed(1) + 'h7"/>';
    svg.innerHTML = o;
    box.style.height = end + 'px';
    /* a hidden part keeps the others in their places */
    const judged = w.once('tidy judged ' + c.uid, () => new Map((ev ? V.ev().map((r) => [r.label, r]) : V.S.filter((r) => r.dom === 'WAIT').map((r) => [r.cls, r])).concat(V.C.cpu ? [['CPU', V.C.cpu]] : []))), at_ = new Map(list.map((q) => [q.k, q.t]));
    for (const b of $$('.axc', c.lg)) {
      const k = +b.dataset.c, j = judged.get(names[k]);
      if (!$('.n', b)) { b.innerHTML = '<i class="sw" style="--c:' + c.cols[k] + '"></i><span class="nm">' + esc(names[k]) + '</span><span class="n">' + (ok ? esc(val(v[k][1])) : '') + '</span>'; b.classList.toggle('mv', !!j && !!(j.f || j.good)); }
      b.hidden = !at_.has(k);
      if (at_.has(k) && c.vis.every(Boolean)) b.style.top = at_.get(k).toFixed(1) + 'px';
    }
    let m = $('.sml', c.lg);
    if (!m) { m = document.createElement('button'); m.type = 'button'; m.className = 'sml'; m.dataset.fold = c.uid; m.dataset.key = 'm-' + c.uid; c.lg.append(m); }
    m.hidden = !extra; m.textContent = all ? 'Hide the small ones' : small + ' smaller ones'; m.style.top = (list.length ? list[list.length - 1].t + NAME : 0).toFixed(1) + 'px';
    HOV.set(svg, { el: svg, o: { s: names.map((n, k) => ({ l: n, c: c.cols[k] })).filter((s, k) => on(k)) }, val: v.filter((x, k) => on(k)), tot: sums, B: bottom, x: () => 0, at: (px) => px < 0 || px > X[1] + BAR ? -1 : px < X[1] - 11 ? 0 : 1, name: (i) => i ? P.lab(w, V.W[last].k) : pin == null ? 'Mean of the windows before' : P.lab(w, V.W[pin].k) });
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
  let NAV = '';
  const INK = new Map();
  /* the stage shows the row the pointer or the focus rests on; after a render, the same row again */
  const kick_of = (e) => { const s = e && e.closest('section[data-t]'); return s ? s.dataset.t : ''; };
  let AT = null;
  function mark() {
    let r = AT && REG.get(AT), e = r && $$('main [data-row]').find((x) => x.dataset.row === AT);
    if (!e) { e = $('#moved [data-row]') || $('#body [data-row]'); r = e && REG.get(e.dataset.row); }
    if (!r) return;
    AT = r.key;
    STAGE.show(r, kick_of(e), true);
    hot(e);
  }
  const hot = (e) => { for (const x of $$('.here')) if (x !== e) x.classList.remove('here'); if (e) e.classList.add('here'); };
  function point(e) {
    const b = e.target.closest && e.target.closest('#body [data-row]'), r = b && REG.get(b.dataset.row);
    if (!r || S.view !== 'report') return;
    clearTimeout(point.t);
    point.t = setTimeout(() => { if (!b.isConnected) return; AT = r.key; hot(b); STAGE.show(r, kick_of(b)); }, e.type === 'focusin' ? 0 : 70);
  }
  function pin(k) {
    const s = MOTION.snap();
    S.vs = k == null ? null : V.W.findIndex((x) => x.k === k);
    if (S.vs != null && !V.W[S.vs].ok) S.vs = null;
    render();
    const kk = S.vs == null ? null : k;
    STAGE.pin(kk); SCOPE.pin(kk);
    MOTION.play(s);
  }
  const leave = (k) => { const x = COMPARE.state.sel.xw; COMPARE.change({ xw: x.includes(k) ? x.filter((y) => y !== k) : [...x, k].sort((a, b) => a - b) }); };
  const judged_ = () => { const m = new Map(), t = (r) => r.f ? 'f' : r.good ? 'good' : ''; for (const r of V.S) if (r.dom === 'WAIT') m.set('cls' + r.cls, t(r)); for (const r of V.ev()) m.set('ev' + r.label, t(r)); if (V.C.cpu) { m.set('clsCPU', t(V.C.cpu)); m.set('evCPU', t(V.C.cpu)); m.set('evON CPU', t(V.C.cpu)); } return m; };
  const bad = (g) => g === 'large' || g === 'moderate';
  const alarm = (g) => { const f = bad(g); $('#scope').classList.toggle('f', f); $('#mini').classList.toggle('f', f); };
  /* the curve stays under the hand: the words above it may take more room, they never give it back */
  let TOPH = 0, TOPW = 0;
  const keep = () => { if ($('#side [aria-expanded="true"]')) return; const t = $('#top'), h = t.offsetHeight, wd = t.offsetWidth; if (!wd) return; if (wd !== TOPW) { TOPW = wd; TOPH = 0; t.style.removeProperty('--toph'); return keep(); } if (h > TOPH) { TOPH = h; t.style.setProperty('--toph', h + 'px'); } };
  /* while the hand is on the curve: the words follow at once */
  function preview(q) {
    document.body.classList.add('dragging');
    alarm(q.g);
    const f = bad(q.g), h = $('h1'), v = $('.hv', h);
    h.className = f ? 'f' : 'ok';
    if (v) v.textContent = q.g === 'insufficient history' || q.g === 'n/a' ? 'Too few windows before' : f || q.g === 'improved' ? 'DB time is ' + times({ c: q.c, mu: q.mu }) : 'DB time is as usual';
    /* a week apart: the windows before are named by the weekday under the hand */
    const a = SCOPE.end - COMPARE.state.sel.win * 3600;
    $('.when > span').innerHTML = '<b>' + D.when(a, SCOPE.end) + '</b> against ' + V.words.before.replace(/\w+(?=day)/, (d) => /^(Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)$/.test(d) ? RT.strftime(a, '%A').slice(0, -3) : d);
  }
  const steps = () => { for (const b of $$('.stp')) b.disabled = !SCOPE.can(+b.dataset.step); };
  /* another comparison, on the page that is there */
  function update(world) {
    const s = MOTION.snap(), was = $('h1').textContent;
    w = world; V = facts(); CHART = ACT = S.pin = S.vs = null;
    document.body.classList.remove('dragging');
    const [h, l] = sentence(), ns = notes(), e = $('h1'), u = $('#narrative-slot');
    e.className = tone_of().replace(/^.*="|"$/g, ''); e.innerHTML = split_h(h); $('.lede').innerHTML = l; u.innerHTML = ns.map((x) => '<li>' + x + '</li>').join(''); u.hidden = !ns.length;
    if (e.textContent !== was) for (const x of [$('.hr', e), $('.lede')]) if (x) MOTION.flip(x);
    $('.when > span').innerHTML = when_html();
    $('#findings').innerHTML = findings();
    STAGE.facts(w, V);
    render();
    keep();
    alarm(V.C.dbt && V.C.dbt.f ? 'large' : '');
    SCOPE.sync(w, judged_());
    steps();
    MOTION.play(s);
  }
  /* the small curve in the header takes over when the scope has left the screen */
  function mini() {
    const m = $('#mini'), n = 230, H = COMPARE.hist.ash, top = H.max;
    m.setAttribute('viewBox', '0 0 ' + n + ' 26'); m.setAttribute('preserveAspectRatio', 'none');
    let d = 'M0 21'; for (let i = 0; i < H.n; i++) d += 'L' + (n * (i + .5) / H.n).toFixed(1) + ' ' + (21 - 19 * H.tot[i] / top).toFixed(1);
    m.innerHTML = '<path class="ma" d="' + d + 'L' + n + ' 21Z"/><rect class="mc" y="0" height="26" width="2.4" rx="1"/>';
    const at_ = (e) => { const b = m.getBoundingClientRect(); return H.t0 + Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * H.n * H.B + 1; };
    let on = false;
    m.addEventListener('pointerdown', (e) => { on = true; m.setPointerCapture(e.pointerId); SCOPE.stop(); SCOPE.live(SCOPE.snap(at_(e))); });
    m.addEventListener('pointermove', (e) => { if (on) SCOPE.live(SCOPE.snap(at_(e))); });
    for (const t of ['pointerup', 'pointercancel']) m.addEventListener(t, () => { if (on) { on = false; SCOPE.commit(); } });
    new IntersectionObserver((es) => { m.classList.toggle('on', !es[0].isIntersecting); }, { rootMargin: '-96px 0px 0px 0px' }).observe($('#scope'));
    /* no room beside the sentence: no curve */
    new ResizeObserver((es) => { m.classList.toggle('slim', es[0].contentRect.width < 90); }).observe(m);
  }
  const mini_at = (x) => { const c = $('#mini .mc'); if (c) c.setAttribute('x', (230 * x - 1.2).toFixed(1)); };
  const NAMES = { waits: 'Waits', sql: 'Statements', seg: 'Segments and files', load: 'Load and metrics' };
  function render() {
    const M = $('main'), tl = S.view === 'timeline', q = !!S.q, L = {}, focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    REG.clear(); HOV.clear(); CTX = '';
    V = facts();
    for (const k of Object.keys(lists)) L[k] = q ? lists[k].all() : lists[k].rows();
    RISE = V.C.dbt && V.C.dbt.add > 0.01 ? V.C.dbt.add : Math.max(0.01, sum(V.ev().map((r) => Math.max(0, r.add || 0))));
    const st = !tl && !q;
    $('#cols').className = tl ? 'one' : '';
    $('#top').hidden = tl || q; $('#scope').hidden = tl || q || !SCOPE.on;
    const mw = $('#body').clientWidth - 50;
    D.fit(w, mw, [].concat(...Object.values(L), st ? L.seg.map((r) => r.wr) : [], V.S.filter((r) => r.f)), V.M);
    G = geometry(mw);
    M.className = tl ? 'tl' + (G.narrow ? ' nar' : '') + (G.n > 9 ? ' many' : '') : 'rep' + (S.vs != null ? ' vsd' : '');
    M.style.cssText = tl ? '--nw:' + G.nw + 'px;--cw:' + G.cw.toFixed(3) + 'px;--ch:' + G.ch + 'px;--w:' + G.n + ';--pad:' + G.pad + 'px' : D.zero() + ';--cw:' + D.CW + 'px';
    const ch = changes(), sec = (ks) => ks.map((k) => lists[k].html(L[k])).join(''), cnt = (k) => L[k].filter((r) => r.f || (r.wr && r.wr.f)).length;
    let h, nav, tail = '';
    if (q) {
      const o = ['waits', 'seg', 'load', 'sql'], part = o.map((k) => lists[k].html(L[k])), found = ch.html + part.join('');
      h = (tl ? ruler() : '') + (found || '<section>' + cap('No row matches', 'Try part of an event, segment, metric, module or statement') + '</section>');
      nav = [ch.html && ['changes', 'What changed']].concat(o.map((k, i) => part[i] && [k, NAMES[k]]));
    } else if (tl) {
      const o = ['load', 'waits', 'sql', 'seg'];
      h = ruler() + act_row() + ch.html + sec(o);
      nav = [['activity', 'Active sessions'], ch.n && ['changes', 'What changed'], 0].concat(o.map((k) => [k, NAMES[k], cnt(k)]));
    } else {
      const f = moved(), o = ['waits', 'sql', 'seg', 'load'];
      h = '<section id="moved" data-t="What moved">' + cap('What moved', f.n ? '' : V.C.st.n_usable ? 'Nothing moved outside its normal range' : 'Too few windows before to judge') + head('Finding', 'Sessions added') + f.html + '</section>' + sec(o); tail = diagnosis() + method();
      nav = [['top', 'Overview', f.n]].concat(o.map((k) => [k, NAMES[k], cnt(k)]), [['diag', 'Diagnosis'], ['method', 'How this is compared']]);
    }
    $('#side').innerHTML = st ? ch.html : '';
    $('#body').innerHTML = h; $('#tail').innerHTML = tail; $('#ash').innerHTML = st ? activity() : '';
    const nh = nav.map((x) => x ? '<a href="#' + x[0] + '" data-go="' + x[0] + '">' + x[1] + (x[2] ? '<i>' + x[2] + '</i>' : '') + '</a>' : '').join('');
    if (NAV !== nh) { NAV = nh; for (const a of $$('nav a')) a.remove(); $('nav').insertAdjacentHTML('afterbegin', nh); }
    draw(M);
    if (st) { show_activity(); SCOPE.size(); }
    for (const g of $$('.segm[data-ink]', M)) { const was = INK.get(g.dataset.ink); MOTION.ink(g); const i = $('.ink', g), x = i.style.left, y = i.style.width; if (was && was[0] !== x && !MOTION.calm()) i.animate([{ left: was[0], width: was[1] }, { left: x, width: y }], { duration: 260, easing: MOTION.EASE }); INK.set(g.dataset.ink, [x, y]); }
    if (!tl) { mark(); if (!MOTION.calm()) MOTION.first(M, parseFloat(D.zero().split(':')[1])); }
    spy();
    if (focus) { const e = document.querySelector('[data-key="' + CSS.escape(focus) + '"]'); if (e) e.focus({ preventScroll: true }); }
  }
  function draw(root) {
    for (const el of $$('[data-draw]', root)) {
      if (el.dataset.draw === 'bars') continue;
      try { const g = CH[el.dataset.draw](el, w, S, REG); if (g && g.at) HOV.set(el, g); } catch (e) { if (window.console) console.error(e); el.innerHTML = '<p class="axt">This chart could not be drawn: ' + esc(e.message) + '.</p>'; }
    }
  }
  let SPY = null, SPW = 0;
  function spy() {
    const a = $$('main section[id]');
    if (!a.length) return;
    let c = a[0];
    for (const s of a) if (s.getBoundingClientRect().top < 200) c = s;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) c = a[a.length - 1];
    const l = $$('nav a'), on = l.find((n) => n.dataset.go === c.id) || l[0];
    for (const n of l) n.classList.toggle('on', n === on);
    if (SPY !== on || $('nav').offsetWidth !== SPW) { SPY = on; SPW = $('nav').offsetWidth; MOTION.ink($('nav')); }
  }
  /* jump to a section, a statement or any other row by its key; a row is shown
     and opened first.  The address can name one too: page.html#d-who */
  function go(id) {
    let e;
    const row_of = () => $$('main [data-key]').find((b) => b.dataset.key === id);
    const show = (b) => { if (b) { window.scrollTo(0, b.getBoundingClientRect().top + window.scrollY - 160); b.focus({ preventScroll: true }); } };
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
    if (e) window.scrollTo(0, id === 'top' || (id === 'changes' && S.view === 'report') ? 0 : e.getBoundingClientRect().top + window.scrollY - (S.view === 'timeline' ? 190 : 124));
  }

  /* ---- shell ---- */
  const split_h = (h) => { const m = /^(DB time is [^,]*|Nothing moved|Too few windows[^,]*|This window[^,]*)(.*)$/.exec(h); return m ? '<span class="hv">' + m[1] + '</span><span class="hr">' + m[2] + '</span>' : h; };
  const tone_of = () => { const d = V.C.dbt; return !V.C.st.n_usable || !d ? '' : d.f ? ' class="f"' : ' class="ok"'; };
  const LOGO = '<svg width="24" height="18" viewBox="0 0 26 20" aria-hidden="true"><g fill="currentColor" opacity=".55"><rect x="0" y="10" width="3.5" height="10" rx="1"/><rect x="5.5" y="7" width="3.5" height="13" rx="1"/><rect x="11" y="11" width="3.5" height="9" rx="1"/><rect x="16.5" y="8" width="3.5" height="12" rx="1"/></g><rect x="22" width="4" height="20" rx="1" fill="var(--accent)"/></svg>';
  const ARR = (d) => '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="' + (d < 0 ? 'M7.5 2l-4 4 4 4' : 'M4.5 2l4 4-4 4') + '"/></svg>';
  const when_html = () => { const now = V.W[V.W.length - 1]; return '<b>' + D.when(now.t0, now.t1) + '</b> against ' + V.words.before; };
  /* the findings as JSON, for scripts */
  const findings = () => (/<script type="application\/json" id="awr-findings">[\s\S]*?<\/script>/.exec(P.html(w, 's07_summary')) || [''])[0];
  function shell() {
    const now = V.W[V.W.length - 1], [h, l] = sentence(), ns = notes();
    return '<header id="topbar"><div><span class="db">' + LOGO + '<b title="' + esc(w.host_name + ', Oracle ' + w.db_version + ', DBID ' + w.dbid_list) + '">' + esc(w.db_name) + '</b></span><span class="whenb"><button type="button" class="stp" data-step="-1" title="One window earlier, key [" aria-label="One window earlier">' + ARR(-1) + '</button><button type="button" class="stp" data-step="1" title="One window later, key ]" aria-label="One window later">' + ARR(1) + '</button><span class="when win"><span>' + when_html() + '</span></span></span><svg id="mini" height="26" aria-hidden="true"></svg>'
      + '<span class="views" role="group" aria-label="View"><button type="button" data-view="report">Report</button><button type="button" data-view="timeline">Timeline</button></span><input id="q" type="search" placeholder="Search rows, press /" aria-label="Search rows" autocomplete="off" spellcheck="false">'
      + '<span class="tools"><button type="button" id="copysum" title="Copy the findings as text">Copy summary</button><button type="button" id="theme" aria-label="Switch light or dark"><svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 0 0 14z" fill="currentColor"/></svg></button></span></div><nav aria-label="Sections"></nav></header>'
      + '<div class="body"><main><div id="top"><div><h1' + tone_of() + '>' + split_h(h) + '</h1><p class="lede">' + l + '</p><ul id="narrative-slot" class="notes"' + (ns.length ? '' : ' hidden') + '>' + ns.map((x) => '<li>' + x + '</li>').join('') + '</ul></div><div id="side"></div></div><section id="scope"></section><div id="ash"></div><div id="cols"><div id="body"></div><aside id="stage" class="stage" aria-label="The row under the pointer, window by window"></aside></div><div id="tail"></div></main></div><div id="tip" hidden></div><div id="findings" hidden>' + findings() + '</div>';
  }
  function theme(t) {
    document.documentElement.dataset.theme = t;
    document.body.classList.toggle('dark', t === 'dark');
  }
  function show_view(v) {
    S.view = v; SCOPE.stop();
    for (const b of $$('.views button')) b.setAttribute('aria-pressed', b.dataset.view === v);
    MOTION.ink($('.views'));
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
  const LIST = { wait: 'waits', by: 'sql', of: 'sql', io: 'seg', iob: 'seg', sg: 'seg', su: 'seg', ld: 'load' };
  function choose(k, v) { const s = MOTION.snap(); S[k] = v; S.fold.delete(LIST[k]); render(); MOTION.play(s); }
  function click(e) {
    const a = e.target.closest('[data-go]');
    if (a) { e.preventDefault(); go(a.dataset.go); return; }
    const b = e.target.closest('main button,#topbar button');
    if (!b || b.id === 'ix-toggle') return;
    const d = b.dataset;
    if (d.open) { if (String(window.getSelection())) return; const op = is_open(d.open), then = () => { const s = MOTION.snap(); flip(d.open); render(); if (!op) { MOTION.unroll(d.open); } if (op) s.m.clear(); }; if (op) MOTION.rollup(b, then); else then(); }
    else if (d.step) SCOPE.step(+d.step);
    else if (d.pk) choose(d.pk, d.v);
    else if (d.fold) { const s = MOTION.snap(); if (!S.fold.delete(d.fold)) S.fold.add(d.fold); render(); MOTION.play(s); }
    else if (d.view) { if (d.view === S.view) return; document.documentElement.classList.add('cut'); show_view(d.view); window.scrollTo(0, 0); render(); MOTION.enter($('main')); document.documentElement.classList.remove('cut'); }
    else if (d.set) { const v = d.v; if (d.set === 'lrx' || d.set === 'lry') { const p = S.lr == null ? P.payload(w, 's20_load_response', 'loadresp').def : S.lr; S.lr = d.set === 'lrx' ? +v + 3 * Math.floor(p / 3) : p % 3 + 3 * +v; } else S[d.set] = v; render(); }
    else if (d.leave) COMPARE.change({ xw: [...new Set(COMPARE.state.sel.xw.concat(d.leave.split(',').map(Number)))].sort((x, y) => x - y) });
    else if (d.copy) { const box = b.closest('.tt').parentElement, x = b.closest('.tt').nextElementSibling; copy(d.copy === 'pre' ? (x.matches('pre') ? x : $('pre', x)).textContent : (x.matches('table') ? [x] : $$('table', x).length ? $$('table', x) : $$('table', box)).map(tsv).join('\n'), b); }
    else if (b.id === 'copysum') copy(summary(), b);
    else if (b.id === 'theme') { const t = document.body.classList.contains('dark') ? 'light' : 'dark'; theme(t); store('awr-theme', t); }
  }
  const hair = (g, d) => { const h = $('.hair', g.el); if (h) h.setAttribute('d', d); };
  function tip_at(e, html) {
    const t = $('#tip');
    t.innerHTML = '<div class="own">' + html + '</div>'; t.hidden = false;
    const tw = t.offsetWidth;
    t.style.left = (e.clientX + 16 + tw > window.innerWidth ? e.clientX - tw - 16 : e.clientX + 16) + 'px';
    t.style.top = Math.min(e.clientY + 12, window.innerHeight - t.offsetHeight - 8) + 'px';
  }
  function move(e) {
    /* a chart that redrew itself under the pointer leaves a target outside the page */
    if (!(e.target instanceof Element) || !e.target.isConnected || e.target.closest('.axp')) return;
    const t = $('#tip'), el = e.target.closest('[data-draw]'), g = el && HOV.get(el), row = !g && S.view === 'timeline' && e.target.closest('.gx[data-r]');
    for (const q of HOV.values()) if (q !== g) hair(q, '');
    if (row) {
      const r = REG.get(row.dataset.r), i = Math.max(0, Math.min(G.n - 1, Math.round((e.clientX - row.getBoundingClientRect().left - 5) / ((G.lw - 12) / (G.n - 1)))));
      if (r) tip_at(e, '<div class="t"><span>' + P.lab(w, V.W[i].k) + '</span><span>' + (r.v[i] == null ? (V.W[i].ok ? 'none' : 'skipped') : num(r.v[i])) + '</span></div>' + (r.mu ? '<div>Mean before<span>' + num(r.mu) + '</span></div>' : ''));
      return;
    }
    const i = g ? g.at(e.clientX - el.getBoundingClientRect().left) : -1;
    if (i < 0) { if (!t.hidden) { t.hidden = true; if (g) hair(g, ''); } return; }
    hair(g, 'M' + g.x(i).toFixed(1) + ' 24V' + g.B);
    const v = g.o.s.map((s, k) => [s, g.val[k][i]]).filter((x) => x[1] >= 0.005).sort((a, b) => b[1] - a[1]), at_ = g.name ? 0 : g.time(i);
    tip_at(e, '<div class="t"><span>' + (g.name ? g.name(i) : ddm(at_) + ', ' + hm(at_)) + '</span><span>' + num(g.tot[i]) + '</span></div>' + v.slice(0, 14).map(([s, x]) => '<div><i class="sw" style="--c:' + s.c + '"></i>' + esc(s.l) + '<span>' + num(x) + '</span></div>').join(''));
  }
  function key(e) {
    const q = $('#q'), typing = /^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement || {}).tagName);
    if ((e.key === '[' || e.key === ']') && !typing) { SCOPE.step(e.key === '[' ? -1 : 1); return; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && document.activeElement && document.activeElement.matches('#body [data-row]')) { const a = $$('#body [data-key]'), i = a.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1); if (a[i]) { e.preventDefault(); a[i].focus(); } return; }
    if (e.key === 'Escape' && S.vs != null) { pin(null); return; }
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); q.focus(); q.select(); }
    else if (e.key === 'Escape' && document.activeElement === q && q.value) { q.value = ''; S.q = ''; render(); }
    else if (e.key === 'Escape' && CHART) CHART.escape();
  }
  function start(world) {
    w = world; V = facts(); CHART = ACT = S.pin = null;
    document.body.insertAdjacentHTML('afterbegin', shell());
    theme(store('awr-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    const h = decodeURIComponent(location.hash.slice(1));
    show_view(h === 'view=timeline' ? 'timeline' : h.startsWith('view=') ? 'report' : S.view);
    $('#q').value = S.q;
    const link = { leave, pin, over: (k) => { SCOPE.over(k); STAGE.over(k == null ? null : V.W.findIndex((x) => x.k === k)); } };
    STAGE.mount($('#stage'), link); STAGE.facts(w, V);
    mini();
    if (SCOPE.mount($('#scope'), w, Object.assign({ live: preview, pos: mini_at }, link))) SCOPE.judged(judged_()); else $('#mini').style.visibility = 'hidden';
    alarm(V.C.dbt && V.C.dbt.f ? 'large' : '');
    render();
    steps();
    TIDY_PAGE.live = true;
    document.addEventListener('pointerover', point); document.addEventListener('focusin', point);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { MOTION.ink($('nav'), true); MOTION.ink($('.views'), true); });
    document.addEventListener('click', click);
    document.addEventListener('mousemove', move);
    document.addEventListener('keydown', key);
    document.addEventListener('change', (e) => { const k = e.target.dataset && e.target.dataset.pick; if (k) choose(k, e.target.value); });
    $('#q').addEventListener('input', (e) => { const v = e.target.value.trim().toLowerCase(); if (v === S.q) return; S.q = v; SCOPE.stop(); render(); window.scrollTo(0, 0); });
    window.addEventListener('scroll', spy, { passive: true });
    let tm = 0, last = window.innerWidth;
    window.addEventListener('resize', () => { clearTimeout(tm); tm = setTimeout(() => { if (window.innerWidth !== last) { last = window.innerWidth; render(); } }, 120); });
    if (h && !h.startsWith('view=')) go(h);
  }
  return { start, update, S, live: false };
})();
window.IX.look = TIDY_PAGE;

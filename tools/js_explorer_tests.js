#!/usr/bin/env node
/* tools/js_explorer_tests.js -- the explorer report's page script
 * (sql/explorer/src/*.js), run with plain node.
 *
 * 0. The packed data parts (awrdemo/pack.py, the twin of sql/lib/ix_put.plsql):
 *    WORLD.read must give back every value of the text they were made from.
 * 1. Parity: from the data parts of the demo database (awrdemo/parts.py) every
 *    section must print what its Python twin (awrdemo/sections, the twin of
 *    sql/NN_*.sql) prints for the same comparison: 4 prior weeks
 *    (the default) and 7 prior days.
 * 2. Pairing windows with snapshots, and what no demo page shows: restarts,
 *    a missing snapshot, a DBID change, two instances, left-out windows,
 *    views without a grant, a file without optional data.
 * 3. Design tidy (sql/explorer/src_tidy): its rows carry the numbers, the
 *    order and the severities the classic sections print; its own formats.
 *
 * Dev / CI only (tools/check.sh runs it when node is on PATH); needs python3
 * for the fixture, nothing else.  The Compare panel and the tidy page need a
 * browser: demo/verify_explorer.js, demo/verify_tidy.js. */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), assert = require('assert'), cp = require('child_process');
const ROOT = path.join(__dirname, '..'), SRC = path.join(ROOT, 'sql/explorer/src'), TIDY = path.join(ROOT, 'sql/explorer/src_tidy');
/* everything but the two files that need a document (90, 91) */
const read_all = (dir, re) => fs.readdirSync(dir).filter(f => re.test(f)).sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
const code = read_all(SRC, /^[0-8].*\.js$/) + '\n' + read_all(TIDY, /^[12].*\.js$/);
global.window = globalThis; global.document = { getElementById: () => null, addEventListener() {} };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'sql/lib/src/js_unpack.js'), 'utf8'));
const AWR_Z = global.AWR_Z;
const { RT, HL, WORLD, mods, R, D } = vm.runInThisContext('(function () {' + code + '\nreturn { RT, HL, WORLD, mods, R: TIDY_ROWS, D: TIDY_DRAW };})')();

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); } catch (e) { failed++; console.log('FAIL - ' + name + '\n  ' + String(e && (e.code ? e.message : e.stack) || e).split('\n').slice(0, 12).join('\n  ')); }
}

/* ---- 0. tables as text, and packed ---- */
/* the text form (Parts.table in parts.py): "#name TAB columns", "=group", "@di",
   "t TAB values" (no t: the last one + 1), "!error" */
const TEXT = { param: 1, env: 1, sqli: 1, text: 1, svc: 1, usr: 1, con: 1 };
const TEXT_COL = { undo: { mqs: 1 }, resize: { op: 1, mode: 1, status: 1 }, mon: { status: 1, user: 1, module: 1 }, sqlp: { first: 1, last: 1 } };
function parse(text, T = {}) {
  const val = s => s === undefined || s === '' ? null : AWR_Z.unesc(s);
  for (const b of text.split(/^#/m).slice(1)) {
    const lines = b.split('\n'), [name, spec] = lines.shift().split('\t'), cols = spec.split(','), str = c => TEXT[name] || (TEXT_COL[name] || {})[c];
    const t = { name, cols, t: [], groups: [], segs: [], err: null }, v = cols.map(() => []);
    let g = -1, di = 0, last = 0, seg = null;
    for (const l of lines) {
      if (!l) continue;
      if (l[0] === '=') { t.groups.push(l.slice(1).split('\t').map(val)); g++; }
      else if (l[0] === '@') { di = +l.slice(1); t.segs.push(seg = { g, di, lo: t.t.length, hi: t.t.length }); }
      else if (l[0] === '!') t.err = val(l.slice(1));
      else {
        const f = l.split('\t');
        t.t.push(last = f[0] === '' ? last + 1 : +f[0]);
        cols.forEach((c, i) => { const s = val(f[i + 1]); v[i].push(str(c) ? s : s === null ? NaN : +s); });
        seg.hi++;
      }
    }
    t.n = t.t.length;
    cols.forEach((c, i) => { t[c] = v[i]; });
    t.v0 = v[0];
    T[name] = t;
  }
  return T;
}
const packed = async (html, T) => {
  const m = /<script type="text\/plain" class="awr-z" id="awr-part-\w+" data-n="(\d+)">([^<]*)</.exec(html);
  return WORLD.read(await AWR_Z.open({ dataset: { n: m[1] }, textContent: m[2] }), T);
};
function same(name, A, B) {
  for (const n of Object.keys(B)) test(name + ': table ' + n, () => {
    const a = A[n], b = B[n];
    if (n === 'text') {                         /* one row per statement here, in another order */
      const of = (t, len) => t.segs.map((s) => { const x = t.piece.slice(s.lo, s.hi).join(''); return t.groups[s.g][0] + ' ' + (len ? t.len[s.lo] || x.length : t.groups[s.g][1]) + ' ' + x; }).sort();
      return assert.deepStrictEqual(of(a, 1), of(b));
    }
    assert.deepStrictEqual([a.cols, a.groups, a.segs, a.err], [b.cols, b.groups, b.segs, b.err]);
    for (const c of ['t', ...b.cols]) for (let i = 0; i < Math.max(a.t.length, b.t.length); i++) if (!Object.is(a[c][i], b[c][i])) assert.fail(c + ' of row ' + i + ': ' + a[c][i] + ', not ' + b[c][i]);
  });
}
/* values the demo database does not have: NULL, negative, huge, broken, many
   digits, escapes, a bg and a histogram with and without their event */
const ODD = '#stat\td\n=x\\003Cb\\005C\\20AC\n@1001\n5\t1\n\t\n9\t-3\n@1002\n5\t123456789012345678901234567890\n\t0.5\n=y\n@1001\n9007199254740993\t9007199254740991\n\t99999999999999999999\n'
  + '#metric\tavg,max\n=m\tu\n@1001\n1\t0.1\t0.123456789012345678901234567\n\t\t33.3333333333333\n\t-1.5\t.0009765625\n\t12345678.9012345\t0\n\t.00000000000000000001234\t100\n'
  + '#ev\tn,us,nfg,usfg\n=e\tUser I/O\n@1001\n1\t5\t900\t5\t900\n\t\t\t\t\n\t7\t800\t6\t700\n9\t-1\t-2\t-3\t-4\n\t2.5\t1\t1\t1\n\t8\t1\t1\t1\n#bg\tn,us\n=e\tUser I/O\n@1001\n1\t0\t0\n3\t1\t100\n4\t8\t9\n=z\tOther\n@1001\n2\t\t4\n'
  + '#hist\tn\n=e\t1\n@1001\n1\t2\n3\t4\n=e\t2\n@1001\n1\t3\n3\t4\n7\t1\n'
  + '#os\tv\n!ORA-00942: \\003Cno\\003E\n#undo\tend,ub,tx,mq,mqs,mc,e1555,enos,tr\n=\n@1001\n600\t1200\t1\t2\t3\tabc\t4\t0\t0\t900\n1200\t1800\t\t\t\t\t\t\t\t\n'
  + '#sqli\tfirst,last,plans,execs,snaps,modules,schema,module,action,opt,sig,profile\n=q1\n@0\n0\t2026-01-02 03:04\t2025-12-31 23:59\t1\t2\t3\t1\tS\\003C\t\ta b\tALL_ROWS\t18446744073709551615\t\n'
  + '#sqlp\tfirst,last,snaps,execs,ela,gets\n=q1\n@0\n4294967295\t2026-01-02 03:04\t2026-01-02 03:05\t1\t2\t3\t4\n0\t2026-01-02 03:04\t2026-01-02 03:05\t1\t\t3\t4\n'
  + '#env\tschema,module,action\n=\n@0\n1\tS\t\tx\\000Ay\n#text\tpiece\n=q1\t9000\n@0\n0\tselect 1,\\000A 0000012345678901234567 from dual where a = 1234\n=q2\t10\n@0\n0\tselect 1,\\000A\n'
  + '#sql\tplan,env,execs,ela,cpu,io,app,cc,cl,gets,reads,rows\n=q1\n@1001\n7\t4294967295\t1\t0\t5\t1\t2\t0\t0\t0\t10\t1\t3\n\t0\t1\t4\t900\t100\t2\t3\t4\t5\t77\t0\t9\n\t4294967295\t1\t10\t5\t9\t2\t1\t0\t0\t103\t\t30\n\t77\t9\t10\t8\t9\t2\t1\t0\t0\t103\t\t30\n\t0\t1\t10\t8.5\t-9\t2\t1\t0\t0\t103\t1\t30\n';
async function roundtrip() {
  const html = cp.execFileSync('python3', ['-c', 'import sys; sys.path.insert(0, "demo"); from awrdemo import pack; print(pack.data("odd", sys.stdin.read()))'], { cwd: ROOT, input: ODD, encoding: 'utf8' });
  same('odd values', await packed(html, {}), parse(ODD));
  /* the page's own text: repeats near and far, numbers with and without leading zeros, line ends */
  const page = [...Array(3000)].map((_, i) => '<td id="r' + i % 700 + '">0' + (i * 7919 % 100003) + ' caf\u00e9 \\ ' + 'x'.repeat(i % 90) + (i % 5 ? '' : '  ')).join('\n') + '\n';
  const z = cp.execFileSync('python3', ['-c', 'import sys; sys.path.insert(0, "demo"); from awrdemo import pack; e = pack.page(sys.stdin.read()); assert pack.page(pack.read(e)) == e; print(e)'], { cwd: ROOT, input: page, encoding: 'utf8' });
  const m = /data-n="(\d+)">([^<]*)</.exec(z), got = AWR_Z.unesc((await AWR_Z.open({ dataset: { n: m[1] }, textContent: m[2] })).text);
  test('a page comes out as it went in, without blanks at line ends', () => assert.ok(got === page.replace(/ +$/gm, '')));
}

/* ---- 1. the demo database ---- */
/* the shared scripts a section includes are <script data-lib> marks in the page */
const LIB = {};
const lib = n => LIB[n] || (LIB[n] = [...fs.readFileSync(path.join(ROOT, 'sql/lib', n + '.plsql'), 'utf8')
  .matchAll(/DBMS_OUTPUT\.PUT_LINE\('((?:[^']|'')*)'\);/g)].map(m => m[1].replace(/''/g, "'")).join('\n'));
const lines = s => s.replace(/<script data-lib="(\w+)"><\/script>/g, (m, n) => lib(n)).split('\n').map(l => l.trimEnd()).filter(Boolean);
const NUM = /-?\d*\.?\d+(?:e-?\d+)?/g;
const near = (a, b, tol) => {
  if (a.replace(NUM, '#') !== b.replace(NUM, '#')) return false;
  const p = [...a.matchAll(NUM)], q = b.match(NUM) || [];
  /* one step of the last digit for a printed percentage */
  return p.every((m, i) => m[0] === q[i] || Math.abs(m[0] - q[i]) <= Math.max(a[m.index + m[0].length] === '%' ? 1.01 * 10 ** -(m[0].split('.')[1] || '').length : tol, 1e-3 * Math.abs(m[0])));
};
/* where a twin is known to differ from the SQL, or the demo from a real run */
const no_fine = s => s.replace(/,\n"fine":\{[\s\S]*?\]\}\};<\/script>/g, '')
  .replace(/^\[\d+,(?:[\d.]+,"[^"]*"|null,null)\](?:,\[\d+,(?:[\d.]+,"[^"]*"|null,null)\])*$/gm, 'the busiest minute of each window');
const FIX = {
  /* the demo page opens on All, a real report on Summary */
  s00_params: { of: s => s.replace('var v="all"', 'var v="summary"').replace(/(data-v="(?:summary|all)" aria-pressed=)"\w+"/g, '$1""') },
  /* rows that tie have no order of their own */
  s05_waits_bg: { ties: true }, s07_summary: { ties: true },
  s06_top_sql: { of: s => s.replace('class="expander"', 'class="expander vw in-a"') },
  /* a class is rounded once here, event by event there; no minutes in the fixture */
  s09_ash_timeline: { of: no_fine, tol: 0.02 }
};
async function parity(name, dir) {
  const T = {}, plain = {}, read = f => fs.readFileSync(path.join(dir, f), 'utf8');
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.part')) { await packed(read(f), T); parse(read(f.replace('.part', '.tsv')), plain); }
  same(name, T, plain);
  const meta = JSON.parse(read('meta.json')), want = JSON.parse(read('want.json')), o = meta.open;
  const w = new WORLD.World(meta, T, { end: o.end, requested: o.req, win_hours: o.win_h, step_hours: o.step_h, weeks_back: o.n });
  for (const n of Object.keys(want)) test(name + ': ' + n, () => {
    const x = FIX[n] || {}, prep = s => { if (x.of) s = x.of(s); const l = lines(s); return x.ties ? l.sort() : l; };
    const a = prep(mods[n].emit(w)), b = prep(want[n]);
    b.forEach((l, i) => {
      if (a[i] === l || (a[i] !== undefined && near(a[i], l, x.tol || 1e-3))) return;
      const s = a[i] || '';
      let j = 0;
      while (j < s.length && s[j] === l[j]) j++;
      assert.fail('line ' + i + ' at ' + j + '\npage ' + s.slice(Math.max(0, j - 60), j + 160) + '\ntwin ' + l.slice(Math.max(0, j - 60), j + 160));
    });
    assert.strictEqual(a.length, b.length, 'number of lines');
  });
  tidy(name, w);
  return { T, meta };
}

/* ---- design tidy against the classic sections of the same comparison ---- */
const text = h => h.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
/* the rows of a classic table: name -> [now in full, severity] */
function classic(w, mod, kind) {
  const out = new Map();
  for (const m of mods[mod].emit(w).matchAll(new RegExp('<tr id="' + kind + '-[^>]*>([\\s\\S]*?)</tr>', 'g'))) {
    const c = [...m[1].matchAll(/<td[^>]*>[\s\S]*?<\/td>/g)].map(x => x[0]), now = c.find(x => /data-w="0"/.test(x)), v = /title="([-\d.,]+)"/.exec(now), s = /class="bd s-(\w+)/.exec(m[1]);
    const tag = /<span title="[^"]*">([\s\S]*?)<\/span>|<a [^>]*>([\s\S]*?)<\/a>/.exec(c[0]);
    out.set(tag ? text(tag[1] || tag[2]) : text(c[0]), [v ? +v[1].replace(/,/g, '') : null, s && s[1]]);
  }
  return out;
}
const equal = (a, b, msg) => assert.ok((a == null || a === 0) && (b == null || b === 0) || Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(b), 0.1), msg + ': ' + a + ', the classic page ' + b);
function tidy(name, w) {
  const dur = w.windows[0].dur_sec;
  test(name + ': tidy, load, metrics and wait classes', () => {
    const S = R.scored(w), F = mods.s07_summary.compute_findings(w);
    assert.strictEqual(S.length, F.length);
    F.forEach((f, i) => {
      const r = S[i], k = HL.metric_scale(f.domain, f.name);
      assert.strictEqual(r.bucket, f.bucket);
      equal(r.c, f.cur == null ? null : f.cur * k, f.name); equal(r.mu, f.mu == null ? null : f.mu * k, f.name + ', mean'); equal(r.sd, f.sd == null ? null : f.sd * k, f.name + ', deviation');
      if (f.domain !== 'WAIT') return;
      const g = R.foreground(w, r.cls), d = g[0] - RT.sum(g.slice(1)) / (g.length - 1);
      equal(d, f.fg_d, f.name + ', foreground rise');
    });
    const C = R.cards(w, S), ids = [...mods.s07_summary.emit(w).matchAll(/<article [^>]*?id="(f-[^"]+)"/g)].map(x => x[1]);
    assert.deepStrictEqual(C.order.map(g => HL.card_id(g)), ids, 'the findings and their order');
  });
  /* those have one table per ranking, and a name its first row only: any ranking may hold the number */
  const io = of => Object.keys(R.IO).flatMap(by => R.io(w, by, of)), near_to = (r, v, k) => r.c != null && Math.abs(r.c * k - v) <= 1e-3 * Math.max(v, 0.1);
  const pairs = [['foreground events', 's04_waits_fg', 'we', () => R.waits(w, false)], ['background events', 's05_waits_bg', 'be', () => R.waits(w, true)], ['statements by elapsed time', 's06_top_sql', 'sq-elapsed', () => R.sql(w, 'ela', 'sql')],
    ['statements by gets per run', 's06_top_sql', 'sq-getspe', () => R.sql(w, 'pgets', 'sql'), 1], ['segments', 's14_segment_io', 'sg', () => io('seg')], ['files', 's15_file_io', 'fl', () => io('file')]];
  for (const [what, mod, kind, rows, k] of pairs) test(name + ': tidy, ' + what, () => {
    const c = classic(w, mod, kind), t = rows(), sev = /^s0[45]/.test(mod);
    assert.ok(c.size > 1, 'the classic table was not read');
    assert.ok(t.length >= c.size, t.length + ' rows, the classic page ' + c.size);
    for (const [n, [v, s]] of c) {
      const all = t.filter(x => x.label === n || x.name === n || (x.full || '').endsWith('/' + n)), r = all.find(x => v != null && near_to(x, v, k || dur)) || all[0];
      assert.ok(r, n + ' is missing');
      if (v != null) equal(r.c == null ? null : r.c * (k || dur), v, n);
      if (sev && s) assert.strictEqual(r.f, s === 'large' || s === 'moderate', n + ' is ' + s);
    }
  });
}

/* ---- 2. a small database, written by hand ---- */
const HR = 3600, T0 = Date.UTC(2026, 0, 5) / 1000;                    /* a Monday, 00:00 */
const META = { schema: 3, db_name: 'T', host: 'h', version: '19', dbid: 7, dbid_list: '7', dbid_skipped: '', report_dbid_list: '7', inst_num: 0, con_id: 0, awr_version: 'x',
  run_id: '1', caller: 'U', generated: '2026-01-19 00:00:00', template: 'comprehensive', sqlmon: 'N', top_n: 10, profile_days: 0, history_days: 14, cell: 60,
  load: ['DB time', 'DB CPU', 'user calls', 'physical reads'], metric: [['Average Active Sessions', 'Y'], ['Host CPU Utilization (%)', 'N']], wait: ['*'], open: {} };
/* hourly snapshots 1, 2, ... of one or two instances; o: drop (Set of snap ids),
   restart (snap id: the first after it), dbid (snap id: a new DBID from there), late (id -> seconds) */
function small(o = {}) {
  const N = 24 * 14, ids = RT.range(1, N + 2).filter(i => !(o.drop && o.drop.has(i))), inst = o.inst || 1;
  const di = i => (o.dbid && i >= o.dbid ? 2000 : 1000);
  const tab = (name, cols, group, val) => {
    let s = '#' + name + '\t' + cols + '\n';
    for (const g of group) {
      s += '=' + g + '\n';
      for (let k = 1; k <= inst; k++) {
        let d = 0, last = null;
        for (const i of ids) {
          if (di(i) + k !== d) { d = di(i) + k; s += '@' + d + '\n'; last = null; }
          s += (last !== null && i === last + 1 ? '' : i) + '\t' + val(g, i, k, i === ids[0]) + '\n';
          last = i;
        }
      }
    }
    return s;
  };
  let snap = '#snap\tend,exact,begin,startup\n';
  for (let k = 1; k <= inst; k++) for (const base of o.dbid ? [1000, 2000] : [1000]) {
    snap += '=' + (base === 1000 ? 7 : 8) + '\t' + k + '\n@' + (base + k) + '\n';
    for (const i of ids) if (di(i) === base) {
      const e = T0 + (i - 1) * HR + (o.late && o.late.get(i) || 0);
      snap += i + '\t' + e + '\t' + e + '\t' + (e - HR) + '\t' + (o.restart && i >= o.restart ? T0 + (o.restart - 1.5) * HR : T0 - 9 * HR) + '\n';
    }
  }
  /* every hour the same, but the last one: three times the load */
  const x = i => i === N + 1 ? 3 : 1, blank = f => (g, i, k, first) => first ? '' : f(g, i, k);
  const T = {};
  parse(snap + tab('stat', 'd', ['physical reads', 'user calls'], blank((g, i) => 36000 * x(i)))
    + tab('tm', 'us', ['DB CPU', 'DB time'], blank((g, i) => (g === 'DB time' ? 7.2e9 : 3.6e9) * x(i)))
    + tab('metric', 'avg,max', ['Average Active Sessions\tActive Sessions', 'Host CPU Utilization (%)\t% Busy/(Idle+Busy)'], (g, i) => (g[0] === 'A' ? 2 : 40) * x(i) + '\t' + (g[0] === 'A' ? 5 : 60) * x(i))
    + tab('ev', 'n,us,nfg,usfg', ['db file sequential read\tUser I/O'], blank((g, i) => [3.6e6 * x(i), 3.6e9 * x(i), 3.6e6 * x(i), 3.6e9 * x(i)].join('\t')))
    + '#bg\tn,us\n#hist\tn\n#ashm\tn\n#ashw\tn\n#ashq\ttemp,pga\n#svc\tname\n#usr\tname\n#con\tname\n#sql\tplan,env,execs,ela,cpu,io,app,cc,cl,gets,reads,rows\n#env\tschema,module,action\n'
    + '#sqli\tfirst,last,plans,execs,snaps,modules,schema,module,action,opt,sig,profile\n#sqlp\tfirst,last,snaps,execs,ela,gets\n#ashs\tn\n#text\tlen,piece\n#seg\tpr,pw,rr,wr\n#file\trd,wr,brd,bwr\n#ftype\trmb,wmb,rr,wr\n'
    + '#param\tvalue\n#cpus\tn\n' + (o.nogrant || '#os\tv\n#pga\tv\n#mem\tv\n') + '#undo\tend,ub,tx,mq,mqs,mc,e1555,enos,tr\n#resize\top,mode,ini,tgt,fin,status,end\n', T);
  return T;
}
const END = T0 + 24 * 14 * HR;
const world = (T, sel) => new WORLD.World(META, T, Object.assign({ end: END, win_hours: 1, step_hours: 24, weeks_back: 7 }, sel));
const why = w => w.windows.map(x => x.skip_reason);
const finding = (w, name) => { const h = mods.s07_summary.emit(w), m = h.match(new RegExp('<tr id="[^"]*" data-metric="' + name + '"[\\s\\S]*?</tr>')); return m && m[0]; };

function units() {
  test('every hour alike: all windows pair, the last hour stands out', () => {
    const w = world(small());
    assert.deepStrictEqual(why(w), Array(8).fill(null));
    assert.deepStrictEqual([w.windows[0].begin_snap_id, w.windows[0].end_snap_id, w.windows[0].dur_sec], [336, 337, HR]);
    assert.deepStrictEqual(w.window_series(m => HL.load_total(m, 'DB time')).map(x => x / 100 / HR), [6, 2, 2, 2, 2, 2, 2, 2]);
  });
  test('a restart skips the window that holds it', () => {
    const w = world(small({ restart: 337 - 48 }));
    assert.deepStrictEqual(why(w), [null, null, 'instance restarted inside window', null, null, null, null, null]);
  });
  test('a missing snapshot: no window within 15 minutes', () => {
    const w = world(small({ drop: new Set([337 - 72]) }));
    assert.strictEqual(why(w)[3], 'no snapshot within 15 min of window edge');
    assert.strictEqual(w.valid_windows.length, 7);
  });
  test('a snapshot 4 minutes late still counts, and its real length does', () => {
    const w = world(small({ late: new Map([[337 - 24, 240]]) }));
    assert.strictEqual(w.windows[1].valid, true);
    assert.strictEqual(w.windows[1].dur_sec, HR + 240);
  });
  test('a DBID change inside a window skips it, both sides are read', () => {
    const w = world(small({ dbid: 337 - 48 }));
    assert.deepStrictEqual(w.windows.map(x => x.dbid), [8, 8, 7, 7, 7, 7, 7, 7]);
    assert.strictEqual(why(w)[2], 'DBID changed inside window (non-CDB->PDB migration or DB rename)');
  });
  test('two instances add up; an additive metric too, a ratio does not', () => {
    const w = world(small({ inst: 2 }));
    assert.strictEqual(HL.load_total(w.window_metrics(w.windows[1]), 'DB time') / 100 / HR, 4);
    const m = w.window_metrics(w.windows[1]).sysmetric;
    assert.deepStrictEqual([m.get('Average Active Sessions'), m.get('Host CPU Utilization (%)')], [4, 40]);
  });
  test('before the loaded history: skipped, with the reason', () => {
    assert.strictEqual(why(world(small(), { weeks_back: 14 }))[14], 'no snapshot at/before window start');
  });
  test('a left-out window is listed as skipped and is in no baseline', () => {
    const T = small(), w = world(T, { skip: new Set([2, 5]) }), all = world(T);
    assert.deepStrictEqual(why(w), [null, null, WORLD.LEFT_OUT, null, null, WORLD.LEFT_OUT, null, null]);
    assert.strictEqual(w.valid_windows.length, all.valid_windows.length - 2);
    assert.ok(mods.s01_windows.emit(w).includes(WORLD.LEFT_OUT));
    assert.ok(finding(w, 'DB time') && finding(w, 'DB time') !== finding(all, 'DB time'));
  });
  test('any window length, cadence and end of the loaded history', () => {
    const T = small();
    for (const [win, step, n, end] of [[24, 168, 1, END], [24, 24, 13, END], [4, 24, 9, END - 37 * HR], [1, 1, 24, END], [2, 168, 1, END - 30 * HR]]) {
      const w = world(T, { win_hours: win, step_hours: step, weeks_back: n, end });
      assert.strictEqual(w.valid_windows.length, n + 1, [win, step, n].join('/'));
      assert.strictEqual(w.windows[n].dur_sec, win * HR);
    }
  });
  test('tidy: numbers, changes and dates as text', () => {
    assert.deepStrictEqual([0, 7, 0.01234, 1.5, 999.6, 1234.5, 16042, 5.2e6, 3.05e9, null].map(D.num), ['0', '7', '0.0123', '1.50', '1000', '1,235', '16.0 k', '5.20 M', '3.05 G', '']);
    assert.deepStrictEqual([[3, 2], [2, 2], [1, 2], [45, 10], [30, 2], [1, 0], [0, 0], [null, 2]].map(x => D.chg(...x)), ['+50%', '0%', '\u221250%', '\u00d74.5', '\u00d715', 'new', '', '']);
    assert.strictEqual(D.range({ n: 4, mu: 10, sd: 1 }), '8 to 12');
    assert.strictEqual(D.range({ n: 0, mu: null, sd: null }), 'none before');
    const w = world(small());
    assert.deepStrictEqual([D.when(w.windows[0].win_start_ts, w.windows[0].win_end_ts), D.words(w).before], ['Sun 18 Jan, 23:00 to 24:00', 'the 7 days before']);
  });
  test('tidy: very small numbers and background time in words', () => {
    assert.deepStrictEqual([0.00005, 0.0000012, 3e-10, 0].map(D.num), ['0.00005', '0.000001', '<0.000001', '0']);
    const b = (c, add) => R.background({ c, mu: 0.001, add });
    assert.deepStrictEqual([b(0.101, 0), b(0.101, null), b(0.0101, 0.003), b(0.0081, 0.0048), b(0.101, 0.09), b(0.003, 0)], ['background only', 'background only', 'mostly background', '', '', '']);
  });
  test('tidy: a skipped or left-out window is unknown, not zero', () => {
    const w = world(small({ restart: 337 - 48 }), { skip: new Set([5]) }), S = R.scored(w), d = S.find(r => r.name === 'DB time');
    assert.deepStrictEqual(d.v.map(x => x == null ? null : Math.round(x)), [2, 2, null, 2, 2, null, 2, 6]);
    assert.deepStrictEqual([d.n, d.mu], [5, 2]);
    assert.deepStrictEqual(R.windows(w).filter(x => !x.ok).map(x => [x.k, !!x.out]), [[5, true], [2, false]]);
    for (const r of S.concat(R.waits(w, false), R.usage(w), R.time_model(w))) assert.ok(!r.v.some(Number.isNaN) && r.v.length === 8, r.label);
  });
  test('sparse data and missing grants: every section still prints', () => {
    for (const T of [small({ nogrant: '#os\tv\n!G\n#pga\tv\n!G\n#mem\tv\n!ORA-00942\n' }), small({ inst: 2, restart: 300 })]) {
      for (const sel of [{}, { skip: new Set(RT.range(1, 8)) }, { end: END + 9 * HR }]) {
        const w = world(T, sel);
        for (const n of Object.keys(mods).filter(k => /^s\d\d_/.test(k))) {
          const h = mods[n].emit(w).replace(/<script[\s\S]*?<\/script>/g, '');
          assert.ok(!/\bNaN\b|\bundefined\b|\[object/.test(h), n + ' prints ' + (/.{40}(?:\bNaN\b|\bundefined\b|\[object).{20}/.exec(h) || [''])[0]);
        }
      }
    }
  });
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ix-fixture-')), cases = ['weekly', 'daily'];
  try {
    await roundtrip();
    units();
    if (process.argv[2] === '--units') return process.exit(failed ? 1 : 0);
    await Promise.all(cases.map(c => new Promise((ok, no) => cp.execFile('python3', [path.join(ROOT, 'demo/gen_demo_explorer.py'), '--fixture=' + c, path.join(tmp, c)],
      e => e ? no(e) : ok()))));
    for (const c of cases) await parity(c, path.join(tmp, c));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();

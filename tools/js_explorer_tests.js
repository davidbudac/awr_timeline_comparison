#!/usr/bin/env node
/* tools/js_explorer_tests.js -- the explorer report's page script
 * (sql/explorer/src/*.js), run with plain node.
 *
 * 1. Parity: from the data parts of the demo database (awrdemo/parts.py) every
 *    section must print what its Python twin (awrdemo/sections, the twin of
 *    sql/NN_*.sql) prints for the same comparison: 12 prior weeks and 7 prior
 *    days.
 * 2. Pairing windows with snapshots, and what no demo page shows: restarts,
 *    a missing snapshot, a DBID change, two instances, left-out windows,
 *    views without a grant, a file without optional data.
 *
 * Dev / CI only (tools/check.sh runs it when node is on PATH); needs python3
 * for the fixture, nothing else.  The Compare panel needs a browser:
 * demo/verify_explorer.js. */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), assert = require('assert'), cp = require('child_process');
const ROOT = path.join(__dirname, '..'), SRC = path.join(ROOT, 'sql/explorer/src');
/* everything but the two files that need a document (90, 91) */
const code = fs.readdirSync(SRC).filter(f => /^[0-8].*\.js$/.test(f)).sort().map(f => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
const { RT, HL, WORLD, mods } = vm.runInThisContext('(function () {' + code + '\nreturn { RT, HL, WORLD, mods };})')();

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); } catch (e) { failed++; console.log('FAIL - ' + name + '\n  ' + String(e && (e.code ? e.message : e.stack) || e).split('\n').slice(0, 12).join('\n  ')); }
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
  /* chart points: the page holds the loaded history, the twin the whole one */
  s06_top_sql: { of: s => s.replace('class="expander"', 'class="expander vw in-a"'),
    part: s => s.replace(/<script>AWR_DATA\.sqlDetails\["\w+"\]=[\s\S]*?<\/script>/g, '') },
  /* a class is rounded once here, event by event there; no minutes in the fixture */
  s09_ash_timeline: { of: no_fine, tol: 0.02 }
};
function parity(name, dir) {
  const T = {}, read = f => fs.readFileSync(path.join(dir, f), 'utf8');
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.part')) WORLD.parse(read(f), T);
  const meta = JSON.parse(read('meta.json')), want = JSON.parse(read('want.json')), o = meta.open;
  const w = new WORLD.World(meta, T, { end: o.end, requested: o.req, win_hours: o.win_h, step_hours: o.step_h, weeks_back: o.n });
  for (const n of Object.keys(want)) test(name + ': ' + n, () => {
    const x = FIX[n] || {}, prep = s => { if (x.of) s = x.of(s); if (x.part && name !== 'weekly') s = x.part(s); const l = lines(s); return x.ties ? l.sort() : l; };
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
  return { T, meta };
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
  WORLD.parse(snap + tab('stat', 'd', ['physical reads', 'user calls'], blank((g, i) => 36000 * x(i)))
    + tab('tm', 'us', ['DB CPU', 'DB time'], blank((g, i) => (g === 'DB time' ? 7.2e9 : 3.6e9) * x(i)))
    + tab('metric', 'avg,max', ['Average Active Sessions\tActive Sessions', 'Host CPU Utilization (%)\t% Busy/(Idle+Busy)'], (g, i) => (g[0] === 'A' ? 2 : 40) * x(i) + '\t' + (g[0] === 'A' ? 5 : 60) * x(i))
    + tab('ev', 'n,us,nfg,usfg', ['db file sequential read\tUser I/O'], blank((g, i) => [3.6e6 * x(i), 3.6e9 * x(i), 3.6e6 * x(i), 3.6e9 * x(i)].join('\t')))
    + '#bg\tn,us\n#hist\tn\n#ashm\tn\n#ashw\tn\n#ashq\ttemp,pga\n#svc\tname\n#usr\tname\n#con\tname\n#sql\tplan,env,execs,ela,cpu,io,app,cc,cl,gets,reads,rows\n#env\tschema,module,action\n'
    + '#sqli\tfirst,last,plans,execs,snaps,modules,schema,module,action,opt,sig,profile\n#sqlp\tfirst,last,snaps,execs,ela,gets\n#ashs\tn\n#text\tpiece\n#seg\tpr,pw,rr,wr\n#file\trd,wr,brd,bwr\n#ftype\trmb,wmb,rr,wr\n'
    + '#param\tvalue\n#cpus\tn\n' + (o.nogrant || '#os\tv\n#pga\tv\n#mem\tv\n') + '#undo\tend,ub,tx,mq,mqs,mc,e1555,enos,tr\n#resize\top,mode,ini,tgt,fin,status,end\n', T);
  return T;
}
const END = T0 + 24 * 14 * HR;
const world = (T, sel) => new WORLD.World(META, T, Object.assign({ end: END, win_hours: 1, step_hours: 24, weeks_back: 7 }, sel));
const why = w => w.windows.map(x => x.skip_reason);
const finding = (w, name) => { const h = mods.s07_summary.emit(w), m = h.match(new RegExp('<tr id="[^"]*" data-metric="' + name + '"[\\s\\S]*?</tr>')); return m && m[0]; };

function units() {
  test('tables: groups, runs of snapshots, empty values, escapes', () => {
    const t = WORLD.parse('#a\tn,m\n=x\t\\003Cb\n@1001\n5\t1\t2\n\t\t4\n9\t3\t\n@1002\n5\t7\t8\n#b\tname\n!G\n#text\tpiece\n=q\t3\n@0\n0\ta\\000Ab\n').a;
    assert.deepStrictEqual([[...t.t], t.groups[0], t.segs.map(s => [s.di, s.lo, s.hi])], [[5, 6, 9, 5], ['x', '<b'], [[1001, 0, 3], [1002, 3, 4]]]);
    assert.ok(Number.isNaN(t.n && t.v0[1]) && Number.isNaN(t.m[2]));
  });
  test('a view without a grant keeps its error, a text its line break', () => {
    const T = WORLD.parse('#hist\tn\n!G\n#text\tpiece\n=q\t3\n@0\n0\ta\\000Ab\n');
    assert.strictEqual(T.hist.err, 'G');
    assert.strictEqual(T.text.piece[0], 'a\nb');
  });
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
    units();
    if (process.argv[2] === '--units') return process.exit(failed ? 1 : 0);
    await Promise.all(cases.map(c => new Promise((ok, no) => cp.execFile('python3', [path.join(ROOT, 'demo/gen_demo_explorer.py'), '--fixture=' + c, path.join(tmp, c)],
      e => e ? no(e) : ok()))));
    for (const c of cases) parity(c, path.join(tmp, c));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();

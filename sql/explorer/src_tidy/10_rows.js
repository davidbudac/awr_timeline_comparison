/* Tidy, the numbers: what one comparison (a World) holds, as rows the page
   can draw.  Every number, score and severity comes from the functions the
   classic sections use (HL, mods), so the two looks cannot disagree.

   A row: v = one value per window, oldest first, null = unknown (skipped, or
   not captured there); c = now, mu / sd / n over the windows before, bucket =
   the scoring rule's word, f = moved (large or moderate), add = the active
   sessions it added (time measures only), tr = where its trace comes from
   (15_trace.js). */
const TIDY_ROWS = (function () {
  const MOVED = ['large', 'moderate'], bare = (s) => s.startsWith('Wait class: ') ? s.slice(12) : s;
  const UNIT = { '/s': 'per second', 'B/s': 'bytes per second', AAS: 'active sessions', 'ms/call': 'ms per call', sessions: '' };

  /* v0: the values by window, now first */
  function row(o, v0) {
    const [mu, sd, n] = HL.mean_sd(v0.slice(1)), c = v0[0];
    const r = Object.assign({ v: v0.slice().reverse(), c, mu, sd, n, z: HL.band_z(c, mu, sd), bucket: null, unit: '', sub: '', cls: null, add: null }, o);
    if (r.score) r.bucket = HL.policy_bucket(...r.score(c, mu, sd, n));
    r.f = MOVED.includes(r.bucket) && !r.twin;
    r.good = r.bucket === 'improved';
    r.fresh = !n && c > 0;
    return r;
  }
  /* r.add = the foreground share of a wait's rise: a rise it hardly holds is said in words */
  const background = (r) => { const all = r.c - (r.mu || 0); return !(all > 0.005) || r.add > 0.005 ? '' : !(r.add > all / 20) ? 'background only' : r.add < all / 2 ? 'mostly background' : ''; };
  const scale = (vs, k) => vs.map((x) => x == null ? null : x * k);
  /* a value per window from fn(window metrics), null for a skipped window */
  const series = (w, fn) => w.window_series((m) => { const x = fn(m); return x === undefined ? null : x; });
  /* "x / second" of a counter: the change over the window's real length */
  const rate = (w, fn) => series(w, (m) => { const x = fn(m); return x == null || !(m.dur_sec > 0) ? null : x / m.dur_sec; });

  /* ---- where the traces of the rows come from ---- */
  const of_class = (cls) => ({ tab: 'ev', g: (g) => g[1] === cls, f: (t, i) => t.us[i] / 1e6 });
  const of_stat = (name, k) => name === 'DB time' || name === 'DB CPU' ? { tab: 'tm', g: (g) => g[0] === name, f: (t, i) => t.us[i] / 1e4 * k } : { tab: 'stat', g: (g) => g[0] === name, f: (t, i) => t.d[i] * k };
  /* a statement, or those of one schema, module or action (n = 0, 1, 2) */
  function of_sql(w, d, id, n, name) {
    const env = n == null ? null : w.envs(), a = (t, i) => ({ ela: t.ela[i], cpu: t.cpu[i], gets: t.gets[i], reads: t.reads[i], execs: t.execs[i] }), mine = env ? (t, i) => env.get(t.env[i])[n] === name : () => true;
    return { tab: 'sql', g: (g) => n == null ? g[0] === id : true, f: (t, i) => mine(t, i) ? (d.p || d.f)(a(t, i)) : 0, d: d.p ? (t, i) => mine(t, i) ? t.execs[i] : 0 : null };
  }

  /* ---- load statistics, system metrics and wait classes: 07's scored rows ---- */
  function scored(w) {
    const peaks = w.windows.map((x) => x.valid ? w.metrics()[x.week_offset] : null);
    return mods.s07_summary.compute_findings(w).map((f) => {
      const s = HL.metric_scale(f.domain, f.name), wait = f.domain === 'WAIT', cls = wait ? bare(f.name) : f.name === 'DB CPU' ? 'CPU' : null;
      const r = row({ key: f.domain + '|' + f.name, dom: f.domain, name: f.name, label: wait ? cls : HL.metric_label(f.domain, f.name), unit: UNIT[HL.metric_unit(f.domain, f.name)] ?? HL.metric_unit(f.domain, f.name),
        bucket: f.bucket, twin: f.canonical !== 'Y', grp: f.grp, cls, src: f, tr: wait ? of_class(cls) : f.domain === 'METRIC' ? { m: f.name, k: s } : of_stat(f.name, s) }, scale(range(w.weeks_back + 1).map((k) => f.vals.get(k) ?? null), s));
      if (wait) { r.add = f.fg_d; r.bg = background(r); }
      else if (r.unit === 'active sessions' && r.c != null && r.mu != null) r.add = r.c - r.mu;
      if (f.domain === 'METRIC') r.peak = peaks.map((m) => m && m.has(f.name) && m.get(f.name).peak != null ? m.get(f.name).peak * s : null).reverse();
      return r;
    });
  }
  /* the foreground time of a wait class in every window, now first: what DB time holds of it */
  const foreground = (w, cls) => rate(w, (m) => { let s = 0; for (const x of m.sys_waits_fg.values()) if (x[0] === cls) s += x[2]; return s / 1e6; });
  /* the SYSMETRIC figures that are never scored (03's usage list) */
  function usage(w) {
    return mods.s03_sysmetric.usage(w).map((n) => {
      const f = w.windows.map((x) => x.valid ? w.metrics()[x.week_offset].get(n) : null);
      return row({ key: 'U|' + n, dom: 'USAGE', name: n, label: n.replace(/ Per Sec$/, ''), unit: / Per Sec$/.test(n) ? 'per second' : '', peak: f.map((x) => x ? x.peak : null).reverse(), tr: { m: n, k: 1 } }, f.map((x) => x ? x.avg : null));
    }).filter((r) => r.v.some((x) => x != null));
  }
  function time_model(w) {
    return mods.s02_load_profile.tm_rows(w).filter((t) => t.found && t.amax > 0)
      .map((t) => row({ key: 'T|' + t.nm, dom: 'TIME', name: t.nm, label: t.nm, lvl: t.lvl, unit: 'active sessions', sub: t.fg === 'F' ? '' : 'background', tr: { tab: 'tm', g: (g) => g[0].toLowerCase() === t.nm.toLowerCase(), f: (T, i) => T.us[i] / 1e6 } }, t.vals));
  }

  /* ---- waits: 04's and 05's events, by time and by average wait ---- */
  function waits(w, bg, ms) {
    const W = mods._waits, get = (m) => bg ? m.bg_waits : m.sys_waits, d = W.window_deltas(w, get, bg), rows = W.event_rows(w, d), tot = W.current_total_us(d), [shift] = W.shift_pass(rows, tot);
    const val = (k, ev) => d[k] && d[k].has(ev) ? d[k].get(ev) : null;
    return rows.map((e) => {
      const ev = e.event_name, cls = e.wait_class, at_ = range(w.weeks_back + 1).map((k) => val(k, ev)), o = { key: (bg ? 'B|' : 'E|') + ev, dom: 'EVENT', name: ev, label: ev, sub: cls, cls, unit: ms ? 'ms' : 'active sessions', tr: { tab: bg ? 'bg' : 'ev', g: (g) => g[0] === ev, f: (t, i) => t.us[i] / (ms ? 1e3 : 1e6), d: ms ? (t, i) => t.n[i] : null } };
      if (ms) return row(Object.assign(o, { key: o.key + '|ms', score: (c, mu, sd, n) => ['WAIT', ev, cls, c, mu, sd, n, null] }), at_.map((x) => x && x[1] ? x[2] / x[1] / 1000 : null));
      const r = row(o, at_.map((x, k) => x && w.windows[k].dur_sec > 0 ? x[2] / 1e6 / w.windows[k].dur_sec : null));
      /* scored on the seconds, as section 04 does */
      r.bucket = HL.policy_bucket('WAIT', ev, cls, e.cur_us == null ? null : e.cur_us / 1e6, e.mu_us == null ? null : e.mu_us / 1e6, e.sd_us == null ? null : e.sd_us / 1e6, e.n_us, tot && e.cur_us != null ? e.cur_us / tot : null, shift);
      r.f = MOVED.includes(r.bucket); r.good = r.bucket === 'improved';
      r.waits = at_.map((x) => x ? x[1] : null).reverse();
      if (!bg) {
        const fg = rate(w, (m) => { const x = m.sys_waits_fg.get(ev); return x ? x[2] / 1e6 : null; }), [m0] = HL.mean_sd(fg.slice(1));
        r.add = fg[0] == null ? null : fg[0] - (m0 || 0);
        r.bg = background(r);
      }
      return r;
    });
  }

  /* ---- statements and their schemas, modules, actions: 06's rankings ---- */
  const RANK = {
    ela: { dim: 'ELAPSED', t: 'elapsed time', u: 'active sessions', f: (a) => a.ela / 1e6, add: 1 },
    cpu: { dim: 'CPU', t: 'CPU time', u: 'active sessions', f: (a) => a.cpu / 1e6, add: 1 },
    gets: { dim: 'GETS', t: 'buffer gets', u: 'per second', f: (a) => a.gets },
    reads: { dim: 'PREADS', t: 'physical reads', u: 'blocks per second', f: (a) => a.reads },
    execs: { dim: 'EXEC', t: 'executions', u: 'per hour', f: (a) => a.execs * 3600 },
    chg: { dim: 'CHANGE', t: 'rise in elapsed time', u: 'active sessions', f: (a) => a.ela / 1e6, add: 1, by: (r) => r.c - (r.mu || 0) },
    pela: { dim: 'ELAPSED_PE', t: 'elapsed time per run', u: 'ms', p: (a) => a.ela / 1e3 },
    pcpu: { dim: 'CPU_PE', t: 'CPU time per run', u: 'ms', p: (a) => a.cpu / 1e3 },
    pgets: { dim: 'GETS_PE', t: 'buffer gets per run', u: 'gets', p: (a) => a.gets },
    preads: { dim: 'PREADS_PE', t: 'physical reads per run', u: 'blocks', p: (a) => a.reads },
    pchg: { dim: 'PEREXEC', t: 'rise in time per run', u: 'ms', p: (a) => a.ela / 1e3, by: (r) => r.c - (r.mu || 0) }
  };
  const OF = { sql: 'statements', schema: 'schemas', module: 'modules', action: 'actions' };
  const agg = (w) => w.once('tidy agg', () => mods.s06_top_sql._agg(w));
  const picked = (w) => w.once('tidy picked', () => { const by = new Map(); for (const [d, s] of mods.s06_top_sql._picked(w, agg(w))[0].keys()) setdefault(by, d, new Set()).add(s); return by; });
  const per_run = (d, a) => a && a.execs > 0 ? d.p(a) / a.execs : null;
  const value = (w, d, get) => w.windows.map((x, k) => { const a = x.valid ? get(k) : null; return !a ? null : d.p ? per_run(d, a) : x.dur_sec > 0 ? d.f(a) / x.dur_sec : null; });
  function sql_row(w, id, by) {
    const d = RANK[by], a = agg(w), info = w.sql_info(id), who = [info.schema, info.module].filter(Boolean).join(', ');
    const r = row({ key: 'S|' + id, dom: 'SQL', name: id, label: id, sub: who, unit: d.u, id, tr: of_sql(w, d, id), score: (c, mu, sd, n) => ['SQL', id, null, c, mu, sd, n] }, value(w, d, (k) => (a.get(k) || new Map()).get(id)));
    if (d.add && r.c != null) r.add = r.c - (r.mu || 0);
    return r;
  }
  /* the elapsed time a statement added, split into CPU and its waits, biggest first */
  const SPLIT = [['cpu_us', 'CPU'], ['iowait_us', 'User I/O'], ['ccwait_us', 'Concurrency'], ['apwait_us', 'Application'], ['clwait_us', 'Cluster']];
  function sql_added(w, id) {
    const s = w.sql_windows(), at_ = (f) => w.windows.map((x) => { const a = x.valid && x.dur_sec > 0 && s[x.week_offset].get(id); return a ? f(a) / 1e6 / x.dur_sec : null; }), rise = (f) => { const v = at_(f), [mu] = HL.mean_sd(v.slice(1)); return (v[0] || 0) - (mu || 0); };
    const p = SPLIT.map(([k, c]) => ({ c, v: rise((a) => a[k]) })), rest = rise((a) => a.elapsed_us) - sum(p.map((x) => x.v));
    return sorted(p.concat([{ c: 'Other', v: rest }]).filter((x) => x.v > 0.002), (x) => [-x.v, x.c]);
  }
  const by_c = (d) => d.by ? (r) => [r.c == null ? 1 : 0, -d.by(r), r.label] : (r) => [r.c == null ? 1 : 0, -(r.c || 0), r.label];
  /* more: every ranked statement, whatever the ranking, and these ids */
  function sql(w, by, of, more) {
    const d = RANK[by];
    if (of === 'sql') {
      const ids = more ? new Set([...picked(w).values()].flatMap((s) => [...s]).concat(more)) : picked(w).get(d.dim) || new Set();
      return sorted([...ids].map((id) => sql_row(w, id, by)), by_c(d));
    }
    const g = w.sql_groups(), names = new Map(), n = w.top_n;
    for (const [k, m] of g) {
      const v = [...m.get(of)].map(([name, a]) => [name, d.p ? per_run(d, a) : d.f(a)]).filter(([, x]) => x > 0);
      for (const [name] of sorted(v, ([name, x]) => [-x, name || '']).slice(0, n)) names.set(name, k);
    }
    return sorted([...names.keys()].map((name) => {
      const r = row({ key: 'G|' + of + '|' + name, dom: 'SQL', name: name || '(none)', label: name || '(none)', unit: d.u, tr: of_sql(w, d, null, ['schema', 'module', 'action'].indexOf(of), name), score: (c, mu, sd, m) => ['SQL', name, null, c, mu, sd, m] }, value(w, d, (k) => g.has(k) ? g.get(k).get(of).get(name) : null));
      if (d.add && r.c != null) r.add = r.c - (r.mu || 0);
      return r;
    }), by_c(d));
  }

  /* ---- segments and files: 14's and 15's rankings ---- */
  const IO = { rd: ['PREADS', 'READMB', 'reads'], wr: ['PWRITES', 'WRITEMB', 'writes'], rq: ['RREQ', 'RREQ', 'read requests'], wq: ['WREQ', 'WREQ', 'write requests'] };
  /* where a segment's or file's trace comes from; ty = by type */
  const IOC = { SEG: { PREADS: 'pr', PWRITES: 'pw', RREQ: 'rr', WREQ: 'wr' }, FILE: { READMB: 'brd', WRITEMB: 'bwr', RREQ: 'rd', WREQ: 'wr' }, FT: { READMB: 'rmb', WRITEMB: 'wmb', RREQ: 'rr', WREQ: 'wr' } };
  function of_io(dom, key, name, ty) {
    if (dom === 'SEG') { const c = IOC.SEG[key]; return { tab: 'seg', g: (g) => g[ty ? 1 : 0] === name, f: (t, i) => t[c][i] }; }
    if (ty) { const c = IOC.FT[key]; return { tab: 'ftype', g: (g) => g[0] === name, f: (t, i) => t[c][i] }; }
    const c = IOC.FILE[key], size = new Map(), mb = /MB$/.test(key);
    return { tab: 'file', g: (g) => { if (g[3] !== name) return false; size.set(name, +g[5]); return true; }, f: (t, i) => t[c][i] * (mb ? size.get(name) / 1048576 : 1) };
  }
  /* pair: list what ranks by reads or by writes, whichever of the two is asked for */
  function io(w, by, of, pair) {
    const S = w.once('tidy seg', () => mods.s14_segment_io._segment_values(w)), F = w.once('tidy file', () => mods.s15_file_io._values(w)), rq = by === 'rq' || by === 'wq';
    const part = (maps, key, dom, unit, pre) => {
      const names = new Set();
      for (const k of pair ? { PREADS: ['PREADS', 'PWRITES'], PWRITES: ['PREADS', 'PWRITES'], READMB: ['READMB', 'WRITEMB'], WRITEMB: ['READMB', 'WRITEMB'] }[key] || ['RREQ', 'WREQ'] : [key]) for (const m of maps.values()) for (const [name] of sorted([...m].filter(([, a]) => a[k] > 0), ([name, a]) => [-a[k], name]).slice(0, w.top_n)) names.add(name);
      const base = (p) => String(p).replace(/^.*[\/\\]/, ''), cnt = new Map();
      for (const n of names) cnt.set(base(n), (cnt.get(base(n)) || 0) + 1);
      return [...names].map((name) => {
        const a = [...maps.values()].map((m) => m.get(name)).find(Boolean), file = dom === 'FILE' && a.ts !== undefined, /* two files of one name, as in two PDBs: the folder tells them apart */
          short = file ? (cnt.get(base(name)) > 1 ? String(name).replace(/^.*[\/\\]([^\/\\]+[\/\\][^\/\\]+)$/, '$1') : base(name)).replace(/(\.\d{3})\.\d{8,}$/, '$1') : String(name || '').replace(/^.*\*\* MISSING: (\d+)\/.*$/, 'object $1, no name in AWR');
        return row({ key: pre + name, dom, name, label: short || '(none)', full: !file && a.ts ? name + ', tablespace ' + a.ts : name, sub: [a.type || (file ? a.ts : ''), unit].filter(Boolean).join(', '), kind: a.type || (file ? a.ts : ''), unit, tr: of_io(dom, key, name, pre === 'ST|' || pre === 'FT|'), score: (c, mu, sd, n) => [dom, name, null, c, mu, sd, n] },
          w.windows.map((x, k) => x.valid && x.dur_sec > 0 && maps.get(k) && maps.get(k).get(name) ? maps.get(k).get(name)[key] / x.dur_sec : null));
      });
    };
    const [sk, fk] = IO[by], su = rq ? 'requests/s' : 'blocks/s', fu = rq ? 'requests/s' : 'MB/s', out = [];
    if (of === 'all' || of === 'seg') out.push(...part(S[0], sk, 'SEG', su, 'SG|'));
    if (of === 'type') out.push(...part(S[1], sk, 'SEG', su, 'ST|'));
    if (of === 'all' || of === 'file') out.push(...part(F[0], fk, 'FILE', fu, 'FL|'));
    if (of === 'ft') out.push(...part(F[1], fk, 'FILE', fu, 'FT|'));
    const q = (r) => r.mu > 0 && r.c != null ? r.c / r.mu : r.c > 0 ? 1e9 : -1;
    return sorted(out, of === 'all' ? (r) => [-q(r), r.label] : (r) => [r.c == null ? 1 : 0, -(r.c || 0), r.label]);
  }

  /* every ranking at once, each row saying which: for the search */
  const io_all = (w) => sorted(Object.keys(IO).flatMap((by, i) => ['all', 'type', 'ft'].flatMap((of) => io(w, by, of).map((r) => Object.assign(r, { key: r.key + '|' + by, i, sub: r.sub.replace(/[^, ]+$/, (u) => IO[by][2] + (u === 'requests/s' ? '/s' : ', ' + u)) })))), (r) => [r.dom, r.label, r.name, r.i]);

  /* ---- the cards of 07: groups of moved rows, by the active sessions each added ---- */
  function cards(w, S) {
    const st = mods.s00_params._verdict_state(w, mods.s00_params.scored_rows(w)), find = (r) => S.find((x) => x.dom === r.domain && x.name === r.name);
    return { st, order: st.order, lead: new Map([...st.lead].map(([g, r]) => [g, find(r)])), sev: st.gsev, imp: st.imp, dbt: find({ domain: 'LOAD', name: 'DB time' }), cpu: find({ domain: 'LOAD', name: 'DB CPU' }) };
  }

  /* ---- plans and parameters that changed ---- */
  /* the plan that took the most elapsed time in a window, 0 left out */
  const plan_of = (x) => { let b = null; if (x) for (const [p, a] of x.plans) if (p && (!b || a.elapsed_us > b[1] || (a.elapsed_us === b[1] && p > b[0]))) b = [p, a.elapsed_us]; return b && b[0]; };
  const plans_of = (w, id) => w.windows.map((x) => x.valid ? plan_of(w.sql_windows()[x.week_offset].get(id)) : null);
  /* now runs with another plan than most windows before */
  function new_plan(w, id) {
    const p = plans_of(w, id), cnt = new Map();
    p.slice(1).forEach((x) => { if (x) cnt.set(x, (cnt.get(x) || 0) + 1); });
    const usual = cnt.size ? max_by([...cnt.keys()], (x) => [cnt.get(x), -p.indexOf(x, 1)]) : null;
    return p[0] && usual && p[0] !== usual ? { was: usual, now: p[0], v: p } : null;
  }
  function changes(w) {
    const out = [], by = new Map(), P = mods.s12_param_changes;
    for (const id of picked(w).get('ELAPSED') || []) { const p = new_plan(w, id); if (p) out.push({ kind: 'plan', id, name: id, v: p.v.map((x) => x ? String(x) : null).reverse() }); }
    for (const [[name, k], v] of w.params()) setdefault(by, name, new Map()).set(k, v);
    for (const [name, m] of by) out.push({ kind: 'param', name, raw: range(w.weeks_back + 1).map((k) => m.has(k) ? m.get(k) ?? '(unset)' : null).reverse(), v: range(w.weeks_back + 1).map((k) => m.has(k) ? P._pv_txt(m.get(k)) : null).reverse() });
    /* where the present value began: after the last window that differs */
    for (const c of out) {
      const v = c.v, last = v.length - 1;
      let i = last;
      while (i > 0 && (v[i - 1] === v[last] || v[i - 1] === null)) i--;
      c.at = i > 0 ? i : null; c.was = i > 0 ? v[i - 1] : null; c.now = v[last];
    }
    return sorted(out, (c) => [c.kind === 'plan' ? 0 : 1, -(c.at || 0), c.name]);
  }

  /* ---- the windows and the release markers, oldest first ---- */
  const t_of = (s) => { const x = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/.exec(s); return x ? Date.UTC(+x[1], +x[2] - 1, +x[3], +(x[4] || 0), +(x[5] || 0)) / 1000 : NaN; };
  function windows(w) { return w.windows.slice().reverse().map((x) => ({ k: x.week_offset, t0: x.win_start_ts, t1: x.win_end_ts, ok: x.valid, why: x.skip_reason, out: x.left_out })); }
  /* k = the first window that ends after the marker */
  const markers = () => (window.AWR_MARKERS || []).map((m) => ({ l: m.label, t: t_of(m.t) })).filter((m) => m.t).sort((a, b) => a.t - b.t);
  function marks(w, W) {
    return markers().filter((m) => m.t > W[0].t0 && m.t <= W[W.length - 1].t1)
      .map((m) => Object.assign(m, { k: W.findIndex((x) => x.t1 > m.t) })).filter((m) => m.k >= 0);
  }

  return { MOVED, RANK, OF, IO, row, series, rate, foreground, scored, usage, time_model, waits, sql, sql_row, sql_added, agg, io, io_all, background, cards, plans_of, new_plan, changes, windows, markers, marks, t_of };
})();

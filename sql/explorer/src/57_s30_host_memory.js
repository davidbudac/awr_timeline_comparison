/* sql/30_host_memory.sql (Host and memory): host CPU and paging
(DBA_HIST_OSSTAT), memory (DBA_HIST_MEM_DYNAMIC_COMP, PGASTAT,
MEMORY_RESIZE_OPS), undo (DBA_HIST_UNDOSTAT) and temp / PGA by statement
(ASH), each a table over the windows, the "Reads as:" sentence, the library
row text and the two card pointers. */
mods.s30_host_memory = (function () {
  const { anchor_id, band_cells, band_head, band_span, band_z, delta_span, ent, esc, fmt_int, fmt_num, fmt_num_title, lib_ls, mean_sd, nbu, num6, ora_round } = HL;
  const GB = 1073741824;
  const MB = 1048576;
  const [C_BUSY, C_BCDROP] = [90, 0.9];
  /* MB/s paged out in the Current window: swapping (the SQL's c_swap) */
  const C_SWAP = 0.01;
  const C_TOP = 5;
  /* resize operations listed */
  const C_RSMAX = 20;
  /* (code, block, label, unit, title) -- the SQL's add_row calls, in order */
  const ROWS = [['busy', 'H', 'Host CPU busy', '%', 'BUSY_TIME / (BUSY_TIME + IDLE_TIME) over the window (DBA_HIST_OSSTAT, counters, summed over the instances)'], ['user', 'H', 'User', '%', 'USER_TIME as a share of BUSY_TIME + IDLE_TIME'], ['sys', 'H', 'System', '%', 'SYS_TIME (kernel) as a share of BUSY_TIME + IDLE_TIME'], ['nice', 'H', 'Nice', '%', 'NICE_TIME (low-priority user code) as a share of BUSY_TIME + IDLE_TIME'], ['iowait', 'H', 'I/O wait', '%', 'IOWAIT_TIME as a share of BUSY_TIME + IDLE_TIME: CPUs idle with I/O outstanding'], ['dbshare', 'H', 'DB CPU share of host busy', '%', 'Foreground DB CPU (DBA_HIST_SYS_TIME_MODEL) divided by the host&#39;s busy CPU time. The rest is background processes, other databases and software on the host, and the OS. It can pass 100 where the host counts CPU differently (virtual machines, SMT).'], ['load', 'H', 'Load (end of window)', 'processes', 'LOAD at the window&#39;s end snapshot: processes running or ready to run (on many platforms the one-minute average); the largest instance'], ['rsrc', 'H', 'Resource Manager CPU wait', 's/s', 'RSRC_MGR_CPU_WAIT_TIME: Oracle processes ready to run but held back by the resource plan, seconds per second'], ['vmin', 'H', 'Paged in', 'MB/s', 'VM_IN_BYTES: bytes paged in through virtual memory paging, per second'], ['vmout', 'H', 'Paged out (swap out)', 'MB/s', 'VM_OUT_BYTES: bytes paged out through virtual memory paging, per second'], ['cpus', 'H', 'CPUs', 'count', 'NUM_CPUS at the window&#39;s end snapshot (configuration)'], ['cores', 'H', 'CPU cores', 'count', 'NUM_CPU_CORES at the ' +
        'window&#39;s end snapshot (configuration)'], ['sockets', 'H', 'CPU sockets', 'count', 'NUM_CPU_SOCKETS at the window&#39;s end snapshot (configuration)'], ['physmem', 'H', 'Physical memory', 'GB', 'PHYSICAL_MEMORY_BYTES at the window&#39;s end snapshot (configuration)'], ['freemem', 'H', 'Free memory (end of window)', 'GB', 'FREE_MEMORY_BYTES at the window&#39;s end snapshot (a gauge; not every platform reports it)'], ['bc', 'M', 'Buffer cache', 'GB', 'DEFAULT buffer cache size at the window&#39;s end snapshot (DBA_HIST_MEM_DYNAMIC_COMP)'], ['sp', 'M', 'Shared pool', 'GB', 'shared pool size at the window&#39;s end snapshot'], ['lp', 'M', 'Large pool', 'GB', 'large pool size at the window&#39;s end snapshot'], ['sgat', 'M', 'SGA target (component)', 'GB', 'SGA Target component size at the window&#39;s end snapshot (automatic memory management)'], ['pgat', 'M', 'PGA target (component)', 'GB', 'PGA Target component size at the window&#39;s end snapshot (automatic memory management)'], ['pgaprm', 'M', 'PGA aggregate target', 'GB', 'aggregate PGA target parameter at the window&#39;s end snapshot (DBA_HIST_PGASTAT, configuration)'], ['pgaalloc', 'M', 'PGA allocated (end of window)', 'GB', 'total PGA allocated at the window&#39;s end snapshot (a gauge)'], ['pgainuse', 'M', 'PGA in use (end of window)', 'GB', 'total PGA inuse at the window&#39;s end snapshot: PGA consumed by work areas'], ['pgaover', 'M', 'PGA over-allocations', 'count', 'over allocation count, end minus begin of the window: PGA allocated beyond pga_aggregate_target'], ['ub', 'U', 'Undo ' +
        'blocks', 'blocks/s', 'UNDOBLKS of the 10-minute DBA_HIST_UNDOSTAT rows overlapping the window, per second of the rows&#39; covered time'], ['tx', 'U', 'Transactions', 'per s', 'TXNCOUNT of the overlapping 10-minute rows, per second'], ['mq', 'U', 'Longest query', 's', 'MAXQUERYLEN: the longest query of the overlapping rows (cursor open to last fetch), seconds'], ['mc', 'U', 'Most concurrent transactions', 'count', 'MAXCONCURRENCY: the highest number of transactions running at once'], ['e1555', 'U', 'ORA-01555 (snapshot too old)', 'count', 'SSOLDERRCNT summed over the overlapping rows'], ['enos', 'U', 'Undo out-of-space errors', 'count', 'NOSPACEERRCNT summed over the overlapping rows: no free space in the undo tablespace'], ['tr', 'U', 'Tuned undo retention (lowest)', 's', 'TUNED_UNDORETENTION: the lowest value of the overlapping rows'], ['tmppk', 'T', 'Peak temp space (ASH)', 'GB', 'the largest temp space held at one sample instant, summed over the sampled sessions (RAC: per instance, summed)'], ['pgapk', 'T', 'Peak PGA of sampled sessions (ASH)', 'GB', 'the largest PGA held at one sample instant, summed over the sampled (active) sessions; idle sessions are not sampled']];
  /* The windows whose every instance is valid, and what the database held in
     them: per window a Map of code -> value, a value only when every instance
     of the window has it. */
  function read(w) {
    const T = w.T, num = (x) => Number.isNaN(x) ? null : x;
    const R = { known: new Map(), dur: new Map(), skip: new Map(), n_inst: 0, a: new Map(), tm: new Map(), un: new Map(), unq: new Map(), rs: [], st: new Map(), peak: new Map(),
      err: { os: T.os.err, pga: T.pga.err, mem: T.mem.err, rs: T.resize.err, un: T.undo.err } };
    const n_ok = new Map(), rows = [];
    for (let k = 0; k <= w.weeks_back; k++) {
      const all = w.inst_windows.filter((r) => r.k === k), ok = all.filter((r) => r.valid);
      const d = max_by(ok.map((r) => r.dur), null, 0);
      R.known.set(k, ok.length > 0 && ok.length === all.length && d > 0);
      R.dur.set(k, d);
      n_ok.set(k, ok.length);
      R.skip.set(k, (all.find((r) => !r.valid) || {}).why || null);
      if (R.known.get(k)) {
        R.n_inst = Math.max(R.n_inst, ok.length);
        rows.push(...sorted(ok, (r) => r.inst));
      }
    }
    const acc = (code, k, v, how) => {
      if (v == null || Number.isNaN(v)) return;
      const m = setdefault(R.a, code, new Map()), a = m.get(k);
      if (!a) m.set(k, { v, n: 1 });
      else { a.v = how === 'X' ? Math.max(a.v, v) : how === 'N' ? Math.min(a.v, v) : a.v + v; a.n++; }
    };
    R.got = (code, k) => { const m = R.a.get(code), a = m && m.get(k); return a && a.n >= n_ok.get(k) ? a.v : null; };
    /* the gauges and counters of one view */
    const gauge = (tab, kind) => {
      const t = T[tab], by = WORLD.group(t);
      for (const r of rows) for (const s of by.get(r.di) || []) {
        const name = t.groups[s.g][0], how = kind(name), b = w.value_at(tab, s, r.b), e = w.value_at(tab, s, r.e);
        if (how !== 'C') acc(name, r.k, e, how);
        else if (b !== undefined && !Number.isNaN(b) && e >= b) acc(name, r.k, e - b, 'S');
      }
    };
    gauge('os', (n) => n === 'LOAD' ? 'X' : /^NUM_|_MEMORY_BYTES$/.test(n) ? 'S' : 'C');
    gauge('pga', (n) => n === 'over allocation count' ? 'C' : 'S');
    gauge('mem', () => 'S');
    /* DB CPU of the foreground sessions, seconds */
    {
      const t = T.tm, by = WORLD.group(t);
      for (const r of rows) for (const s of by.get(r.di) || []) if (t.groups[s.g][0] === 'DB CPU') {
        let us = 0;
        for (let i = WORLD.after(t.t, s.lo, s.hi, r.b); i < s.hi && t.t[i] <= r.e; i++) us += t.us[i];
        acc('dbcpu', r.k, us / 1000000, 'S');
      }
    }
    /* undo: the 10-minute rows that overlap the window */
    {
      const t = T.undo, by = WORLD.group(t);
      for (const r of rows) {
        const x = { n: 0, bt: Infinity, et: -Infinity, ub: null, tx: null, mq: null, mqs: null, mc: null, e1555: 0, enos: 0, tr: null };
        for (const s of by.get(r.di) || []) for (let i = s.lo; i < s.hi; i++) {
          if (!(t.end[i] > r.t0 && t.t[i] < r.t1)) continue;
          x.n++;
          x.bt = Math.min(x.bt, t.t[i]);
          x.et = Math.max(x.et, t.end[i]);
          for (const c of ['ub', 'tx', 'e1555', 'enos']) if (!Number.isNaN(t[c][i])) x[c] = (x[c] || 0) + t[c][i];
          const q = num(t.mq[i]);
          if (q !== null && (x.mq === null || q > x.mq)) { x.mq = q; x.mqs = t.mqs[i]; }
          else if (q === x.mq && t.mqs[i] !== null && (x.mqs === null || t.mqs[i] > x.mqs)) x.mqs = t.mqs[i];
          if (!Number.isNaN(t.mc[i])) x.mc = Math.max(x.mc === null ? -Infinity : x.mc, t.mc[i]);
          if (!Number.isNaN(t.tr[i])) x.tr = Math.min(x.tr === null ? Infinity : x.tr, t.tr[i]);
        }
        if (!x.n) continue;
        const sec = x.et - x.bt;
        if (sec > 0) for (const c of ['ub', 'tx']) if (x[c] !== null) acc(c, r.k, x[c] / sec, 'S');
        acc('mq', r.k, x.mq, 'X');
        acc('mc', r.k, x.mc, 'X');
        acc('e1555', r.k, x.e1555, 'S');
        acc('enos', r.k, x.enos, 'S');
        acc('tr', r.k, x.tr, 'N');
        if (x.mq !== null && x.mqs !== null && !(R.unq.has(r.k) && x.mq <= R.unq.get(r.k)[0])) R.unq.set(r.k, [x.mq, x.mqs]);
      }
    }
    /* the Current window's grow and shrink operations */
    {
      const t = T.resize, by = WORLD.group(t);
      for (const r of rows) if (r.k === 0) {
        const one = [];
        for (const s of by.get(r.di) || []) for (let i = s.lo; i < s.hi; i++) if (t.t[i] >= r.t0 && t.t[i] < r.t1)
          one.push({ comp: t.groups[s.g][0], op: t.op[i], mode: t.mode[i], ini: num(t.ini[i]), tgt: num(t.tgt[i]), fin: num(t.fin[i]), st: t.status[i], t0: t.t[i], t1: num(t.end[i]), inst: r.inst });
        R.rs.push(...sort_by(one, (x) => [x.t0, x.comp]));
      }
    }
    /* ASH: the largest temp and PGA bytes of one sample, [temp, pga]; per
       window over all sessions (summed over the instances) and per statement */
    {
      const t = T.ashq, inst = new Map();
      w.window_cells('ashq', ([q], i, r) => {
        if (!R.known.get(r.k)) return;
        if (q === '*') {
          const m = setdefault(setdefault(inst, r.k, new Map()), r.inst, [0, 0]);
          m[0] = Math.max(m[0], t.temp[i]);
          m[1] = Math.max(m[1], t.pga[i]);
        } else if (q !== '-') {
          const m = setdefault(setdefault(R.st, r.k, new Map()), q, [0, 0]);
          m[0] = Math.max(m[0], t.temp[i]);
          m[1] = Math.max(m[1], t.pga[i]);
        }
      });
      for (const [k, m] of inst) R.peak.set(k, [0, 1].map((j) => sum([...m.values()].map((x) => x[j]))));
    }
    return R;
  }
  function _rdiv(a, b) {
    if (a == null || !b) {
      return null;
    }
    return a / b;
  }
  /* The SQL's 'Dy DD Mon HH24:MI' of the window's start. */
  function _label(dt) {
    return '' + fx(dt, '%a') + ' ' + fx(dt, '%d') + ' ' + fx(dt, '%b') + ' ' + fx(dt, '%H') + ':' + fx(dt, '%M');
  }
  function emit(w) {
    let c, ci, head, ix, k, kind, ls, m_, prev, pwk, rd, v, word, x;
    const out = ['<!-- AWR-SECTION: 30_host_memory BEGIN -->'];
    const R = read(w), known = R.known, err = R.err, ash_ok = R.peak.size > 0;
    const lab = new Map(w.windows.map((win) => [win.week_offset, _label(win.win_start_ts)]));
    const curok = known.get(0);
    const np_ = [...known].filter(([k, v]) => k > 0 && v).length;
    /* per window: the display values (the SQL's put() calls) */
    const vv = new TMap();
    for (k = 0; k <= w.weeks_back; k++) {
      if (!known.get(k)) {
        continue;
      }
      const o = (n) => R.got(n, k), x = (n, m) => { const v = o(n); return v == null ? null : v * m; };
      const [bu, id] = [o('BUSY_TIME'), o('IDLE_TIME')];
      const to = bu != null && id != null ? bu + id : null, du = R.dur.get(k), pk = R.peak.get(k) || [0, 0];
      const vals = { busy: _rdiv(x('BUSY_TIME', 100), to), user: _rdiv(x('USER_TIME', 100), to), sys: _rdiv(x('SYS_TIME', 100), to), nice: _rdiv(x('NICE_TIME', 100), to), iowait: _rdiv(x('IOWAIT_TIME', 100), to),
        dbshare: _rdiv(x('dbcpu', 10000), bu), load: o('LOAD'), rsrc: _rdiv(x('RSRC_MGR_CPU_WAIT_TIME', 1 / 100), du), vmin: _rdiv(x('VM_IN_BYTES', 1 / MB), du), vmout: _rdiv(x('VM_OUT_BYTES', 1 / MB), du),
        cpus: o('NUM_CPUS'), cores: o('NUM_CPU_CORES'), sockets: o('NUM_CPU_SOCKETS'), physmem: x('PHYSICAL_MEMORY_BYTES', 1 / GB), freemem: x('FREE_MEMORY_BYTES', 1 / GB),
        bc: x('default buffer cache', 1 / GB), sp: x('shared pool', 1 / GB), lp: x('large pool', 1 / GB), sgat: x('sga target', 1 / GB), pgat: x('pga target', 1 / GB),
        pgaprm: x('aggregate PGA target parameter', 1 / GB), pgaalloc: x('total PGA allocated', 1 / GB), pgainuse: x('total PGA inuse', 1 / GB), pgaover: o('over allocation count'),
        ub: o('ub'), tx: o('tx'), mq: o('mq'), mc: o('mc'), e1555: o('e1555'), enos: o('enos'), tr: o('tr'), tmppk: ash_ok ? pk[0] / GB : null, pgapk: ash_ok ? pk[1] / GB : null };
      for ([c, v] of Object.entries(vals)) {
        if (v != null) {
          vv.set([c, k], v);
        }
      }
    }
    /* a view that could not be read ('G' = no grant) */
    function err_note(e, view) {
      return e === 'G' ? 'needs SELECT on <code>' + view + '</code>' : 'could not read <code>' + view + '</code>: ' + esc(e);
    }
    function v_(c, k) {
      return vv.get([c, k]) ?? null;
    }
    const on = new Map();
    for ([c] of ROWS) {
      on.set(c, range(w.weeks_back + 1).some((k) => v_(c, k) != null && (!['sgat', 'pgat'].includes(c) || v_(c, k) > 0)));
    }
    const [mu, sd, nn] = [new Map(), new Map(), new Map()];
    for ([c] of ROWS) {
      const t1 = mean_sd(range(1, w.weeks_back + 1).map((k) => v_(c, k)));
      mu.set(c, t1[0]);
      sd.set(c, t1[1]);
      nn.set(c, t1[2]);
    }
    /* configuration lines */
    function cfg_txt() {
      if (v_('cpus', 0) == null) {
        return null;
      }
      let s = fmt_int(v_('cpus', 0)) + (v_('cpus', 0) === 1 ? ' CPU' : ' CPUs');
      const [co, so] = [v_('cores', 0), v_('sockets', 0)];
      if (co != null || so != null) {
        s += ' (';
        if (co != null) {
          s += fmt_int(co) + (co === 1 ? ' core' : ' cores');
        }
        if (co != null && so != null) {
          s += ', ';
        }
        if (so != null) {
          s += fmt_int(so) + (so === 1 ? ' socket' : ' sockets');
        }
        s += ')';
      }
      if (v_('physmem', 0) != null) {
        s += ', ' + fmt_num(v_('physmem', 0)) + '&nbsp;GB memory';
      }
      if (R.n_inst > 1) {
        s += ', summed over ' + String(R.n_inst) + ' instances';
      }
      return s;
    }
    const cfg = cfg_txt();
    let chg = '';
    for ([ci, [c, word]] of enumerate([['cpus', 'CPUs'], ['cores', 'CPU cores'], ['sockets', 'CPU sockets'], ['physmem', 'memory']], 1)) {
      prev = pwk = null;
      for (k = w.weeks_back; k > -1; k--) {
        v = v_(c, k);
        if (v == null) {
          continue;
        }
        if (prev != null && v !== prev) {
          chg += (has(chg) ? '; ' : '') + word + ' ' + (ci === 4 ? fmt_num(prev) : fmt_int(prev)) + ' &rarr; ' + (ci === 4 ? fmt_num(v) + '&nbsp;GB' : fmt_int(v)) + ' between ' + at(lab, pwk) + ' and ' + at(lab, k);
        }
        [prev, pwk] = [v, k];
      }
    }
    /* the Current window's top statements by temp / PGA */
    const tq = { T: [], P: [] };
    if (curok) {
      const cur_st = R.st.get(0) || new Map();
      for ([kind, ix] of [['T', 0], ['P', 1]]) {
        const cand = [...cur_st].filter(([sid, v]) => v[ix] > 0).map(([sid, v]) => [sid, v[ix]]);
        sort_by(cand, (t) => [-t[1], t[0]]);
        tq[kind] = cand.slice(0, C_TOP).map(([sid, _v]) => sid);
      }
    }
    function by_txt(p) {
      if (p == null) {
        return '&mdash;';
      }
      if (p >= GB) {
        return fmt_num(p / GB) + '&nbsp;GB';
      }
      if (p >= MB) {
        return fmt_num(p / MB) + '&nbsp;MB';
      }
      if (p >= 1024) {
        return fmt_num(p / 1024) + '&nbsp;KB';
      }
      return fmt_num(p) + '&nbsp;B';
    }
    function ev_row(dt, code, name, de, cur, m_, ttl) {
      const aid = anchor_id('hm', code);
      return '<div class="evr ev-hm" data-hm="' + aid + '" data-cur="' + num6(cur) + '" data-mu="' + num6(m_) + '" title="' + ttl + ' Not scored.">' + '<dt>' + dt + '</dt><dd><span class="id txt">' + ent(name, aid, 'metric') + '</span><span class="de">' + nbu(de) + '</span></dd><div class="m">' + delta_span(cur, m_, null, 'Y') + band_span(band_z(cur, m_, get(sd, code)), null, 'sm', 'N', 10) + '<span class="ns">not scored</span></div></div>';
    }
    /* what stands out, the sentence, the card rows */
    let [opn, why, ev_io, ev_dbt] = [false, '', '', ''];
    const rs_tot = R.rs.length;
    const mu_ = (c) => mu.get(c) ?? null;
    if (curok) {
      let cur = v_('busy', 0);
      if (cur != null && cur >= C_BUSY) {
        [opn, why] = [true, why + ' busy'];
        ev_dbt += ev_row('Host', 'busy', 'host CPU', fmt_int(cur) + '% busy' + (mu_('busy') != null ? ', was ' + fmt_int(mu_('busy')) + '%' : ''), cur, mu_('busy'), 'Host and memory: the host&#39;s CPU was at least 90% busy in the Current window.');
      }
      cur = v_('vmout', 0);
      if (cur != null && cur >= C_SWAP) {
        [opn, why] = [true, why + ' swap'];
        ev_dbt += ev_row('Host', 'vmout', 'swapping', fmt_num(cur) + ' MB/s paged out' + (mu_('vmout') != null ? ', was ' + fmt_num(mu_('vmout')) + ' MB/s' : ''), cur, mu_('vmout'), 'Host and memory: the host paged memory out (VM_OUT_BYTES) in the Current window.');
      }
      if (chg) {
        [opn, why] = [true, why + ' resized'];
      }
      if (rs_tot > 0) {
        [opn, why] = [true, why + ' sgaresize'];
      }
      [cur, m_] = [v_('bc', 0), mu.get('bc')];
      if (cur != null && m_ != null && m_ > 0 && cur <= C_BCDROP * m_) {
        [opn, why] = [true, why + ' bc'];
        ev_io = ev_row('Memory', 'bc', 'buffer cache', fmt_num(cur) + ' GB, was ' + fmt_num(m_) + ' GB (prior mean)', cur, m_, 'Host and memory: the Current buffer cache is at least 10% below the prior windows&#39; mean; a smaller cache reads more from disk.');
      }
      if ((v_('pgaover', 0) || 0) > 0) {
        [opn, why] = [true, why + ' pgaover'];
      }
      if ((v_('e1555', 0) || 0) > 0) {
        [opn, why] = [true, why + ' ora1555'];
      }
      if ((v_('enos', 0) || 0) > 0) {
        [opn, why] = [true, why + ' undospace'];
      }
      const [parts_rd, parts_ls] = [[], []];
      cur = v_('busy', 0);
      if (cur != null) {
        const pts = v_('dbshare', 0) != null ? cur * v_('dbshare', 0) / 100 : null;
        parts_rd.push('Host CPU ' + fmt_int(cur) + '% busy' + (pts != null ? ', the database (foreground DB CPU) about ' + fmt_int(pts) + ' points of it' : ''));
        parts_ls.push('host CPU ' + fmt_int(cur) + '% busy');
      } else if (err.os != null) {
        parts_rd.push('Host statistics: ' + err_note(err.os, 'DBA_HIST_OSSTAT'));
        parts_ls.push('host: ' + (err.os === 'G' ? 'no grant' : 'not readable'));
      }
      cur = v_('vmout', 0);
      if (cur != null) {
        parts_rd.push(cur >= C_SWAP ? 'swapping, ' + fmt_num(cur) + '&nbsp;MB/s paged out' : cur > 0 ? 'little paging out (' + fmt_num(cur) + '&nbsp;MB/s)' : 'no swapping');
        if (cur >= C_SWAP) {
          parts_ls.push('swapping');
        }
      }
      if (chg) {
        parts_rd.push('host resized (' + chg + ')');
        parts_ls.push('host resized');
      }
      [cur, m_] = [v_('bc', 0), mu.get('bc')];
      if (cur != null) {
        parts_rd.push('buffer cache ' + (m_ == null || Math.abs(cur - m_) < 0.1 * m_ ? 'steady at ' + fmt_num(cur) + '&nbsp;GB' : fmt_num(cur) + '&nbsp;GB, was ' + fmt_num(m_) + '&nbsp;GB on average'));
        parts_ls.push('buffer cache ' + fmt_num(cur) + '&nbsp;GB');
      }
      if (rs_tot > 0) {
        parts_rd.push(String(rs_tot) + (rs_tot === 1 ? ' SGA / PGA resize operation' : ' SGA / PGA resize operations') + ' in the Current window');
        parts_ls.push(String(rs_tot) + ' resize op' + (rs_tot > 1 ? 's' : ''));
      }
      if ((v_('pgaover', 0) || 0) > 0) {
        const n = v_('pgaover', 0);
        parts_rd.push('PGA over-allocated ' + fmt_int(n) + (n === 1 ? ' time' : ' times'));
        parts_ls.push('PGA over-allocation');
      }
      if (v_('e1555', 0) != null) {
        const e = v_('e1555', 0);
        parts_rd.push((e === 0 ? 'no ORA-01555' : fmt_int(e) + ' ORA-01555 (snapshot too old)') + ((v_('enos', 0) || 0) > 0 ? ', ' + fmt_int(v_('enos', 0)) + ' undo out-of-space' : ''));
        parts_ls.push(e === 0 ? 'no ORA-01555' : fmt_int(e) + ' ORA-01555');
      }
      if (ash_ok && v_('tmppk', 0) != null) {
        const t = v_('tmppk', 0);
        if (t > 0) {
          parts_rd.push('peak temp ' + by_txt(t * GB) + (tq.T.length > 0 ? ' (largest: ' + ent(tq.T[0], anchor_id('sq-elapsed', tq.T[0]), 'sql') + ')' : ''));
          parts_ls.push('peak temp ' + by_txt(t * GB));
        } else {
          parts_rd.push('no temp space in the ASH samples');
          parts_ls.push('no temp');
        }
      }
      if (parts_rd.length > 0) {
        rd = parts_rd.join('; ');
        rd = rd[0].toUpperCase() + rd.slice(1) + '.';
        ls = parts_ls.join('; ');
      } else {
        [rd, ls] = ['Nothing could be read for the Current window.', 'nothing readable'];
      }
    } else {
      rd = 'The Current window is unknown (' + esc(R.skip.get(0) || 'an instance skipped') + '), so its host and memory numbers are too.';
      ls = 'Current window skipped';
    }
    let hdr = '<thead><tr><th>Metric</th><th>Unit</th><th class="num" data-w="0">Current</th>' + band_head() + '<th class="trend">Trend</th>';
    for (k = 1; k <= w.weeks_back; k++) {
      hdr += '<th class="num" data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + '</th>';
    }
    hdr += '</tr></thead>';
    function row_html(c, labl, unit, ttl) {
      const cv = v_(c, 0);
      const sp = range(w.weeks_back, -1, -1).map((k) => num6(v_(c, k))).join(',');
      let s = '<tr id="' + anchor_id('hm', c) + '" data-cur="' + num6(cv) + '" data-mu="' + num6(mu.get(c)) + '" data-n="' + String(nn.get(c)) + '"><td><span title="' + ttl + '">' + labl + '</span></td>' + '<td>' + unit + '</td>' + '<td class="num" data-w="0"' + fmt_num_title(cv) + '><b>' + fmt_num(cv) + '</b></td>' + band_cells(cv, mu.get(c), sd.get(c), nn.get(c), null, 'N', '', 'Y') + '<td class="trend" data-spark="' + sp + '" data-spark-title="' + labl + '"></td>';
      for (let k = 1; k <= w.weeks_back; k++) {
        s += '<td class="num" data-w="' + String(k) + '">' + fmt_num(v_(c, k)) + '</td>';
      }
      return s + '</tr>';
    }
    function put_table(b, tid) {
      const rows = ROWS.filter((r) => r[1] === b && on.get(r[0]));
      if (rows.length === 0) {
        return;
      }
      out.push('<div class="hm-tw"><table id="' + tid + '" class="hm-tbl" data-nocount>' + hdr + '<tbody>');
      for (const [c, _b, labl, unit, ttl] of rows) {
        out.push(row_html(c, labl, unit, ttl));
      }
      out.push('</tbody></table></div>');
    }
    function miss_of(b) {
      return ROWS.filter((r) => r[1] === b && !on.get(r[0])).map((r) => r[2]).join(', ');
    }
    out.push('<section id="host-memory" class="vw in-s in-a lib' + (opn ? ' lopen' : '') + '" style="--os:20" data-open="' + why.trim() + '"><h2>Host and memory<small class="h2sub">Host CPU and paging, SGA / PGA, undo, temp; not scored</small></h2>');
    out.push(lib_ls('host-memory', ls));
    out.push('<p class="hm-rd"><b>Reads as:</b> ' + rd + '</p>');
    out.push('<div class="hm-blk" id="hm-host"><h3>Host CPU and paging</h3>');
    if (err.os != null) {
      out.push('<p class="note hm-err">Host statistics ' + err_note(err.os, 'DBA_HIST_OSSTAT') + '.</p>');
    } else {
      if (cfg) {
        out.push('<p class="hm-cfg">Host in the Current window: ' + cfg + '.</p>');
      }
      if (chg) {
        out.push('<p class="hm-chg"><b>Host resized:</b> ' + chg + '.</p>');
      }
      put_table('H', 'hm-t-host');
      if (miss_of('H')) {
        out.push('<p class="note hm-miss">Not reported for the compared windows (platform or snapshots): ' + miss_of('H') + '.</p>');
      }
    }
    out.push('</div>');
    out.push('<div class="hm-blk" id="hm-mem"><h3>Memory</h3>');
    if (err.mem != null) {
      out.push('<p class="note hm-err">SGA component sizes ' + err_note(err.mem, 'DBA_HIST_MEM_DYNAMIC_COMP') + '.</p>');
    }
    if (err.pga != null) {
      out.push('<p class="note hm-err">PGA statistics ' + err_note(err.pga, 'DBA_HIST_PGASTAT') + '.</p>');
    }
    put_table('M', 'hm-t-mem');
    if (err.mem == null && err.pga == null && miss_of('M')) {
      out.push('<p class="note hm-miss">Not reported or zero in every compared window: ' + miss_of('M') + '.</p>');
    }
    out.push('<h4>Resize operations in the Current window</h4>');
    if (err.rs != null) {
      out.push('<p class="note hm-err">Resize operations ' + err_note(err.rs, 'DBA_HIST_MEMORY_RESIZE_OPS') + '.</p>');
    } else if (!curok) {
      out.push('<p class="note">The Current window is unknown.</p>');
    } else if (rs_tot > 0) {
      const low = (x) => (x || '').toLowerCase(), hms = (t) => t == null ? '' : fx(t, '%H') + ':' + fx(t, '%M') + ':' + fx(t, '%S');
      out.push('<div class="hm-tw"><table id="hm-rs" class="hm-tbl" data-nocount><thead><tr><th>Component</th><th>Operation</th><th class="num">From</th><th class="num">To</th><th class="num" title="the size requested">Target</th><th>Started</th><th>Ended</th><th>Status</th></tr></thead><tbody>');
      for (const r of R.rs.slice(0, C_RSMAX)) {
        out.push('<tr data-op="' + low(r.op) + '"><td>' + esc(r.comp) + (R.n_inst > 1 ? ' (instance ' + String(r.inst) + ')' : '') + '</td>' + '<td>' + low(r.op) + (r.mode ? ' (' + low(r.mode) + ')' : '') + '</td>' + '<td class="num">' + by_txt(r.ini) + '</td><td class="num">' + by_txt(r.fin) + '</td>' + '<td class="num">' + by_txt(r.tgt) + '</td>' + '<td>' + hms(r.t0) + '</td><td>' + hms(r.t1) + '</td>' + '<td>' + esc(low(r.st)) + '</td></tr>');
      }
      out.push('</tbody></table></div>');
      if (rs_tot > C_RSMAX) {
        out.push('<p class="note">The first ' + String(C_RSMAX) + ' of ' + String(rs_tot) + ' operations.</p>');
      }
    } else {
      out.push('<p class="note hm-rs0">No SGA / PGA grow or shrink operation started in the Current window.</p>');
    }
    out.push('</div>');
    out.push('<div class="hm-blk" id="hm-undo"><h3>Undo</h3>');
    if (err.un != null) {
      out.push('<p class="note hm-err">Undo statistics ' + err_note(err.un, 'DBA_HIST_UNDOSTAT') + '.</p>');
    } else {
      put_table('U', 'hm-t-undo');
      if (R.unq.has(0)) {
        const [len, sid] = R.unq.get(0);
        out.push('<p class="hm-mq">Longest query in the Current window: <b>' + fmt_num(len) + '&nbsp;s</b>, ' + ent(esc(sid), anchor_id('sq-elapsed', sid), 'sql') + '.</p>');
      }
      if (miss_of('U')) {
        out.push('<p class="note hm-miss">No <code>DBA_HIST_UNDOSTAT</code> rows for: ' + miss_of('U') + '.</p>');
      }
    }
    out.push('</div>');
    out.push('<div class="hm-blk" id="hm-temp"><h3>Temp and PGA by statement</h3>');
    if (!ash_ok) {
      out.push('<p class="note">No ASH samples in the known compared windows.</p>');
    } else {
      put_table('T', 'hm-t-temp');
      if (curok) {
        for ([kind, ix, head] of [['T', 0, 'Largest temp space in the Current window'], ['P', 1, 'Largest PGA in the Current window']]) {
          out.push('<h4>' + head + '</h4>');
          if (tq[kind].length === 0) {
            out.push('<p class="note">No statement in the Current window&rsquo;s ASH samples held ' + (kind === 'T' ? 'temp space' : 'PGA memory') + '.</p>');
            continue;
          }
          out.push('<div class="hm-tw"><table id="hm-sq-' + kind.toLowerCase() + '" class="hm-tbl hm-sq" data-nocount><thead><tr><th>#</th><th>SQL_ID</th><th class="num" data-w="0" title="the largest value at one sample instant, summed over the statement&#39;s sessions">Current max</th><th class="num" title="median of the statement&#39;s per-window maxima over the known prior windows in which ASH sampled it">Prior typical max</th><th class="num">&Delta; vs typical</th><th class="num" title="known prior windows in which ASH sampled the statement">Seen in prior windows</th></tr></thead><tbody>');
          for (const [rk, sid] of enumerate(tq[kind], 1)) {
            c = R.st.get(0).get(sid)[ix];
            const pv = range(1, w.weeks_back + 1).filter((k) => R.st.has(k) && R.st.get(k).has(sid)).map((k) => R.st.get(k).get(sid)[ix]);
            sort_by(pv);
            const n2 = pv.length;
            const mm = n2 === 0 ? null : mod(n2, 2) === 1 ? at(pv, Math.floor((n2 - 1) / 2)) : (pv[Math.floor(n2 / 2) - 1] + pv[Math.floor(n2 / 2)]) / 2;
            out.push('<tr data-sql="' + sid + '" data-cur="' + num6(c) + '" data-mu="' + num6(mm) + '">' + '<td class="num">' + String(rk) + '</td><td>' + ent(sid, anchor_id('sq-elapsed', sid), 'sql') + '</td>' + '<td class="num" data-w="0"><b>' + by_txt(c) + '</b></td><td class="num">' + by_txt(mm) + '</td>' + '<td class="num">' + (n2 === 0 ? '<span class="d s-na">new</span>' : delta_span(c, mm, null, 'Y')) + '</td>' + '<td class="num">' + String(n2) + ' of ' + String(np_) + '</td></tr>');
          }
          out.push('</tbody></table></div>');
        }
      }
    }
    out.push('<p class="note hm-ash">ASH (<code>DBA_HIST_ACTIVE_SESS_HISTORY</code>) keeps one in ten of the in-memory samples: a 10-second sample of ACTIVE sessions, so a short spill is easily missed and an idle session&rsquo;s PGA is not counted. A statement&rsquo;s value at one sample = the sum over its sessions (parallel slaves included); its window value = the largest such sum. Typical = the median of its maxima over the known prior windows in which ASH sampled it.</p>');
    out.push('</div>');
    out.push('<p class="note hm-meth">Counters (CPU times, paging, over-allocations) are end minus begin of the window&rsquo;s snapshots; gauges (load, sizes, PGA allocated) are read at the window&rsquo;s end snapshot; undo comes in 10-minute rows counted toward every window they overlap. Host values are summed over the instances. A window is used only when every instance of it is valid. Evidence, not a finding: nothing here is scored or counted.</p>');
    out.push('</section>');
    if (ev_io || ev_dbt) {
      out.push('<div id="hm-ev-src" hidden>' + (has(ev_io) ? '<div data-for="f-io">' + ev_io + '</div>' : '') + (has(ev_dbt) ? '<div data-for="f-dbtime">' + ev_dbt + '</div>' : '') + '</div>');
      out.push('<script>(function(){var d=document,x=d.getElementById("hm-ev-src");if(!x)return;[].slice.call(x.children).forEach(function(g){var c=d.getElementById(g.getAttribute("data-for")),dl=c?c.querySelector("dl.ev"):null;if(dl){while(g.firstChild)dl.appendChild(g.firstChild);}});x.parentNode.removeChild(x);})();</script>');
    }
    out.push('<!-- AWR-SECTION: 30_host_memory END -->');
    return out.join('\n') + '\n';
  }
  return { ROWS, emit };
})();

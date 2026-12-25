/* sql/06_top_sql.sql: Top-N SQL per window ranked five ways, the "Biggest
change" and "Per-exec regression" rankings, the detail tables, the SQL pool
table with paired detail rows, and the AWR_DATA.topSql / AWR_DATA.sqlDetails
payloads.

"Values: Total | Per execution | Top per execution" (mode values total,
perexec, pe-rank), two parts that must not be mixed up:
  * perexec = the SWAP inside the Total view of the four total metric dims
    (ELAPSED / CPU / GETS / PREADS; _SWAP_UNIT): span.tsv data-pe / data-pt,
    the "Pe" payload arrays, executions carried per window;
  * pe-rank = the separate RANKING, four more dims (ELAPSED_PE ... PREADS_PE;
    _PE_METRIC): the tsv-view[data-val="pe-rank"] of the tab. */
mods.s06_top_sql = (function () {
  const { ilog10 } = MD;
  const { anchor_id, esc, fmt_int, fmt_num, fmt_num_title, is_oracle_schema, json_escape, num6, ora_round, to_char_fixed, ts_min } = HL;
  const _SQL = chrome.sql_path('sql/06_top_sql.sql');
  /* dims CTE: code, ord, label, unit, divisor  (static in the SQL).  The four
     *_PE codes are the per-execution rankings of the Values: Total | Per
     execution switch: each is a view of its metric's tabpanel, ord between the
     total ranking and the next metric. */
  const _DIMS = [['ELAPSED', 1, 'By elapsed time', 's', 1000000], ['ELAPSED_PE', 1.5, 'By elapsed time per execution', 's/exec', 1000000], ['CPU', 2, 'By CPU time', 's', 1000000], ['CPU_PE', 2.5, 'By CPU time per execution', 's/exec', 1000000], ['GETS', 3, 'By buffer gets', 'gets', 1], ['GETS_PE', 3.5, 'By buffer gets per execution', 'gets/exec', 1], ['PREADS', 4, 'By physical reads', 'reads', 1], ['PREADS_PE', 4.5, 'By physical reads per execution', 'reads/exec', 1], ['EXEC', 5, 'By executions', 'exec', 1], ['PEREXEC', 6, 'By per-exec regression', 's/exec', 1000000], ['CHANGE', 0, 'By change in elapsed time (Current vs the prior mean)', 's', 1000000]];
  const _RANK_DIMS = ['ELAPSED', 'CPU', 'GETS', 'PREADS', 'EXEC'];
  const _METRIC_OF = { ELAPSED: 'ela', CPU: 'cpu', GETS: 'gets', PREADS: 'reads', EXEC: 'execs' };
  /* the per-execution rankings: dim -> the metric divided by the window's executions */
  const _PE_METRIC = { ELAPSED_PE: 'ela', CPU_PE: 'cpu', GETS_PE: 'gets', PREADS_PE: 'reads' };
  const _PE_OF = { ELAPSED: 'ELAPSED_PE', CPU: 'CPU_PE', GETS: 'GETS_PE', PREADS: 'PREADS_PE' };
  const _TOTAL_OF = new Map(Object.entries(_PE_OF).map(([k, v]) => [v, k]));
  /* the four TOTAL metric dims carry the swap; their per-execution unit word
     (v_dim_unit_swap).  Never a *_PE dimension, CHANGE, EXEC or PEREXEC. */
  const _SWAP_UNIT = { ELAPSED: 's/exec', CPU: 's/exec', GETS: 'gets/exec', PREADS: 'reads/exec' };
  /* c_json_cap */
  const _JSON_CAP = 32500;
  function _lines() {
    return chrome.put_lines(_SQL);
  }
  /* Literal PUT_LINE texts from the first entry equal to `first` (at or
     after index `start`) through the next entry equal to `last` (or, with
     `last_prefix`, the next one that starts with it). */
  function _slice(lines, first, last, start = 0, last_prefix = false) {
    let i = start;
    while (lines[i][0] !== first) {
      i += 1;
    }
    let j = i;
    while (!(last_prefix ? lines[j][0].startsWith(last) : lines[j][0] === last)) {
      j += 1;
    }
    for (const [t, ok] of lines.slice(i, j + 1)) {
      if (!ok) {
        throw new Error('non-literal PUT_LINE inside a lifted script block: ' + t.slice(0, 60));
      }
    }
    return [lines.slice(i, j + 1).map(([t]) => t), j + 1];
  }
  /* agg CTE: {week_offset: {sql_id: row}} over the valid windows */
  function _agg(w) {
    const out = new Map();
    for (const win of w.windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const rows = new Map();
      for (const [sid, x] of m.sql) {
        rows.set(sid, { execs: x.execs, ela: x.elapsed_us, cpu: x.cpu_us, gets: x.gets, reads: x.reads, phv: x.plan_hash, schema: x.schema, io: x.iowait_us, cc: x.ccwait_us, ap: x.apwait_us, cl: x.clwait_us, rows: x.rows });
      }
      out.set(win.week_offset, rows);
    }
    return out;
  }
  /* ROW_NUMBER() OVER (ORDER BY metric DESC, name) -> {name: rank}. */
  function _rank(rows, key, name_of = (k) => k) {
    const order = sorted([...rows.keys()], (k) => [-rows.get(k)[key], name_of(k)]);
    return new Map(enumerate(order).map(([i, k]) => [k, i + 1]));
  }
  /* picked CTE: ({(dim, sql_id, week_offset): (metric_value, rnk, phv)},
     {sql_id: (prior mean elapsed, prior valid windows with a row)} of the
     CHANGE dimension (chg_ranked)). */
  function _picked(w, agg) {
    let _, dim, i, key, off, pe, priors, r, rows, sid;
    const top_n = w.top_n;
    const picked = new TMap();
    for ([off, rows] of agg) {
      for (dim of _RANK_DIMS) {
        key = _METRIC_OF[dim];
        const rk = _rank(rows, key);
        for ([sid, r] of rows) {
          if (rk.get(sid) <= top_n && r[key] > 0) {
            picked.set([dim, sid, off], [r[key], rk.get(sid), r.phv]);
          }
        }
      }
      /* the per-execution rankings (ranked_pe): value over completed
         executions, only statements with an execution and a value above 0
         are ranked (NULLS LAST + the > 0 filter: ranks 1, 2, 3 without a
         gap), the token carries 9 decimals */
      for ([dim, key] of Object.entries(_PE_METRIC)) {
        pe = new Map([...rows].filter(([sid, r]) => r.execs > 0 && r[key] > 0).map(([sid, r]) => [sid, r[key] / r.execs]));
        for ([i, sid] of enumerate(sorted([...pe.keys()], (k) => [-pe.get(k), k]).slice(0, top_n), 1)) {
          picked.set([dim, sid, off], [ora_round(pe.get(sid), 9), i, rows.get(sid).phv]);
        }
      }
    }
    /* per_exec / delta_ranked
       (sid, off) -> per_exec_us | None */
    const per_exec = new TMap();
    for ([off, rows] of agg) {
      for ([sid, r] of rows) {
        per_exec.set([sid, off], r.execs > 0 ? r.ela / r.execs : null);
      }
    }
    const cands = [];
    const by_sid = new Map();
    for (const [[s, o], v] of per_exec) {
      if (v != null) {
        setdefault(by_sid, s, []).push([o, v]);
      }
    }
    for (const [sid, pes] of by_sid) {
      const cur_pe = (pes.find(([o]) => o === 0) ?? [0, null])[1];
      priors = pes.filter(([o]) => o > 0).map(([, v]) => v);
      const cur_execs = ((agg.get(0) ?? new Map()).get(sid) ?? {}).execs ?? null;
      if (cur_pe == null || priors.length === 0) {
        continue;
      }
      const prior_pe = sum(priors) / priors.length;
      if (cur_pe > prior_pe && cur_execs != null && cur_execs >= 3) {
        cands.push([sid, cur_pe - prior_pe]);
      }
    }
    sort_by(cands, (t) => [-t[1], t[0]]);
    const r_delta = new Map(enumerate(cands).map(([i, [sid]]) => [sid, i + 1]));
    for ([[sid, off], pe] of per_exec) {
      const rd = r_delta.get(sid) ?? null;
      if (rd != null && rd <= top_n && pe != null) {
        picked.set(['PEREXEC', sid, off], [pe, off === 0 ? rd : null, agg.get(off).get(sid).phv]);
      }
    }
    /* n_prior_valid / chg_ranked: Current total elapsed minus the mean over
       the prior VALID windows (agg holds valid windows only, an empty one
       included; a statement without a row there counts as 0) */
    priors = [...agg.keys()].filter((o) => o > 0);
    const chg = [];
    const chg_mu = new Map();
    for ([sid, r] of (agg.get(0) ?? new Map())) {
      if (priors.length === 0) {
        break;
      }
      const prior_mean = sum(priors.filter((o) => agg.get(o).has(sid)).map((o) => agg.get(o).get(sid).ela)) / priors.length;
      if (r.ela > prior_mean) {
        chg.push([sid, r.ela - prior_mean]);
        /* (prior mean, n_prior_rows = prior valid windows with a row) */
        chg_mu.set(sid, [prior_mean, priors.filter((o) => agg.get(o).has(sid)).length]);
      }
    }
    sort_by(chg, (t) => [-t[1], t[0]]);
    for ([i, [sid]] of enumerate(chg, 1)) {
      if (i > top_n) {
        break;
      }
      for ([off, rows] of agg) {
        if (rows.has(sid)) {
          picked.set(['CHANGE', sid, off], [rows.get(sid).ela, off === 0 ? i : null, rows.get(sid).phv]);
        }
      }
    }
    return [picked, chg_mu];
  }
  /* per_sql CTE rows in the cursor's ORDER BY, as dicts. */
  function _per_sql(w, picked) {
    const nweeks = w.weeks_back + 1;
    const keys = sorted([...new TSet([...picked.keys()].map(([d, s]) => [d, s]))]);
    const ordmap = new Map(_DIMS.map((d) => [d[0], d[1]]));
    const rows = [];
    for (const [dim, sid] of keys) {
      const [vals, rnks, phvs] = [[], [], []];
      for (let off = 0; off < nweeks; off++) {
        const p = picked.get([dim, sid, off]) ?? null;
        vals.push(has(p) ? p[0] : null);
        rnks.push(has(p) ? p[1] : null);
        phvs.push(has(p) ? p[2] : null);
      }
      const rn = rnks.filter((r) => r != null);
      const mv = vals.filter((v) => v != null);
      rows.push({ dim: dim, sql_id: sid, cur_val: vals[0], cur_rnk: rnks[0], cur_phv: phvs[0], best_rank: rn.length > 0 ? min_by(rn) : null, best_value: mv.length > 0 ? max_by(mv) : null, vals: vals, rnks: rnks, phvs: phvs });
    }
    sort_by(rows, (r) => [ordmap.get(r.dim), r.cur_rnk == null ? 1 : 0, r.cur_rnk != null ? r.cur_rnk : 0, r.best_rank != null ? r.best_rank : Infinity, -(r.best_value || 0), r.sql_id]);
    return rows;
  }
  /* Second cursor: per-(dim, grp_type, grp_value) chart series, in the
     cursor's ORDER BY. */
  function _group_rows(w, agg) {
    let dim, gt, gv, i, key, off, r, rows, sid;
    const top_n = w.top_n;
    const nweeks = w.weeks_back + 1;
    /* base -> agg by grp_type
       (off, grp_type) -> {grp_value: {metric: sum}} */
    const gagg = new TMap();
    for (const [off, by] of w.sql_groups()) {
      for (const [gt, m] of by) {
        gagg.set([off, gt], m);
      }
    }
    const picked = new TMap();
    for ([[off, gt], rows] of gagg) {
      for (dim of _RANK_DIMS) {
        key = _METRIC_OF[dim];
        const rk = _rank(rows, key);
        for ([gv, r] of rows) {
          /* (value, rank, the group's summed executions: the swap's divisor) */
          if (rk.get(gv) <= top_n && r[key] > 0) {
            picked.set([dim, gt, gv, off], [r[key], rk.get(gv), r.execs]);
          }
        }
      }
      /* per execution: the group's summed value over its summed executions
         (the four *_PE branches carry no executions: they are not swapped) */
      for ([dim, key] of Object.entries(_PE_METRIC)) {
        const pe = new Map([...rows].filter(([gv, r]) => r.execs > 0 && r[key] > 0).map(([gv, r]) => [gv, r[key] / r.execs]));
        for ([i, gv] of enumerate(sorted([...pe.keys()], (k) => [-pe.get(k), k]).slice(0, top_n), 1)) {
          picked.set([dim, gt, gv, off], [ora_round(pe.get(gv), 9), i, null]);
        }
      }
    }
    const ordmap = new Map(_DIMS.map((d) => [d[0], d[1]]));
    const out = [];
    for ([dim, gt, gv] of sorted([...new TSet([...picked.keys()].map(([d, t, v]) => [d, t, v]))])) {
      const [vals, rnks, execs] = [[], [], []];
      for (off = 0; off < nweeks; off++) {
        const p = picked.get([dim, gt, gv, off]) ?? null;
        vals.push(has(p) ? p[0] : null);
        rnks.push(has(p) ? p[1] : null);
        execs.push(has(p) ? p[2] : null);
      }
      const rn = rnks.filter((r) => r != null);
      const mv = vals.filter((v) => v != null);
      out.push({ dim: dim, grp_type: gt, grp_value: gv, cur_rnk: rnks[0], best_rank: min_by(rn), best_value: max_by(mv), vals: vals, execs: execs });
    }
    sort_by(out, (r) => [ordmap.get(r.dim), r.grp_type, r.cur_rnk == null ? 1 : 0, r.cur_rnk != null ? r.cur_rnk : 0, r.best_rank, -r.best_value, r.grp_value]);
    return out;
  }
  /* Oldest -> newest, 'null' for a missing slot, num6(value/div). */
  function _chart_vals(vals, div) {
    return vals.slice().reverse().map((v) => v == null ? 'null' : num6(v / div)).join(',');
  }
  /* pe_json(): about 4 significant digits, trailing zeros trimmed, 'null'
     for None. */
  function _pe_json(v) {
    if (v == null) {
      return 'null';
    }
    const a = Math.min(Math.abs(v), 99999999999);
    if (a === 0) {
      return '0';
    }
    const dec = Math.max(0, Math.min(9, 3 - ilog10(a)));
    return (v < 0 ? '-' : '') + rstrip(HL.to_char_trim(ora_round(a, dec), 9), '.');
  }
  /* The chart series values of one entry: the per-execution rankings keep
     about 4 significant digits (pe_json), every other dimension 6 decimals. */
  function _series(dim, vals, div) {
    if (dim in _PE_METRIC) {
      return vals.slice().reverse().map((v) => v == null ? 'null' : _pe_json(v / div)).join(',');
    }
    return _chart_vals(vals, div);
  }
  /* pe_val(): a value over its executions; None when none completed (never
     0, never a division by zero). */
  function _pe_val(v, x) {
    if (v == null || x == null || x <= 0) {
      return null;
    }
    return v / x;
  }
  /* The swap's twin of _chart_vals: oldest -> newest, the slot's value over
     its executions, 'null' for a missing slot or a window without a completed
     execution. */
  function _chart_swap(vals, execs, div) {
    return zip(vals, execs).slice().slice().reverse().map(([v, x]) => v == null ? 'null' : _pe_json(_pe_val(v / div, x))).join(',');
  }
  /* tsv_span(): the number of a value cell of a total table with its
     per-execution text in data-pe (and the title text in data-pt). */
  function _tsv_span(txt, pe, full) {
    let t = '<span class="tsv" data-pe="' + fmt_num(pe) + '"';
    if (pe == null) {
      t += ' data-pt="no completed execution in this window"';
    } else if (full === 'Y') {
      t += fmt_num_title(pe).replaceAll(' title="', ' data-pt="');
    }
    return t + '>' + txt + '</span>';
  }
  /* tsv_switch(): the Values: Total | Per execution | Top per execution
     switch of a panel (button values = the mode values). */
  function _tsv_switch(dim) {
    return '<div class="topsql-toggle topsql-val" data-tsv="' + dim + '" role="group" aria-label="Values: total, per execution, or top per execution"><span>Values:</span><button type="button" data-val="total" class="active" aria-pressed="true" title="Each window\'s top statements by the window total">Total</button><button type="button" data-val="perexec" aria-pressed="false" title="The same statements and order as Total, each value divided by the statement\'s executions">Per execution</button><button type="button" data-val="pe-rank" aria-pressed="false" title="A different statement set: each window\'s top statements by value per completed execution">Top per execution</button></div>';
  }
  /* tsv_note(): what a tab with no per-execution form says in the other modes
     (tsv-n-other: per execution and top per execution mode, tsv-n-total: total). */
  function _tsv_note(dim) {
    if (dim === 'CHANGE') {
      return '<p class="tsv-note tsv-n-other">Biggest change compares total elapsed time, whatever the switch says. Its per-execution counterpart is the <button type="button" class="tsv-go" data-tsv-goto="PEREXEC">Per-exec regression</button> tab.</p>';
    }
    if (dim === 'EXEC') {
      return '<p class="tsv-note tsv-n-other">Executions is a count, so it has no per-execution form: this tab reads the same in every mode.</p>';
    }
    if (dim === 'PEREXEC') {
      return '<p class="tsv-note tsv-n-total">Per-exec regression always ranks the change in elapsed time per execution, whatever the switch says. Its total counterpart is the <button type="button" class="tsv-go" data-tsv-goto="CHANGE">Biggest change</button> tab.</p>';
    }
    return '';
  }
  /* tsv_empty_view(): the Top per execution view of a tab with no row in it. */
  function _tsv_empty_view(label) {
    return '<div class="tsv-view" data-val="pe-rank"><h3>' + label + ' per execution</h3><p class="note">No statement completed an execution with a non-zero value in any compared window, so there is no per-execution ranking.</p></div>';
  }
  /* sqd_cnt: a whole execution count below 10000 prints as an integer. */
  function _cnt(n) {
    if (n != null && n === Math.trunc(n) && n < 10000) {
      return fmt_int(n);
    }
    return fmt_num(n);
  }
  /* sqd_chg(): plain change of Current against the prior mean. */
  function _sqd_chg(p_cur, p_mu, p_n, p_what) {
    if (p_cur == null) {
      return '';
    }
    if (!p_n) {
      return ' <span class="d s-plain" title="no row in any prior valid window">new</span>';
    }
    if (p_mu != null && p_mu === 0) {
      if (p_cur === 0) {
        return '';
      }
      return ' <span class="d s-plain" title="' + p_what + ' was 0 in the prior mean">from 0</span>';
    }
    const t = HL.delta_span(p_cur, p_mu, null, 'Y');
    return ' ' + t.replaceAll('<span class="d s-plain">', '<span class="d s-plain" title="' + p_what + ', Current vs the prior mean of ' + String(p_n) + (p_n === 1 ? ' window' : ' windows') + '">');
  }
  /* The 'Compared windows' block of one opened pool row (one string per
     PUT_LINE).  Numbers come from `agg` (the main cursor's agg join: valid
     windows only; a missing key = no AWR row, or a skipped window). */
  function _windows_table(w, sid, agg) {
    let k, pl, wn, wse, wsx;
    const weeks_back = w.weeks_back;
    const [ex, ela, phv] = [new Map(), new Map(), new Map()];
    for (const [off, rows] of agg) {
      const r = rows.get(sid) ?? null;
      if (r != null) {
        ex.set(off, r.execs);
        ela.set(off, r.ela);
        phv.set(off, r.phv);
      }
    }
    wn = wsx = wse = 0;
    for (k = 1; k <= weeks_back; k++) {
      if (ex.has(k)) {
        wn += 1;
        wsx += ex.get(k);
        wse += ela.get(k) || 0;
      }
    }
    const mu_x = wn > 0 ? wsx / wn : null;
    const mu_e = wn > 0 ? wse / wn / 1000000 : null;
    const mu_pe = wn > 0 && wsx > 0 ? wse / wsx / 1000000 : null;
    /* plan change marks: window k (valid, with a row, non-zero plan) ran a
       different plan than the nearest OLDER such window (all windows
       0..weeks_back; other windows are passed over) */
    let [wchg, wlast] = [new Map(), null];
    for (k = weeks_back; k > -1; k--) {
      if (phv.has(k)) {
        const wcur = phv.get(k);
        if (wcur) {
          if (wlast != null && wcur !== wlast) {
            wchg.set(k, wlast);
          }
          wlast = wcur;
        }
      }
    }
    const out = [];
    out.push('<h4 class="sqd-h">Compared windows</h4><p class="sqd-sub">This statement in each of the report&#39;s ' + String(weeks_back + 1) + ' window' + (weeks_back === 0 ? '' : 's') + ' (totals per window).</p><div class="sqd-tw"><table id="win-' + sid + '" class="sqd-win" data-nosort data-nocount data-notools><thead><tr><th>Window</th><th class="num">Executions</th><th class="num">Elapsed (s)</th><th class="num">s / exec</th><th class="num">Plan hash</th></tr></thead><tbody>');
    const wmax = Math.min(weeks_back, 29);
    /* sqd_state: 'S' + reason (skipped), 'N' (no AWR row), 'V' (values). */
    function state(k) {
      const win = w.windows[k];
      if (!win.valid) {
        return 'S' + (win.skip_reason || 'no valid snapshot pair').slice(0, 200);
      }
      return ex.has(k) ? 'V' : 'N';
    }
    let skipto = -1;
    for (k = 0; k <= wmax; k++) {
      if (k <= skipto) {
        continue;
      }
      const st = state(k);
      if (k > 0 && st !== 'V') {
        let b = k;
        while (b < wmax) {
          if (state(b + 1) !== st) {
            break;
          }
          b += 1;
        }
        if (b > k) {
          skipto = b;
          const lab = '&minus;' + w.offset_labels[k - 1] + ' &ndash; &minus;' + w.offset_labels[b - 1] + ' <span class="sqd-dt">' + String(b - k + 1) + ' windows</span>';
          if (st[0] === 'S') {
            out.push('<tr class="skip" title="Skipped windows: not compared and not in the mean"><td>' + lab + '</td><td colspan="4" title="Skipped windows: not compared and not in the mean">skipped: ' + esc(st.slice(1)) + '</td></tr>');
          } else {
            out.push('<tr class="sqd-nocap"><td>' + lab + '</td><td colspan="4" class="sqd-mu" title="AWR kept no row for this statement in these windows: it ran too little to be captured, or not at all.">not captured</td></tr>');
          }
          continue;
        }
      }
      const wlab = (k === 0 ? '<b>Current</b>' : '&minus;' + w.offset_labels[k - 1]) + ' <span class="sqd-dt">' + HL.wg_title(w, k) + '</span>';
      const win = w.windows[k];
      if (!win.valid) {
        const reason = win.skip_reason || 'no valid snapshot pair';
        out.push('<tr class="skip" title="Skipped window: not compared and not in the mean"><td data-w="' + String(k) + '">' + wlab + '</td><td colspan="4" data-w="' + String(k) + '" title="Skipped window: not compared and not in the mean">skipped: ' + esc(reason.slice(0, 200)) + '</td></tr>');
      } else if (!ex.has(k)) {
        out.push('<tr class="sqd-nocap"><td data-w="' + String(k) + '">' + wlab + '</td><td colspan="4" class="sqd-mu" data-w="' + String(k) + '" title="AWR kept no row for this statement in this window: it ran too little to be captured, or not at all.">not captured</td></tr>');
      } else {
        const wx = ex.get(k);
        const we = (ela.get(k) || 0) / 1000000;
        const wph = phv.get(k);
        const wpe = wx > 0 ? we / wx : null;
        let row = '<tr' + (k === 0 ? ' class="cur"' : '') + '><td data-w="' + String(k) + '">' + wlab + '</td><td class="num" data-w="' + String(k) + '"' + fmt_num_title(wx) + '>' + _cnt(wx) + (k === 0 ? _sqd_chg(wx, mu_x, wn, 'Executions') : '') + '</td><td class="num" data-w="' + String(k) + '"' + fmt_num_title(we) + '>' + fmt_num(we) + (k === 0 ? _sqd_chg(we, mu_e, wn, 'Elapsed') : '') + '</td>';
        if (wpe == null) {
          row += '<td class="num" data-w="' + String(k) + '" title="No execution completed in this window, so s / exec is undefined, not 0.">&mdash;</td>';
        } else {
          row += '<td class="num" data-w="' + String(k) + '"' + fmt_num_title(wpe) + '>' + fmt_num(wpe) + (k === 0 ? _sqd_chg(wpe, mu_pe, wn, 's / exec') : '') + '</td>';
        }
        if (!wph) {
          pl = '<span class="sqd-mu" title="No plan hash: a PL/SQL call, or another statement without an execution plan">&mdash;</span>';
        } else {
          pl = String(wph);
          if (wchg.has(k)) {
            pl += ' <span class="badge sqd-pc" title="Plan changed in this window. The window before it with a plan ran ' + String(wchg.get(k)) + '">plan&#8593;</span>';
          }
        }
        row += '<td class="num mono" data-w="' + String(k) + '">' + pl + '</td></tr>';
        out.push(row);
      }
    }
    let foot = '</tbody><tfoot><tr><td>Prior mean <span class="sqd-dt">(' + (wn === 0 ? 'no prior window with a row' : String(wn) + (wn === 1 ? ' window' : ' windows') + ' with a row') + ')</span></td>';
    if (wn === 0) {
      foot += '<td class="num"><span class="sqd-mu">&mdash;</span></td>'.repeat(3);
    } else {
      foot += '<td class="num"' + fmt_num_title(mu_x) + '>' + _cnt(mu_x) + '</td><td class="num"' + fmt_num_title(mu_e) + '>' + fmt_num(mu_e) + '</td><td class="num"' + fmt_num_title(mu_pe) + '>' + fmt_num(mu_pe) + '</td>';
    }
    foot += '<td class="num"><span class="sqd-mu">&mdash;</span></td></tr></tfoot></table></div>';
    out.push(foot);
    out.push('<p class="sqd-sub sqd-fn">Current vs the prior mean is a plain change, not a score: Top SQL is ranked, not scored.</p>');
    if (weeks_back > 29) {
      out.push('<p class="sqd-sub sqd-fn">Showing Current and the 29 most recent of ' + String(weeks_back) + ' prior windows; the mean covers every valid one.</p>');
    }
    out.push(..._split_block(w, sid, agg, ex, wn, wsx));
    return out;
  }
  const [_SQX_GATE, _SQX_PART, _SQX_FLAT, _SQX_UP] = [1.5, 0.6, 0.2, 1.5];
  /* row index -> agg key (1 elapsed .. 10 physical reads; 7 = other, derived) */
  const _SQX_KEY = new Map([[1, 'ela'], [2, 'cpu'], [3, 'io'], [4, 'cc'], [5, 'ap'], [6, 'cl'], [8, 'rows'], [9, 'gets'], [10, 'reads']]);
  const _SQX_NAMES = new Map([[1, ['Elapsed (s)', 'elapsed']], [2, ['CPU (s)', 'CPU']], [3, ['I/O wait (s)', 'I/O wait']], [4, ['Concurrency (s)', 'concurrency wait']], [5, ['Application, locks (s)', 'application wait']], [6, ['Cluster (s)', 'cluster wait']], [7, ['Other (s)', 'other time']]]);
  function _sqx_nm(k, short = false) {
    if (_SQX_NAMES.has(k)) {
      return _SQX_NAMES.get(k)[short ? 1 : 0];
    }
    return new Map([[8, 'Rows'], [9, 'Buffer gets'], [10, 'Physical reads']]).get(k) ?? 'Buffer gets per row';
  }
  /* TO_CHAR(v, 'TM9'): every token here is an integer-valued total. */
  function _sqx_tok(v) {
    return v == null ? '' : String(Math.trunc(ora_round(v, 0)));
  }
  function _sqx_x(r) {
    return '&times;' + (r >= 100 ? String(Math.trunc(ora_round(r, 0))) : to_char_fixed(r, 1));
  }
  function _sqx_pct(sh) {
    if (sh == null) {
      return '';
    }
    const v = ora_round(sh * 100, 0);
    return (v < 0 ? '&minus;' : '') + String(Math.trunc(Math.abs(v))) + '%';
  }
  function _sqx_flat(r) {
    return r != null && (1 - _SQX_FLAT <= r && r <= 1 + _SQX_FLAT);
  }
  /* v >= t with Oracle's NULL semantics (NULL is never >= anything). */
  function _ge(v, t) {
    return v != null && v >= t;
  }
  /* 06's "Per execution: where the time went" block of one pool row. */
  function _split_block(w, sid, agg, ex, wn, wsx) {
    let i, key;
    const weeks_back = w.weeks_back;
    const cur = (agg.get(0) ?? new Map()).get(sid) ?? null;
    if (!(w.windows[0].valid) || cur == null) {
      return ['<div class="sqx" data-sid="' + sid + '" data-sqx="nocur"><p class="sqd-sub sqd-fn">Where the time went: no Current row for this statement, nothing to split.</p></div>'];
    }
    const xc = new Map([..._SQX_KEY].map(([i, k]) => [i, cur[k] || 0]));
    const xp = new Map(range(1, 11).map((i) => [i, 0]));
    for (let k = 1; k <= weeks_back; k++) {
      const r = (agg.get(k) ?? new Map()).get(sid) ?? null;
      if (r != null) {
        for ([i, key] of _SQX_KEY) {
          xp.set(i, xp.get(i) + (r[key] || 0));
        }
      }
    }
    xc.set(7, Math.max(0, xc.get(1) - xc.get(2) - xc.get(3) - xc.get(4) - xc.get(5) - xc.get(6)));
    xp.set(7, Math.max(0, xp.get(1) - xp.get(2) - xp.get(3) - xp.get(4) - xp.get(5) - xp.get(6)));
    const wx = ex.get(0);
    const mode = !wx || wx <= 0 ? 'tot' : wn === 0 ? 'new' : wsx <= 0 ? 'noprx' : 'pe';
    const [xcv, xmv] = [new Map(), new Map()];
    for (i = 1; i < 11; i++) {
      const div = i <= 7 ? 1000000 : 1;
      xcv.set(i, (mode === 'tot' ? at(xc, i) : xc.get(i) / wx) / div);
      if (mode === 'pe') {
        xmv.set(i, xp.get(i) / wsx / div);
      } else if (mode === 'tot' && wn > 0) {
        put_at(xmv, i, at(xp, i) / wn / div);
      } else {
        put_at(xmv, i, null);
      }
    }
    xcv.set(11, xcv.get(8) > 0 ? xcv.get(9) / xcv.get(8) : null);
    xmv.set(11, _ge(xmv.get(8), 0) && xmv.get(8) > 0 ? xmv.get(9) / xmv.get(8) : null);
    const rise = xmv.get(1) != null ? xcv.get(1) - xmv.get(1) : null;
    function share(k) {
      if (rise == null || rise <= 0 || xmv.get(k) == null) {
        return null;
      }
      return (xcv.get(k) - xmv.get(k)) / rise;
    }
    function ratio(k) {
      const [c, m] = [xcv.get(k), xmv.get(k)];
      return c != null && m != null && m !== 0 ? c / m : null;
    }
    let big = null;
    if (rise != null && rise > 0) {
      for (i = 2; i < 8; i++) {
        if (big == null || share(i) > share(big)) {
          big = i;
        }
      }
    }
    let [rule, rd] = [null, null];
    if (mode === 'pe' && _ge(xmv.get(1), 0) && xmv.get(1) > 0) {
      const re_ = xcv.get(1) / xmv.get(1);
      const [rr, gr, dr, pr] = [ratio(8), ratio(9), ratio(10), ratio(11)];
      const rf = _sqx_flat(rr) || xcv.get(8) === 0 && xmv.get(8) === 0;
      const [s2, s3] = [share(2), share(3)];
      if (re_ >= _SQX_GATE) {
        if (_ge(gr, _SQX_UP) && rf && (s2 || 0) + (s3 || 0) >= _SQX_PART) {
          rule = 'harder';
          rd = 'each run read ' + _sqx_x(gr) + ' the buffer gets for about the same rows (' + (rr == null ? 'none either side' : _sqx_x(rr)) + '), and ' + (s3 >= s2 ? 'I/O wait' : 'CPU') + ' carries ' + _sqx_pct(Math.max(s2, s3)) + ' of the per-run rise: it works harder for the same result, which usually points at the plan or the access path.';
        } else if (has(_ge(rr, _SQX_UP)) && has(_sqx_flat(pr))) {
          rule = 'data';
          rd = 'rows per run rose ' + _sqx_x(rr) + ' and buffer gets per run ' + _sqx_x(gr) + ', so the gets per row held: more data per call (more volume, or a wider predicate) rather than a worse plan, usually.';
        } else if (has(_ge(share(5), _SQX_PART))) {
          rule = 'ap';
          rd = 'application wait carries ' + _sqx_pct(share(5)) + ' of the per-run rise: that is row-lock waits, usually, so it points at sessions blocking this one rather than at the statement itself.';
        } else if (has(_ge(share(4), _SQX_PART))) {
          rule = 'cc';
          rd = 'concurrency wait carries ' + _sqx_pct(share(4)) + ' of the per-run rise: it points at contention (latches, mutexes, buffer busy waits) rather than at the plan.';
        } else if (has(_ge(share(6), _SQX_PART))) {
          rule = 'cl';
          rd = 'cluster wait carries ' + _sqx_pct(share(6)) + ' of the per-run rise: it points at global cache transfers between RAC instances.';
        } else if (has(_ge(s3, _SQX_PART)) && has(_sqx_flat(gr)) && has(rf) && has(_sqx_flat(dr))) {
          rule = 'slowio';
          rd = 'I/O wait carries ' + _sqx_pct(s3) + ' of the per-run rise while gets, rows and physical reads per run held: each read got slower, which usually points at storage rather than at the statement.';
        } else if (has(_ge(s3, _SQX_PART)) && has(_sqx_flat(gr)) && has(_ge(dr, _SQX_UP))) {
          rule = 'cold';
          rd = 'I/O wait carries ' + _sqx_pct(s3) + ' of the per-run rise and physical reads per run rose ' + _sqx_x(dr) + ' on about the same gets: more of its blocks came from disk (a colder buffer cache, usually) rather than a worse plan.';
        } else {
          rule = 'mixed';
          rd = 'no single reading fits: the largest part of the per-run rise is ' + _sqx_nm(big, true) + ' (' + _sqx_pct(share(big)) + ').';
        }
        rd = 'Each run took ' + _sqx_x(re_) + ' as long as the prior mean; ' + rd;
      } else if (xp.get(1) > 0 && xc.get(1) >= _SQX_GATE * xp.get(1) / wn) {
        rule = 'often';
        rd = has(_sqx_flat(re_)) ? 'Each run took about as long as before (' + _sqx_x(re_) + ' per run)' : 'Per run ' + _sqx_x(re_) + ', under the ' + _sqx_x(_SQX_GATE) + ' line for a per-run reading';
        rd += '; the total rose ' + _sqx_x(xc.get(1) / (xp.get(1) / wn)) + ' because it ran ' + _sqx_x(wx / (wsx / wn)) + ' as often.';
      }
    }
    const sub = { pe: 'The Current window per execution against the prior mean per execution (the prior windows with a row above: their totals over their executions).', tot: 'No execution completed in the Current window (a long-running call), so these are window TOTALS: Current against the prior mean per window.', new: 'The Current window per execution; no prior window has a row for this statement (new).' }[mode] ?? 'The Current window per execution; no execution completed in the prior windows with a row, so there is no prior value per execution.';
    const out = ['<div class="sqx" data-sid="' + sid + '" data-sqx="' + mode + '" data-cx="' + _sqx_tok(wx) + '" data-px="' + _sqx_tok(wsx) + '" data-pn="' + String(wn) + '" data-rule="' + (rule || '') + '"><h4 class="sqd-h">Per execution: where the time went</h4><p class="sqd-sub">' + sub + ' Ranked evidence, not scored.</p><div class="sqd-tw"><table class="sqx-tbl" data-nosort data-nocount data-notools><thead><tr><th title="CPU and the four waits are separate timers of DBA_HIST_SQLSTAT: they can overlap or leave a remainder, and include the time of parallel execution servers. Other = elapsed beyond the five, never below 0.">' + (mode === 'tot' ? 'Window total' : 'Per execution') + '</th><th class="num">Current</th><th class="num">Prior mean</th><th class="num">Change</th><th class="num" title="The part&#39;s change over the change of elapsed: its share of the rise. The parts are separate timers, so the shares need not add up to 100%.">Share of the rise</th></tr></thead><tbody>'];
    for (i = 1; i < 12; i++) {
      const cls = i === 1 ? 'sqx-e' : i <= 7 ? 'sqx-p' : i === 8 ? 'sqx-w sqx-w1' : 'sqx-w';
      const row = '<tr class="' + cls + '" data-k="' + String(i) + '"' + (i <= 10 ? ' data-xc="' + _sqx_tok(xc.get(i)) + '" data-xp="' + _sqx_tok(xp.get(i)) + '"' : '') + '><td>' + _sqx_nm(i) + '</td><td class="num">' + fmt_num(xcv.get(i)) + '</td><td class="num">' + (xmv.get(i) == null ? '<span class="sqd-mu">&mdash;</span>' : fmt_num(xmv.get(i))) + '</td><td class="num">' + (['pe', 'tot', 'new'].includes(mode) && xcv.get(i) != null ? _sqd_chg(xcv.get(i), xmv.get(i), wn, _sqx_nm(i)) : '') + '</td><td class="num">' + (2 <= i && i <= 7 ? _sqx_pct(share(i)) : '') + '</td></tr>';
      out.push(row);
    }
    out.push('</tbody></table></div>' + (rd ? '<p class="sqx-rd" data-rule="' + rule + '"><b>Reads as:</b> ' + rd + '</p>' : '') + '</div>');
    return out;
  }
  /* Chart payload of one statement: null (no point), else [t0, point
     lines, comma list of the quoted plan hashes].  Compact form
     {t0, p:[[minutes since t0, plan index, executions, s/exec or null]],
     phv:[...]}, one point per (snapshot, plan) of the loaded history, oldest
     first; plan "0" = a statement without a plan hash (kept only when it has
     no other plan). */
  function _plan_points(w, sid, phv_count) {
    const keep = w.sql_points(sid).filter((p) => p.phv > 0 || phv_count === 0);
    if (keep.length === 0) {
      return null;
    }
    const t0 = Math.floor(keep[0].end / 60) * 60;
    const [pidx, plist, lines] = [new Map(), [], []];
    for (const { end, phv, execs, ela } of keep) {
      const key = String(phv || 0);
      if (!pidx.has(key)) {
        if (plist.length >= 1500) {
          continue;
        }
        pidx.set(key, plist.length);
        plist.push('"' + key + '"');
      }
      const mins = Math.floor(end / 60) - t0 / 60;
      const val = !(execs > 0) ? 'null' : HL.to_char_trim(ora_round(Math.min(ela / execs / 1000000, 99999999), 6), 6);
      lines.push((lines.length === 0 ? '[' : ',[') + String(mins) + ',' + String(pidx.get(key)) + ',' + String(execs) + ',' + val + ']');
    }
    return [ts_min(t0), lines, plist.join(',')];
  }
  function emit(w) {
    let b, cell, code, dim, div, ela, ex, first_seen, force_sig, gets, gl, gw, i, idx, k, keep, key, label, last_action, last_module, last_opt_mode, last_seen, letter, metric, module_distinct, mu, n_prior, new_entry, new_swap, p, parsing_schema, phv, phv_count, pos, r, s, sid, snip, sql_profile, swap_dim, total_exec, total_snap, unit, v, vlen;
    const o = [];
    const put = (x) => o.push(x);
    const L = _lines();
    const top_n = w.top_n;
    const weeks_back = w.weeks_back;
    const nweeks = weeks_back + 1;
    put('<!-- AWR-SECTION: 06_top_sql BEGIN -->');
    put('<section id="topsql" class="vw in-s in-a lib lopen" style="--os:1"><h2>Top SQL<small class="h2sub">Top ' + String(top_n) + ' statements per ranking and window; ranked, not scored</small></h2>');
    /* Values: Total | Per execution | Top per execution -- the shared state,
       set before the panels are parsed (lifted from the SQL) */
    let [block] = _slice(L, '<script>(function(){ /* Top SQL: Values switch (Total | Per execution | Top per execution) */', '})();</script>');
    o.push(...block);
    put('<div class="tabs" data-tabs="topsql" role="tablist" aria-label="Top SQL ranking dimension"><button type="button" role="tab" aria-selected="true" class="on" data-t="CHANGE" id="tab-topsql-CHANGE" title="Current window total elapsed minus the prior-window mean">Biggest change</button><button type="button" role="tab" aria-selected="false" tabindex="-1" data-t="ELAPSED" id="tab-topsql-ELAPSED">Elapsed time</button><button type="button" role="tab" aria-selected="false" tabindex="-1" data-t="CPU" id="tab-topsql-CPU">CPU time</button><button type="button" role="tab" aria-selected="false" tabindex="-1" data-t="GETS" id="tab-topsql-GETS">Buffer gets</button><button type="button" role="tab" aria-selected="false" tabindex="-1" data-t="PREADS" id="tab-topsql-PREADS">Physical reads</button><button type="button" role="tab" aria-selected="false" tabindex="-1" data-t="EXEC" id="tab-topsql-EXEC">Executions</button><button type="button" role="tab" aria-selected="false" tabindex="-1" data-t="PEREXEC" id="tab-topsql-PEREXEC">Per-exec regression</button></div>');
    /* weeks / weeksIso JSON (week_offset DESC = oldest first) */
    const step_days = w.step_hours / 24;
    const wdates = range(weeks_back, -1, -1).map((k) => w.target_end - step_days * k * 86400);
    const weeks_json = '[' + wdates.map((d) => '"' + w.axis_label(d) + '"').join(',') + ']';
    const weeks_iso_json = '[' + wdates.map((d) => '"' + ts_min(d) + '"').join(',') + ']';
    const agg = _agg(w);
    const [picked, chg_mu] = _picked(w, agg);
    const rows = _per_sql(w, picked);
    const [dim_label, dim_unit, dim_div] = [new Map(), new Map(), new Map()];
    for ([code, , label, unit, div] of _DIMS) {
      dim_label.set(code, label);
      dim_unit.set(code, unit);
      dim_div.set(code, div);
    }
    const seen_sqls = new Map();
    /* sql_sys: the schema in the most recent window that has the statement */
    const schemas = new Map();
    for (const [, rows] of agg) {
      for (const [sid, r] of rows) {
        if (!schemas.has(sid)) {
          schemas.set(sid, r.schema);
        }
      }
    }
    const flip_sqls = new Map();
    const sys_sqls = new Map();
    const [sql_dim_seen, sql_dim_top3] = [new Map(), new Map()];
    const sql_elapsed_cur = new Map();
    const [dim_sqls_json, dim_sqls_kept, dim_sqls_total, dim_seen] = [new Map(), new Map(), new Map(), []];
    const dim_sqls_swap = new Map();
    let cur_dim = null;
    const tl_rows = [];
    let ls = null;
    /* plan 040: the statement the row text is about */
    let news = '';
    let panel_on = false;
    /* tsv_close(): the table / details of cur_dim, its view (or, for
       Biggest change / Executions / Per-exec regression, its panel); a
       total ranking of the four metric tabs not followed by its own
       per-execution ranking gets the empty Top per execution view, and that
       view ends the panel.  Right after a total view the swap is applied to
       its table (AWR_topsqlSync(table)). */
    function close_dim(nxt) {
      if (cur_dim == null) {
        return;
      }
      put('</tbody></table></details></div>');
      if (cur_dim in _PE_OF) {
        put('<script>if(window.AWR_topsqlSync)AWR_topsqlSync(document.getElementById("topsql-detail-' + cur_dim + '"));</script>');
        if (nxt == null || nxt !== cur_dim + '_PE') {
          put(_tsv_empty_view(at(dim_label, cur_dim)) + '</div>');
        }
      } else if (_TOTAL_OF.has(cur_dim)) {
        put('</div>');
      }
    }
    for (s of rows) {
      dim = s.dim;
      if (cur_dim !== dim) {
        close_dim(dim);
        const is_rank = _TOTAL_OF.has(dim);
        /* only the four TOTAL metric dims carry the swap (never a *_PE
           dimension, CHANGE, EXEC or PEREXEC) */
        swap_dim = dim in _SWAP_UNIT;
        cur_dim = dim;
        dim_seen.push(dim);
        dim_sqls_json.set(dim, null);
        dim_sqls_kept.set(dim, 0);
        dim_sqls_total.set(dim, 0);
        if (swap_dim) {
          dim_sqls_swap.set(dim, null);
        }
        /* the first emitted tabpanel is the open one */
        if (!is_rank) {
          put('<div class="tabpanel' + (panel_on ? '' : ' on') + '" data-tabs="topsql" data-t="' + dim + '" role="tabpanel"' + ' aria-labelledby="tab-topsql-' + dim + '">');
          panel_on = true;
          /* Values: Total | Per execution | Top per execution in every
             panel, its buttons painted by the script after it */
          put(_tsv_switch(dim));
          put('<script>if(window.AWR_topsqlSync)AWR_topsqlSync();</script>');
          if (swap_dim) {
            put('<div class="tsv-view" data-val="total">');
          } else {
            put(_tsv_note(dim));
          }
        } else {
          put('<div class="tsv-view" data-val="pe-rank">');
        }
        put('<h3>' + dim_label.get(dim) + '</h3>');
        if (is_rank) {
          put('<p class="tsv-rank-note">Top per execution: a different statement set from the Total view. Each window\'s top ' + String(top_n) + ' statements by value per completed execution (the window\'s value divided by its executions), ranked on their own. A statement with no completed execution in a window is not ranked in it; a dash means it is not in that window\'s top ' + String(top_n) + '.</p>');
        } else if (swap_dim) {
          /* shown by CSS in mode perexec only (the swap) */
          put('<p class="tsv-swap-note">Per execution: the same statements, still picked and ordered by the window total (the #n badges are ranks by total). Each value is that window\'s total divided by its executions; a dash is a window where the statement is not in the top ' + String(top_n) + ' or completed no execution.</p>');
        }
        put('<div class="topsql-toggle" data-topsql-target="' + dim + '"><span>Break down by:</span><button type="button" data-mode="sqls" class="active">SQL ID</button><button type="button" data-mode="schemas">Schema</button><button type="button" data-mode="modules">Module</button><button type="button" data-mode="actions">Action</button></div>');
        put('<div class="chart-wrap chart-medium" id="topsql-chart-' + dim + '"></div>');
        put('<details>');
        put('<summary>Detail table</summary>');
        /* one th per window through wg_buf (h.wg_lines)
           a Top per execution table is a second view of its tab (plan
           badges stay out of the section-header counts); a total metric
           table carries the swap (class tsv-tbl) */
        const header = ['<table id="topsql-detail-' + cur_dim + '"' + (is_rank ? ' data-nocount' : swap_dim ? ' class="tsv-tbl"' : '') + '><thead><tr><th>SQL ID</th><th class="num" title="plan_hash_value of the Current window&#39;s execution plan">Plan hash (Current)</th><th class="num" data-w="0"' + (swap_dim ? ' data-pe="Current (' + _SWAP_UNIT[dim] + ')"' : '') + '>Current (' + dim_unit.get(dim) + ')</th>'];
        for (k = 1; k <= weeks_back; k++) {
          header.push('<th class="num" data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + '</th>');
        }
        header.push('<th>SQL</th></tr></thead><tbody>');
        put(HL.wg_lines(header));
      }
      sid = s.sql_id;
      div = dim_div.get(dim);
      seen_sqls.set(sid, true);
      if (_RANK_DIMS.includes(dim) || _TOTAL_OF.has(dim)) {
        sql_dim_seen.set(sid + '|' + dim, 'Y');
        if (s.cur_rnk != null && s.cur_rnk <= 3) {
          sql_dim_top3.set(sid + '|' + dim, 'Y');
        }
      }
      if (dim === 'ELAPSED') {
        sql_elapsed_cur.set(sid, s.cur_val != null ? s.cur_val : 0);
      }
      const schema = schemas.get(sid);
      const is_sys = is_oracle_schema(schema);
      sys_sqls.set(sid, is_sys === 'Y');
      let plan_flip = false;
      const cur_phv = s.cur_phv;
      if (cur_phv != null) {
        for (k = 1; k <= weeks_back; k++) {
          p = s.phvs[k];
          if (p != null && p !== cur_phv) {
            plan_flip = true;
            break;
          }
        }
      }
      if (plan_flip) {
        flip_sqls.set(sid, true);
      }
      new_entry = '{"sql_id":"' + sid + '","cur":' + (s.cur_rnk == null ? 'null' : String(s.cur_rnk)) + ',"sys":' + (is_sys === 'Y' ? 'true' : 'false') + ',"vals":[' + _series(dim, s.vals, div) + ']}';
      /* executions of the statement in each window (agg join; None = AWR kept no row) */
      const execs = range(nweeks).map((k) => get((agg.get(k) ?? new Map()).get(sid) ?? new Map(), 'execs'));
      new_swap = swap_dim ? '[' + _chart_swap(s.vals, execs, div) + ']' : null;
      dim_sqls_total.set(dim, dim_sqls_total.get(dim) + 1);
      /* one keep decision for the entry and its per-execution twin */
      if (dim_sqls_json.get(dim) == null) {
        keep = true;
      } else {
        keep = dim_sqls_json.get(dim).length + new_entry.length + 1 <= _JSON_CAP;
        if (keep && swap_dim) {
          keep = dim_sqls_swap.get(dim).length + new_swap.length + 1 <= _JSON_CAP;
        }
      }
      if (keep) {
        if (dim_sqls_json.get(dim) == null) {
          dim_sqls_json.set(dim, new_entry);
          if (swap_dim) {
            dim_sqls_swap.set(dim, new_swap);
          }
        } else {
          dim_sqls_json.set(dim, dim_sqls_json.get(dim) + (',' + new_entry));
          if (swap_dim) {
            dim_sqls_swap.set(dim, dim_sqls_swap.get(dim) + (',' + new_swap));
          }
        }
        dim_sqls_kept.set(dim, dim_sqls_kept.get(dim) + 1);
      }
      const cur_val = s.cur_val;
      const cur_scaled = cur_val == null ? null : cur_val / div;
      let row = '<tr id="' + anchor_id('sq-' + dim.toLowerCase().replaceAll('_', ''), sid) + '" data-sys="' + is_sys + '"><td class="mono"><a href="#sql-' + sid + '">' + sid + '</a>' + (plan_flip ? ' <span class="badge warn" title="Plan changed between current and a prior compared window">plan&#8593;</span>' : '') + '</td><td class="num mono">' + (cur_phv == null ? '&mdash;' : String(cur_phv)) + '</td><td class="num" data-w="0"' + fmt_num_title(cur_scaled) + '><b>' + (swap_dim && cur_val != null ? _tsv_span(fmt_num(cur_scaled), _pe_val(cur_scaled, execs[0]), 'Y') : fmt_num(cur_scaled)) + (s.cur_rnk != null ? ' <span class="badge info">#' + String(s.cur_rnk) + '</span>' : '') + '</b>';
      if (dim === 'CHANGE') {
        [mu, n_prior] = chg_mu.get(sid) ?? [null, 0];
        if (!n_prior) {
          row += ' <span class="d s-plain" title="no row in any prior valid window">new</span>';
        } else if (!mu) {
          row += ' <span class="d s-plain" title="0 s elapsed in every prior valid window">from 0</span>';
        } else {
          row += ' ' + HL.delta_span(cur_val, mu, null, 'Y');
        }
      }
      row += '</td>';
      /* the prior windows' cells, one wg_buf piece each (h.wg_lines) */
      const parts = [row];
      for (k = 1; k <= weeks_back; k++) {
        [v, r, p] = [s.vals[k], s.rnks[k], s.phvs[k]];
        if (v == null) {
          cell = '<td class="num" data-w="' + String(k) + '">&mdash;';
        } else {
          cell = '<td class="num" data-w="' + String(k) + '">' + (swap_dim ? _tsv_span(fmt_num(v / div), _pe_val(v / div, execs[k]), 'N') : fmt_num(v / div));
        }
        if (r != null) {
          cell += ' <span class="badge skip">#' + String(r) + '</span>';
        }
        if (p != null && cur_phv != null && p !== cur_phv) {
          cell += ' <span class="badge warn" title="Plan changed. Prior PHV ' + String(p) + '">plan&#8593;</span>';
        }
        parts.push(cell + '</td>');
      }
      const text_short = (w.sql_text(sid) || '').slice(0, 401);
      parts.push('<td class="mono sqltext">' + esc(text_short.slice(0, 400)) + (text_short.length > 400 ? '&hellip;' : '') + '</td></tr>');
      put(HL.wg_lines(parts));
      /* v1.6.0 Timeline: the SQL lane (first six of the elapsed ranking) */
      if (dim === 'ELAPSED' && tl_rows.length < 6) {
        const csv = HL.tl_csv(w, _chart_vals(s.vals, div));
        mu = HL.tl_mu(w, csv);
        const first = HL.tl_first(w, csv);
        gw = gl = null;
        let note = s.cur_rnk != null ? '#' + String(s.cur_rnk) + ' by elapsed' : 'not in the Current top ' + String(top_n);
        if (plan_flip) {
          gw = 0;
          gl = '<b class="glf gp" title="Plan changed: the Current plan_hash_value ' + String(cur_phv) + ' differs from a prior window\'s">&#9670;</b>';
          note = '<b>&#9670;</b> new plan';
        } else if (first != null) {
          gw = first;
          gl = '<b class="glf gn" title="First seen in the top ' + String(top_n) + ': ' + HL.wg_title(w, first) + '">&#10010;</b>';
          note = '<b>&#10010;</b> new ' + (first === 0 ? 'in Current' : HL.wg_date(w, first));
        }
        const txt = w.sql_text(sid) || '';
        if (tl_rows.length === 0) {
          if (s.cur_rnk == null) {
            ls = 'no statement in the Current top ' + String(top_n);
          } else {
            news = 'sql:' + sid;
            ls = '<code>' + sid + '</code> #' + String(s.cur_rnk) + ' by elapsed' + (mu != null ? ', ' + HL.delta_span(HL.tl_val(w, csv, 0), mu, null, 'Y') : '') + (plan_flip ? ', new plan' : first != null ? ', new ' + (first === 0 ? 'in Current' : HL.wg_date(w, first)) : '');
          }
        }
        tl_rows.push(HL.tl_bars(w, csv, mu, null, null, HL.tl_lab(HL.ent(sid, anchor_id('sq-elapsed', sid), 'sql'), esc(schema || '?') + ' <span class="sq">' + esc(txt.slice(0, 90)) + '</span>', esc(txt.slice(0, 300))), HL.tl_gutp(HL.tl_val(w, csv, 0), mu, note), 'tl-' + anchor_id('sq-elapsed', sid), 'q', sid, 's elapsed', gw, gl));
      }
    }
    /* the last dimension's table, view and panel */
    close_dim(null);
    /* no statement got slower (or no prior valid window): the script
       that drops the empty tab, lifted from the SQL */
    if (!dim_seen.includes('CHANGE')) {
      put(iter(L).filter(([t]) => t.startsWith('<script>(function(){var c=document.getElementById("tab-topsql-CHANGE")')).map(([t]) => t)[0] ?? null);
    }
    /* a note's link to a tab or panel this report does not have is plain text */
    if (panel_on) {
      [block] = _slice(L, '<script>(function(){ /* Top SQL: notes link only to tabs that exist */', '})();</script>');
      o.push(...block);
    }
    for ([i, r] of enumerate(tl_rows, 1)) {
      put((i === 1 ? HL.tl_open('sql') : '') + r + (i === tl_rows.length ? HL.tl_close() : ''));
    }
    /* second pass: group breakdowns ----------------------------------- */
    const [grp_json, grp_kept, grp_total] = [new Map(), new Map(), new Map()];
    const grp_swap = new Map();
    for (const sc of _group_rows(w, agg)) {
      const gv = sc.grp_value;
      swap_dim = sc.dim in _SWAP_UNIT;
      new_entry = '{"name":"' + json_escape(gv) + '","cur":' + (sc.cur_rnk == null ? 'null' : String(sc.cur_rnk)) + ',"sys":' + (sc.grp_type === 'schema' && is_oracle_schema(gv) === 'Y' ? 'true' : 'false') + ',"vals":[' + _series(sc.dim, sc.vals, dim_div.get(sc.dim)) + ']}';
      const gkey = sc.dim + '|' + sc.grp_type;
      if (!grp_total.has(gkey)) {
        grp_total.set(gkey, 0);
        grp_kept.set(gkey, 0);
      }
      grp_total.set(gkey, grp_total.get(gkey) + 1);
      /* one keep decision for the entry and its per-execution twin */
      new_swap = swap_dim ? '[' + _chart_swap(sc.vals, sc.execs, dim_div.get(sc.dim)) + ']' : null;
      if ((grp_json.get(gkey) ?? null) == null) {
        keep = true;
      } else {
        keep = grp_json.get(gkey).length + new_entry.length + 1 <= _JSON_CAP;
        if (keep && swap_dim) {
          keep = grp_swap.get(gkey).length + new_swap.length + 1 <= _JSON_CAP;
        }
      }
      if (keep) {
        if ((grp_json.get(gkey) ?? null) == null) {
          grp_json.set(gkey, new_entry);
          if (swap_dim) {
            grp_swap.set(gkey, new_swap);
          }
        } else {
          grp_json.set(gkey, grp_json.get(gkey) + (',' + new_entry));
          if (swap_dim) {
            grp_swap.set(gkey, grp_swap.get(gkey) + (',' + new_swap));
          }
        }
        grp_kept.set(gkey, grp_kept.get(gkey) + 1);
      }
    }
    /* AWR_DATA.topSql + bump-chart script ------------------------------ */
    if (dim_seen.length > 0) {
      put('<script>(function(){');
      put(HL.wg_lines(['AWR_DATA.topSql={weeks:', weeks_json, ',weeksIso:', weeks_iso_json, ',topN:' + String(top_n) + ',dims:{']));
      /* PL/SQL INDEX BY VARCHAR2 iterates in key order */
      for ([i, dim] of enumerate(sorted(dim_seen))) {
        if (i) {
          put(',');
        }
        function cnt(tab, key) {
          return tab.has(key) ? String(tab.get(key)) : '0';
        }
        put('"' + dim + '":{"label":"' + dim_label.get(dim) + '","unit":"' + dim_unit.get(dim) + '","sqlsKept":' + String(dim_sqls_kept.get(dim)) + ',"sqlsTotal":' + String(dim_sqls_total.get(dim)) + ',"schemasKept":' + cnt(grp_kept, dim + '|schema') + ',"schemasTotal":' + cnt(grp_total, dim + '|schema') + ',"modulesKept":' + cnt(grp_kept, dim + '|module') + ',"modulesTotal":' + cnt(grp_total, dim + '|module') + ',"actionsKept":' + cnt(grp_kept, dim + '|action') + ',"actionsTotal":' + cnt(grp_total, dim + '|action') + (dim in _SWAP_UNIT ? ',"unitPe":"' + _SWAP_UNIT[dim] + '"' : '') + ',');
        const sw = dim in _SWAP_UNIT;
        put('"sqls":[' + (dim_sqls_json.get(dim) || '') + '],');
        if (sw) {
          put('"sqlsPe":[' + ((dim_sqls_swap.get(dim) ?? null) || '') + '],');
        }
        put('"schemas":[' + ((grp_json.get(dim + '|schema') ?? null) || '') + '],');
        if (sw) {
          put('"schemasPe":[' + ((grp_swap.get(dim + '|schema') ?? null) || '') + '],');
        }
        put('"modules":[' + ((grp_json.get(dim + '|module') ?? null) || '') + '],');
        if (sw) {
          put('"modulesPe":[' + ((grp_swap.get(dim + '|module') ?? null) || '') + '],');
        }
        put('"actions":[' + ((grp_json.get(dim + '|action') ?? null) || '') + (sw ? '],' : ']}'));
        if (sw) {
          put('"actionsPe":[' + ((grp_swap.get(dim + '|action') ?? null) || '') + ']}');
        }
      }
      [block, pos] = _slice(L, '}};', '})();</script>');
      o.push(...block);
    }
    /* cross-dim plan-change rollup -------------------------------------- */
    if (seen_sqls.size > 0) {
      if (flip_sqls.size > 0) {
        put('<p style="margin-top:18px"><span class="badge warn">plan&#8593;</span> ' + String(flip_sqls.size) + ' of ' + String(seen_sqls.size) + ' top SQL had a plan_hash_value change between current and a prior compared window. Look for the <span class="badge warn">plan&#8593;</span> badges in the SQL ID column and the per-window cells above.</p>');
      } else {
        put('<p style="margin-top:18px"><span class="badge ok">plan stable</span> No plan_hash_value changes detected for any of the ' + String(len(seen_sqls)) + ' top SQL across the compared windows.</p>');
      }
    }
    /* per-SQL detail: pool table ---------------------------------------- */
    [block, pos] = _slice(L, '<h3 class="vw in-a">Per-SQL detail</h3>', '<table id="sql-pool" class="vw in-a">', undefined, true);
    o.push(...block);
    const order = sorted([...seen_sqls.keys()], (sid) => [-(sql_elapsed_cur.get(sid) ?? 0), sid]);
    for ([idx, sid] of enumerate(order, 1)) {
      const d = w.sql_info(sid);
      ({ first: first_seen, last: last_seen, plans: phv_count, execs: total_exec, snaps: total_snap, schema: parsing_schema, module: last_module, action: last_action,
        opt: last_opt_mode, modules: module_distinct, sig: force_sig, profile: sql_profile } = d);
      const text = w.sql_text(sid);
      if (text == null) {
        [vlen, snip] = [0, '(text not in DBA_HIST_SQLTEXT)'];
      } else {
        [vlen, snip] = [w.sql_len(sid), text.slice(0, 8000)];
      }
      put('<tr class="sql-row" id="sql-' + sid + '"' + ' data-sys="' + (sys_sqls.get(sid) ?? null ? 'Y' : 'N') + '"' + (idx > 8 ? ' data-tail="Y" hidden' : '') + '>');
      put('<td class="mono sqlid-cell"><span id="sqlid-' + sid + '">' + sid + '</span> <button type="button" class="copy-btn" data-copy="#sqlid-' + sid + '">&#10687;</button><span class="xlinks"><a class="xlink" href="#ash-card-' + sid + '" title="ASH breakdown of this SQL" onclick="event.stopPropagation()">ASH</a><a class="xlink" href="#sm-' + sid + '" title="SQL Monitor row for this SQL" onclick="event.stopPropagation()">MON</a></span></td>');
      let chips = '';
      for ([letter, dim] of [['E', 'ELAPSED'], ['C', 'CPU'], ['G', 'GETS'], ['R', 'PREADS'], ['X', 'EXEC']]) {
        key = sid + '|' + dim;
        if (sql_dim_seen.has(key)) {
          chips += '<span class="chip' + (sql_dim_top3.has(key) ? ' on' : '') + '" title="' + dim + '">' + letter + '</span>';
        }
      }
      /* P: the one chip of the four per-execution rankings (names them in the
         tooltip, solid when in a Current top 3 of any of them) */
      let [pe_names, pe_on] = [[], false];
      for ([metric, dim] of [['elapsed', 'ELAPSED_PE'], ['CPU', 'CPU_PE'], ['gets', 'GETS_PE'], ['reads', 'PREADS_PE']]) {
        key = sid + '|' + dim;
        if (sql_dim_seen.has(key)) {
          pe_names.push(metric);
          if (sql_dim_top3.has(key)) {
            pe_on = true;
          }
        }
      }
      if (pe_names.length > 0) {
        chips += '<span class="chip' + (pe_on ? ' on' : '') + '" title="in a per-execution ranking: ' + pe_names.join(', ') + '">P</span>';
      }
      put('<td>' + chips + '</td>');
      put('<td class="mono">' + (parsing_schema == null ? '&mdash;' : esc(parsing_schema)) + '</td><td class="num">' + String(phv_count || 0) + ((phv_count || 0) > 2 ? ' <span class="badge warn">plan flip</span>' : '') + '</td><td class="num">' + fmt_int(total_exec || 0) + '</td><td class="num">' + fmt_int(total_snap || 0) + '</td><td>' + (first_seen != null ? first_seen : '?') + '</td><td class="mono sqltext">' + esc((snip || '').slice(0, 90)) + ((snip || '').length > 90 ? '&hellip;' : '') + '</td>');
      put('</tr>');
      put('<tr class="sql-detail" data-sql="' + sid + '" hidden><td colspan="8">');
      const dash = '<span class="muted">&mdash;</span>';
      put('<dl class="sql-meta"><dt>Parsing schema</dt><dd class="mono">' + (parsing_schema == null ? dash : esc(parsing_schema)) + '</dd><dt>Module</dt><dd>' + (last_module == null ? dash : esc(last_module) + (module_distinct > 1 ? ' <span class="muted">(' + String(module_distinct) + ' distinct seen)</span>' : '')) + '</dd><dt>Action</dt><dd>' + (last_action == null ? dash : esc(last_action)) + '</dd><dt>Optimizer mode</dt><dd class="mono">' + (last_opt_mode == null ? dash : esc(last_opt_mode)) + '</dd><dt>Force-match sig</dt><dd class="mono">' + (!force_sig || force_sig === '0' ? dash : String(force_sig)) + '</dd><dt>SQL profile</dt><dd>' + (sql_profile == null ? dash : esc(sql_profile)) + '</dd><dt>Text length</dt><dd>' + (!vlen ? dash : to_char_fixed(vlen, 0, true) + ' chars') + '</dd></dl>');
      /* Compared windows: the statement in every compared window, from the
         agg numbers (no further read) */
      o.push(..._windows_table(w, sid, agg));
      /* Per-plan summary + chart over the whole AWR retention; any statement
         with a SQLSTAT row.  One with no non-zero plan shows its plan-0 rows
         as a single "no plan" plan. */
      if ((total_snap || 0) > 0) {
        put('<h4 class="sqd-h">Whole AWR retention, by plan</h4><p class="sqd-sub">Every snapshot AWR still holds for this statement; the compared windows are marked in the chart.</p>');
        put('<table id="phv-summary-' + sid + '"><thead><tr><th class="num" title="plan_hash_value">Plan hash</th><th>First seen</th><th>Last seen</th><th class="num">Snapshots</th><th class="num">Executions</th><th class="num">Avg s/exec</th><th class="num">Avg gets/exec</th></tr></thead><tbody>');
        for (const b of w.sql_plans(sid).filter((p) => p.phv > 0 || phv_count === 0)) {
          phv = b.phv;
          put('<tr><td class="num mono">' + (phv ? String(phv) : '<span class="sqd-mu" title="No plan hash: a PL/SQL call, or another statement without an execution plan">no plan</span>') + '</td><td>' + b.first + '</td><td>' + b.last + '</td><td class="num">' + fmt_int(b.snaps) + '</td><td class="num">' + fmt_int(b.execs) + '</td><td class="num">' + (b.execs > 0 ? fmt_num(b.ela / b.execs / 1000000) : '&mdash;') + '</td><td class="num">' + (b.execs > 0 ? fmt_num(b.gets / b.execs) : '&mdash;') + '</td></tr>');
        }
        put('</tbody></table>');
        put('<div class="chart-wrap chart-medium" id="sqltl-' + sid + '"></div>');
        const pp = _plan_points(w, sid, phv_count);
        if (pp != null) {
          const [t0s, plines, plist] = pp;
          put('<script>AWR_DATA.sqlDetails["' + sid + '"]={t0:"' + t0s + '",p:[');
          for (const ln of plines) {
            put(ln);
          }
          put('],phv:[' + plist + ']};</script>');
        }
      }
      put('<pre class="sql">' + esc(snip) + (vlen > 8000 ? '\n... (truncated, ' + String(vlen) + ' chars total)' : '') + '</pre>');
      put('</td></tr>');
    }
    put('</tbody></table>');
    if (seen_sqls.size > 8) {
      const n_more = seen_sqls.size - 8;
      put('<span class="expander vw in-a" data-for="sql-pool" data-n="' + String(n_more) + '" data-noun="more statements">&#9656; Show ' + String(n_more) + ' more statements</span>');
    }
    /* per-SQL timeline init, sql-pool row toggle, hash navigation --------
       timeline init */
    [block, pos] = _slice(L, '<script>(function(){', '})();</script>', pos);
    o.push(...block);
    /* row toggle */
    [block, pos] = _slice(L, '<script>(function(){', '})();</script>', pos);
    o.push(...block);
    /* hash nav */
    [block, pos] = _slice(L, '<script>(function(){', '})();</script>', pos);
    o.push(...block);
    put(HL.lib_ls('topsql', ls || 'no SQL captured in the compared windows') + HL.lib_news('topsql', news) + '</section>');
    put('<!-- AWR-SECTION: 06_top_sql END -->');
    return o.join('\n');
  }
  return { _agg, _picked, _split_block, emit };
})();

/* sql/18_sqlmon.sql: SQL Monitor summaries and the execution scatter.  The
chart script is the section's own text (12_literals.js); only its data line is
written here. */
mods.s18_sqlmon = (function () {
  const { band_head, esc, fmt_int, fmt_num, fmt_num_title, is_oracle_schema, json_escape, mean_sd, num6, ora_round, score_cells, to_char_fixed, to_char_int, ts_min, ts_sec, z_and_pct } = HL;
  const SQL_FILE = 'sql/18_sqlmon.sql';
  const FLOOR_US = 1000000;
  const SCATTER_CAP = 3000;
  const _less = (a, b) => a != null && b != null && a < b;
  /* MAX(): nulls left out */
  const _max = (xs) => max_by(xs.filter((x) => x != null), null, null);
  function _nvl0(x) {
    return x == null ? 0 : x;
  }
  /* Distinct non-zero plan_hash values among ms, most frequent first,
     capped at 5 with a trailing ellipsis -- mirrors the SQL's
     window_plan_agg CTE (feeds the per-window 'Plan hash(es)' cell). */
  function _plan_list(ms) {
    const cnt = new Map();
    for (const m of ms) {
      if (m.plan_hash !== 0) {
        cnt.set(m.plan_hash, (cnt.get(m.plan_hash) ?? 0) + 1);
      }
    }
    if (cnt.size === 0) {
      return null;
    }
    const ordered = sorted([...cnt.keys()], (ph) => [-cnt.get(ph), ph]);
    const shown = ordered.slice(0, 5);
    let s = shown.map((ph) => String(ph)).join(' ');
    if (ordered.length > 5) {
      s += '&hellip;';
    }
    return s;
  }
  /* Plan hash of the Current window's slowest execution that has one. */
  function _cur_plan(rows) {
    const cur = rows.filter(([m, off]) => off === 0 && m.plan_hash !== 0).map(([m, off]) => m);
    return cur.length > 0 ? min_by(cur, (m) => [-m.elapsed_us, m.report_id]).plan_hash : null;
  }
  /* Most-frequent non-zero plan_hash across the prior VALID windows;
     tie -> the one with the most recent exec_start. */
  function _prior_plan(rows) {
    const cnt = new Map();
    const last_ts = new Map();
    for (const [m, off] of rows) {
      if (off != null && off > 0 && m.plan_hash !== 0) {
        cnt.set(m.plan_hash, (cnt.get(m.plan_hash) ?? 0) + 1);
        last_ts.set(m.plan_hash, Math.max(last_ts.get(m.plan_hash) ?? m.exec_start, m.exec_start));
      }
    }
    if (cnt.size === 0) {
      return null;
    }
    return max_by([...cnt.keys()], (ph) => [cnt.get(ph), last_ts.get(ph)]);
  }
  function _drill_sql(rid) {
    return 'SELECT DBMS_AUTO_REPORT.REPORT_REPOSITORY_DETAIL(rid=>' + String(rid) + ', type=>\'ACTIVE\') FROM dual;';
  }
  function _a_mean(a) {
    return a.length > 0 ? sum(a) / a.length : null;
  }
  /* sample standard deviation (n - 1), None below two values */
  function _a_sd(a, mu) {
    if (a.length < 2) {
      return null;
    }
    return Math.sqrt(fsum(a.map((x) => (x - mu) * (x - mu))) / (a.length - 1));
  }
  function _pc_ev(dt, idt, de, cur, mu, sd, bucket, plain, band = 'Y') {
    return '<div class="evr"><dt>' + dt + '</dt><dd><span class="id txt">' + HL.nbu(idt) + '</span><span class="de">' + HL.nbu(de) + '</span></dd>' + '<div class="m"' + (plain === 'Y' ? ' title="Ranked, not scored"' : '') + '>' + HL.delta_span(cur, mu, bucket, plain) + (band === 'Y' ? HL.band_span(HL.band_z(cur, mu, sd), bucket, 'sm', 'N', 10) : '') + '</div></div>';
  }
  /* Twin of 18's plan-change card block (What changed around it). */
  function _plan_card(w, put, c) {
    let _cpu, _gets, _io, _rws, c_cur, cpu, e_cur, ela, execs, g_cur, gets, io, k, rise, rws, t_cur, x_ce, x_ci, x_cr, x_cx, x_pe, x_pi, x_pr, x_px;
    const [sid, cid] = [c.sql_id, 'f-plan-' + c.sql_id];
    /* one bounded DBA_HIST_SQLSTAT read over the VALID windows (06's join) */
    const rows = new Map();
    for (const win of w.windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const x = m.sql.get(sid) ?? null;
      if (x == null) {
        continue;
      }
      rows.set(win.week_offset, [ora_round(x.elapsed_us, 0) / 1000000, ora_round(x.cpu_us, 0) / 1000000, ora_round(x.execs, 0), ora_round(x.gets, 0), ora_round(x.iowait_us, 0) / 1000000, ora_round(x.rows, 0)]);
    }
    /* plan 044: rows per run and the I/O share of the per-run rise (totals
       over executions: Current, and the prior windows with a row summed) */
    x_ce = x_cx = x_ci = x_cr = null;
    x_pe = x_px = x_pi = x_pr = 0;
    for (k of sorted([...rows.keys()])) {
      [ela, _cpu, execs, _gets, io, rws] = rows.get(k);
      if (k === 0) {
        [x_ce, x_cx, x_ci, x_cr] = [ela, execs, io, rws];
      } else {
        x_pe += ela;
        x_px += execs;
        x_pi += io;
        x_pr += rws;
      }
    }
    let pairs = new Map();
    const [ea, ca, ga, ta] = [[], [], [], []];
    e_cur = c_cur = g_cur = t_cur = null;
    for (k of sorted([...rows.keys()])) {
      [ela, cpu, execs, gets, _io, _rws] = rows.get(k);
      pairs.set(k, ela);
      if (k === 0) {
        [e_cur, c_cur] = [ela, cpu];
        if (execs > 0) {
          [g_cur, t_cur] = [gets / execs, ela * 1000 / execs];
        }
      } else {
        ea.push(ela);
        ca.push(cpu);
        if (execs > 0) {
          ga.push(gets / execs);
          ta.push(ela * 1000 / execs);
        }
      }
    }
    let e_mu = _a_mean(ea);
    let e_sd = e_mu != null ? _a_sd(ea, e_mu) : null;
    const c_mu = _a_mean(ca);
    const c_sd = c_mu != null ? _a_sd(ca, c_mu) : null;
    const g_mu = _a_mean(ga);
    const t_mu = _a_mean(ta);
    let src = 'sqlstat';
    if (e_cur == null) {
      src = 'sqlmon';
      pairs = new Map(enumerate(iter(at(c, 'cells'))).filter(([k, cc]) => cc != null).map(([k, cc]) => [k, at(cc, 'max_elapsed_s')]));
      [e_cur, e_mu, e_sd] = [at(c, 'cur_val'), at(c, 'mu'), at(c, 'sd')];
    }
    const z = HL.band_z(c.cur_val, c.mu, c.sd);
    const b = HL.policy_bucket('SQL', null, null, c.cur_val, c.mu, c.sd, c.n_prior);
    /* the plan step line, oldest first */
    let first = null;
    let prev = null;
    let cells = '';
    for (k = w.weeks_back; k > -1; k--) {
      const cc = c.cells[k];
      let ph = cc && cc.plan_list ? cc.plan_list.split(' ')[0] : null;
      if (ph == null) {
        ph = prev;
      }
      if (k === 0) {
        ph = String(c.cur_ph);
      }
      const start = ph != null && (prev == null || ph !== prev);
      if (ph === String(c.cur_ph) && (prev == null || prev !== ph)) {
        first = k;
      }
      if (ph == null) {
        cells += '<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '"></div>';
      } else {
        const lvl = ph === String(c.prior_ph) ? 'lo' : 'hi';
        rise = start && prev != null;
        cells += '<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '"><i class="st ' + lvl + (rise ? ' rise' : '') + '" aria-hidden="true"></i>' + (rise ? '<i class="nd" aria-hidden="true"></i>' : '') + (start || k === 0 ? '<span class="pv ' + lvl + '" title="plan hash ' + ph + '">' + ph + '</span>' : '') + '</div>';
      }
      prev = ph;
    }
    let ev = '';
    if (src === 'sqlstat' && g_cur != null && g_mu != null) {
      ev += _pc_ev('Per exec', fmt_num(g_cur) + ' gets, was ' + fmt_num(g_mu), Math.max(t_cur || 0, t_mu || 0) >= 1000 ? fmt_num(t_cur / 1000) + ' s, was ' + fmt_num(t_mu / 1000) + ' s' : fmt_num(t_cur) + ' ms, was ' + fmt_num(t_mu) + ' ms', g_cur, g_mu, null, null, 'Y', 'N');
    }
    if (src === 'sqlstat' && x_cx != null && x_cx > 0 && x_px > 0) {
      rise = x_ce / x_cx - x_pe / x_px;
      const rr = x_pr > 0 ? x_cr / x_cx / (x_pr / x_px) : null;
      const sh = rise > 0 ? ora_round((x_ci / x_cx - x_pi / x_px) / rise * 100, 0) : null;
      ev += _pc_ev('Rows, I/O', 'rows per run ' + (rr == null ? fmt_num(x_cr / x_cx) : '&times;' + HL.to_char_fixed(rr, 1)), sh != null ? 'I/O wait is ' + (sh < 0 ? '&minus;' : '') + String(Math.trunc(Math.abs(sh))) + '% of the per-run rise' : 'per-run time did not rise', x_cr / x_cx, x_pr / x_px, null, null, 'Y', 'N');
    }
    ev += _pc_ev(HL.ent('SQL Monitor', HL.anchor_id('sm', sid), 'sql'), 'max ' + HL.fmt_dur(c.cur_val), 'normal ' + HL.fmt_dur(c.mu), c.cur_val, c.mu, c.sd, b, 'N');
    if (src === 'sqlstat' && c_mu != null) {
      const wait = e_mu != null && e_cur > e_mu && (c_cur || 0) - c_mu <= 0.1 * (e_cur - e_mu);
      ev += _pc_ev('CPU', HL.fmt_dur(c_cur), 'normal ' + HL.fmt_dur(c_mu) + (wait ? '; the rise is wait' : ''), c_cur, c_mu, c_sd, null, 'Y');
    }
    /* data-ph0 / data-ph1 = the transition this card shows (17 links and
       moves it under the I/O card only when it cites the same) */
    put('<article class="panel fc chg" id="' + cid + '" data-ph0="' + String(c.prior_ph) + '" data-ph1="' + String(c.cur_ph) + '" aria-labelledby="' + cid + '-h" hidden>' + '<header class="fc-h"><div class="fc-k"><span class="sv" title="SQL Monitor, #' + String(c.rnk) + ' by Current-window max elapsed"><b class="gk">&#9670;</b>Plan change</span></div>' + '<div class="fc-band" title="SQL Monitor max elapsed, z ' + HL.band_ztxt(z) + ' against the prior normal">' + HL.band_span(z, b, 'lg', 'N', 10) + '<span class="bd-ax" aria-hidden="true"><em style="--x:.167">&minus;2</em>' + '<em style="--x:.333">0</em><em style="--x:.500">+2</em>' + '<em style="--x:.583">+3</em><em class="end" style="--x:1">+8&sigma;</em></span>' + '</div></header>');
    put('<h3 id="' + cid + '-h">' + HL.ent('<code>' + sid + '</code>', HL.anchor_id('sq-elapsed', sid), 'sql') + ' new plan' + (first != null && first > 0 ? ' since ' + HL.wg_date(w, first) : '') + (first != null && first < w.weeks_back ? '<span data-mk-at="' + String(first) + '" data-mk-pre=" after " hidden></span>' : '') + '</h3>');
    put('<div class="fc-b"><div class="fc-main">' + '<p class="whereln" title="plan ' + String(c.prior_ph) + ' &rarr; ' + String(c.cur_ph) + '">' + esc(c.usr != null ? c.usr : '?') + ' &middot; ' + esc(c.modl != null ? c.modl : '?') + '</p>' + '<div class="big"><span class="v">' + HL.fmt_dur(e_cur) + '</span>' + '<span class="u">' + (src === 'sqlstat' ? 'elapsed' : 'max elapsed (SQL Monitor)') + '</span>' + '<span class="nrm" title="prior mean ' + HL.fmt_dur(e_mu) + '">normal ' + HL.fv_range(e_mu, e_sd, 'dur') + '</span></div>');
    put('<div class="wg bare hov qf"' + HL.wg_attr(w) + '>' + HL.wg_flags(true) + HL.wg_bars(w, pairs, 1, e_mu, e_sd, null, undefined, undefined, undefined, undefined, 'dur'));
    put('<div class="r p" data-name="Plan hash" role="row">' + cells + '</div>' + HL.wg_dates(w, true) + '</div></div>');
    put('<dl class="ev">' + ev + '</dl></div>');
    /* plan 033: what a plan change usually means, and both plans */
    put(HL.hint_block('PLAN', cid, c.prior_ph != null && c.cur_ph != null ? HL.hint_fill(HL.HINT_SQL.PLAN, w.dbid, null, null, 0, sid, c.prior_ph, c.cur_ph, undefined, undefined, undefined, w.dbid_list) : null));
    put('<footer class="fc-f"><a class="jump" href="#timeline" data-tl="tl-' + HL.anchor_id('sm', sid) + '">Timeline &rarr;</a>' + '<span class="evl"><a href="#topsql">Top SQL</a><a href="#sqlmon">SQL Monitor</a></span>' + '</footer></article>');
    put('<script>(function(){var s=document.getElementById("changes-slot"),' + 'c=document.getElementById("' + cid + '");if(!s||!c)return;s.appendChild(c);c.hidden=false;' + 'var x=document.getElementById("s-changes");if(x)x.hidden=false;})();</script>');
  }
  function emit(w) {
    let _, c, cells, cur, dop, er, io, k, m, me, med, ms, n_dop, n_err, n_pchg, n_s, nocur_cnt, off, pl, plancell, rnk, rows, sid, tail, tail_cnt;
    const L = [];
    const put = (x) => L.push(x);
    const top_n = w.top_n;
    const weeks_back = w.weeks_back;
    put('<!-- AWR-SECTION: 18_sqlmon BEGIN -->');
    if (w.meta.sqlmon === 'N') { put('<!-- AWR-SECTION: 18_sqlmon END -->'); return L.join('\n') + '\n'; }
    put('<section id="sqlmon" class="vw in-s in-a lib" style="--os:2"><h2>SQL Monitor<small class="h2sub">Captured executions per statement; a sample, not every execution</small></h2>');
    /* -- span (windows_rollup MIN/MAX) -------------------------------- */
    const span_start = min_by(w.windows.map((x) => x.win_start_ts));
    const span_end = max_by(w.windows.map((x) => x.win_end_ts));
    const execs = w.monexecs();
    const raw_total = execs.length;
    if (raw_total === 0) {
      put('<p style="font-size:12px;color:var(--muted)">No SQL Monitor reports persisted in the compared windows (' + ts_min(span_start) + ' &rarr; ' + ts_min(span_end) + ').</p>' + HL.lib_ls('sqlmon', 'nothing persisted in the compared windows') + '</section>');
      put('<!-- AWR-SECTION: 18_sqlmon END -->');
      return iter(L).join('\n') + '\n';
    }
    const wo = execs.flatMap((m) => w.offsets_of(m.exec_start).map((off) => [m, off]));
    const by_sql = new Map();
    for ([m, off] of wo) {
      setdefault(by_sql, m.sql_id, []).push([m, off]);
    }
    /* sqlid_span_stats / included / new_flag */
    const cur_start = min_by(w.windows.filter((x) => x.week_offset === 0).map((x) => x.win_start_ts));
    const stats = new Map();
    for ([sid, rows] of by_sql) {
      ms = rows.map(([m]) => m);
      const last_at = max_by(ms.map((m) => m.exec_start)), last = ms.filter((m) => m.exec_start === last_at);
      stats.set(sid, { has_long: Math.trunc(ms.some((m) => _nvl0(m.elapsed_us) >= FLOOR_US)), has_error: Math.trunc(ms.some((m) => m.status === 'DONE (ERROR)')), distinct_plans: new Set(ms.filter((m) => m.plan_hash !== 0).map((m) => m.plan_hash)).size, has_downgrade: Math.trunc(ms.some((m) => _less(m.px_alloc, m.px_req))), total_execs: ms.length, span_max_all: max_by(ms.map((m) => _nvl0(m.elapsed_us))) / 1000000, last_username: _max(last.map((m) => m.username)), last_module: _max(last.map((m) => m.module)), is_new: rows.some(([, off]) => off === 0) && !(rows.some(([m]) => m.exec_start < cur_start)) ? 'Y' : 'N' });
    }
    const included = [...stats].filter(([sid, st]) => st.has_long === 1 || at(st, 'has_error') === 1 || at(st, 'distinct_plans') > 1).map(([sid, st]) => sid);
    /* per_window (valid windows only) -> grid -> pivoted */
    const per_window = new TMap();
    for (sid of included) {
      for ([m, off] of by_sql.get(sid)) {
        if (off == null) {
          continue;
        }
        setdefault(per_window, [sid, off], []).push(m);
      }
    }
    const grid = new TMap();
    for (sid of included) {
      for (k = 0; k <= weeks_back; k++) {
        ms = per_window.get([sid, k]) ?? null;
        if (!has(ms)) {
          grid.set([sid, k], null);
          continue;
        }
        const el = ms.map((m) => _nvl0(m.elapsed_us));
        grid.set([sid, k], { n: ms.length, max_elapsed_s: max_by(el) / 1000000, median_elapsed_s: HL.ora_round(median(el), 1) / 1000000, max_io_bytes: max_by(ms.map((m) => m.io)), max_px_req: _max(ms.map((m) => m.px_req)), max_px_alloc: _max(ms.map((m) => m.px_alloc)), plan_list: _plan_list(ms), err_cnt: ms.filter((m) => m.status === 'DONE (ERROR)').length });
      }
    }
    const pivot = new Map();
    for (sid of included) {
      cells = range(weeks_back + 1).map((k) => grid.get([sid, k]));
      if (cells.every((c) => c == null)) {
        /* LEFT JOIN pivoted: no per-window row at all */
        pivot.set(sid, null);
        continue;
      }
      cur = cells[0] ? cells[0].max_elapsed_s : null;
      const priors = cells.slice(1).filter((c) => c).map((c) => c.max_elapsed_s);
      const [mu, sd, n] = mean_sd(priors);
      pivot.set(sid, { cur_val: cur, mu: mu, sd: sd, n_prior: n });
    }
    /* cur_plan / prior_plan / plan_changed: the "Plan hash" column. */
    const [cur_plan_of, prior_plan_of, plan_changed_of] = [new Map(), new Map(), new Map()];
    for (sid of included) {
      cur_plan_of.set(sid, _cur_plan(by_sql.get(sid)));
      prior_plan_of.set(sid, _prior_plan(by_sql.get(sid)));
      plan_changed_of.set(sid, cur_plan_of.get(sid) != null && prior_plan_of.get(sid) != null && cur_plan_of.get(sid) !== prior_plan_of.get(sid) ? 'Y' : 'N');
    }
    function drill_id(sid) {
      const rows = by_sql.get(sid);
      const cur = rows.filter(([m, off]) => off === 0).map(([m, off]) => m);
      const pool = cur.length > 0 ? cur : rows.map(([m]) => m);
      return min_by(pool, (m) => [-_nvl0(m.elapsed_us), m.report_id]).report_id;
    }
    const ranked = sorted(included, (sid) => [pivot.get(sid) && pivot.get(sid).cur_val != null ? 0 : 1, -(pivot.get(sid) && pivot.get(sid).cur_val != null ? pivot.get(sid).cur_val : 0), -stats.get(sid).span_max_all, sid]);
    const sqlid_count = ranked.length;
    let shown_total = 0;
    tail_cnt = nocur_cnt = 0;
    /* -- per-statement comparison table --------------------------------- */
    if (ranked.length > 0) {
      put('<h3>Per-statement comparison (top ' + String(top_n) + ')</h3>');
      const header = '<thead><tr><th>SQL ID</th><th>User / module</th><th title="plan_hash_value of the slowest Current-window execution; prior = the most frequent plan in the prior compared windows">Plan hash</th><th class="num" data-w="0">Current max elapsed (s)</th>' + band_head() + '<th class="trend">Trend</th><th class="num">Prior mean (s)</th><th>Flags</th></tr></thead>';
      put('<table id="sqlmon-pool" data-nosort data-notools>' + header + '<tbody>');
    }
    let normal = false;
    const tl_rows = [];
    const pc = [];
    n_pchg = n_dop = n_err = 0;
    for ([rnk, sid] of enumerate(ranked, 1)) {
      const st = stats.get(sid);
      const p = pivot.get(sid) || { cur_val: null, mu: null, sd: null, n_prior: 0 };
      shown_total += st.total_execs;
      cells = range(weeks_back + 1).map((k) => grid.get([sid, k]));
      const spark = cells.slice().reverse().map((c) => c == null ? '' : num6(c.max_elapsed_s)).join(',');
      const plan_changed = plan_changed_of.get(sid);
      const [cur_plan, prior_plan] = [cur_plan_of.get(sid), prior_plan_of.get(sid)];
      let flags = '';
      if (plan_changed === 'Y') {
        flags += '<span class="chip" title="Current plan differs from the prior windows\' dominant plan">plan changed</span> ';
      } else if (st.distinct_plans > 1) {
        flags += '<span class="chip" title="more than one execution plan seen in the compared span">plan change</span> ';
      }
      if (st.has_downgrade === 1) {
        flags += '<span class="chip" title="an execution got fewer parallel servers than requested">DOP downgrade</span> ';
      }
      if (st.has_error === 1) {
        flags += '<span class="chip" title="at least one execution ended DONE (ERROR)">error</span> ';
      }
      if (st.is_new === 'Y') {
        flags += '<span class="chip" title="no captured execution anywhere in the span before the Current window">new</span> ';
      }
      if (plan_changed === 'Y') {
        plancell = '<span class="badge warn" title="plan changed vs. the prior windows\' dominant plan">plan changed</span> <s>' + String(prior_plan) + '</s> &rarr; <b>' + String(cur_plan) + '</b>';
      } else if (cur_plan != null) {
        plancell = String(cur_plan);
        if (st.distinct_plans > 1 && cur_plan === prior_plan) {
          plancell += ' <span class="badge note" title="another plan was also seen in the span">+other</span>';
        }
      } else if (prior_plan != null) {
        plancell = '<span style="color:var(--muted)">' + String(prior_plan) + '</span>';
      } else {
        plancell = '&mdash;';
      }
      if (p.cur_val != null && rnk <= top_n && (st.has_error === 1 || st.has_downgrade === 1) && !normal) {
        normal = true;
        put('<script>document.getElementById("sqlmon").classList.add("lopen");</script>');
      }
      if (p.cur_val != null) {
        n_pchg += plan_changed === 'Y';
        n_dop += st.has_downgrade === 1;
        n_err += st.has_error === 1;
      }
      const sysflag = is_oracle_schema(st.last_username);
      tail = rnk > top_n || p.cur_val == null ? ' data-tail="Y" hidden' : '';
      if (tail) {
        tail_cnt += 1;
        if (p.cur_val == null) {
          nocur_cnt += 1;
        }
      }
      /* display order (client-side, the script after the table): flagged
         statements first; the loop stays in rnk order (twin of 18's v_sk) */
      const sk = { large: '0', moderate: '1' }[HL.policy_bucket('SQL', null, null, p.cur_val, p.mu, p.sd, p.n_prior)] ?? '2';
      put('<tr id="sm-' + sid + '" data-sys="' + sysflag + '"' + (tail ? tail : ' data-sk="' + sk + '"') + '>' + '<td class="mono">' + sid + ' <a class="xlink" href="#sql-' + sid + '" title="This SQL in the Top SQL pool">&#8599; Top SQL</a></td>' + '<td>' + esc(st.last_username != null ? st.last_username : '?') + ' / ' + esc(st.last_module != null ? st.last_module : '?') + '</td>' + '<td class="mono">' + plancell + '</td>' + '<td class="num" data-w="0"' + fmt_num_title(p.cur_val) + '><b>' + fmt_num(p.cur_val) + '</b></td>' + score_cells(p.cur_val, p.mu, p.sd, p.n_prior) + '<td class="trend" data-spark="' + spark + '" data-spark-title="max elapsed (s), ' + sid + '"></td>' + '<td class="num">' + fmt_num(p.mu) + '</td>' + '<td>' + flags + '</td>' + '</tr>');
      put('<tr class="sqlmon-detail" data-sys="' + sysflag + '"' + tail + '><td colspan="11">');
      put('<details><summary>Per-window detail &amp; drill</summary>');
      put('<table data-notools><thead><tr><th>Window</th><th class="num">n</th><th class="num">Max elapsed (s)</th><th class="num">Median elapsed (s)</th><th class="num" title="largest read + write bytes of one execution">Max I/O (bytes)</th><th class="num" title="parallel servers requested / allocated (max per execution)">DOP req/alloc</th><th title="distinct plan_hash_values in the window, most frequent first">Plan hash(es)</th><th class="num" title="executions that ended DONE (ERROR)">Errors</th></tr></thead><tbody>');
      for (k = 0; k <= weeks_back; k++) {
        c = cells[k];
        const label = k === 0 ? 'Current' : '&minus;' + w.offset_labels[k - 1];
        if (c == null) {
          n_s = me = med = io = dop = pl = er = '&mdash;';
        } else {
          n_s = fmt_int(c.n);
          me = fmt_num(c.max_elapsed_s);
          med = fmt_num(c.median_elapsed_s);
          io = fmt_num(c.max_io_bytes);
          dop = c.max_px_req == null ? '&mdash;' : fmt_int(c.max_px_req) + '/' + fmt_int(c.max_px_alloc) + (_less(c.max_px_alloc, c.max_px_req) ? ' <span class="badge warn">downgrade</span>' : '');
          pl = c.plan_list ? c.plan_list : '&mdash;';
          er = c.err_cnt > 0 ? '<span class="badge crit">' + to_char_int(at(c, 'err_cnt')) + '</span>' : fmt_int(c.err_cnt);
        }
        put('<tr' + (k === 0 ? ' class="cur"' : '') + '>' + '<td data-w="' + String(k) + '">' + label + '</td>' + '<td class="num">' + n_s + '</td>' + '<td class="num">' + me + '</td>' + '<td class="num">' + med + '</td>' + '<td class="num">' + io + '</td>' + '<td class="num">' + dop + '</td>' + '<td class="mono">' + pl + '</td>' + '<td class="num">' + er + '</td>' + '</tr>');
      }
      put('</tbody></table>');
      put('<div class="codewrap" style="position:relative">');
      put('<button type="button" class="copy-btn" data-copy="#sqlmon-drill-' + sid + '">Copy</button>');
      put('<pre id="sqlmon-drill-' + sid + '" class="sql">' + esc(_drill_sql(drill_id(sid))) + '</pre></div>');
      put('</details></td></tr>');
      /* v1.6.0 Summary: buffer a plan-change card (emitted after the table) */
      if (plan_changed === 'Y' && p.cur_val != null && rnk <= top_n && pc.length < 3) {
        pc.push({ sql_id: sid, usr: st.last_username, modl: st.last_module, prior_ph: prior_plan, cur_ph: cur_plan, cur_val: p.cur_val, mu: p.mu, sd: p.sd, n_prior: p.n_prior, rnk: rnk, cells: cells });
      }
      /* v1.6.0 Timeline: max elapsed per window, scored like the table */
      if (p.cur_val != null && tl_rows.length < 3 && (plan_changed === 'Y' || st.has_downgrade === 1)) {
        const csv = HL.tl_csv(w, spark);
        const b = HL.policy_bucket('SQL', null, null, p.cur_val, p.mu, p.sd, p.n_prior);
        tl_rows.push(HL.tl_bars(w, csv, p.mu, p.sd, b, HL.tl_lab(HL.ent('SQL Monitor', HL.anchor_id('sm', sid), 'sql'), sid + ', max elapsed'), HL.tl_gut(p.cur_val, p.mu, p.sd, b, plan_changed === 'Y' ? '<span class="z"><b>&#9670;</b> new plan</span>' : '<span class="z"><b>&#9661;</b> DOP</span>'), 'tl-' + HL.anchor_id('sm', sid), 'q sub', sid + ', SQL Monitor max elapsed', 's', 0, plan_changed === 'Y' ? '<b class="glf gp" title="Plan changed: ' + String(prior_plan) + ' &rarr; ' + String(cur_plan) + '">&#9670;</b>' : '<b class="glf gd" title="DOP downgrade on a Current-window execution">&#9661;</b>', 'tl-' + HL.anchor_id('sq-elapsed', sid)));
      }
    }
    if (ranked.length > 0) {
      put('</tbody></table>');
      put(chrome.put_lines(chrome.sql_path(SQL_FILE)).filter(([t]) => t.startsWith('<script>(function(){var t=document.getElementById("sqlmon-pool")')).map(([t]) => t)[0] ?? null);
      if (tail_cnt > 0) {
        const noun = 'more statements' + (nocur_cnt > 0 ? ' (' + String(nocur_cnt) + ' without a Current-window execution)' : '');
        put('<span class="expander" data-for="sqlmon-pool" data-n="' + String(tail_cnt) + '" data-noun="' + noun + '">&#9656; Show ' + String(tail_cnt) + ' ' + noun + '</span>');
      }
      put('<p style="font-size:11px;color:var(--muted);margin:6px 0 0">' + fmt_int(raw_total) + ' execution' + (raw_total === 1 ? '' : 's') + ' captured in the compared span; ' + fmt_int(shown_total) + ' across ' + String(sqlid_count) + ' statement' + (sqlid_count === 1 ? '' : 's') + ' met the inclusion floor (elapsed &ge; 1&nbsp;s, an error, or more than one execution plan) and are shown above.</p>');
    } else {
      put('<p style="font-size:12px;color:var(--muted)">' + fmt_int(raw_total) + ' execution' + (raw_total === 1 ? '' : 's') + ' captured in the compared span, but none met the inclusion floor (elapsed &ge; 1&nbsp;s, an error, or more than one execution plan). The scatter below still plots every captured execution.</p>');
    }
    for (const [i, r] of enumerate(tl_rows, 1)) {
      put((i === 1 ? HL.tl_open('sql') : '') + r + (i === tl_rows.length ? HL.tl_close() : ''));
    }
    for (c of pc) {
      _plan_card(w, put, c);
    }
    /* -- execution scatter ------------------------------------------------ */
    put('<h3>Execution scatter (full compared span)</h3>');
    put('<p style="font-size:11px;color:var(--muted);margin:-4px 0 8px 0">Every captured execution, x = start time, y = elapsed (log scale). Points in the Current window are solid and outlined, the rest faded; diamond = error, triangle = a plan different from that sql_id\'s most common plan (both always solid); size grows with the requested DOP. Colored series are the top ' + String(top_n) + ' statements by Current-window max elapsed; grey = everything else.</p>');
    put('<div class="chart-wrap chart-medium" id="sqlmon-scatter"></div>');
    const windows_json = '[' + sorted(w.windows, (x) => -x.week_offset).map((x) => '["' + ts_min(x.win_start_ts) + '","' + ts_min(x.win_end_ts) + '","' + (x.week_offset === 0 ? 'current' : 'w-' + String(x.week_offset)) + '",' + (x.valid ? '"1"' : '"0"') + ']').join(',') + ']';
    const weeks_iso_json = '[' + sorted(w.windows, (x) => x.week_offset).map((x) => '"' + ts_min(x.win_start_ts) + '"').join(',') + ']';
    /* top-N sql_ids by Current-window max elapsed (same floor, recomputed) */
    const top = [];
    for (sid of included) {
      rows = by_sql.get(sid);
      cur = rows.filter(([m, off]) => off === 0).map(([m, off]) => _nvl0(m.elapsed_us));
      top.push([cur.length > 0 ? 0 : 1, -(cur.length > 0 ? max_by(cur) : 0), -max_by(rows.map(([m]) => _nvl0(m.elapsed_us))), sid]);
    }
    sort_by(top);
    const top_ids = top.slice(0, top_n).map((t) => t[3]);
    const top_ids_json = '[' + top_ids.map((s) => '"' + json_escape(s) + '"').join(',') + ']';
    /* mode plan per sql_id (most frequent non-zero plan, tie -> lowest hash) */
    const mode_plan = new Map();
    for ([sid, rows] of by_sql) {
      const cnt = new Map();
      for ([m] of rows) {
        if (m.plan_hash !== 0) {
          cnt.set(m.plan_hash, (cnt.get(m.plan_hash) ?? 0) + 1);
        }
      }
      if (cnt.size > 0) {
        mode_plan.set(sid, min_by([...cnt.keys()], (ph) => [-cnt.get(ph), ph]));
      }
    }
    const points_total = execs.length;
    /* the cap keeps executions that start inside a compared window first
       (nominal grid, half a second off the distance = [start, end), as the
       SQL's in_win), then the most recent */
    const g_end = w.target_end;
    const g_step = w.step_hours * 3600;
    const g_win = w.win_hours * 3600;
    function in_win(m) {
      return mod(g_end - m.exec_start - 0.5, g_step) < g_win ? 1 : 0;
    }
    const recent = sorted(execs, (m) => [in_win(m), m.exec_start, m.report_id], true).slice(0, SCATTER_CAP);
    sort_by(recent, (m) => [m.exec_start, m.report_id]);
    const pts = [];
    for (m of recent) {
      const mp = mode_plan.get(m.sql_id) ?? null;
      const pm = mp != null && m.plan_hash !== 0 && m.plan_hash !== mp ? 'Y' : 'N';
      pts.push('{"t":"' + ts_sec(m.exec_start) + '"' + ',"e":' + to_char_fixed(Math.max(_nvl0(m.elapsed_us) / 1000000, 0.0001), 4) + ',"id":"' + json_escape(m.sql_id) + '"' + ',"st":"' + json_escape(m.status != null ? m.status : '?') + '"' + ',"ph":' + String(m.plan_hash != null ? m.plan_hash : 0) + ',"dop":' + String(m.px_req != null ? m.px_req : 0) + ',"pm":"' + pm + '"}');
    }
    const points_shown = pts.length;
    const capped = points_total > SCATTER_CAP;
    /* script: lifted verbatim from the SQL (only the AWR_DATA line is dynamic) */
    const lines = chrome.put_lines(chrome.sql_path(SQL_FILE)).map(([t]) => t);
    const i0 = lines.indexOf('<script>(function(){');
    const i1 = lines.indexOf('})();</script>');
    put(lines[i0]);
    put('AWR_DATA.sqlmon = {spanStart:"' + ts_min(span_start) + '",spanEnd:"' + ts_min(span_end) + '",topIds:' + top_ids_json + ',windows:' + windows_json + ',weeksIso:' + weeks_iso_json + ',capped:' + (capped ? 'true' : 'false') + ',totalRaw:' + String(points_total) + ',shown:' + String(points_shown) + ',points:[');
    for (const chunk of chrome.put_clob_chunked(pts.join(','))) {
      put(chunk);
    }
    for (const t of lines.slice(i0 + 2, i1 + 1)) {
      if (!capped && (t.startsWith('var el0=document.getElementById("sqlmon-scatter")') || t.startsWith('if(el0){var note='))) {
        continue;
      }
      put(t);
    }
    tail = '';
    if (n_pchg + n_dop + n_err === 0) {
      tail = '; nothing unusual in Current';
    } else {
      tail = ';';
      if (n_pchg > 0) {
        tail += ' <b>' + String(n_pchg) + '</b> plan change' + (n_pchg === 1 ? '' : 's');
      }
      if (n_dop > 0) {
        tail += (n_pchg > 0 ? ',' : '') + ' <b>' + String(n_dop) + '</b> DOP downgrade' + (n_dop === 1 ? '' : 's');
      }
      if (n_err > 0) {
        tail += (n_pchg + n_dop > 0 ? ',' : '') + ' <b>' + String(n_err) + '</b> with errors';
      }
    }
    put(HL.lib_ls('sqlmon', fmt_int(raw_total) + ' captured execution' + (raw_total === 1 ? '' : 's') + tail) + '</section>');
    put('<!-- AWR-SECTION: 18_sqlmon END -->');
    return L.join('\n') + '\n';
  }
  return { SQL_FILE, FLOOR_US, SCATTER_CAP, _nvl0, _plan_list, _cur_plan, _prior_plan, _drill_sql, _a_mean, _a_sd, _pc_ev, _plan_card, emit };
})();

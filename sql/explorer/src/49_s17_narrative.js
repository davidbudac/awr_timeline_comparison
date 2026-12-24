/* sql/17_narrative.sql, the rule-based "What changed" lines.  R1 physical
reads moved large: ratio, top file, segment, statement; R2 bytes to client
against user calls, redo against commits; R3 parameters that differ from
Current; R4 skipped prior windows; R6-R9 SQL Monitor (plan change, DOP
downgrade, error, new).  Nothing to say: only the two section markers. */
mods.s17_narrative = (function () {
  const { ilog10 } = MD;
  const { esc, mean_sd, ora_round, to_char_trim, policy_bucket } = HL;
  const { _cur_plan, _prior_plan } = mods.s18_sqlmon;
  const _STATS = ['physical reads', 'bytes sent via SQL*Net to client', 'user calls', 'redo size', 'user commits'];
  /* 3 significant digits, FM999G999G999G990D999999 (dot decimal). */
  function fmt3(p) {
    if (p == null) {
      return '&mdash;';
    }
    if (p === 0) {
      return '0';
    }
    const v = ora_round(p, 2 - ilog10(p));
    return to_char_trim(v, 6, true);
  }
  function dirg(up) {
    return up ? '&#9650;' : '&#9660;';
  }
  function _off_lbl(w, k) {
    return '&minus;' + w.offset_labels[k - 1];
  }
  /* TO_CHAR(integer). */
  function _tc(n) {
    return String(Math.trunc(n));
  }
  class _Stats {
    constructor() {
      /* name -> (cur, mu, sd, n) */
      this.d = new Map();
    }
    has(p) {
      const r = this.d.get(p) ?? null;
      return r != null && r[0] != null && r[1] != null;
    }
    pctd(p) {
      if (!this.has(p)) {
        return null;
      }
      const [cur, mu] = [this.d.get(p)[0], this.d.get(p)[1]];
      if (mu === 0) {
        return null;
      }
      return (cur - mu) / Math.abs(mu) * 100;
    }
    ratio(p) {
      if (!this.has(p)) {
        return null;
      }
      const [cur, mu] = [this.d.get(p)[0], this.d.get(p)[1]];
      if (mu === 0) {
        return null;
      }
      return cur / mu;
    }
    /* section 07's bucket through the per-metric policy */
    big(p) {
      if (!this.has(p)) {
        return false;
      }
      const [cur, mu, sd, n] = this.d.get(p);
      return policy_bucket('LOAD', p, null, cur, mu, sd, n) === 'large';
    }
    went_up(p) {
      return this.has(p) && this.d.get(p)[0] >= this.d.get(p)[1];
    }
    numtxt(stat) {
      const r = this.ratio(stat);
      return dirg(this.went_up(stat)) + (r == null ? '' : ' &times;' + fmt3(r));
    }
    rng(stat, unit, scale = 1) {
      const [cur, mu] = [this.d.get(stat)[0], this.d.get(stat)[1]];
      return fmt3(mu * scale) + ' &rarr; ' + fmt3(cur * scale) + ' ' + unit;
    }
  }
  function pcttxt(p) {
    return dirg(p >= 0) + ' ' + fmt3(Math.abs(p)) + '%';
  }
  /* add_item(): one calm line for the verdict hero. */
  function item(label, num, sub, why, href, link, dup = null) {
    return '<li' + (dup ? ' data-dup="' + dup + '"' : '') + '><span class="hl">' + label + '</span>' + (num ? '<span class="hn">' + num + '</span>' : '') + (sub ? '<span class="hs">' + sub + '</span>' : '') + (why ? '<span class="hw">' + why + '</span>' : '') + (href ? '<a class="go" href="' + href + '">' + link + ' &rarr;</a>' : '') + '</li>';
  }
  function pill(href, n, txt, title = null) {
    return '<li><a href="' + href + '"' + (title ? ' title="' + title + '"' : '') + '><b>' + String(n) + '</b> ' + txt + '</a></li>';
  }
  function _collect_stats(w) {
    const st = new _Stats();
    const series = new Map();
    for (const s of _STATS) {
      series.set(s, w.window_series((m) => m.dur_sec > 0 && m.load.has(s) ? m.load.get(s) / m.dur_sec : null));
    }
    for (const [name, vals] of series) {
      const cur = vals[0];
      const [mu, sd, n] = mean_sd(vals.slice(1));
      if (cur == null && n === 0) {
        /* WHERE metric_value IS NOT NULL drops the group */
        continue;
      }
      st.d.set(name, [cur, mu, sd, n]);
    }
    return st;
  }
  /* Top data/temp file by MB read in the Current window + its prior mean. */
  function _r1_file(w) {
    let cur, d, fn, mu;
    /* filename -> {offset: read_mb} */
    const per_file = new Map(), files = w.deltas('file', ['rd', 'wr', 'brd', 'bwr'], (g) => g.join('\t'), true);
    for (const win of w.valid_windows) for (const x of files[win.week_offset].values()) {
      const m = setdefault(per_file, x[0][3], new Map());
      m.set(win.week_offset, (m.get(win.week_offset) ?? 0) + x[3] * x[0][5] / 1048576);
    }
    const rows = [];
    for ([fn, d] of per_file) {
      cur = d.get(0) ?? null;
      const prior = [...d].filter(([k, v]) => k > 0).map(([k, v]) => v);
      mu = prior.length > 0 ? sum(prior) / prior.length : null;
      if (cur != null && cur > 0) {
        rows.push([-cur, fn, cur, mu]);
      }
    }
    if (rows.length === 0) {
      return [null, null, null, null];
    }
    sort_by(rows);
    [, fn, cur, mu] = rows[0];
    return [fn.replace(/^.*[\/\\]/g, ''), HL.file_anchor(fn), cur, mu];
  }
  /* Top segment by Current physical reads + its mean over the prior
     windows it appears in -> (name, cur, mu). */
  function _r1_segment(w) {
    let d, n;
    const per = new Map(), t = w.T.seg;
    w.rows_in('seg', ([name], i, r) => {
      const m = setdefault(per, name, new Map());
      m.set(r.k, (m.get(r.k) ?? 0) + t.pr[i]);
    });
    const rows = [];
    for ([n, d] of per) {
      const cur = d.get(0) ?? null;
      const prior = new Map([...d].filter(([k, v]) => k > 0).map(([k, v]) => [k, v]));
      const mu = prior.size > 0 ? sum([...prior.values()]) / prior.size : null;
      if (cur != null && cur > 0) {
        rows.push([-cur, n, cur, mu]);
      }
    }
    if (rows.length === 0) {
      return [null, null, null];
    }
    sort_by(rows);
    return [rows[0][1], rows[0][2], rows[0][3]];
  }
  function _r1_newcomer(w) {
    const top = new Map();
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      const ranked = sorted([...m.sql].filter(([sid, x]) => x.reads > 0).map(([sid, x]) => [x.reads, sid]), (t) => [-t[0], t[1]]);
      top.set(win.week_offset, ranked.slice(0, w.top_n));
    }
    if (!top.has(0)) {
      return [null, null];
    }
    const prior_ids = new Set();
    for (const [k, lst] of top) {
      if (k > 0) {
        update(prior_ids, lst.map(([, sid]) => sid));
      }
    }
    for (const [rd, sid] of top.get(0)) {
      if (!prior_ids.has(sid)) {
        return [sid, rd];
      }
    }
    return [null, null];
  }
  /* Plan 026: the statement reading the most blocks in the Current window
     (newcomer or not): (sql_id, cur reads, prior mean reads, gets/exec,
     prior gets/exec, Current plan, prior most-executed plan) or None.
     Mirrors 17's three point lookups (prior mean over the prior windows
     the statement ran in; plan 0 ignored). */
  function _r1_top(w) {
    const cur = w.valid_windows.find((win) => win.week_offset === 0) ?? null;
    if (cur == null) {
      return null;
    }
    const m0 = w.window_metrics(cur).sql;
    const ranked = sorted([...m0].filter(([sid, x]) => x.reads > 0).map(([sid, x]) => [x.reads, sid]), (t) => [-t[0], t[1]]);
    if (ranked.length === 0) {
      return null;
    }
    const sid = ranked[0][1];
    const x0 = m0.get(sid);
    let prior = w.valid_windows.filter((win) => win.week_offset > 0).map((win) => w.window_metrics(win).sql.get(sid) ?? null);
    prior = prior.filter((x) => x != null);
    const mu = prior.length > 0 ? fsum(prior.map((x) => x.reads)) / prior.length : null;
    const gpe = x0.execs > 0 ? x0.gets / x0.execs : null;
    const [pg, px] = [fsum(prior.map((x) => x.gets)), fsum(prior.map((x) => x.execs))];
    const gpe_mu = px > 0 ? pg / px : null;
    /* the plan with the most (reads in Current, executions in the prior windows) */
    const top_plan = (xs, c) => {
      const m = new Map();
      for (const x of xs) for (const [ph, p] of x.plans) if (ph) m.set(ph, (m.get(ph) ?? 0) + p[c]);
      return max_by([...m.keys()], (p) => [m.get(p), p], null);
    };
    return [sid, x0.reads, mu, gpe, gpe_mu, top_plan([x0], 'reads'), top_plan(prior, 'execs')];
  }
  /* the changed parameters that differ from Current, with the prior windows where they do */
  function _r3(w) {
    const pv = new Map();
    for (const [[name, k], v] of w.params()) setdefault(pv, name, new Map()).set(k, v);
    const diff = [];
    for (const [name, m] of pv) {
      const offs = sorted([...m].filter(([k, v]) => k > 0 && (!m.has(0) || v !== m.get(0))).map(([k]) => k));
      if (offs.length > 0) {
        diff.push([name, offs]);
      }
    }
    sort_by(diff, (t) => [-t[1].length, t[0]]);
    return diff;
  }
  function _cur_win(w) {
    for (const win of w.windows) {
      if (win.week_offset === 0 && win.valid) {
        return win;
      }
    }
    return null;
  }
  function _r6_r9(w) {
    let m;
    const base = w.monexecs();
    const cw = _cur_win(w);
    const cur = cw ? base.filter((m) => cw.win_start_ts <= m.exec_start && m.exec_start < cw.win_end_ts) : [];
    const plans = new Map();
    for (m of base) {
      if (m.plan_hash !== 0) {
        setdefault(plans, m.sql_id, new Set()).add(m.plan_hash);
      }
    }
    const cur_ids = new Set(cur.map((m) => m.sql_id));
    const plan_ids = sorted([...plans].filter(([sid, p]) => p.size > 1 && cur_ids.has(sid)).map(([sid, p]) => sid));
    const plan_n = plan_ids.length;
    const plan_txt = plan_ids.slice(0, 3).join(', ');
    const dop_n = new Set(cur.filter((m) => m.px_alloc != null && m.px_req != null && m.px_alloc < m.px_req).map((m) => m.sql_id)).size;
    const err_n = cur.filter((m) => m.status === 'DONE (ERROR)').length;
    let [new_n, new_txt] = [0, ''];
    if (cw) {
      const [n_cur, n_prior] = [new Map(), new Map()];
      for (m of base) {
        if (cw.win_start_ts <= m.exec_start && m.exec_start < cw.win_end_ts) {
          n_cur.set(m.sql_id, (n_cur.get(m.sql_id) ?? 0) + 1);
        }
        if (m.exec_start < cw.win_start_ts) {
          n_prior.set(m.sql_id, (n_prior.get(m.sql_id) ?? 0) + 1);
        }
      }
      const new_ids = sorted([...n_cur.keys()].filter((sid) => (n_prior.get(sid) ?? 0) === 0));
      new_n = new_ids.length;
      new_txt = new_ids.slice(0, 3).join(', ');
    }
    return [plan_n, plan_txt, dop_n, err_n, new_n, new_txt];
  }
  /* R6's likely-source statement: the Current plan is not the prior windows'
     most frequent one; the largest Current-window elapsed wins, then sql_id. */
  function _likely_plan(w) {
    const by_sql = new Map();
    for (const m of w.monexecs()) {
      for (const o of w.offsets_of(m.exec_start)) {
        if (o != null) {
          setdefault(by_sql, m.sql_id, []).push([m, o]);
        }
      }
    }
    let best = null;
    for (const [sid, rows] of by_sql) {
      const cur = rows.filter(([m, o]) => o === 0).map(([m, o]) => m);
      if (!(cur.some((m) => m.plan_hash !== 0))) {
        continue;
      }
      const [cp, pp] = [_cur_plan(rows), _prior_plan(rows)];
      if (cp == null || pp == null || cp === pp) {
        continue;
      }
      const key = [-max_by(cur.map((m) => m.elapsed_us || 0)), sid];
      if (best == null || cmp(key, best[0]) < 0) {
        best = [key, sid];
      }
    }
    return best ? best[1] : null;
  }
  function emit(w) {
    let acc, i, name, offs, v_file, v_file_aid, v_file_cur, v_file_mu, v_seg, v_seg_cur, v_seg_mu, v_sql_rd, v_sqlid;
    const sent = [];
    const st = _collect_stats(w);
    /* R1 */
    let [pills, because, ev_io, vx_io] = ['', null, '', null];
    v_seg = v_file = v_sqlid = null;
    let top = null;
    let big_pr = false;
    if (st.big('physical reads')) {
      big_pr = true;
      [v_file, v_file_aid, v_file_cur, v_file_mu] = _r1_file(w);
      [v_seg, v_seg_cur, v_seg_mu] = _r1_segment(w);
      [v_sqlid, v_sql_rd] = _r1_newcomer(w);
      let tail = '';
      if (v_file != null) {
        tail = 'file ' + HL.ent(esc(v_file), v_file_aid, 'file') + ' ' + (v_file_mu == null ? '' : fmt3(v_file_mu) + ' &rarr; ') + fmt3(v_file_cur) + ' MB';
      }
      if (v_seg != null) {
        tail += (tail === '' ? '' : ' &middot; ') + 'segment ' + HL.ent(esc(v_seg), HL.anchor_id('sg', v_seg), 'segment');
      }
      if (v_sqlid != null) {
        tail += (tail === '' ? '' : ' &middot; ') + 'new in top-' + _tc(w.top_n) + ': ' + HL.ent('<code>' + v_sqlid + '</code>', HL.anchor_id('sq-preads', v_sqlid), 'sql');
      }
      sent.push(item('Physical reads', st.numtxt('physical reads'), st.rng('physical reads', '/s'), tail, '#file-io', 'File I/O', 'f-io'));
      if (v_seg != null) {
        ev_io += '<div class="evr"><dt>Segment</dt><dd><span class="id">' + HL.ent(esc(v_seg), HL.anchor_id('sg', v_seg), 'segment') + '</span><span class="de">' + HL.nbu(HL.fmt_num(v_seg_cur) + ' blocks read' + (v_seg_mu != null ? ', normal ' + HL.fmt_num(v_seg_mu) : '')) + '</span></dd><div class="m" title="Ranked, not scored">' + HL.delta_span(v_seg_cur, v_seg_mu, null, 'Y') + '<span class="ns">not scored</span></div></div>';
        vx_io = ', most of it on ' + HL.ent('<code>' + esc(v_seg) + '</code>', HL.anchor_id('sg', v_seg), 'segment');
      }
      if (v_file != null) {
        ev_io += '<div class="evr"><dt>File</dt><dd><span class="id">' + HL.ent(esc(v_file), v_file_aid, 'file') + '</span><span class="de">' + HL.nbu(HL.fmt_num(v_file_cur) + ' MB read' + (v_file_mu != null ? ', normal ' + HL.fmt_num(v_file_mu) : '')) + '</span></dd><div class="m" title="Ranked, not scored">' + HL.delta_span(v_file_cur, v_file_mu, null, 'Y') + '<span class="ns">not scored</span></div></div>';
      }
      /* plan 026: the statement reading the most blocks in the Current
         window (ranked, not scored), its gets per execution and, when its
         plan changed, a link to the plan card (f-plan-<sql_id>, 18) */
      top = _r1_top(w);
      if (top != null) {
        const [sid, t_cur, t_mu, t_gpe, t_gpe_mu, t_ph, t_ph_mu] = top;
        ev_io += '<div class="evr"><dt>SQL</dt><dd><span class="id">' + HL.ent(sid, HL.anchor_id('sq-preads', sid), 'sql') + '</span><span class="de">' + HL.nbu(HL.fmt_num(t_cur) + ' blocks read' + (t_mu != null ? ', normal ' + HL.fmt_num(t_mu) : '') + (t_gpe != null && t_gpe_mu != null ? '; ' + HL.fmt_num(t_gpe) + ' gets per execution, was ' + HL.fmt_num(t_gpe_mu) : '')) + (t_ph != null && t_ph_mu != null && t_ph !== t_ph_mu ? '; ' + HL.ent('new plan ' + String(t_ph_mu) + ' &rarr; ' + String(t_ph), 'f-plan-' + sid, 'sql') : '') + (sid === v_sqlid ? '; new in the top ' + _tc(w.top_n) : '') + '</span></dd><div class="m" title="Ranked, not scored">' + (t_mu == null ? '<span class="d s-plain">&#10010; new</span>' : HL.delta_span(t_cur, t_mu, null, 'Y') + '<span class="ns">not scored</span>') + '</div></div>';
      }
      /* a newcomer that is not the top statement keeps its own row */
      if (v_sqlid != null && (top == null || v_sqlid !== top[0])) {
        ev_io += '<div class="evr"><dt>New SQL</dt><dd><span class="id">' + HL.ent(v_sqlid, HL.anchor_id('sq-preads', v_sqlid), 'sql') + '</span><span class="de">' + HL.nbu(HL.fmt_num(v_sql_rd) + ' blocks read; new in the top ' + _tc(w.top_n)) + '</span></dd><div class="m"><span class="d s-plain">&#10010; new</span></div></div>';
      }
    }
    /* R2 */
    const [pb_, pu] = [st.pctd('bytes sent via SQL*Net to client'), st.pctd('user calls')];
    if (pb_ != null && Math.abs(pb_) >= 10 && pu != null && Math.abs(pu) <= 3) {
      sent.push(item('Bytes to client', pcttxt(pb_), 'user calls ' + pcttxt(pu), 'payload per call ' + (pb_ >= 0 ? 'grew' : 'shrank') + ', not call volume', '#load', 'Load profile'));
    }
    const [pr, pcm] = [st.pctd('redo size'), st.pctd('user commits')];
    if (pr != null && Math.abs(pr) >= 20 && pcm != null && Math.abs(pcm) <= 5) {
      sent.push(item('Redo', pcttxt(pr), 'commits ' + pcttxt(pcm), 'redo per commit ' + (pr >= 0 ? 'grew' : 'shrank') + ': transaction size, not count', '#load', 'Load profile'));
    }
    /* R3 */
    const diff = _r3(w);
    if (diff.length > 0) {
      const total = diff.length;
      const shown = diff.slice(0, 3);
      let names = '';
      for ([i, [name, offs]] of enumerate(shown)) {
        const contig = zip(offs, offs.slice(1)).every(([a, b]) => b === a + 1);
        if (offs.length === w.weeks_back && contig) {
          acc = 'every prior window';
        } else if (contig && offs.length >= 3) {
          acc = _off_lbl(w, offs[0]) + ' to ' + _off_lbl(w, offs.at(-1));
        } else {
          acc = iter(offs).map((k) => _off_lbl(w, k)).join(', ');
        }
        names += (i === 0 ? '' : '; ') + '<code>' + esc(name) + '</code> in ' + acc;
      }
      sent.push(item('Configuration', _tc(total) + ' parameter' + (total === 1 ? '' : 's') + ' differ' + (total === 1 ? 's' : ''), null, names + (total > shown.length ? ' (+' + _tc(total - shown.length) + ' more)' : ''), '#param-changes', 'Parameters', 'f-config'));
      pills += pill('#f-config', total, 'parameter' + (total === 1 ? ' differs' : 's differ'));
    }
    /* R4 */
    const prior = w.windows.filter((win) => win.week_offset > 0);
    const bad = prior.filter((win) => !win.valid);
    if (bad.length > 0) {
      const cnt = new Map();
      for (const win of iter(bad)) {
        put_at(cnt, win.skip_reason, get(cnt, win.skip_reason, 0) + 1);
      }
      const reason = sorted(items(cnt), (t) => [-t[1], t[0] || ''])[0][0];
      const n_all = len(prior);
      pills += pill('#windows', len(bad), 'of ' + _tc(n_all) + ' prior window' + (n_all === 1 ? '' : 's') + ' skipped', reason != null ? esc(reason) : null);
    }
    /* R6-R9 */
    const [plan_n, plan_ids, dop_n, err_n, new_n, new_ids] = _r6_r9(w);
    const first_plan = plan_ids ? plan_ids.split(', ')[0] : null;
    if (plan_n > 0) {
      pills = pill('#sm-' + first_plan, plan_n, 'plan change' + (plan_n === 1 ? '' : 's'), 'ran with more than one plan, including in the Current window: ' + esc(plan_ids) + (plan_n > 3 ? ' (+' + _tc(plan_n - 3) + ' more)' : '')) + pills;
    }
    if (new_n > 0) {
      pills += pill('#sqlmon', new_n, 'new SQL', 'first seen in SQL Monitor this window: ' + esc(new_ids) + (new_n > 3 ? ' (+' + _tc(new_n - 3) + ' more)' : ''));
    }
    if (dop_n > 0) {
      pills += pill('#sqlmon', dop_n, 'DOP downgrade' + (dop_n === 1 ? '' : 's'), 'fewer parallel servers than requested in the Current window');
    }
    if (err_n > 0) {
      pills += pill('#sqlmon', err_n, 'SQL error' + (err_n === 1 ? '' : 's'), 'executions that ended DONE (ERROR) in the Current window');
    }
    /* the likely-source line */
    const src = _likely_plan(w);
    if (src != null) {
      because = HL.ent('<code>' + esc(src) + '</code>', 'sm-' + src, 'sql') + ' ran with a new plan in the Current window' + '<span data-mk-at="0" data-mk-pre=", after " hidden></span>' + (v_sqlid === src ? ', and is new in the top ' + _tc(w.top_n) + ' by physical reads' : '');
    } else if (v_sqlid != null) {
      because = HL.ent('<code>' + v_sqlid + '</code>', HL.anchor_id('sq-preads', v_sqlid), 'sql') + ', new in the top ' + _tc(w.top_n) + ' by physical reads (' + HL.fmt_num(v_sql_rd) + ' blocks)' + (has(v_seg) ? '; most reads land on ' + HL.ent('<code>' + esc(v_seg) + '</code>', HL.anchor_id('sg', v_seg), 'segment') : '');
    } else if (new_n > 0) {
      because = '<code>' + esc(new_ids.split(', ')[0]) + '</code>' + ', first seen in SQL Monitor in the Current window';
    } else if (has(big_pr) && v_seg != null) {
      because = 'the reads land on ' + HL.ent('<code>' + esc(v_seg) + '</code>', HL.anchor_id('sg', v_seg), 'segment') + (has(v_file) ? ' (file ' + HL.ent(esc(v_file), v_file_aid, 'file') + ')' : '');
    }
    const out = ['<!-- AWR-SECTION: 17_narrative BEGIN -->'];
    if (sent.length > 0 || has(pills) || has(because) || has(ev_io)) {
      out.push('<div id="narr-src" hidden>');
      if (because) {
        out.push('<p class="because-src"><span class="bl">Likely source:</span> ' + because + '.</p>');
      }
      if (pills) {
        out.push('<ul class="pills-src">' + pills + '</ul>');
      }
      if (sent.length > 0) {
        out.push('<ul class="notes-src">');
        out.push(...sent);
        out.push('</ul>');
      }
      if (vx_io) {
        out.push('<span data-vx-src="io">' + vx_io + '</span>');
      }
      if (ev_io) {
        out.push('<div data-ev-for="f-io">' + ev_io + '</div>');
      }
      /* review follow-up R2: only when the I/O card cites a transition;
         the script moves the card only when it shows the same one */
      if (top != null && top[5] != null && top[6] != null && top[5] !== top[6]) {
        out.push('<span data-explains-src="f-plan-' + top[0] + '" data-for="f-io" data-ph0="' + String(top[6]) + '" data-ph1="' + String(top[5]) + '"></span>');
      }
      out.push('</div>');
      /* the relocation script, lifted verbatim from the SQL */
      const L = chrome.put_lines(chrome.sql_path('sql/17_narrative.sql'));
      i = enumerate(L).filter(([k, [t]]) => t.startsWith('<script>(function(){var d=document,src=')).map(([k, [t]]) => k)[0] ?? null;
      const j = range(i, L.length).find((k) => L[k][0].endsWith('})();</script>')) ?? null;
      out.push(...L.slice(i, j + 1).map(([t]) => t));
    }
    out.push('<!-- AWR-SECTION: 17_narrative END -->');
    return out.join('\n');
  }
  return { _STATS, fmt3, dirg, _off_lbl, _tc, _Stats, pcttxt, item, pill, _collect_stats, _r1_file, _r1_segment, _r1_newcomer, _r1_top, _r3, _cur_win, _r6_r9, _likely_plan, emit };
})();

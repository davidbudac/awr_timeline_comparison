/* Twin of sql/07_summary.sql -- Findings (v1.6.0).

Unified LOAD / METRIC / WAIT z-score recompute of the Current window
against the prior VALID windows; the Summary view's finding cards (one per
card group of metric_policy families), the empty "What changed around it"
slot and "Checked and normal"; the All sections view's per-domain detail
tables.  Mirrors the PL/SQL block top to bottom. */
mods.s07_summary = (function () {
  /* sql/lib/templates/comprehensive/sysstat_load_targets.sql (27 stats) */
  /* sql/lib/templates/comprehensive/sysmetric_targets.sql (23 metrics) */
  const _BUCKET_RANK = { large: 1, moderate: 2, improved: 3, noted: 3, 'insufficient history': 4, 'n/a': 4, 'flat baseline': 5 };
  const _TAIL = ['typical', 'flat baseline', 'insufficient history', 'improved', 'noted'];
  const _FLAGGED = ['large', 'moderate', 'improved', 'noted'];
  const _MOVED = ['large', 'moderate'];
  class Finding {
    constructor(domain, name, cur, mu, sd, n, share = null, vals = null, fg_d = null) {
      this.domain = domain;
      this.name = name;
      /* wait-class rows: foreground Current - prior mean, AAS (the impact) */
      this.fg_d = fg_d;
      this.vals = vals || new Map();
      this.cur = cur;
      this.mu = mu;
      this.sd = sd;
      this.n = n;
      const t1 = HL.z_and_pct(cur, mu, sd);
      this.z = t1[0];
      this.pct = t1[1];
      /* pass 1 of the PL/SQL: per-metric policy (sql/lib/metric_policy.plsql)
         -> family / canonical / direction and the change bucket */
      const pol = HL.metric_policy(domain, name);
      this.bucket = HL.policy_bucket(domain, name, null, cur, mu, sd, n, share);
      this.family = HL.finding_family(domain, name);
      this.canonical = pol[1];
      this.dir = pol[2];
      this.grp = HL.card_group(this.family);
    }
    get az() {
      return Math.abs(this.z || 0);
    }
    get cls() {
      return HL.bucket_cls(this.bucket);
    }
  }
  /* (domain, name) -> {week_offset: value} over the VALID windows. */
  function _unified_rows(w) {
    let _ev, _n, us, wc;
    const rows = new TMap();
    function put(dom, name, k, v) {
      if (v == null) {
        return;
      }
      setdefault(rows, [dom, name], new Map()).set(k, v);
    }
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const k = win.week_offset;
      for (const stat of w.load_targets) {
        const v = HL.load_total(m, stat);
        if (v != null && m.dur_sec > 0) {
          put('LOAD', stat, k, v / m.dur_sec);
        }
      }
      for (const name of w.metric_targets) {
        if (m.sysmetric.has(name)) {
          put('METRIC', name, k, m.sysmetric.get(name));
        }
      }
      const per_class = new Map();
      /* wait_rows: DBA_HIST_SYSTEM_EVENT, all sessions (time_waited_micro) */
      for ([_ev, [wc, , us]] of m.sys_waits) {
        if (wc === 'Idle') {
          continue;
        }
        per_class.set(wc, (per_class.get(wc) ?? 0) + us);
      }
      for ([wc, us] of per_class) {
        if (m.dur_sec > 0) {
          put('WAIT', 'Wait class: ' + wc, k, us / m.dur_sec / 1000000);
        }
      }
    }
    return rows;
  }
  /* wait_fg_rows / wait_fg: per wait class, Current minus the prior mean
     of the FOREGROUND time waited per second (time_waited_micro_fg), AAS --
     the cards' impact (owner decision 2026-11-20), never scored.  The same
     SYSTEM_EVENT rows as the class rows (m.sys_waits), foreground columns
     (m.sys_waits_fg): a foreground event's time is all foreground, a
     background-only one's (model.SYSEVENT_BG, the demo's Queueing class)
     is 0, so that class scores on its all-session time and adds 0 AAS. */
  function _fg_wait_deltas(w) {
    let _ev, _n, by_off, us, wc;
    const by_cls = new Map();
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const per_class = new Map();
      for ([_ev, [wc, , us]] of m.sys_waits_fg) {
        if (wc === 'Idle') {
          continue;
        }
        per_class.set(wc, (per_class.get(wc) ?? 0) + us);
      }
      for ([wc, us] of per_class) {
        if (m.dur_sec > 0) {
          setdefault(by_cls, wc, new Map()).set(win.week_offset, us / m.dur_sec / 1000000);
        }
      }
    }
    const out = new Map();
    for ([wc, by_off] of by_cls) {
      const cur = by_off.get(0) ?? null;
      const mu = HL.mean_sd([...by_off].filter(([k, v]) => k > 0).map(([k, v]) => v))[0];
      out.set('Wait class: ' + wc, cur != null && mu != null ? cur - mu : null);
    }
    return out;
  }
  /* The BULK COLLECT, in heat_pos order (domain, |z| DESC, name). */
  function compute_findings(w) {
    const rows = _unified_rows(w);
    const fg = _fg_wait_deltas(w);
    /* wait_total: the Current window's total non-idle wait across classes */
    const wait_tot = sum([...rows].filter(([[d], v]) => d === 'WAIT').map(([[d], v]) => v.get(0) ?? 0));
    const out = [];
    for (const [[dom, name], by_off] of rows) {
      const cur = by_off.get(0) ?? null;
      const priors = [...by_off].filter(([k, v]) => k > 0).map(([k, v]) => v);
      const [mu, sd, n] = HL.mean_sd(priors);
      if (cur == null && mu == null) {
        continue;
      }
      const share = dom === 'WAIT' && wait_tot > 0 && cur != null ? cur / wait_tot : null;
      out.push(new Finding(dom, name, cur, mu, sd, n, share, by_off, dom === 'WAIT' ? fg.get(name) ?? null : null));
    }
    sort_by(out, (f) => [f.domain, -f.az, f.name]);
    return out;
  }
  function _table_order(findings) {
    return sorted(findings, (f) => [_BUCKET_RANK[f.bucket] ?? 6, -f.az, -Math.abs(f.pct || 0), f.name]);
  }
  const _TWIN_CHIP = ' <span class="chip" title="same quantity as a counted row; not counted again">twin</span>';
  function _find_id(f) {
    return HL.finding_anchor(f.domain, f.name);
  }
  function _src_link(f) {
    let sec, tid;
    if (f.domain === 'LOAD') {
      [tid, sec] = [HL.anchor_id('load', f.name), 'Load profile'];
    } else if (f.domain === 'METRIC') {
      [tid, sec] = [HL.anchor_id('metric', f.name), 'System metrics'];
    } else {
      const cls = f.name.startsWith('Wait class: ') ? f.name.slice('Wait class: '.length) : f.name;
      [tid, sec] = [HL.anchor_id('wc', cls), 'Foreground waits'];
    }
    return ' <a class="xlink" href="#' + tid + '" title="Go to this metric\'s row in ' + sec + '">&#8599; row</a>';
  }
  function _emit_domain_table(out, ordered, dom, title) {
    const rows = ordered.filter((f) => f.domain === dom);
    if (rows.length === 0) {
      return;
    }
    const tail_cnt = rows.filter((f) => _TAIL.includes(f.bucket)).length;
    const tbl_id = 'findings-' + dom.toLowerCase();
    out.push('<h3 class="vw in-a">' + title + '</h3>');
    out.push('<table id="' + tbl_id + '" class="vw in-a"><thead><tr><th>Metric</th><th class="num cur-col">Current</th>' + HL.band_head() + '<th class="num">Prior mean</th><th class="num">Prior sd</th><th class="num">n</th></tr></thead><tbody>');
    for (const f of rows) {
      const cls = f.cls;
      const imp = dom === 'WAIT' ? null : HL.is_essential(dom, f.name);
      out.push('<tr id="' + _find_id(f) + '" data-metric="' + HL.esc(f.name).replaceAll('"', '&quot;') + '"' + ' data-family="' + f.family + '"' + (imp != null ? ' data-imp="' + imp + '"' : '') + (_TAIL.includes(f.bucket) ? ' data-tail="Y"' : '') + ' class="' + cls + (f.canonical === 'N' ? ' twin' : '') + '">' + '<td>' + HL.esc(f.name) + (f.canonical === 'N' ? _TWIN_CHIP : '') + _src_link(f) + '</td>' + '<td class="num" data-w="0"' + HL.fmt_num_title(f.cur) + '>' + HL.fmt_num(f.cur) + '</td>' + HL.band_cells(f.cur, f.mu, f.sd, f.n, f.bucket, f.canonical === 'N' ? 'Y' : 'N') + '<td class="num">' + HL.fmt_num(f.mu) + '</td>' + '<td class="num">' + HL.fmt_num(f.sd) + '</td>' + '<td class="num">' + (f.n != null ? String(f.n) : '0') + '</td>' + '</tr>');
    }
    out.push('</tbody></table>');
    if (tail_cnt > 0) {
      out.push('<span class="expander vw in-a" data-for="' + tbl_id + '" data-n="' + String(tail_cnt) + '" data-noun="normal / improved / flat rows">' + '&#9656; Show ' + String(tail_cnt) + ' normal / improved / flat rows</span>');
    }
  }
  /* The card-evidence scan: top 2 events per wait class by Current time
     waited per second (DBA_HIST_SYSTEM_EVENT, all sessions), with prior
     mean / sd / n and share. */
  function _events(w) {
    let _n, by, ev, us, wc;
    const rows = new TMap();
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      if (m == null || m.dur_sec <= 0) {
        continue;
      }
      for ([ev, [wc, , us]] of m.sys_waits) {
        if (wc === 'Idle') {
          continue;
        }
        setdefault(rows, [wc, ev], new Map()).set(win.week_offset, us / m.dur_sec / 1000000);
      }
    }
    const tot = sum([...rows.values()].map((v) => v.get(0) ?? 0));
    const piv = [];
    for ([[wc, ev], by] of rows) {
      const cur = by.get(0) ?? null;
      if (cur == null || cur <= 0) {
        continue;
      }
      const [mu, sd, n] = HL.mean_sd([...by].filter(([k, v]) => k > 0).map(([k, v]) => v));
      piv.push({ wclass: wc, event: ev, cur: cur, mu: mu, sd: sd, n: n, shr: tot > 0 ? cur / tot : null });
    }
    const out = [];
    for (wc of sorted([...new Set(piv.map((p) => p.wclass))])) {
      const cl = sorted(piv.filter((p) => p.wclass === wc), (p) => [-p.cur, p.event]);
      out.push(...cl.slice(0, 2));
    }
    return out;
  }
  const _DOM_WORD = { LOAD: 'Load', METRIC: 'Metric' };
  const _AXIS = '<span class="bd-ax" aria-hidden="true"><em style="--x:.167">&minus;2</em><em style="--x:.333">0</em><em style="--x:.500">+2</em><em style="--x:.583">+3</em><em class="end" style="--x:1">+8&sigma;</em></span>';
  function _ev_row(dt, ident, txt, de, cur, mu, sd, bucket) {
    return '<div class="evr"><dt>' + dt + '</dt><dd><span class="id' + (txt ? ' txt' : '') + '">' + ident + '</span><span class="de">' + HL.nbu(de) + '</span></dd><div class="m">' + HL.delta_span(cur, mu, bucket) + HL.band_span(HL.band_z(cur, mu, sd), bucket, 'sm', 'N', 10) + '</div></div>';
  }
  function _f_ent(f) {
    return HL.ent(HL.esc(HL.metric_label(f.domain, f.name)), _find_id(f), 'metric');
  }
  function _nr_row(f) {
    const [s, u] = [HL.metric_scale(f.domain, f.name), HL.metric_unit(f.domain, f.name)];
    return '<div class="nr"><div class="l" title="' + HL.esc(f.name) + '">' + _f_ent(f) + '<small>normal ' + HL.fv_range(HL._mul(f.mu, s), HL._mul(f.sd, s), u) + '</small></div>' + HL.band_span(f.z, f.bucket, 'sm', f.canonical === 'N' ? 'Y' : 'N', 10) + '<div class="vv">' + HL.fv(HL._mul(f.cur, s), u) + '<small>' + HL.delta_span(f.cur, f.mu, f.bucket) + '</small></div></div>';
  }
  const _SPLIT_CARD = { W: ', all of it wait', w: ', mostly wait', c: ', mostly CPU', m: ', CPU and wait alike' };
  /* 07_summary.sql head_txt (plan 025): the card headline after the
     metric name; the DB time lead adds where the extra time went.  Shared
     by the card's h3 and its triage row. */
  function _head_txt(r, dbt, cpu) {
    let split = null;
    if (r.name === 'DB time' && dbt != null && cpu != null) {
      split = HL.time_split(dbt.cur, dbt.mu, cpu.cur, cpu.mu);
    }
    return HL.move_txt(r.cur, r.mu, r.bucket) + (_SPLIT_CARD[split] ?? '');
  }
  /* 07_summary.sql g_shr: a card's share of the DB-time rise, integer
     percent; None when the card added less than 0.01 AAS (imp_on), DB time
     did not rise, or the share passes 100 (up to 100.5% is kept, shown as
     100). */
  function _g_shr(imp, g) {
    const [v_i, v_d] = [imp.get(g) ?? null, imp.get('DBTIME') ?? null];
    if (HL.imp_on(v_i) && v_d != null && v_d > 0 && v_i <= v_d * 1.005) {
      return Math.min(100, Math.trunc(HL.ora_round(v_i / v_d * 100, 0)));
    }
    return null;
  }
  /* 07_summary.sql f_up (plan 033): a scored row moved up AND is a
     finding (large / moderate). */
  function _f_up(findings, dom, name) {
    for (const f of findings) {
      if (f.domain === dom && f.name === name) {
        return ['large', 'moderate'].includes(f.bucket) && f.cur != null && f.mu != null && f.cur > f.mu;
      }
    }
    return false;
  }
  /* 07_summary.sql ev_up (plan 033): one of the card evidence events
     (the top 2 of a class) moved up and is a finding by the wait policy. */
  function _ev_up(evs, event) {
    for (const e of evs) {
      if (e.event === event) {
        const b = HL.policy_bucket('WAIT', e.event, e.wclass, e.cur, e.mu, e.sd, e.n, e.shr);
        if (['large', 'moderate'].includes(b) && e.cur > (e.mu != null ? e.mu : 0)) {
          return true;
        }
      }
    }
    return false;
  }
  /* 07_summary.sql commit_lat_up (review follow-up R2): log file sync
     flagged up AND its time per commit (wait AAS / user commits per second)
     at least 1.5x the prior windows' (mean wait / mean commit rate). */
  function _commit_lat_up(findings, evs) {
    if (!_ev_up(evs, 'log file sync')) {
      return false;
    }
    for (const f of findings) {
      if (f.domain === 'LOAD' && f.name === 'user commits') {
        for (const e of evs) {
          if (e.event === 'log file sync' && e.mu != null && f.cur != null && f.cur > 0 && f.mu != null && f.mu > 0 && e.cur / f.cur >= 1.5 * e.mu / f.mu) {
            return true;
          }
        }
        return false;
      }
    }
    return false;
  }
  /* 07_summary.sql pick_hint (plan 033): which rule of
     sql/lib/finding_hints.plsql a card gets (None = none); a rule fires
     only on what its sentence claims (review follow-up R2). */
  function _pick_hint(g, findings, evs, dbt, cpu) {
    if (g === 'IO') {
      if (_f_up(findings, 'LOAD', 'table scans (long tables)') || has(_ev_up(evs, 'db file scattered read')) || has(_ev_up(evs, 'direct path read'))) {
        return 'IO_SCANS';
      }
      if (has(_ev_up(evs, 'db file sequential read'))) {
        return 'IO_SINGLE';
      }
    } else if (g === 'COMMIT') {
      if (_commit_lat_up(findings, evs)) {
        return 'COMMIT_LAT';
      }
    } else if (g === 'NET') {
      if (_ev_up(evs, 'SQL*Net more data to client') || has(_f_up(findings, 'LOAD', 'bytes sent via SQL*Net to client'))) {
        return 'NET_PAYLOAD';
      }
    } else if (g === 'PARSE') {
      if (has(_f_up(findings, 'LOAD', 'parse count (hard)'))) {
        return 'HARD_PARSE';
      }
    } else if (g === 'DBTIME') {
      if (dbt != null && cpu != null) {
        if (HL.time_split(dbt.cur, dbt.mu, cpu.cur, cpu.mu) === 'c') {
          return 'DBTIME_CPU';
        }
      }
    } else if (g === 'WAIT:Application') {
      if (has(_ev_up(evs, 'enq: TX - row lock contention'))) {
        return 'ROW_LOCK';
      }
    }
    return null;
  }
  function _card(w, out, g, pos, lead, ordered, evs, flagcls, dbt, cpu, imp, open_g, findings = [], cw = null) {
    let links;
    const r = lead.get(g);
    /* impact chip (v1.7): the card's share of the DB-time rise, left out
       past 100% (a part is measured apart from DB time and can pass it) */
    const v_imp = imp.get(g) ?? null;
    const v_shr = _g_shr(imp, g);
    const [s, u] = [HL.metric_scale(r.domain, r.name), HL.metric_unit(r.domain, r.name)];
    const cid = HL.card_id(g);
    const sev = r.bucket;
    const cap = g === 'IO' ? 2 : 4;
    let [ev, nev] = ['', 0];
    let split = null;
    if (g === 'DBTIME' && dbt != null && cpu != null) {
      split = HL.time_split(dbt.cur, dbt.mu, cpu.cur, cpu.mu);
    }
    if (g === 'DBTIME' && cpu != null && cpu !== r) {
      ev += _ev_row('CPU', _f_ent(cpu), true, HL.fv(HL._mul(cpu.cur, 0.01), 'AAS') + ', normal ' + HL.fv(HL._mul(cpu.mu, 0.01), 'AAS') + (['W', 'w'].includes(split) ? '; the rise is wait' : ''), cpu.cur, cpu.mu, cpu.sd, cpu.bucket);
      nev += 1;
    }
    for (const e of evs) {
      if (nev >= cap) {
        break;
      }
      if (HL.card_group('WAIT:' + e.wclass) === g && flagcls.has(e.wclass)) {
        const eb = HL.policy_bucket('WAIT', e.event, e.wclass, e.cur, e.mu, e.sd, e.n, e.shr);
        ev += _ev_row('Event', HL.ent(HL.esc(e.event), HL.anchor_id('we', e.event), 'event'), true, HL.fv(e.cur, 'AAS') + ', normal ' + HL.fv(e.mu, 'AAS'), e.cur, e.mu, e.sd, eb);
        nev += 1;
      }
    }
    let [rel, nrel, ntw] = ['', 0, 0];
    for (const m of ordered) {
      if (m.grp !== g || !['large', 'moderate'].includes(m.bucket) || m === r) {
        continue;
      }
      const [ms, mu_] = [HL.metric_scale(m.domain, m.name), HL.metric_unit(m.domain, m.name)];
      if (m.canonical === 'Y' && nev < cap) {
        ev += _ev_row(_DOM_WORD[m.domain] ?? 'Wait', _f_ent(m), true, HL.fv(HL._mul(m.cur, ms), mu_) + ', normal ' + HL.fv(HL._mul(m.mu, ms), mu_), m.cur, m.mu, m.sd, m.bucket);
        nev += 1;
      }
      if (m.canonical === 'N') {
        ntw += 1;
      } else {
        nrel += 1;
      }
      rel += '<tr class="' + HL.bucket_cls(m.bucket) + (m.canonical === 'N' ? ' twin' : '') + '"><td>' + _f_ent(m) + (m.canonical === 'N' ? ' <span class="chip" title="same quantity as a counted row; not counted again">twin</span>' : '') + '</td><td class="num" data-w="0">' + HL.fv(HL._mul(m.cur, ms), mu_) + '</td>' + HL.band_cells(HL._mul(m.cur, ms), HL._mul(m.mu, ms), HL._mul(m.sd, ms), m.n, m.bucket, m.canonical === 'N' ? 'Y' : 'N') + '</tr>';
    }
    if (g === 'IO') {
      links = '<a href="#segment-io">Segment I/O</a><a href="#topsql">Top SQL</a>';
    } else if (g === 'DBTIME') {
      links = '<a href="#waits-fg">Foreground waits</a>' + (w.profile_days > 0 ? '<a href="#day-profile">Day profile</a>' : '<a href="#activity">Activity</a>');
    } else if (g === 'WRITE') {
      links = '<a href="#file-io">File I/O</a><a href="#load">Load profile</a>';
    } else if (['NET', 'COMMIT'].includes(g) || g.startsWith('WAIT:')) {
      links = '<a href="#waits-fg">Foreground waits</a>';
    } else if (r.domain === 'METRIC') {
      links = '<a href="#metrics">System metrics</a>';
    } else {
      links = '<a href="#load">Load profile</a>';
    }
    out.push('<article class="panel fc f-' + sev + (pos === 1 ? ' lead' : sev === 'moderate' ? ' slim' : '') + '" id="' + cid + '" aria-labelledby="' + cid + '-h"' + ' data-impact="' + HL.imp_tok(v_imp) + '" data-share="' + (v_shr == null ? '' : String(v_shr)) + '"' + (g !== open_g ? ' data-fold="Y"' : '') + '><header class="fc-h"><div class="fc-k"><span class="sv" title="' + HL.esc(HL.card_label(g)) + '"><i class="dotk ' + sev + '" aria-hidden="true"></i>' + capitalize(sev) + '</span>' + (HL.imp_on(v_imp) ? '<span class="fc-imp" title="Time added: Current minus the prior mean of this card&#39;s time measure (DB time, DB CPU or the foreground time of its wait class), in average active sessions">' + HL.imp_txt(v_imp) + (g === 'DBTIME' ? ' above normal' : v_shr != null ? ' &middot; ' + (v_shr < 1 ? '&lt;1' : String(v_shr)) + '% of the DB-time rise' : '') + '</span>' : '') + '<span class="fc-sum"' + (HL.conf_mod(r.n) != null ? ' data-n="' + String(Math.trunc(r.n)) + '"' : '') + '>' + HL.fv(HL._mul(r.cur, s), u) + ' &middot; normal ' + HL.fv_range(HL._mul(r.mu, s), HL._mul(r.sd, s), u) + '</span><span class="fc-tags"></span></div><div class="fc-band" title="z ' + HL.band_ztxt(r.z) + ' against the prior normal">' + HL.band_span(r.z, sev, 'lg', 'N', 10) + _AXIS + '</div></header>');
    out.push('<h3 id="' + cid + '-h">' + _f_ent(r) + ' ' + _head_txt(r, dbt, cpu) + '</h3>');
    out.push('<div class="fc-b"><div class="fc-main"><div class="big"><span class="v">' + HL.fv_num(HL._mul(r.cur, s), u) + '</span><span class="u">' + HL.fv_unit(HL._mul(r.cur, s), u) + '</span><span class="nrm"' + (HL.conf_mod(r.n) != null ? ' data-n="' + String(Math.trunc(r.n)) + '"' : '') + ' title="prior mean ' + HL.fv(HL._mul(r.mu, s), u) + (HL.conf_mod(r.n) != null ? '. ' + HL.conf_title(r.n) : '') + '">normal ' + HL.fv_range(HL._mul(r.mu, s), HL._mul(r.sd, s), u) + '</span></div>');
    out.push('<div class="wg bare hov qf"' + HL.wg_attr(w) + '>' + HL.wg_flags(true) + HL.wg_bars(w, r.vals, s, r.mu, r.sd, sev) + HL.wg_dates(w, true) + '</div></div>');
    out.push('<dl class="ev">' + ev + '</dl></div>');
    /* plan 033: what this usually means, and a read-only next query */
    const rule = _pick_hint(g, findings, evs, dbt, cpu);
    if (rule != null) {
      const sql = cw != null && cw[1] != null ? HL.hint_fill(HL.HINT_SQL[rule] ?? null, cw[0], cw[1], cw[2], w.inst_num, undefined, undefined, undefined, undefined, cw[3], cw[4]) : null;
      out.push(HL.hint_block(rule, cid, sql));
    }
    if (nrel + ntw > 0) {
      out.push('<details class="rel"><summary>' + (nrel > 0 ? String(nrel) + ' related metric' + (nrel === 1 ? '' : 's') : '') + (nrel > 0 && ntw > 0 ? ', ' : '') + (ntw > 0 ? String(ntw) + ' twin' + (ntw === 1 ? '' : 's') : '') + '</summary><div class="tw"><table data-nocount data-notools data-nosort><thead><tr><th>Metric</th><th class="num cur-col">Current</th>' + HL.band_head() + '</tr></thead><tbody>');
      out.push(rel);
      out.push('</tbody></table></div></details>');
    }
    out.push('<footer class="fc-f"><a class="jump" href="#timeline" data-tl="tl-' + _find_id(r) + '">Timeline &rarr;</a><span class="evl">' + links + '</span></footer></article>');
  }
  /* 07_summary.sql emit_tri_row (plan 025): one row of the Summary
     triage list; the impact cell is filled by the inline script. */
  function _tri_row(w, g, r, dbt, cpu) {
    const [s, u] = [HL.metric_scale(r.domain, r.name), HL.metric_unit(r.domain, r.name)];
    const cid = HL.card_id(g);
    const lab = HL.esc(HL.metric_label(r.domain, r.name));
    return '<div class="tri-row" role="listitem" data-card="' + cid + '"><span class="tri-f"><i class="dotk ' + r.bucket + '" aria-hidden="true"></i><a class="tri-go" href="#' + cid + '">' + HL.esc(HL.card_label(g)) + '</a><span class="tri-m">' + lab + ' ' + _head_txt(r, dbt, cpu) + '</span><span class="tri-tags"></span></span><span class="tri-nv"><b>' + HL.fv(HL._mul(r.cur, s), u) + '</b><small>normal ' + HL.fv_range(HL._mul(r.mu, s), HL._mul(r.sd, s), u) + '</small></span><span class="tri-imp"></span><span class="tri-spark" data-spark-dense data-spark="' + HL.wg_csv(w, r.vals, s) + '" data-spark-title="' + lab + '"></span></div>';
  }
  /* v1.7 "Where the extra DB time went" (plan 021): the DB-time rise split
     into DB CPU and the wait classes' foreground time (the cards' impact),
     largest first;
     printed hidden and moved into 00's #att-slot.  Twin of 07's nested block
     before the section header. */
  function _att(out, findings, order, lead, gsev, dbt, imp) {
    let d, lab, p;
    const dd = imp.get('DBTIME') ?? null;
    if (!(order.length > 0 && dd != null && dbt != null)) {
      return;
    }
    let [parts, pos, neg] = [[], 0, 0];
    /* heat_pos order, like the PL/SQL loop */
    for (const f of findings) {
      if (!(f.domain === 'WAIT' || f.domain === 'LOAD' && f.name === 'DB CPU')) {
        continue;
      }
      d = HL.time_added(f.domain, f.name, f.cur, f.mu, f.fg_d);
      if (d == null) {
        continue;
      }
      lab = f.domain === 'LOAD' ? 'CPU' : f.name.startsWith('Wait class: ') ? f.name.slice('Wait class: '.length) : f.name;
      const grp = HL.impact_group(f.domain, f.name, f.family);
      const aid = lead.has(grp) ? HL.card_id(grp) : _find_id(f);
      parts.push({ lab: lab, d: d, grp: grp, aid: aid });
      if (d > 0) {
        pos += d;
      } else if (d < 0) {
        neg -= d;
      }
    }
    /* stable = the insertion sort's strict > */
    sort_by(parts, (p) => -p.d);
    /* the bar = the rises plus the rest, the rise the parts (falls
       netted) leave unexplained: dd - (pos - neg) */
    if (dd > 0) {
      const base = Math.max(dd + neg, pos);
      let [bar, lg, small, nsm] = ['', '', 0, 0];
      for (p of parts) {
        d = p.d;
        if (HL.imp_on(d) && d >= 0.01 * base) {
          const fl = lead.has(p.grp);
          /* the share, left out past 100% like the cards' impact chip */
          const pct = d <= dd * 1.005 ? Math.min(100, Math.trunc(HL.ora_round(d / dd * 100, 0))) : null;
          lab = HL.esc(p.lab);
          bar += '<i class="att-s' + (fl ? '' : ' nf') + '" data-wc="' + lab + '" style="flex-grow:' + HL.imp_tok(d) + '" title="' + lab + ': +' + HL.fmt_num(d) + ' AAS' + (pct != null ? ', ' + String(pct) + '% of the DB-time rise' : '') + (fl ? '' : ', inside its normal range') + '">' + (d >= 0.18 * base ? '<span>' + lab + ' +' + HL.fmt_num(d) + '</span>' : '') + '</i>';
          lg += '<li><i class="sw' + (fl ? '' : ' nf') + '" data-wc="' + lab + '" aria-hidden="true"></i>' + HL.ent(lab, p.aid, fl ? 'card' : 'metric') + ' <b>+' + HL.fmt_num(d) + '</b>' + (pct != null ? ' <span class="sh">' + (pct < 1 ? '&lt;1' : String(pct)) + '%</span>' : '') + (fl ? ' <span class="st"><i class="dotk ' + (gsev.get(p.grp) === 2 ? 'large' : 'moderate') + '" aria-hidden="true"></i>finding</span>' : ' <span class="st nf">inside normal</span>') + '</li>';
        } else if (d > 0) {
          small += d;
          nsm += 1;
        }
      }
      if (nsm > 0) {
        bar += '<i class="att-s att-small" style="flex-grow:' + HL.imp_tok(small) + '" title="' + String(nsm) + ' smaller part' + (nsm > 1 ? 's' : '') + ': +' + HL.fmt_num(small) + ' AAS"></i>';
        lg += '<li class="att-more">+ ' + String(nsm) + ' smaller (' + HL.fmt_num(small) + ' AAS)</li>';
      }
      const rest = dd - (pos - neg);
      if (rest > 0.01 * dd) {
        bar += '<i class="att-s att-rest" style="flex-grow:' + HL.imp_tok(rest) + '" title="Not in the parts above' + (neg > 0 ? ', net of the falls' : '') + ' (DB time that no wait class records, such as' + ' waiting for a CPU, or waits outside this template&#39;s event list): +' + HL.fmt_num(rest) + ' AAS"></i>';
      }
      /* the largest drops: the parts are sorted largest first, so walk backwards */
      let [fell, nfell] = ['', 0];
      for (p of parts.slice().reverse()) {
        if (p.d >= 0 || nfell >= 3) {
          break;
        }
        if (-at(p, 'd') >= 0.01 * dd) {
          fell += (nfell > 0 ? ', ' : '') + HL.esc(at(p, 'lab')) + ' &minus;' + HL.fmt_num(-at(p, 'd'));
          nfell += 1;
        }
      }
      let note = '';
      if (fell) {
        note += 'Fell: ' + fell + ' AAS. ';
      }
      /* falls offset rises.  The parts are foreground time like DB time, so
         they roughly add up to the rise; an excess past 2% of it is the gap
         between two separately kept counters, never background time */
      if (pos - neg > dd * 1.02) {
        note += 'The parts add up to ' + HL.imp_txt(pos - neg) + (neg > 0 ? ' net of the falls' : '') + ', more than the DB-time rise: DB time comes from the time model, the parts from the wait interface and DB CPU, which Oracle keeps separately, so they need not add up exactly.';
      }
      out.push('<div id="att-src" hidden><div class="att-h"><b>Where the extra DB time went</b><span>DB time ' + HL.fmt_num(dbt.mu * 0.01) + ' &rarr; ' + HL.fmt_num(dbt.cur * 0.01) + ' AAS, <b>' + HL.imp_txt(dd) + '</b></span></div>');
      out.push('<div class="att-bar" role="img" aria-label="The DB-time rise by wait class and CPU, largest part first">' + bar + '</div>');
      out.push('<ul class="att-lg">' + lg + '</ul>' + (note ? '<p class="att-n">' + rstrip(note, ' ') + '</p>' : '') + '</div>');
    } else {
      out.push('<div id="att-src" hidden><p class="att-n"><b>DB time</b> did not rise: ' + HL.fmt_num(dbt.cur * 0.01) + ' AAS, against a prior mean of ' + HL.fmt_num(dbt.mu * 0.01) + ' AAS.</p></div>');
    }
    out.push('<script>(function(){var d=document,s=d.getElementById("att-src"),t=d.getElementById("att-slot"),c=window.AWR_WAIT_COLORS||{};if(!s)return;s.querySelectorAll("[data-wc]").forEach(function(e){var k=e.getAttribute("data-wc");if(c[k])e.style.setProperty("--c",c[k]);});if(t){while(s.firstChild)t.appendChild(s.firstChild);t.hidden=false;}s.parentNode.removeChild(s);})();</script>');
  }
  /* Plan 040: the machine-readable result (07's DECLARE ... json_num block):
     ONE application/json script, schema 1, one line per finding card. */
  function _findings_json(w, out, order, lead, imp, ncl, ncm) {
    const nvp = w.windows.filter((x) => x.week_offset > 0 && x.valid).length;
    const [jn, je] = [HL.json_num, HL.json_escape];
    out.push('<script type="application/json" id="awr-findings">{"schema":1,"report":{"version":"' + je(w.awr_version) + '","run_id":"' + je(w.run_id) + '","db_name":"' + je(w.db_name) + '","dbid":' + jn(w.dbid, 0) + ',"host":"' + je(w.host_name) + '","target_end":"' + strftime(w.target_end, '%Y-%m-%d %H:%M:%S') + '","win_hours":' + jn(w.win_hours) + ',"step_hours":' + jn(w.step_hours) + ',"weeks_back":' + jn(w.weeks_back, 0) + ',"valid_prior_windows":' + String(nvp) + ',"template":"' + je(w.template) + '","inst_num":' + jn(w.inst_num, 0) + '},"counts":{"cards":' + String(order.length) + ',"large":' + String(ncl) + ',"moderate":' + String(ncm) + '},"cards":[');
    for (const [k, g] of enumerate(order, 1)) {
      const r = lead.get(g);
      const s = HL.metric_scale(r.domain, r.name);
      out.push('{"id":"' + je(HL.card_id(g)) + '","group":"' + je(g) + '","label":"' + je(HL.card_label(g)) + '","severity":"' + je(r.bucket) + '","domain":"' + je(r.domain) + '","metric":"' + je(r.name) + '","unit":"' + je(HL.metric_unit(r.domain, r.name)) + '","current":' + jn(HL._mul(r.cur, s)) + ',"mean":' + jn(HL._mul(r.mu, s)) + ',"sd":' + jn(HL._mul(r.sd, s)) + ',"n":' + jn(r.n, 0) + ',"z":' + jn(r.z, 3) + ',"impact_aas":' + jn(imp.get(g) ?? null, 3) + ',"share_pct":' + jn(_g_shr(imp, g), 0) + '}' + (k < order.length ? ',' : ''));
    }
    out.push(']}</script>');
  }
  function emit(w) {
    let cg, ci, cs, f, g, k, ni, ns, small;
    const out = ['<!-- AWR-SECTION: 07_summary BEGIN -->'];
    const findings = compute_findings(w);
    const canon = findings.filter((f) => f.canonical === 'Y');
    const crit = canon.filter((f) => f.bucket === 'large').length;
    const warn = canon.filter((f) => f.bucket === 'moderate').length;
    const impr = canon.filter((f) => f.bucket === 'improved').length;
    const noted = canon.filter((f) => f.bucket === 'noted').length;
    const folded = findings.filter((f) => f.canonical === 'N' && _FLAGGED.includes(f.bucket)).length;
    const normal = canon.filter((f) => ['typical', 'improved', 'noted', 'flat baseline'].includes(f.bucket)).length;
    const dbt = findings.find((f) => f.domain === 'LOAD' && f.name === 'DB time') ?? null;
    const cpu = findings.find((f) => f.domain === 'LOAD' && f.name === 'DB CPU') ?? null;
    let [lead, gsev, gz, flagcls, imp] = [new Map(), new Map(), new Map(), new Set(), new Map()];
    /* heat_pos order, like the PL/SQL pass
       impact (v1.7, helpers.impact_group / time_added): every row,
       flagged or not; a wait class counts its foreground time only */
    for (f of findings) {
      const ig = HL.impact_group(f.domain, f.name, f.family);
      if (ig && HL.time_added(f.domain, f.name, f.cur, f.mu, f.fg_d) != null) {
        imp.set(ig, HL.time_added(f.domain, f.name, f.cur, f.mu, f.fg_d));
      }
      if (f.canonical !== 'Y' || !_MOVED.includes(f.bucket)) {
        continue;
      }
      g = f.grp;
      if (!lead.has(g)) {
        lead.set(g, f);
        gsev.set(g, 0);
        gz.set(g, 0);
      } else if (HL.lead_better(g, f.bucket, f.family, f.z, lead.get(g).bucket, lead.get(g).family, lead.get(g).z, HL.metric_label(f.domain, f.name), HL.metric_label(lead.get(g).domain, lead.get(g).name))) {
        lead.set(g, f);
      }
      gsev.set(g, Math.max(gsev.get(g), HL.sev_rank(f.bucket)));
      gz.set(g, Math.max(gz.get(g), f.az));
      if (f.domain === 'WAIT') {
        flagcls.add(f.name.startsWith('Wait class: ') ? f.name.slice('Wait class: '.length) : f.name);
      }
    }
    const order = HL.card_order(new Map([...lead.keys()].map((g) => [g, [gsev.get(g), gz.get(g), imp.get(g) ?? null]])));
    /* plan 025: every card but one starts folded in Summary; the open one is
       the first card that is not DB time, else the only card */
    const open_g = order.find((g) => g !== 'DBTIME') ?? (has(order) ? order[0] : null);
    const evs = flagcls.size > 0 ? _events(w) : [];
    const ordered = _table_order(findings);
    _att(out, findings, order, lead, gsev, dbt, imp);
    /* Counts: in Summary the finding CARDS by severity (the verdict pill and
       the rail count the same cards); in All sections the canonical flagged
       ROWS of the detail tables, folded twins apart. */
    const nc = order.length;
    const ncl = order.filter((g) => gsev.get(g) === 2).length;
    const ncm = nc - ncl;
    const meta = '<span class="meta' + (nc ? ' vw in-a' : '') + '">' + (crit > 0 ? '<span><i class="dotk large"></i>' + String(crit) + ' large</span>' : '') + (warn > 0 ? '<span><i class="dotk moderate"></i>' + String(warn) + ' moderate</span>' : '') + '<span><i class="dotk typical"></i>' + String(normal) + ' normal</span>' + (impr > 0 ? '<span title="moved in the good direction; not counted">' + String(impr) + ' improved</span>' : '') + (noted > 0 ? '<span title="informational counters that moved; not counted">' + String(noted) + ' noted</span>' : '') + (folded > 0 ? '<span title="flagged twins of a counted row (SYSMETRIC rate of a SYSSTAT counter, CPU half of the CPU/wait ratio)">' + String(folded) + ' folded</span>' : '') + '</span>';
    out.push('<section id="findings" class="vw in-s in-a sumsec"><h2 id="findings-heading">' + (nc ? '<span class="vw in-s">' + String(nc) + ' finding' + (nc === 1 ? '' : 's') + '</span><span class="vw in-a">Findings</span>' : 'Findings') + (nc ? '<span class="meta vw in-s" title="finding cards by severity">' + (ncl > 0 ? '<span><i class="dotk large"></i>' + String(ncl) + ' large</span>' : '') + (ncm > 0 ? '<span><i class="dotk moderate"></i>' + String(ncm) + ' moderate</span>' : '') + '</span>' : '') + meta + '<small class="h2sub"><span class="vw in-s">' + (nc ? 'From ' + String(crit + warn) + ' flagged metric' + (crit + warn === 1 ? '' : 's') + '; ordered by the DB time each card added' : 'Every scored metric against its prior windows') + '</span><span class="vw in-a">Every scored metric against its prior windows; one table per domain</span></small></h2>');
    /* plan 025: the triage list (Summary): every finding on one screen */
    if (nc) {
      out.push('<div id="triage" class="panel tri vw in-s" role="list" aria-label="Findings in card order"><div class="tri-hd" aria-hidden="true"><span>Finding</span><span>Now &middot; normal</span><span>Share of the DB-time rise</span><span>' + String(w.weeks_back + 1) + ' windows</span></div>');
      for (g of order) {
        out.push(_tri_row(w, g, lead.get(g), dbt, cpu));
      }
      out.push('</div>');
      /* plan 033: the Current window's DBID, snapshot range and nominal
         start / end, for the cards' read-only "Next step" queries (None
         when it is not valid; the model is single-instance, so 07's
         valid-instance list never applies) */
      const cwin = w.valid_windows.find((x) => x.week_offset === 0) ?? null;
      const cw = cwin != null ? [cwin.dbid, cwin.begin_snap_id, cwin.end_snap_id, strftime(cwin.win_start_ts, '%Y-%m-%d %H:%M:%S'), strftime(cwin.win_end_ts, '%Y-%m-%d %H:%M:%S')] : null;
      out.push('<div class="cards vw in-s">');
      for ([k, g] of enumerate(order, 1)) {
        _card(w, out, g, k, lead, ordered, evs, flagcls, dbt, cpu, imp, open_g, findings, cw);
      }
      out.push('</div>');
      /* v1.7: each card's share of the DB-time rise rides on data-shr (CSS ::after) */
      const js = order.map((g) => '["' + HL.card_id(g) + '","' + HL.card_label(g).replaceAll('"', '').replaceAll('<', '') + '","' + (g === 'DBTIME' || _g_shr(imp, g) == null ? '' : String(_g_shr(imp, g))) + '"]').join(',');
      out.push('<script>(function(){var n=document.querySelector(\'nav.toc a[href="#findings"]\');if(!n)return;[' + js + '].forEach(function(c){var a=document.createElement("a");a.className="sub";a.href="#"+c[0];a.setAttribute("data-nodot","");a.textContent=c[1];if(c[2]){var p=(c[2]==="0"?"<1":c[2])+"%";a.setAttribute("data-shr",p);a.title=c[1]+": "+p+" of the DB-time rise";}n.parentNode.insertBefore(a,n.nextSibling);n=a;});})();</script>');
      /* plan 025: the impact cells, row clicks and folding, lifted verbatim */
      const L = chrome.put_lines(chrome.sql_path('sql/07_summary.sql'));
      const i = enumerate(L).filter(([k, [t]]) => t.startsWith('<script>(function(){var d=document,tri=d.getElementById("triage");')).map(([k, [t]]) => k)[0] ?? null;
      const j = range(i, L.length).find((k) => L[k][0] === '})();</script>') ?? null;
      out.push(...L.slice(i, j + 1).map(([t]) => t));
    } else {
      out.push('<div class="panel calm vw in-s"><p class="calm-empty">' + (normal === 0 ? 'Nothing could be scored: a metric needs at least 3 valid prior windows.' : 'No finding: every scored metric sits inside its normal range, or moved too little to matter.') + '</p></div>');
    }
    _findings_json(w, out, order, lead, imp, ncl, ncm);
    _emit_domain_table(out, ordered, 'LOAD', 'Load profile');
    _emit_domain_table(out, ordered, 'METRIC', 'System metrics');
    _emit_domain_table(out, ordered, 'WAIT', 'Wait classes');
    out.push('</section>');
    out.push('<section id="s-changes" class="vw in-s sumsec" hidden><h2>What changed around it<small class="h2sub">Plan and configuration changes under the release flags</small></h2><div class="cards" id="changes-slot"></div></section>');
    out.push('<section id="s-normal" class="vw in-s sumsec"><h2>Checked and normal<span class="meta"><span><i class="dotk typical"></i>' + String(normal) + ' normal</span></span><small class="h2sub">Every other scored metric, against the same prior windows</small></h2>');
    if (normal === 0) {
      out.push('<div class="panel calm"><p class="calm-empty">Nothing could be scored as normal: a metric needs at least 3 valid prior windows.</p></div>');
    } else {
      /* plan 032: count the three groups first, so the folded summary line
         can name them; they add up to `normal` */
      cg = cs = ci = 0;
      for (f of ordered) {
        if (f.canonical !== 'Y') {
          continue;
        }
        if (f.bucket === 'typical' && f.az <= 2 || f.bucket === 'flat baseline') {
          cg += 1;
        } else if (f.bucket === 'typical' && f.az > 2 || f.bucket === 'noted') {
          cs += 1;
        } else if (f.bucket === 'improved') {
          ci += 1;
        }
      }
      /* plan 032: the body folds to one line in the Summary view; open when
         there is no finding card (then this section is the story) */
      out.push('<details class="calm-fold"' + (nc === 0 ? ' open' : '') + '><summary class="calm-sum"><span><b>' + String(cg) + '</b> metric' + (cg === 1 ? '' : 's') + ' within the normal range</span><span>&middot; <b>' + String(cs) + '</b> moved too little to matter</span><span>&middot; ' + (ci === 0 ? 'nothing improved materially' : '<b>' + String(ci) + '</b> improved') + '</span></summary>');
      out.push('<div class="panel calm"><div class="ngrid">');
      let [grid, more, first] = [0, 0, null];
      for (const pas of [1, 2]) {
        for (f of ordered) {
          if (f.canonical === 'Y' && (pas === 1 && f.bucket === 'typical' && f.az <= 2 || pas === 2 && f.bucket === 'flat baseline')) {
            if (first == null) {
              first = f.domain.toLowerCase();
            }
            if (grid < 18) {
              out.push(_nr_row(f));
              grid += 1;
            } else {
              more += 1;
            }
          }
        }
      }
      out.push('</div>' + (more > 0 ? '<p class="calm-more">and ' + String(more) + ' more normal row' + (more === 1 ? '' : 's') + ' in the <a href="#findings-' + first + '">Findings tables</a> (All sections).</p>' : '') + '</div>');
      [small, ns, imp, ni] = ['', 0, '', 0];
      for (f of ordered) {
        if (f.canonical !== 'Y') {
          continue;
        }
        if (f.bucket === 'typical' && f.az > 2 || f.bucket === 'noted') {
          if (ns < 6) {
            small += _nr_row(f);
          }
          ns += 1;
        } else if (f.bucket === 'improved') {
          if (ni < 6) {
            imp += _nr_row(f);
          }
          ni += 1;
        }
      }
      out.push('<div class="calm-notes"><div class="panel note"><h3 title="Past a z threshold but under the metric\'s materiality floor (sql/lib/metric_policy.plsql), or an informational counter">Moved, too small to matter</h3>' + (ns === 0 ? '<p>Nothing crossed a threshold without clearing its floor.</p>' : small) + (ns > 6 ? '<p class="calm-more">and ' + String(ns - 6) + ' more</p>' : '') + '</div>');
      out.push('<div class="panel note improved"><h3 title="A material move in the good direction: not a finding, not counted">' + (ni === 0 ? 'Improved: none material' : 'Improved') + '</h3>' + (ni === 0 ? '<p>Nothing moved materially in the good direction.</p>' : imp) + (ni > 6 ? '<p class="calm-more">and ' + String(ni - 6) + ' more</p>' : '') + '</div></div>');
      out.push('</details>');
    }
    out.push('</section>');
    out.push('<section id="s-lib" class="vw in-s vhead"><h2>Evidence library<small class="h2sub">Every other section, one line each; open a row to read it here</small></h2></section>');
    out.push(..._timeline(w, _table_order(findings)));
    out.push('<!-- AWR-SECTION: 07_summary END -->');
    return out.join('\n');
  }
  /* ---- v1.6.0 Timeline: 07's emit_timeline (headline + flagged rows) ------- */
  const _HL = ['LOAD:DB time', 'LOAD:DB CPU', 'METRIC:Database Wait Time Ratio', 'LOAD:session logical reads', 'LOAD:physical reads', 'LOAD:physical read total bytes', 'LOAD:table scans (long tables)', 'METRIC:SQL Service Response Time', 'METRIC:Host CPU Utilization (%)', 'LOAD:redo size', 'LOAD:parse count (hard)'];
  function _hl_rank(f) {
    const k = f.domain + ':' + f.name;
    return _HL.includes(k) ? _HL.indexOf(k) + 1 : null;
  }
  function _tl_row(w, f, cls) {
    const s = HL.metric_scale(f.domain, f.name);
    const u = HL.metric_unit(f.domain, f.name);
    const tw = f.canonical === 'N' ? 'Y' : 'N';
    return HL.tl_bars(w, HL.wg_csv(w, f.vals, s), HL._mul(f.mu, s), HL._mul(f.sd, s), tw === 'N' ? f.bucket : null, HL.tl_lab(_f_ent(f), (f.domain === 'WAIT' ? 'wait class, ' + u : u) + (tw === 'Y' ? ', twin' : ''), HL.esc(f.name), f.domain === 'WAIT' ? f.name.slice('Wait class: '.length) : null), HL.tl_gut(HL._mul(f.cur, s), HL._mul(f.mu, s), HL._mul(f.sd, s), f.bucket, null, tw), 'tl-' + _find_id(f), ((cls || '') + (tw === 'Y' ? ' twin' : '')).trim() || null, HL.esc(HL.metric_label(f.domain, f.name)), u);
  }
  function _timeline(w, ordered) {
    let f;
    let [out, n] = [[], 0];
    for (let hr = 1; hr < 12; hr++) {
      for (f of ordered) {
        if (_hl_rank(f) === hr) {
          out.push((n === 0 ? HL.tl_open('metrics') : '') + _tl_row(w, f, null));
          n += 1;
        }
      }
    }
    for (f of ordered) {
      if (['LOAD', 'METRIC'].includes(f.domain) && _hl_rank(f) == null && _MOVED.includes(f.bucket) && f.canonical === 'Y') {
        out.push((n === 0 ? HL.tl_open('metrics') : '') + _tl_row(w, f, null));
        n += 1;
      }
    }
    if (n) {
      out.push(HL.tl_close());
    }
    n = 0;
    for (f of ordered) {
      if (f.domain === 'WAIT' && _MOVED.includes(f.bucket)) {
        out.push((n === 0 ? HL.tl_open('waits') : '') + _tl_row(w, f, 'w'));
        n += 1;
      }
    }
    if (n) {
      out.push(HL.tl_close());
    }
    return out;
  }
  return { _BUCKET_RANK, _TAIL, _FLAGGED, _MOVED, Finding, _unified_rows, _fg_wait_deltas, compute_findings, _table_order, _TWIN_CHIP, _find_id, _src_link, _emit_domain_table, _events, _DOM_WORD, _AXIS, _ev_row, _f_ent, _nr_row, _SPLIT_CARD, _head_txt, _g_shr, _f_up, _ev_up, _commit_lat_up, _pick_hint, _card, _tri_row, _att, _findings_json, emit, _HL, _hl_rank, _tl_row, _timeline };
})();

/* sql/09_ash_timeline.sql: the ASH payloads (AWR_DATA.ashx / .ashe) of the
Activity charts, the DB time card and the Timeline's Activity lane row, over
the full compared span (range_start = target_end - weeks_back * step -
win_hours .. target_end), ON CPU as 'CPU', Idle excluded.  The section shows
nothing of its own; the format is described at the top of the SQL.

Data: w.ash(), the samples of every minute by class and by event. */
mods.s09_ash_timeline = (function () {
  const { ora_round, ts_min } = HL;
  const SQL = chrome.sql_path('sql/09_ash_timeline.sql');
  function emit(w) {
    const L = chrome.put_lines(SQL).map(([t]) => t);
    const bh = w.bucket_hours, total_hours = Math.max(w.weeks_back * w.step_hours + w.win_hours, 1);
    const total_buckets = Math.max(Math.ceil(total_hours / bh), 1);
    return [L[0], ..._timeline(w, w.span_start, total_hours, total_buckets, bh, w.ash(), new _Fine(w)), L.at(-1)].join('\n');
  }
  /* AWR_DATA.ashx + the Activity lane row (same scan) */
  const _CLS_RANK = { CPU: 1, 'User I/O': 2, 'System I/O': 3, Commit: 4, Application: 5, Concurrency: 6, Network: 7, Configuration: 8, Scheduler: 9, Cluster: 10, Administrative: 11, Queueing: 12, Other: 99 };
  /* RTRIM(TO_CHAR(ROUND(v, 6), 'FM9999999990D999999'), '.') -- bh / wh */
  function hr_tok(v) {
    return HL.to_char_trim(ora_round(v, 6), 6);
  }
  /* RTRIM(TO_CHAR(ROUND(v, 3), 'FM9999999990D999'), '.') */
  function aas_tok(v) {
    return HL.to_char_trim(ora_round(v || 0, 3), 3);
  }
  /* the 1-minute detail (ashx.fine / ashe.fine) */
  const FCAP = 40000;
  class _Fine {
    constructor(w) {
      const wb = w.weeks_back, st = w.step_hours, wh = w.win_hours;
      let nf = st >= wh ? Math.floor(FCAP / (wh * 60)) : Math.floor((FCAP / 60 - wh) / st) + 1;
      nf = Math.min(wb + 1, Math.max(nf, 1));
      const jmin = wb - nf + 1, mend = HL.ora_round((w.target_end - w.span_start) / 60, 0);
      const mmin = wh * 60 > FCAP ? Math.max(0, mend - FCAP) : 0;
      const segs = [];
      for (let j = jmin; j <= wb; j++) {
        const a = Math.max(HL.ora_round(j * st * 60, 0), mmin), b = Math.min(HL.ora_round((j * st + wh) * 60, 0), mend), l = segs[segs.length - 1];
        if (b <= a) continue;
        if (l && a <= l[1]) l[1] = Math.max(l[1], b); else segs.push([a, b]);
      }
      this.segs = segs; this.capped = jmin > 0 || mmin > 0;
      this.jmin = jmin; this.mmin = mmin; this.mend = mend;
    }
    series(n) {
      const out = []; let z = 0;
      const gap = () => { if (z) out.push(z === 1 ? '0' : '-' + z); z = 0; };
      for (const [a, b] of this.segs) for (let m = a; m < b; m++) { if (n[m] === 0) z++; else { gap(); out.push(String(n[m])); } }
      gap();
      return ['['].concat(chrome.put_clob_chunked(out.join(',')), [']']);
    }
    block(rows) {
      const out = ['],', '"fine":{"bm":1,"capped":' + (this.capped ? '1' : '0') + ',"segs":['];
      out.push(...chrome.put_clob_chunked(this.segs.map(([a, b]) => '[' + a + ',' + (b - a) + ']').join(',')));
      out.push('],"vals":[');
      rows.forEach((g, i) => { if (i) out.push(','); out.push(...this.series(g)); });
      out.push(']}};</script>');
      return out;
    }
  }
  /* samples per chart bucket of cbh hours */
  function _buckets(n, nc, cbh) {
    const out = new Array(nc).fill(0);
    for (let m = 0; m < n.length; m++) if (n[m]) out[Math.floor(m / 60 / cbh)] += n[m];
    return out;
  }
  /* samples per compared window, oldest first; a minute counts in every window that holds it */
  function _wins(w, n) {
    return range(w.weeks_back + 1).map((j) => { let t = 0; const b = Math.min(n.length, Math.ceil((j * w.step_hours + w.win_hours) * 60 - 1e-6)); for (let m = Math.ceil(j * w.step_hours * 60 - 1e-6); m < b; m++) t += n[m]; return t; });
  }
  /* AWR_DATA.ashe: the top 14 events (samples desc, name asc), biggest
     first, then "Other events" (only when more are left). */
  function _events(w, range_start, total_hours, cbh, nc, ash, fine) {
    let b, e, i;
    const top = sorted([...ash.ev.keys()], (e) => [-ash.ev.get(e).total, e]).slice(0, 14);
    const names = top.concat(ash.ev.size > top.length ? ['Other events'] : []);
    const rows = top.map((e) => ash.ev.get(e).n);
    if (names.length > top.length) {
      const o = ash.all.slice();
      for (const n of rows) for (let m = 0; m < o.length; m++) o[m] -= n[m];
      rows.push(o);
    }
    const out = ['<script>AWR_DATA.ashe={"t0":"' + ts_min(range_start) + '","end":"' + ts_min(w.target_end) + '","bh":' + hr_tok(cbh) + ',"wh":' + hr_tok(w.win_hours) + ',"classes":['];
    for ([i, e] of enumerate(names)) {
      out.push((i ? ',' : '') + '"' + HL.json_escape(e) + '"');
    }
    /* ecls (v1.6.1): each series' wait class, "Other events" -> null */
    out.push('],"ecls":[' + top.map((e) => '"' + HL.json_escape(ash.ev.get(e).cls) + '"').join(',') + (names.length > top.length ? ',null' : ''));
    out.push('],"vals":[');
    for (i = 0; i < names.length; i++) {
      const n = _buckets(rows[i], nc, cbh), vals = [];
      for (b = 0; b < nc; b++) {
        const cov = Math.min(cbh, total_hours - b * cbh);
        vals.push(aas_tok(cov > 0 ? n[b] / (360 * cov) : 0));
      }
      out.push((i ? ',' : '') + '[');
      out.push(...chrome.put_clob_chunked(vals.join(',')));
      out.push(']');
    }
    out.push('],"win":[');
    for (i = 0; i < names.length; i++) out.push((i ? ',' : '') + '[' + _wins(w, rows[i]).map((n) => aas_tok(n / (360 * w.win_hours))).join(',') + ']');
    out.push(...fine.block(rows));
    return out;
  }
  function _timeline(w, range_start, total_hours, total_buckets, bh, ash, fine) {
    let b, c, cnt, i, k, n, row, ssum;
    const out = [];
    /* the fine grid; coarsened only past 10000 buckets (SQL v_m) */
    const m = Math.max(1, Math.ceil(total_buckets / 10000));
    const cbh = m * bh;
    const nc = Math.ceil(total_buckets / m);
    const classes = sorted([...ash.cls.keys()], (c) => [_CLS_RANK[c] ?? 50, c]);
    /* [week_offset][class] */
    const by_win = (f) => { const t = new Map(classes.map((c) => [c, _wins(w, ash.cls.get(c)[f])])); return (k, c) => t.has(c) ? t.get(c)[w.weeks_back - k] : 0; };
    const wcells = by_win('n'), wfcells = by_win('fg'), any_ash = classes.length > 0;
    const valid = new Map(w.windows.map((win) => [win.week_offset, win.valid_flag]));
    out.push('<script>AWR_DATA.ashx={"t0":"' + ts_min(range_start) + '","end":"' + ts_min(w.target_end) + '","bh":' + hr_tok(cbh) + ',"wh":' + hr_tok(w.win_hours) + ',"classes":[');
    for ([i, c] of enumerate(classes)) {
      out.push((i ? ',' : '') + '"' + c.replaceAll('"', '\\"') + '"');
    }
    out.push('],"vals":[');
    for ([i, c] of enumerate(classes)) {
      const vals = [], cells = _buckets(ash.cls.get(c).n, nc, cbh);
      for (b = 0; b < nc; b++) {
        n = cells[b];
        const cov = Math.min(cbh, total_hours - b * cbh);
        vals.push(aas_tok(cov > 0 ? n / (360 * cov) : 0));
      }
      out.push((i ? ',' : '') + '[');
      out.push(...chrome.put_clob_chunked(vals.join(',')));
      out.push(']');
    }
    out.push('],"win":[');
    const wtot = new Map(range(w.weeks_back + 1).map((k) => [k, 0]));
    const [cc, cm] = [new Map(), new Map()];
    for ([i, c] of enumerate(classes)) {
      [row, ssum, cnt] = [[], 0, 0];
      for (k = w.weeks_back; k > -1; k--) {
        const aas = wcells(k, c) / (360 * w.win_hours);
        row.push(aas_tok(aas));
        wtot.set(k, wtot.get(k) + aas);
        if (k === 0) {
          cc.set(i, aas);
        } else if ((valid.get(k) ?? null) === 'Y') {
          ssum += aas;
          cnt += 1;
        }
      }
      cm.set(i, cnt ? ssum / cnt : null);
      out.push((i ? ',' : '') + '[' + row.join(',') + ']');
    }
    out.push('],"winfg":[');
    for ([i, c] of enumerate(classes)) {
      row = range(w.weeks_back, -1, -1).map((k) => aas_tok(wfcells(k, c) / (360 * w.win_hours)));
      out.push((i ? ',' : '') + '[' + row.join(',') + ']');
    }
    const [pkv, pkm] = _peaks(w, fine, ash.all, valid, any_ash);
    out.push(..._pk_lines(w, range_start, pkv, pkm));
    const [cpn, cpu] = _cpu(w);
    out.push(..._cpu_lines(w, cpn, cpu, wfcells, valid, any_ash));
    /* the SQL's fine_head follows the cpu object's own '},' (no '],' here) */
    out.push(...fine.block(classes.map((c) => ash.cls.get(c).n)).slice(1));
    out.push(..._events(w, range_start, total_hours, cbh, nc, ash, fine));
    if (!any_ash) {
      return out;
    }
    const prior = range(w.weeks_back, 0, -1).filter((k) => (valid.get(k) ?? null) === 'Y').map((k) => wtot.get(k));
    const cur = wtot.get(0);
    const mu = prior.length > 0 ? sum(prior) / prior.length : null;
    const tot = range(w.weeks_back, -1, -1).map((k) => HL.wg_tok(wtot.get(k))).join(',');
    const leg = classes.map((c) => '<li><i class="sw" data-wc="' + HL.esc(c) + '"></i>' + HL.esc(c) + '</li>').join('');
    let gut = '<div class="g" role="cell" title="ASH active sessions, Current vs the mean of the valid prior windows; ASH is not scored"><div class="gl1">' + HL.delta_span(cur, mu, null, 'Y').replace('class="d ', 'class="d d1 ') + '<span class="z">total</span></div>';
    const chosen = [];
    for (let _ = 0; _ < Math.min(3, classes.length); _++) {
      k = null;
      for (i = 0; i < classes.length; i++) {
        if (chosen.includes(i)) {
          continue;
        }
        if (k == null || cc.get(i) > cc.get(k)) {
          k = i;
        }
      }
      if (k == null || cc.get(k) <= 0) {
        break;
      }
      chosen.push(k);
      gut += '<span class="d3"><i class="sw" data-wc="' + HL.esc(classes[k]) + '"></i>' + HL.esc(classes[k]) + ' ' + HL.delta_span(cc.get(k), cm.get(k), null, 'Y').replace(/<[^>]+>/g, '') + '</span>';
    }
    gut += '</div>';
    row = '<div class="r ash" id="tl-activity" data-v="' + tot + '" data-name="Active sessions (ASH)" data-unit="AAS" role="row"><div class="l" role="rowheader"><span class="nm">' + HL.ent('Active sessions', 'activity', 'chart') + '</span><span class="sub">ASH, by wait class</span><ul class="leg">' + leg + '</ul><span class="axn" aria-hidden="true"></span></div>';
    for (k = w.weeks_back; k > -1; k--) {
      row += '<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '"><span class="v">' + HL.fmt_num(wtot.get(k)) + '</span></div>';
    }
    out.push(HL.tl_open('activity') + row + gut + '</div>' + HL.tl_close());
    return out;
  }
  /* plan 041: each window's busiest minute (ashx.pk) */
  /* {week_offset: AAS}, {week_offset: minute since range_start}; only a
     valid window inside the fine reach (the SQL's loop over v_fm) */
  function _peaks(w, fine, all, valid, any_ash) {
    const [wb, st, wh] = [w.weeks_back, w.step_hours, w.win_hours];
    const [pkv, pkm] = [new Map(), new Map()];
    for (let k = 0; k <= wb; k++) {
      const j = wb - k;
      if (!(any_ash && j >= fine.jmin && (valid.get(k) ?? null) === 'Y')) {
        continue;
      }
      const a = Math.max(Math.trunc(ora_round(j * st * 60, 0)), fine.mmin);
      const b = Math.min(Math.trunc(ora_round((j * st + wh) * 60, 0)), fine.mend);
      let [best, bm] = [-1, null];
      for (let mi = a; mi < b; mi++) {
        if ((all[mi] || 0) > best) {
          [best, bm] = [all[mi] || 0, mi];
        }
      }
      if (bm != null) {
        pkv.set(k, best / 6);
        pkm.set(k, bm);
      }
    }
    return [pkv, pkm];
  }
  function _pk_ts(range_start, mi) {
    return ts_min(range_start + mi * 60);
  }
  /* '],"pk":[' + the entries (lines under 30000 bytes), oldest first */
  function _pk_lines(w, range_start, pkv, pkm) {
    let [out, row] = [['],"pk":['], ''];
    for (let k = w.weeks_back; k > -1; k--) {
      const tok = (k < w.weeks_back ? ',' : '') + '[' + String(k) + ',' + (pkv.has(k) ? aas_tok(pkv.get(k)) + ',"' + _pk_ts(range_start, pkm.get(k)) + '"' : 'null,null') + ']';
      if (row && row.length + tok.length > 30000) {
        out.push(row);
        row = '';
      }
      row += tok;
    }
    if (row) {
      out.push(row);
    }
    return out;
  }
  /* plan 042: CPU capacity per window (ashx.cpu) */
  /* {week_offset: cpu_count}, {week_offset: DB CPU AAS}: unknown when an
     instance of the window is skipped or has no value */
  function _cpu(w) {
    const [cpn, cpu] = [new Map(), new Map()], tm = w.T.tm, g = tm.groups.findIndex((x) => x[0] === 'DB CPU');
    for (const win of w.windows) {
      if (!win.valid || w.inst_windows.some((r) => r.k === win.week_offset && !r.valid)) {
        continue;
      }
      const n = win.rows.map((r) => w.cpu_count(r));
      if (n.every((x) => x != null)) {
        cpn.set(win.week_offset, sum(n));
      }
      const v = w.deltas('tm', ['us'])[win.week_offset].get('DB CPU');
      if (v && win.dur_sec > 0 && win.rows.every((r) => WORLD.group(tm).get(r.di).some((x) => x.g === g))) {
        cpu.set(win.week_offset, v[1] / 1000000 / win.dur_sec);
      }
    }
    return [cpn, cpu];
  }
  function _cpu_ash(w, k, wfcells, any_ash) {
    return any_ash ? wfcells(k, 'CPU') / (360 * w.win_hours) : null;
  }
  /* '],"cpu":{"n":[...],"used":[...],"cur":{...}},' as the SQL prints it */
  function _cpu_lines(w, cpn, cpu, wfcells, valid, any_ash) {
    const out = ['],"cpu":{"n":['];
    for (const [p, tab] of [[1, cpn], [2, cpu]]) {
      if (p === 2) {
        out.push('],"used":[');
      }
      let row = '';
      for (let k = w.weeks_back; k > -1; k--) {
        const tok = (k < w.weeks_back ? ',' : '') + (tab.has(k) ? aas_tok(tab.get(k)) : 'null');
        if (row && row.length + tok.length > 30000) {
          out.push(row);
          row = '';
        }
        row += tok;
      }
      if (row) {
        out.push(row);
      }
    }
    const ash = (valid.get(0) ?? null) === 'Y' ? _cpu_ash(w, 0, wfcells, any_ash) : null;
    out.push('],"cur":{"n":' + (cpn.has(0) ? aas_tok(cpn.get(0)) : 'null') + ',"used":' + (cpu.has(0) ? aas_tok(cpu.get(0)) : 'null') + ',"pct":' + (cpn.has(0) && cpu.has(0) ? aas_tok(cpu.get(0) / cpn.get(0) * 100) : 'null') + ',"ash":' + (ash != null ? aas_tok(ash) : 'null') + '}},');
    return out;
  }
  return { emit };
})();

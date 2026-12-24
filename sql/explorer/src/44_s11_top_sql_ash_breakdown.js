/* sql/11_top_sql_ash_breakdown.sql: one stacked-area ASH card per SQL in
section 06's Top-N pool, split by individual wait event (top 7 by sample
count, remainder lumped as 'Other', ON CPU as 'CPU'), over the same range /
bucket grid as section 09.

Pool rule (the SQL's agg / ranked / per_exec / delta_ranked / picked chain):
per valid window, rank every SQL_ID by elapsed, CPU, buffer gets and
executions; the pool is the union of the top_n of each (value above 0) plus
the top_n per-exec regressions.  It is then ranked by ASH samples in the
range and capped at 30 charts.  Data: w.ash_sql(). */
mods.s11_top_sql_ash_breakdown = (function () {
  const { esc, is_oracle_schema, ora_round, to_char_fixed, ts_min } = HL;
  const SQL = chrome.sql_path('sql/11_top_sql_ash_breakdown.sql');
  const TOP_EVENTS = 7;
  const MAX_CHARTS = 30;
  const MIN_SAMPLES = 5;
  function bucket_label(bh) {
    if (bh === 1) {
      return '1-hour';
    }
    if (bh < 1 && mod(bh * 60, 1) === 0) {
      return String(py_round(bh * 60)) + '-min';
    }
    return HL.to_char_trim(bh, 2) + '-hour';
  }
  function windows_json(w) {
    const parts = [];
    for (const win of sorted(w.windows, (x) => -x.week_offset)) {
      const lbl = win.week_offset === 0 ? 'current' : 'w-' + String(win.week_offset);
      parts.push('["' + ts_min(win.win_start_ts) + '","' + ts_min(win.win_end_ts) + '","' + lbl + '",' + (win.valid_flag === 'Y' ? '"1"' : '"0"') + ']');
    }
    return '[' + parts.join(',') + ']';
  }
  /* 06's picked CTE: union of the four per-window top_n rankings plus
     the top_n per-exec regressions. */
  function picked_pool(w) {
    let _cpu, _d, _gets, byw, ela, execs, sid;
    const top_n = w.top_n;
    const picked = new Set();
    const per_exec = new Map();
    for (const win of w.valid_windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        continue;
      }
      const rows = [...m.sql].map(([sid, x]) => [sid, x.execs, x.elapsed_us, x.cpu_us, x.gets]);
      for (const [col, key] of [[2, 'ela'], [3, 'cpu'], [4, 'gets'], [1, 'exec']]) {
        const ranked = sorted(rows, (r) => [-r[col], r[0]]);
        for (const [rn, r] of enumerate(ranked, 1)) {
          if (rn <= top_n && r[col] > 0) {
            picked.add(r[0]);
          }
        }
      }
      for ([sid, execs, ela, _cpu, _gets] of rows) {
        const pe = execs > 0 ? ela / execs : null;
        setdefault(per_exec, sid, new Map()).set(win.week_offset, [pe, execs]);
      }
    }
    const deltas = [];
    for ([sid, byw] of per_exec) {
      const cur = byw.get(0) ?? null;
      if (cur == null || cur[0] == null) {
        continue;
      }
      const priors = [...byw].filter(([k, v]) => k > 0 && v[0] != null).map(([k, v]) => v[0]);
      if (priors.length === 0) {
        continue;
      }
      const prior_pe = sum(priors) / priors.length;
      if (cur[0] > prior_pe && cur[1] >= 3) {
        deltas.push([cur[0] - prior_pe, sid]);
      }
    }
    sort_by(deltas, (d) => [-d[0], d[1]]);
    for ([_d, sid] of deltas.slice(0, top_n)) {
      picked.add(sid);
    }
    return picked;
  }
  function emit(w) {
    let etot, ev, sid, tot;
    const L = chrome.put_lines(SQL).map(([t]) => t);
    const out = [];
    const bh = w.bucket_hours;
    const range_start = w.target_end - (w.weeks_back * w.step_hours + w.win_hours) * 3600;
    const range_end = w.target_end;
    const total_hours = Math.max((range_end - range_start) / 3600, 1);
    const total_buckets = Math.max(Math.trunc(-Math.floor(-total_hours / bh)), 1);
    const hourly = bh === 1 ? 'hourly' : bucket_label(bh);
    out.push(L[0]);
    out.push('<section id="topsql-ash" class="vw in-a"><h2>Top SQL activity<small class="h2sub">ASH samples of each Top SQL statement by wait event, ' + hourly + ', ' + ts_min(range_start) + ' &rarr; ' + ts_min(range_end) + '</small></h2>');
    const hours_json = '[' + range(total_buckets).map((b) => '"' + ts_min(range_start + b * bh * 3600) + '"').join(',') + ']';
    const wjson = windows_json(w);
    /* ---- pool: picked, ranked by its ASH samples, capped */
    const raw = w.ash_sql();
    const pool = sorted([...picked_pool(w)].map((sid) => [raw.has(sid) ? raw.get(sid).total : 0, sid]), (t) => [-t[0], t[1]]).slice(0, MAX_CHARTS);
    /* ---- lump events beyond the top 7 per SQL into 'Other' */
    const cells = new Map(), evt_totals = new Map(), sql_totals = new Map();
    for (const [total, sid] of pool) {
      if (total === 0) {
        continue;
      }
      const c = new Map(), et = new Map();
      for (const [rk, [ev, x]] of enumerate(sorted([...raw.get(sid).ev], ([ev, x]) => [-x.total, ev]))) {
        const name = rk < TOP_EVENTS ? ev : 'Other';
        const a = setdefault(c, name, new Float64Array(total_buckets));
        x.n.forEach((v, b) => { a[b] += v; });
        et.set(name, (et.get(name) ?? 0) + x.total);
      }
      cells.set(sid, c);
      evt_totals.set(sid, et);
      sql_totals.set(sid, total);
    }
    if (sql_totals.size === 0) {
      out.push(L[2]);
      out.push('</section>');
      out.push('<!-- AWR-SECTION: 11_top_sql_ash_breakdown END -->');
      return iter(out).join('\n');
    }
    const order = sorted([...sql_totals], (kv) => [-kv[1], kv[0]]);
    const dom = new Map(order.map(([sid]) => [sid, sorted([...evt_totals.get(sid)], (kv) => [-kv[1], kv[0]])[0][0]]));
    function sql_text(sid) {
      const s = w.sql_text(sid);
      return s == null ? '(sql text not available)' : s.slice(0, 200).replaceAll('\n', ' ').replaceAll('\x0d', ' ');
    }
    const sql_sys = (sid) => is_oracle_schema(w.sql_info(sid).schema);
    /* ---- cards */
    let rendered = 0;
    let skipped = 0;
    const below = [];
    for ([sid, tot] of order) {
      if (tot < MIN_SAMPLES) {
        skipped += 1;
        below.push(esc(sid) + ' (' + String(tot) + ')');
        continue;
      }
      rendered += 1;
      out.push('<div class="ash-sql-card" id="ash-card-' + sid + '" data-sys="' + sql_sys(sid) + '">');
      out.push('  <div class="ash-sql-head"><code>' + esc(sid) + '</code> <a class="xlink" href="#sql-' + sid + '" title="This SQL in the Top SQL pool">&#8599; Top SQL</a> &middot; <span class="ash-sql-meta">' + String(tot) + ' ASH samples &middot; dominant: <b>' + esc(dom.get(sid) ?? 'n/a') + '</b></span></div>');
      out.push('  <pre class="ash-sql-snippet">' + esc(sql_text(sid)) + '</pre>');
      out.push('  <div class="chart-wrap chart-ash-sql" id="ash-sql-' + sid + '"></div>');
      out.push('</div>');
    }
    if (skipped > 0) {
      out.push('<details class="method"><summary>' + String(skipped) + ' SQLs below the ' + String(MIN_SAMPLES) + '-sample ASH threshold, listed without a chart</summary><p class="mono">' + iter(below).join(' &middot; ') + '</p></details>');
      out.push('<p class="ash-sql-footnote" style="font-size:11px;color:var(--muted);margin:8px 0 0 0">Showing ' + String(rendered) + ' SQL chart(s); ' + String(skipped) + ' SQL(s) had fewer than ' + String(MIN_SAMPLES) + ' ASH samples and are listed as placeholders.</p>');
    }
    /* ---- JS payload + per-chart init
       <script> */
    out.push(L[11]);
    /* (function(){ */
    out.push(L[12]);
    /* AWR_DATA.topSqlAsh = { */
    out.push(L[13]);
    out.push('hours:');
    out.push(...chrome.put_clob_chunked(hours_json));
    out.push(',');
    out.push('windows:' + wjson + ',');
    out.push('charts:[');
    let first_sql = true;
    for ([sid, tot] of order) {
      if (tot < MIN_SAMPLES) {
        continue;
      }
      const events = sorted([...evt_totals.get(sid)], (kv) => [-kv[1], kv[0]]);
      if (first_sql) {
        first_sql = false;
      } else {
        out.push(',');
      }
      out.push('{id:"ash-sql-' + sid + '",sqlId:"' + sid + '",total:' + String(tot) + ',events:[');
      let first_evt = true;
      for ([ev, etot] of events) {
        const vals = range(total_buckets).map((b) => to_char_fixed(cells.get(sid).get(ev)[b] / (bh * 360), 4));
        if (first_evt) {
          first_evt = false;
        } else {
          out.push(',');
        }
        out.push('{"name":"' + ev.replaceAll('"', '\\"') + '","total":' + String(etot) + ',"vals":[');
        out.push(...chrome.put_clob_chunked(vals.join(',')));
        out.push(']}');
      }
      out.push(']}');
    }
    out.push(']};');
    /* the bootstrap's first line */
    const i0 = L.indexOf('if(!window.echarts) return;');
    /* verbatim bootstrap .. </script> */
    out.push(...L.slice(i0, L.indexOf('</script>', i0) + 1));
    out.push('</section>');
    out.push('<!-- AWR-SECTION: 11_top_sql_ash_breakdown END -->');
    return out.join('\n');
  }
  return { emit };
})();

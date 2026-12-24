/* Shared core of the two wait-event sections (sql/04_waits_fg.sql and
sql/05_waits_bg.sql).  Both SQL emitters share the same
pairs -> bounds -> deltas -> ranked -> top_n_events -> grid shape, the
same ECharts stacked-bar script and the same two per-event tables; the
few places they differ (headings, chart-class ordering, the FG-only
wait-class rollup table) are parameters / extra calls in s04 / s05.

Not a section itself (no emit()). */
mods._waits = (function () {
  const PALETTE = '["#2563eb","#a855f7","#14b8a6","#f59e0b","#ef4444","#ec4899","#6366f1","#84cc16","#f97316","#0ea5e9","#d946ef","#64748b"]';
  /* [dict-or-None] indexed by week_offset: the non-Idle event deltas of
     each VALID window (None = skipped window -> no `deltas` rows at all,
     i.e. NULL measures in the SQL's grid). */
  function window_deltas(w, getter, other_for_null_class = false) {
    const out = [];
    for (const win of w.windows) {
      const m = w.window_metrics(win);
      if (m == null) {
        out.push(null);
        continue;
      }
      const d = new Map();
      for (let [ev, [cls, waits, us]] of getter(m)) {
        cls = cls || (has(other_for_null_class) ? 'Other' : null);
        if (cls === 'Idle') {
          continue;
        }
        d.set(ev, [cls, Number(waits), Number(us)]);
      }
      out.push(d);
    }
    return out;
  }
  /* Oracle RANK() OVER (ORDER BY v DESC): 1 + number of strictly greater. */
  function _rank_desc(vals) {
    return new Map([...vals].map(([k, v]) => [k, 1 + [...vals.values()].filter((x) => x > v).length]));
  }
  /* The v_evts collection: one record per event that ranked <= top_n
     (time_waited_us > 0) in ANY window, in the SQL's ORDER BY. */
  function event_rows(w, deltas) {
    let cls, d, ev, k;
    const n_win = deltas.length;
    /* per window: {event: rnk} for the top_n */
    const ranks = [];
    for (d of deltas) {
      if (!d || d.size === 0) {
        ranks.push(new Map());
        continue;
      }
      const pos = new Map([...d].filter(([ev, t]) => t[2] > 0).map(([ev, t]) => [ev, t[2]]));
      const r = _rank_desc(pos);
      ranks.push(new Map([...r].filter(([ev, rk]) => rk <= w.top_n).map(([ev, rk]) => [ev, rk])));
    }
    const events = new Map();
    for (k = 0; k < n_win; k++) {
      for (ev of ranks[k].keys()) {
        events.set(ev, deltas[k].get(ev)[0]);
      }
    }
    const rows = [];
    for ([ev, cls] of events) {
      const us = Array(n_win).fill(null);
      const waits = Array(n_win).fill(null);
      const rnk = Array(n_win).fill(null);
      for (k = 0; k < n_win; k++) {
        d = deltas[k];
        if (d != null && d.has(ev)) {
          us[k] = d.get(ev)[2];
          waits[k] = d.get(ev)[1];
        }
        rnk[k] = ranks[k].get(ev) ?? null;
      }
      function ms(k) {
        if (us[k] == null || !(waits[k])) {
          return null;
        }
        return us[k] / waits[k] / 1000;
      }
      const cur_us = us[0];
      const cur_ms = ms(0);
      const cur_rnk = rnk[0];
      const prior_us = range(1, n_win).map((k) => us[k]);
      const prior_ms = range(1, n_win).filter((k) => us[k] != null).map((k) => ms(k));
      const [mu_us, sd_us, n_us] = HL.mean_sd(prior_us);
      const [mu_ms, sd_ms, n_ms] = HL.mean_sd(prior_ms);
      const sec = us.map((v) => v == null ? null : v / 1000000);
      const msv = range(n_win).map((k) => ms(k));
      rows.push({ event_name: ev, wait_class: cls, cur_us: cur_us, cur_ms: cur_ms, cur_rnk: cur_rnk, mu_us: mu_us, sd_us: sd_us, n_us: n_us, mu_ms: mu_ms, sd_ms: sd_ms, n_ms: n_ms, spark_vals: HL.csv_num6(sec.slice().reverse()), spark_ms_vals: HL.csv_num6(msv.slice().reverse()), week_us_vals: HL.csv_num6(sec), week_ms_vals: HL.csv_num6(msv), week_rnk_vals: rnk.map((r) => r == null ? '' : String(r)).join(','), max_us: max_by(us.filter((v) => v != null)) });
    }
    sort_by(rows, (r) => [r.cur_rnk != null ? 0 : 1, r.cur_rnk != null ? r.cur_rnk : 0, -r.max_us]);
    return rows;
  }
  function weeks_json(w) {
    const labels = [];
    for (let k = w.weeks_back; k > -1; k--) {
      labels.push('"' + w.axis_label(w.target_end - w.step_hours * k * 3600) + '"');
    }
    return '[' + labels.join(',') + ']';
  }
  /* class_grid: {wait_class: [us-or-None per week_offset]} (already
     filtered to the SQL's `classes`); vals CSV oldest -> newest with the
     literal null token; HAVING SUM(NVL(..,0)) > 0. */
  function class_json(w, class_grid, order_key) {
    const items = [...class_grid].filter(([cls, vals]) => sum(vals.map((v) => v || 0)) > 0).map(([cls, vals]) => [cls, vals]);
    sort_by(items, (cv) => [order_key(cv[1]), cv[0]]);
    const parts = [];
    for (const [cls, vals] of items) {
      const csv = vals.slice().reverse().map((v) => v == null ? 'null' : HL.num6(v / 1000000)).join(',');
      parts.push('{"name":"' + cls.replaceAll('"', '\\"') + '","vals":[' + csv + ']}');
    }
    return parts.join(',');
  }
  function desc_nulls_last(v) {
    return v == null ? [1, 0] : [0, -v];
  }
  function chart_script(var_, el_id, weeks, classes) {
    const L = [];
    L.push('<script>');
    L.push('(function(){');
    L.push('AWR_DATA.' + var_ + ' = {weeks:' + weeks + ',classes:[' + classes + ']};');
    L.push('if(!window.echarts) return;');
    L.push('var el=document.getElementById("' + el_id + '"); if(!el) return;');
    L.push('var d=AWR_DATA.' + var_ + ', palette=' + PALETTE + ';');
    L.push('var cs=getComputedStyle(document.body);');
    L.push('var fg=cs.getPropertyValue("--fg").trim()||"#333";');
    L.push('var mu=cs.getPropertyValue("--muted").trim()||"#888";');
    L.push('var gr=cs.getPropertyValue("--border").trim()||"#e0e0e0";');
    L.push('var chart=echarts.init(el);');
    L.push('chart.setOption({');
    L.push('  tooltip:{trigger:"axis",axisPointer:{type:"shadow"},valueFormatter:function(v){return v==null?"\\u2014":(+v).toFixed(2)+"s";}},');
    L.push('  legend:{bottom:0,textStyle:{color:fg,fontSize:11},itemWidth:12,itemHeight:8},');
    L.push('  grid:{left:60,right:16,top:10,bottom:42,containLabel:true},');
    L.push('  xAxis:{type:"value",axisLabel:{color:mu,formatter:"{value}s"},splitLine:{lineStyle:{color:gr}}},');
    L.push('  yAxis:{type:"category",data:d.weeks,axisLabel:{color:fg,fontWeight:600}},');
    L.push('  series:d.classes.map(function(c,i){var color=(window.AWR_WAIT_COLORS||{})[c.name]||palette[i%palette.length];return {name:c.name,type:"bar",stack:"total",barWidth:"55%",emphasis:{focus:"series"},itemStyle:{color:color},data:c.vals.map(function(v){return v==null?0:v;})};})');
    L.push('});');
    L.push('new ResizeObserver(function(){chart.resize();}).observe(el);');
    L.push('document.addEventListener("awr:theme",function(){var c2=getComputedStyle(document.body),fg2=c2.getPropertyValue("--fg").trim()||"#333",mu2=c2.getPropertyValue("--muted").trim()||"#888",gr2=c2.getPropertyValue("--border").trim()||"#e0e0e0";');
    L.push('chart.setOption({legend:{textStyle:{color:fg2}},xAxis:{axisLabel:{color:mu2},splitLine:{lineStyle:{color:gr2}}},yAxis:{axisLabel:{color:fg2}}});});');
    L.push('document.addEventListener("awr:window",function(e){');
    L.push('  var w=e.detail?e.detail.w:null, n=d.weeks.length;');
    L.push('  chart.dispatchAction({type:"downplay"});');
    L.push('  if(w===null||w===undefined||!n) return;');
    L.push('  chart.dispatchAction({type:"highlight",dataIndex:n-1-w});');
    L.push('});');
    L.push('})();');
    L.push('</script>');
    return L;
  }
  /* nth_csv(p_csv, k): 1-based INSTR token walk keeping empty tokens. */
  function nth_csv(csv, k) {
    const toks = csv.split(',');
    return 1 <= k && k <= toks.length ? toks[k - 1] : '';
  }
  /* v1.6.0 column order: Current, the band cells, trend, prior windows. */
  function header(w, first_th, unit, with_trend = true) {
    let s = '<thead><tr>' + first_th;
    s += '<th class="num" data-w="0">Current (' + unit + ')</th>' + HL.band_head();
    if (with_trend) {
      s += '<th class="trend">Trend</th>';
    }
    for (let k = 1; k <= w.weeks_back; k++) {
      s += '<th class="num" data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + ' (' + unit + ')</th>';
    }
    s += '</tr></thead>';
    return s;
  }
  function _s(v) {
    return v == null ? null : v / 1000000;
  }
  /* v_tot_cur_us: the Current window's total non-idle wait time. */
  function current_total_us(deltas) {
    const d = deltas[0];
    return d && d.size > 0 ? sum([...d.values()].map((t) => t[2])) : null;
  }
  /* The table-wide-shift pre-pass: (shift, n_flag, mean_pct, sd_pct). */
  function shift_pass(rows, tot) {
    let s, ss;
    let n = 0;
    s = ss = 0;
    for (const r of rows) {
      const share = tot && r.cur_us != null ? r.cur_us / tot : null;
      const [z, pct] = HL.z_and_pct(r.cur_us, r.mu_us, r.sd_us);
      const b = HL.policy_bucket('WAIT', r.event_name, r.wait_class, r.cur_us, r.mu_us, r.sd_us, r.n_us, share);
      if (['large', 'moderate'].includes(b) && r.mu_us !== 0) {
        n += 1;
        s += pct;
        ss += pct * pct;
      }
    }
    if (n >= 5) {
      const mean = s / n;
      const sd = Math.sqrt(Math.max(ss / n - mean * mean, 0));
      if (mean !== 0 && sd / Math.abs(mean) < 0.15) {
        return [true, n, mean, sd];
      }
      return [false, n, mean, sd];
    }
    return [false, n, null, null];
  }
  function shift_note(rows, shift, n_flag, mean_pct, sd_pct) {
    if (!shift) {
      return [];
    }
    return ['<p class="shift-note"><b>Table-wide shift:</b> ' + String(n_flag) + ' of ' + String(rows.length) + ' events moved together (' + (mean_pct >= 0 ? '&#9650; ' : '&#9660; ') + HL.to_char_fixed(Math.abs(mean_pct), 0) + '% &plusmn; ' + HL.to_char_fixed(sd_pct, 0) + ' points) &mdash; one throughput-style change, not ' + String(n_flag) + ' separate findings. Large rows are demoted to moderate.</p>'];
  }
  function table_time(w, rows, table_id, heading, tot = null, shift = false, note = [], prefix = 'we', memo = null) {
    /* anchor_uniq memo (v_seen_<prefix>) */
    memo = memo == null ? new Map() : memo;
    const L = ['<h3>' + heading + '</h3>'];
    L.push(...note);
    L.push('<table id="' + table_id + '">' + header(w, '<th>Event</th>', 's') + '<tbody>');
    for (const r of rows) {
      const cur_s = r.cur_us == null ? null : r.cur_us / 1000000;
      let row = '<tr id="' + HL.anchor_uniq(HL.anchor_id(prefix, r.event_name), r.event_name, memo) + '" data-imp="' + HL.is_essential('WAIT', r.event_name) + '">' + '<td>' + HL.esc(r.event_name) + '</td>' + '<td class="num" data-w="0"' + HL.fmt_num_title(cur_s) + '><b>' + HL.fmt_num(cur_s) + (r.cur_rnk != null ? ' <span class="badge info">#' + String(r.cur_rnk) + '</span>' : '') + '</b></td>';
      const share = tot && r.cur_us != null ? r.cur_us / tot : null;
      row += HL.score_cells(cur_s, _s(r.mu_us), _s(r.sd_us), r.n_us, share, 'WAIT', r.event_name, r.wait_class, shift);
      row += '<td class="trend" data-spark="' + r.spark_vals + '" data-spark-title="' + HL.esc(r.event_name) + '"></td>';
      for (let k = 1; k <= w.weeks_back; k++) {
        const us_s = nth_csv(r.week_us_vals, k + 1);
        const rank_s = nth_csv(r.week_rnk_vals, k + 1);
        if (us_s === '') {
          row += '<td class="num" data-w="' + String(k) + '">&mdash;';
        } else {
          const us = Number(us_s);
          row += '<td class="num" data-w="' + String(k) + '">' + HL.fmt_num(us);
        }
        if (rank_s !== '') {
          row += ' <span class="badge skip">#' + rank_s + '</span>';
        }
        row += '</td>';
      }
      row += '</tr>';
      L.push(row);
    }
    L.push('</tbody></table>');
    return L;
  }
  function table_avg(w, rows, table_id, heading, prefix = 'wa') {
    /* anchor_uniq memo (v_seen_<prefix>) */
    const memo = new Map();
    const L = ['<h3>' + heading + '</h3>', '<table id="' + table_id + '">' + header(w, '<th>Event</th>', 'ms') + '<tbody>'];
    for (const r of rows) {
      let row = '<tr id="' + HL.anchor_uniq(HL.anchor_id(prefix, r.event_name), r.event_name, memo) + '" data-imp="' + HL.is_essential('WAIT', r.event_name) + '">' + '<td>' + HL.esc(r.event_name) + '</td>' + '<td class="num" data-w="0"' + HL.fmt_num_title(r.cur_ms) + '><b>' + HL.fmt_num(r.cur_ms) + '</b></td>' + HL.score_cells(r.cur_ms, r.mu_ms, r.sd_ms, r.n_ms, null, 'WAIT', r.event_name, r.wait_class) + '<td class="trend" data-spark="' + r.spark_ms_vals + '" data-spark-title="' + HL.esc(r.event_name) + '"></td>';
      for (let k = 1; k <= w.weeks_back; k++) {
        const ms_s = nth_csv(r.week_ms_vals, k + 1);
        if (ms_s === '') {
          row += '<td class="num" data-w="' + String(k) + '">&mdash;</td>';
        } else {
          const ms = Number(ms_s);
          row += '<td class="num" data-w="' + String(k) + '">' + HL.fmt_num(ms) + '</td>';
        }
      }
      row += '</tr>';
      L.push(row);
    }
    L.push('</tbody></table>');
    return L;
  }
  return { PALETTE, window_deltas, _rank_desc, event_rows, weeks_json, class_json, desc_nulls_last, chart_script, nth_csv, header, _s, current_total_us, shift_pass, shift_note, table_time, table_avg };
})();

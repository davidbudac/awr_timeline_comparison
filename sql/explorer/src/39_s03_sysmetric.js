/* sql/03_sysmetric.sql: the SYSMETRIC averages per window, the scored
metrics of the template first, then usage figures that are never scored, and
the Current window's largest one-minute value against the prior peaks. */
mods.s03_sysmetric = (function () {
  const { band_cells, delta_span, esc, fmt_num, fmt_num_title, is_essential, anchor_id, lib_ls, num6, policy_bucket } = HL;
  const { baseline, cur_cell, header, prior_cells, spark_vals } = mods._pivot;
  /* the SQL's usage_list: shown after the template's metrics, never scored,
     and only when neither the metric nor the load statistic that says the
     same is in the template */
  const USAGE_LIST = [['User Transaction Per Sec', '-'], ['User Commits Per Sec', 'user commits'], ['User Rollbacks Per Sec', 'user rollbacks'],
    ['Executions Per Sec', 'execute count'], ['User Calls Per Sec', 'user calls'], ['Total Parse Count Per Sec', 'parse count (total)'],
    ['Open Cursors Per Sec', 'opened cursors cumulative'], ['Logons Per Sec', 'logons cumulative'], ['Session Count', '-'],
    ['Current Logons Count', '-'], ['Current Open Cursors Count', '-'], ['Logical Reads Per Sec', 'session logical reads'],
    ['Physical Reads Per Sec', 'physical reads'], ['Physical Writes Per Sec', 'physical writes'], ['DB Block Changes Per Sec', '-'],
    ['Redo Generated Per Sec', 'redo size'], ['I/O Megabytes per Second', '-'], ['Network Traffic Volume Per Sec', 'bytes sent via SQL*Net to client']];
  const usage = (w) => USAGE_LIST.filter(([m, s]) => !w.metric_targets.includes(m) && !w.load_targets.includes(s)).map(([m]) => m);
  const _ORDER = { 'Average Active Sessions': 1, 'Host CPU Utilization (%)': 2, 'Database CPU Time Ratio': 3, 'Database Wait Time Ratio': 4, 'Session Count': 5, 'Redo Generated Per Sec': 6, 'Physical Read Total Bytes Per Sec': 7, 'Physical Write Total Bytes Per Sec': 8, 'Physical Read Total IO Requests Per Sec': 9, 'Physical Write Total IO Requests Per Sec': 10, 'Average Synchronous Single-Block Read Latency': 11, 'Logical Reads Per Sec': 12, 'Executions Per Sec': 13, 'User Calls Per Sec': 14, 'User Commits Per Sec': 15, 'User Rollbacks Per Sec': 16, 'Hard Parse Count Per Sec': 17, 'Total Parse Count Per Sec': 18, 'Logons Per Sec': 19, 'Network Traffic Volume Per Sec': 20, 'SQL Service Response Time': 21,
    'Open Cursors Per Sec': 30, 'User Transaction Per Sec': 31, 'Current Logons Count': 32, 'Current Open Cursors Count': 33, 'DB Block Changes Per Sec': 34, 'I/O Megabytes per Second': 35 };
  function metric_series(w, name) {
    return w.window_series((m) => m.sysmetric.get(name) ?? null);
  }
  /* the SQL's two plan-041 cells: Peak (1 min) | vs prior peaks */
  function peak_cells(cur_peak, priors, n_inst) {
    let out;
    const pp = priors.filter((p) => p != null);
    const mu = pp.length > 0 ? fsum(pp) / pp.length : null;
    if (cur_peak == null) {
      out = '<td class="num pk">&mdash;</td>';
    } else {
      out = '<td class="num pk" data-pk="' + num6(cur_peak) + '"' + (n_inst > 1 ? ' data-pkinst="' + n_inst + '"' : '') + fmt_num_title(cur_peak) + '>' + fmt_num(cur_peak)
        + (n_inst > 1 ? ' <small class="pki">max per instance</small>' : '') + '</td>';
    }
    return out + '<td class="num pkd" title="mean of ' + String(pp.length) + ' prior window' + (pp.length === 1 ? '' : 's') + '&#39; peaks: ' + (mu == null ? 'none' : fmt_num(mu)) + '">' + delta_span(cur_peak, mu, null, 'Y') + '</td>';
  }
  const _PK_TH = 'Largest one-minute value inside the Current window: the highest MAXVAL of DBA_HIST_SYSMETRIC_SUMMARY (60-second metric intervals) over the window&#39;s snapshots; with several instances the largest single-instance value. Not scored.';
  /* _pivot.header plus the two peak columns after the band cells */
  function header03(w) {
    const h = header(w, true);
    const i = h.indexOf('<th class="trend">');
    return h.slice(0, i) + '<th class="num pk" title="' + _PK_TH + '">Peak (1 min)</th><th class="num pkd" title="Current peak against the mean of the valid prior windows&#39; own peaks; a plain ratio, not scored">vs prior peaks</th>' + h.slice(i);
  }
  /* _pivot.row_cells with the plan-041 peak cells after the band cells */
  function _row_cells(w, name, vals, scored) {
    let band;
    const [mu, sd, n] = baseline(vals);
    if (!scored) {
      band = band_cells(vals[0], mu, sd, n, null, 'N', '<span class="imm" title="a usage figure: shown for context, never a finding">not scored</span>', 'Y');
    } else {
      const bucket = policy_bucket('METRIC', name, null, vals[0], mu, sd, n);
      band = band_cells(vals[0], mu, sd, n, bucket, 'N', '', 'N');
    }
    const facts = w.windows.map((x) => x.valid ? w.metrics()[x.week_offset].get(name) : null), pk = facts.map((x) => x ? x.peak : null);
    return cur_cell(vals) + band + peak_cells(pk[0], pk.slice(1), facts[0] ? facts[0].n_inst : null) + '<td class="trend" data-spark="' + spark_vals(vals) + '" data-spark-title="' + esc(name) + '"></td>' + prior_cells(vals);
  }
  function emit(w) {
    const out = ['<!-- AWR-SECTION: 03_sysmetric BEGIN -->'];
    out.push('<section id="metrics" class="vw in-s in-a lib" style="--os:8"><h2>System metrics<small class="h2sub">SYSMETRIC averages per window, Current against its normal range</small></h2>');
    out.push('<table id="sysmetric">' + header03(w) + '<tbody>');
    const order = (s) => [_ORDER[s] ?? 99, s], names = sorted(w.metric_targets, order).concat(sorted(usage(w), order));
    for (const name of names) {
      const vals = metric_series(w, name);
      const units = w.metrics().map((m) => m.get(name)).filter((x) => x && x.unit != null).map((x) => x.unit), unit = units.length ? max_by(units) : '';
      out.push('<tr id="' + anchor_id('metric', name) + '" data-imp="' + is_essential('METRIC', name) + '"><td>' + esc(name) + '</td>' + '<td>' + esc(unit) + '</td>' + _row_cells(w, name, vals, w.metric_targets.includes(name)) + '</tr>');
    }
    if (names.length === 0) {
      out.push('<tr class="skip"><td colspan="' + String(w.weeks_back + 10) + '">No system metrics in DBA_HIST_SYSMETRIC_SUMMARY for the compared windows. Try a wider <code>win_hours</code>, more <code>weeks_back</code>, or a busier <code>target_end</code>.</td></tr>');
    }
    out.push('</tbody></table>');
    const host = w.metric_targets.includes('Host CPU Utilization (%)') ? metric_series(w, 'Host CPU Utilization (%)')[0] : null;
    out.push(lib_ls('metrics', String(names.length) + ' metric' + (names.length === 1 ? '' : 's') + (host != null ? '; host CPU <b>' + fmt_num(host) + '%</b>' : '')) + '</section>');
    out.push('<!-- AWR-SECTION: 03_sysmetric END -->');
    return out.join('\n');
  }
  return { usage, emit };
})();

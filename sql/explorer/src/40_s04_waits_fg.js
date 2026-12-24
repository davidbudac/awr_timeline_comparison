/* Twin of sql/04_waits_fg.sql -- foreground wait events (DBA_HIST_SYSTEM_EVENT
deltas per window): stacked wait-class chart, top-N events by time waited
(s) and by avg latency (ms), plus the wait-class rollup table. */
mods.s04_waits_fg = (function () {
  const _waits = mods._waits;
  const TAG = '04_waits_fg';
  function emit(w) {
    let cls, d, ev, i, k, r, share, us, waits;
    const L = ['<!-- AWR-SECTION: ' + TAG + ' BEGIN -->'];
    const top_n = w.top_n;
    L.push('<section id="waits-fg" class="vw in-s in-a lib lopen" style="--os:3"><h2>Foreground waits<small class="h2sub">Where foreground sessions waited: top ' + String(top_n) + ' events by time and by average wait, and the wait classes</small></h2>');
    L.push('<div class="chart-wrap chart-small" id="waits-fg-stack"></div>');
    /* DBA_HIST_SYSTEM_EVENT, all sessions (time_waited_micro): its
       background-only events too (model.SYSEVENT_BG), as on a real DB */
    const deltas = _waits.window_deltas(w, (m) => m.sys_waits);
    const n_win = deltas.length;
    /* ---- chart: class_deltas = SUM of every event delta per (week, class);
       classes = those with a > 0 total in some window; ORDER BY cur DESC
       NULLS LAST, wait_class. */
    const class_sum = deltas.map((d) => d == null ? null : new Map());
    for ([k, d] of enumerate(deltas)) {
      if (d == null) {
        continue;
      }
      for ([ev, [cls, waits, us]] of d) {
        class_sum[k].set(cls, (class_sum[k].get(cls) ?? 0) + us);
      }
    }
    const classes = sorted([...new Set(class_sum.filter((cs) => cs && cs.size > 0).flatMap((cs) => [...cs].filter(([cls, v]) => v > 0).map(([cls, v]) => cls)))]);
    const grid = new Map(classes.map((cls) => [cls, class_sum.map((cs) => cs == null ? null : cs.get(cls) ?? null)]));
    const cj = _waits.class_json(w, grid, (vals) => _waits.desc_nulls_last(vals[0]));
    L.push(..._waits.chart_script('waitsFg', 'waits-fg-stack', _waits.weeks_json(w), cj));
    /* ---- top-N events, two tables */
    const rows = _waits.event_rows(w, deltas);
    /* v_seen_we (anchor_uniq memo) */
    const seen_we = new Map();
    const tot = _waits.current_total_us(deltas);
    const [shift, n_flag, mean_pct, sd_pct] = _waits.shift_pass(rows, tot);
    if (rows.length === 0) {
      L.push('<p style="color:var(--muted)">No foreground wait activity in DBA_HIST_SYSTEM_EVENT for any valid window. Try a wider <code>win_hours</code>, more <code>weeks_back</code>, or a busier <code>target_end</code>.</p>');
    }
    L.push(..._waits.table_time(w, rows, 'waits-fg-time', 'Top ' + String(top_n) + ' events &mdash; time waited (s)', tot, shift, _waits.shift_note(rows, shift, n_flag, mean_pct, sd_pct), undefined, seen_we));
    /* ---- v1.6.0 Timeline: the Waits lane's event rows (Table A's order,
       rows past the 10th fold, at most 16)
       Values in AAS per window = the window's seconds / ITS real span
       (v_span: MAX(dur_sec) of valid_windows, 07's divisor); data-mu /
       data-sd from the prior windows' AAS values (STDDEV: 0 for one value);
       the severity and the gutter stay Table A's (seconds). */
    const nt = Math.min(rows.length, 16);
    /* v_span: valid windows only */
    const span = new Map();
    for (const win of w.windows) {
      const m = w.window_metrics(win);
      if (m != null) {
        span.set(win.week_offset, m.dur_sec);
      }
    }
    function aas_row(csv) {
      const [toks, prior] = [[], []];
      for (let k = w.weeks_back; k > -1; k--) {
        const v = HL.tl_val(w, csv, k);
        const a = v != null && (span.get(k) ?? 0) > 0 ? v / span.get(k) : null;
        toks.push(HL.wg_tok(a));
        if (k > 0 && a != null) {
          prior.push(a);
        }
      }
      const [mu, sd, n] = HL.mean_sd(prior);
      return [toks.join(','), mu, n === 1 ? 0 : sd];
    }
    for ([i, r] of enumerate(rows.slice(0, 16), 1)) {
      share = tot && r.cur_us != null ? r.cur_us / tot : null;
      const b = HL.policy_bucket('WAIT', r.event_name, r.wait_class, _waits._s(r.cur_us), _waits._s(r.mu_us), _waits._s(r.sd_us), r.n_us, share, shift);
      const [csv, a_mu, a_sd] = aas_row(r.spark_vals);
      L.push((i === 1 ? HL.tl_open('waits') : '') + HL.tl_bars(w, csv, a_mu, a_sd, b, HL.tl_lab(HL.ent(HL.esc(r.event_name), HL.anchor_uniq(HL.anchor_id('we', r.event_name), r.event_name, seen_we), 'event'), HL.esc(r.wait_class) + ', AAS', null, r.wait_class), HL.tl_gut(_waits._s(r.cur_us), _waits._s(r.mu_us), _waits._s(r.sd_us), b), 'tl-' + HL.anchor_uniq(HL.anchor_id('we', r.event_name), r.event_name, seen_we), 'w' + (i > 10 ? ' more' : ''), HL.esc(r.event_name), 'AAS') + (i === nt ? HL.tl_close() : ''));
    }
    let moved = 0;
    /* plan 040: card ids of the wait classes of the moved rows */
    const news = [];
    for (r of rows) {
      share = tot && r.cur_us != null ? r.cur_us / tot : null;
      if (['large', 'moderate'].includes(HL.policy_bucket('WAIT', r.event_name, r.wait_class, _waits._s(r.cur_us), _waits._s(r.mu_us), _waits._s(r.sd_us), r.n_us, share, shift))) {
        moved += 1;
        const tok = 'card:' + HL.card_id(HL.card_group('WAIT:' + r.wait_class));
        if (!news.includes(tok)) {
          news.push(tok);
        }
      }
    }
    L.push(..._waits.table_avg(w, rows, 'waits-fg-avg', 'Top ' + String(top_n) + ' events &mdash; avg time per wait (ms)'));
    /* ---- wait-class rollup table: class_deltas HAVING SUM(us) > 0 per
       (week, class); grid over all weeks; ORDER BY cur DESC NULLS LAST. */
    const roll = class_sum.map((cs) => cs == null ? null : new Map([...cs].filter(([cls, v]) => v > 0).map(([cls, v]) => [cls, v])));
    const rclasses = new Set(roll.filter((cs) => cs && cs.size > 0).flatMap((cs) => [...cs.keys()]));
    const crows = [];
    for (cls of rclasses) {
      const vals = roll.map((cs) => cs == null ? null : cs.get(cls) ?? null);
      const [mu, sd, n] = HL.mean_sd(vals.slice(1));
      crows.push({ wait_class: cls, cur_us: vals[0], mu_us: mu, sd_us: sd, n_us: n, week_vals: HL.csv_num6(vals.map((v) => v == null ? null : v / 1000000)) });
    }
    sort_by(crows, (r) => _waits.desc_nulls_last(r.cur_us));
    L.push('<h3>Wait-class rollup &mdash; time waited (s)</h3>');
    L.push('<table id="waits-fg-class">' + _waits.header(w, '<th>Wait class</th>', 's', false) + '<tbody>');
    for (r of crows) {
      const cur_s = r.cur_us == null ? null : r.cur_us / 1000000;
      share = tot && r.cur_us != null ? r.cur_us / tot : null;
      let row = '<tr id="' + HL.anchor_id('wc', r.wait_class) + '"><td>' + HL.esc(r.wait_class) + '</td>' + '<td class="num" data-w="0"' + HL.fmt_num_title(cur_s) + '><b>' + HL.fmt_num(cur_s) + '</b></td>' + HL.score_cells(cur_s, _waits._s(r.mu_us), _waits._s(r.sd_us), r.n_us, share, 'WAIT', 'Wait class: ' + r.wait_class, r.wait_class);
      for (k = 1; k <= w.weeks_back; k++) {
        const us_s = _waits.nth_csv(r.week_vals, k + 1);
        if (us_s === '') {
          row += '<td class="num" data-w="' + String(k) + '">&mdash;</td>';
        } else {
          us = Number(us_s);
          row += '<td class="num" data-w="' + String(k) + '">' + HL.fmt_num(us) + '</td>';
        }
      }
      row += '</tr>';
      L.push(row);
    }
    L.push('</tbody></table>');
    L.push(HL.lib_ls('waits-fg', rows.length === 0 ? 'no foreground wait events' : (moved === 0 ? 'none' : '<b>' + String(moved) + '</b>') + ' of ' + String(rows.length) + ' event' + (rows.length === 1 ? '' : 's') + ' moved') + HL.lib_news('waits-fg', news.join(' ')) + '</section>');
    L.push('<!-- AWR-SECTION: ' + TAG + ' END -->');
    return L.join('\n');
  }
  return { TAG, emit };
})();

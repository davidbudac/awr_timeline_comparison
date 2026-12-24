/* Twin of sql/05_waits_bg.sql -- background wait events
(DBA_HIST_BG_EVENT_SUMMARY deltas per window): stacked wait-class chart
and the two per-event tables (s / ms per wait).  No class rollup table. */
mods.s05_waits_bg = (function () {
  const _waits = mods._waits;
  const TAG = '05_waits_bg';
  function emit(w) {
    const L = ['<!-- AWR-SECTION: ' + TAG + ' BEGIN -->'];
    L.push('<section id="waits-bg" class="vw in-a"><h2>Background waits<small class="h2sub">Where background processes waited, by time and by average wait</small></h2>');
    /* NVL(bg.wait_class, 'Other') <> 'Idle' */
    const deltas = _waits.window_deltas(w, (m) => m.bg_waits, true);
    /* v_cnt: any event with a > 0 delta in any valid window */
    if (!(deltas.some((d) => d && d.size > 0 && [...d.values()].some((t) => t[2] > 0)))) {
      L.push('<p style="color:var(--muted)">No background wait activity captured in DBA_HIST_BG_EVENT_SUMMARY for any valid window. Try a wider <code>win_hours</code>, more <code>weeks_back</code>, or a busier <code>target_end</code>.</p>');
      L.push('</section>');
      L.push('<!-- AWR-SECTION: ' + TAG + ' END -->');
      return iter(L).join('\n');
    }
    L.push('<div class="chart-wrap chart-small" id="waits-bg-stack"></div>');
    /* ---- chart: class_deltas sums only the events with a > 0 delta;
       ORDER BY MAX(time_waited_us) DESC NULLS LAST, wait_class. */
    const class_sum = deltas.map((d) => d == null ? null : new Map());
    for (const [k, d] of enumerate(deltas)) {
      if (d == null) {
        continue;
      }
      for (const [ev, [cls, waits, us]] of d) {
        if (us > 0) {
          class_sum[k].set(cls, (class_sum[k].get(cls) ?? 0) + us);
        }
      }
    }
    const classes = new Set(class_sum.filter((cs) => cs && cs.size > 0).flatMap((cs) => [...cs.keys()]));
    const grid = new Map([...classes].map((cls) => [cls, class_sum.map((cs) => cs == null ? null : cs.get(cls) ?? null)]));
    const cj = _waits.class_json(w, grid, (vals) => _waits.desc_nulls_last(max_by(vals.filter((v) => v != null), null, null)));
    L.push(..._waits.chart_script('waitsBg', 'waits-bg-stack', _waits.weeks_json(w), cj));
    const rows = _waits.event_rows(w, deltas);
    const tot = _waits.current_total_us(deltas);
    const [shift, n_flag, mean_pct, sd_pct] = _waits.shift_pass(rows, tot);
    L.push(..._waits.table_time(w, rows, 'waits-bg-time', 'Events &mdash; time waited (s)', tot, shift, _waits.shift_note(rows, shift, n_flag, mean_pct, sd_pct), 'be'));
    const avg = _waits.table_avg(w, rows, 'waits-bg-avg', 'Events &mdash; avg time per wait (ms)', 'ba');
    put_at(avg, -1, '</tbody></table></section>');
    L.push(...avg);
    L.push('<!-- AWR-SECTION: ' + TAG + ' END -->');
    return L.join('\n');
  }
  return { TAG, emit };
})();

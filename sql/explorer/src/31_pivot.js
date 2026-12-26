/* Shared per-window pivot-row emitter for the sysstat / sysmetric pivots
(sections 02 and 03): the identical PL/SQL loop body those
sections carry -- header <thead>, the Current cell-bar, the four band
cells (sql/lib/band_glyph.plsql, v1.6.0), the spark CSV (oldest ->
current) and one plain <td data-w=k> per prior window. */
mods._pivot = (function () {
  const { band_cells, band_head, csv_num6, esc, fmt_num, fmt_num_title, mean_sd, num6, to_char_fixed } = HL;
  function header(w, with_unit) {
    let h = '<thead><tr><th>Metric</th>';
    if (with_unit) {
      h += '<th>Unit</th>';
    }
    h += '<th class="num" data-w="0">Current</th>' + band_head() + '<th class="trend">Trend</th>';
    for (let k = 1; k <= w.weeks_back; k++) {
      h += '<th class="num" data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + '</th>';
    }
    return h + '</tr></thead>';
  }
  /* LISTAGG ... ORDER BY week_offset DESC (oldest -> current). */
  function spark_vals(vals) {
    return csv_num6(vals.slice().reverse().slice());
  }
  /* AVG / STDDEV / COUNT over the prior (valid) windows. */
  function baseline(vals) {
    return mean_sd(vals.slice(1));
  }
  function cur_cell(vals) {
    let pct;
    const cur = vals[0];
    const present = vals.filter((v) => v != null);
    const row_max = present.length > 0 ? max_by(present) : 0;
    if (row_max > 0 && cur != null) {
      pct = Math.min(100, Math.abs(cur) / row_max * 100);
    } else {
      pct = 0;
    }
    return '<td class="num cell-bar" data-w="0"' + fmt_num_title(cur) + '>' + '<span class="bg" style="width:' + to_char_fixed(pct, 1) + '%"></span>' + '<span class="v"><b>' + fmt_num(cur) + '</b></span></td>';
  }
  function prior_cells(vals) {
    let out = '';
    for (let k = 1; k < vals.length; k++) {
      let v = vals[k];
      if (v == null) {
        out += '<td class="num" data-w="' + String(k) + '">&mdash;</td>';
      } else {
        /* TO_NUMBER(nth_csv(week_vals, k+1)): the 6-decimal round-trip */
        v = Number(num6(v));
        out += '<td class="num" data-w="' + String(k) + '">' + fmt_num(v) + '</td>';
      }
    }
    return out;
  }
  /* Current | band cells | trend | prior windows.  bucket_fn(cur, mu, sd, n)
     -> policy bucket (None = unscored). */
  function row_cells(vals, title, bucket_fn = null, plain = 'N') {
    const [mu, sd, n] = baseline(vals);
    const bucket = bucket_fn ? bucket_fn(vals[0], mu, sd, n) : null;
    return cur_cell(vals) + band_cells(vals[0], mu, sd, n, bucket, 'N', '', plain) + '<td class="trend" data-spark="' + spark_vals(vals) + '" data-spark-title="' + esc(title) + '"></td>' + prior_cells(vals);
  }
  return { header, spark_vals, baseline, cur_cell, prior_cells, row_cells };
})();

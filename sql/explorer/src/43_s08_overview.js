/* Twin of sql/08_overview.sql -- the Summary view's hero strip (v1.6.0):
DB time per compared window on the window component (ruler, one column
per window, Current last), the Current value in AAS with its normal range
on the left and the Delta / z / band on the right. */
mods.s08_overview = (function () {
  function emit(w) {
    const out = ['<!-- AWR-SECTION: 08_overview BEGIN -->'];
    function fn(m) {
      /* time model, like 08's SQL */
      const v = HL.load_total(m, 'DB time');
      if (v == null || m.dur_sec <= 0) {
        return null;
      }
      return v / m.dur_sec;
    }
    /* index = week_offset */
    const series = w.window_series(fn);
    const vals = new Map(enumerate(series).filter(([k, v]) => v != null).map(([k, v]) => [k, v]));
    const cur = vals.get(0) ?? null;
    const [mu, sd, n] = HL.mean_sd([...vals].filter(([k, v]) => k > 0).map(([k, v]) => v));
    const bucket = cur == null ? 'n/a' : HL.policy_bucket('LOAD', 'DB time', null, cur, mu, sd, n);
    const z = HL.band_z(cur, mu, sd);
    const lab = '<div class="l" role="rowheader"><span class="big">' + HL.fmt_num(HL._mul(cur, 0.01)) + '<span class="u">AAS</span></span><span class="sub">normal ' + HL.range_txt(HL._mul(mu, 0.01), HL._mul(sd, 0.01)) + '</span></div>';
    const gut = '<div class="g" role="cell"><div class="gl1">' + HL.delta_span(cur, mu, bucket).replaceAll('class="d ', 'class="d d1 ') + (z != null && (-4 <= z && z <= 8) ? '<span class="z">z ' + HL.band_ztxt(z) + '</span>' : '') + '</div>' + HL.band_span(z, bucket, 'sm', 'N', 10) + '</div>';
    out.push('<section id="overview" class="vw in-s strip-sec" aria-label="DB time per compared window">');
    out.push('<div class="panel strip" id="s-strip"><div class="wg fit hov"' + HL.wg_attr(w) + ' role="table" aria-label="DB time per compared window">');
    out.push(HL.wg_ruler_put(w, null, '<span class="ct">DB time per window</span><span class="cs">average active sessions</span>', '<span class="gt">vs prior mean</span>'));
    out.push(HL.wg_bars(w, vals, 0.01, mu, sd, bucket, lab, gut, 'hero-dbt'));
    out.push('</div></div></section>');
    out.push('<!-- AWR-SECTION: 08_overview END -->');
    return out.join('\n');
  }
  return { emit };
})();

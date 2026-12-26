/* sql/16_day_profile.sql + sql/lib/day_profile_cte.sql: every hour of the 24 h
ending at target_end against the same hour of the profile_days days before.
A cell is the rate over the snapshot pairs whose middle falls into that hour;
no value when they cover less than half of it. */
mods.s16_day_profile = (function () {
  /* dp_targets: stat_name, ord, label, scale */
  const TARGETS = [['DB time', 1, 'DB time (avg active sessions)', 0.01], ['DB CPU', 2, 'DB CPU (avg CPUs busy)', 0.01], ['user calls', 3, 'user calls/s', 1], ['execute count', 4, 'executions/s', 1], ['session logical reads', 5, 'logical reads/s', 1], ['physical reads', 6, 'physical reads/s', 1], ['physical writes', 7, 'physical writes/s', 1], ['redo size', 8, 'redo bytes/s', 1], ['user commits', 9, 'commits/s', 1]];
  function _jn(p) {
    return p == null ? 'null' : HL.num6(p);
  }
  function _js(p) {
    return '"' + String(p).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  }
  /* v_fmt(o): the TO_CHAR mask picked from the column max. */
  function _col_fmt(vmax) {
    if (vmax === 0 || vmax >= 1000) {
      /* FM999G999G999G990 */
      return (x) => HL.to_char_fixed(x, 0, true);
    }
    if (vmax >= 1) {
      /* FM999G990D00 */
      return (x) => HL.to_char_fixed(x, 2, true);
    }
    if (vmax >= 0.01) {
      /* FM990D0000 */
      return (x) => HL.to_char_fixed(x, 4);
    }
    /* FM990D000000 */
    return (x) => HL.to_char_fixed(x, 6);
  }
  /* 'Dy DD Mon' */
  function _dy_dd_mon(dt) {
    return HL.dy(dt) + ' ' + strftime(dt, '%d') + ' ' + HL.mon_dd(dt).slice(0, 3);
  }
  /* dp_scored rows keyed (ord, hour_slot). */
  function _cells(w) {
    const days = w.profile_days;
    const t_end = w.target_end;
    const cells = new TMap();
    const pairs = w.pairs(t_end - (days + 1) * 86400 - 3600, t_end + 300).map((p) => [p, (t_end - (p.beg + p.span / 2)) / 3600]).filter(([, h]) => h > 0 && h <= (days + 1) * 24);
    for (const [stat, ord_, label, scale] of TARGETS) {
      /* hours back -> instance -> [change, seconds] */
      const by = new Map();
      for (const [p, h] of pairs) {
        const d = w.step(stat, p);
        if (Number.isNaN(d)) {
          continue;
        }
        const a = setdefault(setdefault(by, Math.floor(h), new Map()), p.inst, [0, 0]);
        a[0] += Math.max(d, 0);
        a[1] += p.span;
      }
      for (let h = 0; h < 24; h++) {
        const rates = range(days + 1).map((d) => {
          const a = [...(by.get(d * 24 + h) ?? new Map()).values()], sec = Math.max(0, ...a.map((x) => x[1]));
          return sec >= 1800 ? sum(a.map((x) => x[0])) / sec * scale : null;
        });
        const cur = rates[0];
        const [mu, sd, n] = HL.mean_sd(rates.slice(1));
        const [z, pct] = HL.z_and_pct(cur, mu, sd);
        const bucket = HL.policy_bucket('LOAD', stat, null, cur, mu, sd, n);
        const start = t_end - (h + 1) * 3600;
        /* positional CSV, oldest day first ... current day last */
        cells.set([ord_, h], { label: label, hour_slot: h, hour_label: HL.hh24(start), hour_start: HL.ts_min(start), cur_val: cur, mu: mu, sd: sd, n: n, day_vals: range(days, -1, -1).map((d) => rates[d]), z_score: z, pct_delta: pct, change_bucket: bucket });
      }
    }
    return cells;
  }
  function emit(w) {
    let _h, c, c1, crit, cur, d, h, medz, mu, n, o, pct, sd, sev, txt, warn, z;
    const out = [];
    const put = (x) => out.push(x);
    put('<!-- AWR-SECTION: 16_day_profile BEGIN -->');
    const days = w.profile_days;
    if (days <= 0) {
      put('<!-- AWR-SECTION: 16_day_profile END -->');
      return iter(out).join('\n');
    }
    const t_end = w.target_end;
    const cells = _cells(w);
    const nstat = TARGETS.length;
    const labels = new Map(TARGETS.map(([, o, lbl]) => [o, lbl]));
    put('<section id="day-profile" class="vw in-s in-t in-a lib" style="--os:4">');
    if (!([...cells.values()].some((c) => c.cur_val != null))) {
      put('<h2>Day profile<small class="h2sub">Each hour of the last day vs the same hour on the ' + String(days) + ' prior days</small></h2>');
      put('<p style="color:var(--muted)">No usable snapshot pairs in the 24 h ending ' + HL.ts_min(t_end) + ' &mdash; cannot build the profile.</p></section>');
      put('<!-- AWR-SECTION: 16_day_profile END -->');
      return iter(out).join('\n');
    }
    /* Pass 1: per-column format masks, severity counters. */
    const colmax = new Map([...labels.keys()].map((o) => [o, 0]));
    crit = warn = 0;
    /* the metric picker (v1.6.1): large / moderate hours, signed z of the largest |z| */
    const lg = new Map([...labels.keys()].map((o) => [o, 0]));
    const md = new Map([...labels.keys()].map((o) => [o, 0]));
    const zx = new Map([...labels.keys()].map((o) => [o, null]));
    /* ORDER BY ord, hour_slot DESC */
    for ([[o, _h], c] of sorted([...cells], (kv) => [kv[0][0], -kv[0][1]])) {
      colmax.set(o, Math.max(colmax.get(o), Math.abs(c.cur_val || 0), Math.abs(c.mu || 0)));
      if (c.change_bucket === 'large') {
        crit += 1;
        lg.set(o, lg.get(o) + 1);
      } else if (c.change_bucket === 'moderate') {
        warn += 1;
        md.set(o, md.get(o) + 1);
      }
      if (c.z_score != null && (zx.get(o) == null || Math.abs(c.z_score) > Math.abs(zx.get(o)))) {
        zx.set(o, c.z_score);
      }
    }
    const fmt = new Map([...labels.keys()].map((o) => [o, _col_fmt(colmax.get(o))]));
    let hours_hit = 0;
    for (h = 0; h < 24; h++) {
      if ([...labels.keys()].some((o) => ['large', 'moderate'].includes(cells.get([o, h]).change_bucket))) {
        hours_hit += 1;
      }
    }
    /* Day-wide shifts: >= 12 flagged hours in the same direction per stat. */
    const up = new Map([...labels.keys()].map((o) => [o, 0]));
    const down = new Map([...labels.keys()].map((o) => [o, 0]));
    for ([[o, _h], c] of cells) {
      if (['large', 'moderate'].includes(c.change_bucket)) {
        if (c.z_score >= 0) {
          up.set(o, up.get(o) + 1);
        } else {
          down.set(o, (down.get(o) ?? 0) + 1);
        }
      }
    }
    const shift = new Map([...labels.keys()].map((o) => [o, up.get(o) >= 12 ? 1 : down.get(o) >= 12 ? -1 : 0]));
    const nshift = [...labels.keys()].filter((o) => shift.get(o) !== 0).length;
    const isolated = sum([...labels.keys()].filter((o) => shift.get(o) === 0).map((o) => up.get(o) + down.get(o)));
    const plural = days === 1 ? '' : 's';
    put('<h2>Day profile<span class="meta">' + (nshift > 0 ? '<span class="badge crit">' + String(nshift) + ' day-wide shift' + (nshift === 1 ? '' : 's') + '</span> ' : '') + '<span class="badge warn">' + String(isolated) + ' isolated hour' + (isolated === 1 ? '' : 's') + '</span> ' + '<span class="badge skip" title="' + String(crit) + ' large / ' + String(warn) + ' moderate cells">' + String(hours_hit) + ' of 24 hours flagged</span></span>' + '<small class="h2sub">Each hour of the 24 h ending ' + HL.dy(t_end) + ' ' + HL.ts_min(t_end) + ' vs the same hour on the ' + String(days) + ' prior day' + plural + ' (' + strftime(t_end - (days + 1) * 86400, '%Y-%m-%d') + ' &rarr; ' + strftime(t_end - 86400, '%Y-%m-%d') + ')</small></h2>');
    if (nshift > 0) {
      put('<table id="day-profile-shifts" data-nocount data-notools><thead><tr><th>Day-wide shift</th><th>Direction</th><th class="num">Hours flagged</th><th class="num">Median z</th></tr></thead><tbody>');
      for (o = 1; o <= nstat; o++) {
        if (shift.get(o) === 0) {
          continue;
        }
        const zs = sorted(range(24).filter((h) => ['large', 'moderate'].includes(cells.get([o, h]).change_bucket) && (cells.get([o, h]).z_score >= 0 ? 1 : -1) === shift.get(o)).map((h) => Math.abs(cells.get([o, h]).z_score)));
        const nz = zs.length;
        if (nz === 0) {
          medz = null;
        } else if (mod(nz, 2) === 1) {
          medz = zs[Math.floor((nz + 1) / 2) - 1];
        } else {
          medz = (zs[Math.floor(nz / 2) - 1] + zs[Math.floor(nz / 2)]) / 2;
        }
        put('<tr class="crit" data-stat="' + String(o) + '"><td>' + HL.esc(labels.get(o)) + '</td><td>' + (shift.get(o) > 0 ? '<span class="g">&#9650;</span> above the prior days' : '<span class="g">&#9660;</span> below the prior days') + '</td><td class="num">' + String(nz) + ' of 24</td><td class="num">' + (medz == null ? '&mdash;' : HL.to_char_fixed(medz * shift.get(o), 1, undefined, true)) + '</td></tr>');
      }
      put('</tbody></table>');
    }
    /* Charts (hidden wholesale by body.no-charts; the table below is the fallback). */
    put('<div class="chart-wrap chart-big" id="day-profile-heatmap"></div>');
    put('<div class="chart-wrap" id="day-profile-line-wrap"><div class="dpk" id="day-profile-pick" role="tablist" aria-label="Day profile metric">');
    /* TO_CHAR(z, 'FMS9990D0') */
    const zt = (z) => HL.to_char_fixed(z, 1, undefined, true);
    for (o = 1; o <= nstat; o++) {
      const nf = lg.get(o) + md.get(o);
      const title = HL.esc(labels.get(o)) + ': ' + String(lg.get(o)) + ' large, ' + String(md.get(o)) + ' moderate hour' + (nf === 1 ? '' : 's') + (shift.get(o) > 0 ? ', a day-wide shift above the prior days' : shift.get(o) < 0 ? ', a day-wide shift below the prior days' : '') + (zx.get(o) != null ? '; largest z ' + zt(zx.get(o)) : '');
      if (shift.get(o) !== 0) {
        txt = (shift.get(o) > 0 ? '&#9650;' : '&#9660;') + ' day-wide, ' + String(nf) + ' h';
      } else if (nf > 0) {
        txt = (lg.get(o) > 0 ? String(lg.get(o)) + ' large' : '') + (lg.get(o) > 0 && md.get(o) > 0 ? ' &middot; ' : '') + (md.get(o) > 0 ? String(at(md, o)) + ' mod.' : '');
      } else if (zx.get(o) != null && Math.abs(zx.get(o)) > 2) {
        /* past 2 sigma but immaterial / improved / noted */
        txt = 'not flagged';
      } else {
        txt = 'normal';
      }
      put('<button type="button" class="dpb" role="tab" id="dpb-' + String(o - 1) + '" data-i="' + String(o - 1) + '" aria-controls="day-profile-line" aria-selected="' + (o === 1 ? 'true" tabindex="0"' : 'false" tabindex="-1"') + ' title="' + title + '">' + '<span class="dpn">' + HL.esc(labels.get(o)) + '</span>' + '<span class="dps"><i class="dpd ' + (lg.get(o) > 0 ? 'crit' : md.get(o) > 0 ? 'warn' : 'ok') + '" aria-hidden="true"></i><span class="dpt">' + txt + '</span><span class="dpz">' + (zx.get(o) == null ? '&mdash;' : 'z ' + zt(zx.get(o)).replaceAll('-', '&minus;')) + '</span></span></button>');
    }
    put('</div><div class="dpcap">Current day (teal) vs prior-day mean (dashed) with the &mu;&nbsp;&plusmn;&nbsp;2&sigma; band; faint lines are the individual prior days. Arrow keys switch the metric; so does a row label of the heatmap.</div><div id="day-profile-line" role="tabpanel" aria-label="The picked metric by hour" style="height:240px"></div></div>');
    /* Table: one row per hour (chronological), one column per stat. */
    let row = '<table class="vw in-a"><thead><tr><th>Hour</th>';
    for (o = 1; o <= nstat; o++) {
      row += '<th class="num">' + HL.esc(labels.get(o)) + '</th>';
    }
    put(row + '</tr></thead><tbody>');
    for (h = 23; h > -1; h--) {
      let row_cls = '';
      row = '';
      for (o = 1; o <= nstat; o++) {
        c = cells.get([o, h]) ?? null;
        if (c == null) {
          row += '<td class="num">&mdash;</td>';
          continue;
        }
        const cls = HL.bucket_cls(c.change_bucket);
        if (shift.get(o) === 0) {
          if (cls === 'crit') {
            row_cls = 'crit';
          } else if (cls === 'warn' && row_cls !== 'crit') {
            row_cls = 'warn';
          }
        }
        const f = fmt.get(o);
        row += '<td class="num" title="prior mean ' + (c.mu == null ? '-' : f(c.mu)) + ' / sd ' + (c.sd == null ? '-' : f(c.sd)) + ' / n ' + String(c.n) + ' / z ' + (c.z_score == null ? '-' : HL.to_char_fixed(c.z_score, 2, undefined, true)) + ' / ' + (c.pct_delta == null ? '-' : HL.to_char_fixed(c.pct_delta, 1, undefined, true) + '%') + ' / ' + c.change_bucket + '">' + (c.cur_val == null ? '&mdash;' : f(c.cur_val)) + (['crit', 'warn'].includes(cls) ? ' <span class="badge ' + cls + '">' + HL.to_char_fixed(c.z_score, 1, undefined, true) + '&sigma;</span>' : '') + '</td>';
      }
      c1 = cells.get([1, h]) ?? null;
      put('<tr data-hour="' + String(h) + '"' + (row_cls ? ' class="' + row_cls + '"' : '') + '><td>' + (c1 != null ? HL.esc(c1.hour_start) : String(h)) + '</td>' + row + '</tr>');
    }
    put('</tbody></table>');
    /* JSON payload for the charts (built like the CLOB, emitted chunked). */
    let buf = '{ndays:' + String(days) + ',hours:[';
    for (h = 23; h > -1; h--) {
      c1 = cells.get([1, h]) ?? null;
      buf += (h < 23 ? ',' : '') + _js(c1 != null ? c1.hour_label : String(h));
    }
    buf += '],dates:[';
    for (d = days; d > -1; d--) {
      buf += (d < days ? ',' : '') + _js(_dy_dd_mon(t_end - d * 86400));
    }
    buf += '],stats:[';
    for (o = 1; o <= nstat; o++) {
      cur = mu = sd = n = z = pct = sev = '';
      const day_buf = Array(days + 1).fill('');
      for (h = 23; h > -1; h--) {
        c = cells.get([o, h]) ?? null;
        if (c == null) {
          c = { cur_val: null, mu: null, sd: null, n: null, z_score: null, pct_delta: null, change_bucket: null, day_vals: Array(days + 1).fill(null) };
        }
        cur += ',' + _jn(c.cur_val);
        mu += ',' + _jn(c.mu);
        sd += ',' + _jn(c.sd);
        n += ',' + String(c.n != null ? c.n : 0);
        z += ',' + _jn(c.z_score);
        pct += ',' + _jn(c.pct_delta == null ? null : HL.ora_round(c.pct_delta, 1));
        sev += ',' + _js(c.change_bucket != null ? c.change_bucket : 'n/a');
        for (d = 0; d <= days; d++) {
          const tok = c.day_vals[d];
          day_buf[d] += ',' + (tok == null ? 'null' : HL.num6(tok));
        }
      }
      buf += (o > 1 ? ',' : '') + '{name:' + _js(labels.get(o)) + ',cur:[' + cur.slice(1) + ']' + ',mu:[' + mu.slice(1) + ']' + ',sd:[' + sd.slice(1) + ']' + ',n:[' + n.slice(1) + ']' + ',z:[' + z.slice(1) + ']' + ',pct:[' + pct.slice(1) + ']' + ',sev:[' + sev.slice(1) + ']' + ',days:[';
      for (d = 0; d <= days; d++) {
        buf += (d > 0 ? ',' : '') + '[' + day_buf[d].slice(1) + ']';
      }
      buf += ']}';
    }
    buf += ']}';
    /* <script> ... </script>: every PUT_LINE is literal; the CLOB is
       spliced in right after 'AWR_DATA.dayProfile='. */
    const entries = chrome.put_lines(chrome.sql_path('sql/16_day_profile.sql'));
    const texts = entries.map(([t]) => t);
    const [i, j] = [texts.indexOf('<script>'), texts.indexOf('</script>')];
    for (const t of texts.slice(i, j + 1)) {
      put(t);
      if (t === 'AWR_DATA.dayProfile=') {
        chrome.put_clob_chunked(buf).forEach(put);
      }
    }
    put('<script>if(window.AWR_ls)AWR_ls("day-profile","' + (nshift === 0 ? 'no day-wide shift' : '<b>' + String(nshift) + '</b> day-wide shift' + (nshift === 1 ? '' : 's')) + (isolated > 0 ? ', ' + String(isolated) + ' isolated hour' + (isolated === 1 ? '' : 's') : '') + '");</script>');
    put('</section>');
    put('<!-- AWR-SECTION: 16_day_profile END -->');
    return out.join('\n');
  }
  return { TARGETS, _jn, _js, _col_fmt, _dy_dd_mon, _cells, emit };
})();

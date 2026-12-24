/* sql/20_load_response.sql (Load vs response time): the scatter's points are
the snapshot intervals of the span (sql/lib/loadresp_cte.sql), the window dots
the window averages of the same five system metrics. */
mods.s20_load_response = (function () {
  const { anchor_id, band_z, band_ztxt, delta_span, esc, fmt_num, json_escape, lib_ls, ora_round, policy_bucket, range_txt, to_char_fixed, to_char_trim, wg_date, wg_off, wg_title } = HL;
  /* ---- the PL/SQL helper functions ------------------------------------------ */
  function jn(v) {
    if (v == null) {
      return 'null';
    }
    return to_char_trim(ora_round(v, 3), 3);
  }
  function lr_xi(p) {
    return mod(p, 3);
  }
  function lr_yi(p) {
    return Math.floor(p / 3);
  }
  function lr_xv(p, m) {
    const v = m[lr_xi(p)];
    if (v == null || v <= 0) {
      return null;
    }
    return v;
  }
  function lr_yv(p, m) {
    const x = lr_xv(p, m);
    if (x == null) {
      return null;
    }
    if (lr_yi(p) === 0) {
      return m[3];
    }
    if (m[4] == null) {
      return null;
    }
    return m[4] * 10 / x * (lr_xi(p) === 2 ? 1000 : 1);
  }
  const XNAME = ['User Calls Per Sec', 'Executions Per Sec', 'Logical Reads Per Sec'];
  const XLAB = ['User calls per second', 'Executions per second', 'Logical reads per second'];
  const XUNIT = ['calls/s', 'executions/s', 'logical reads/s'];
  function lr_noun(p) {
    if (lr_yi(p) === 0) {
      return 'call';
    }
    return ['call', 'execution', 'logical read'][lr_xi(p)];
  }
  function lr_yunit(p) {
    if (lr_yi(p) === 0) {
      return 'ms per call';
    }
    return ['ms per call', 'ms per execution', 'ms per 1,000 logical reads'][lr_xi(p)];
  }
  function lr_ylab(p) {
    if (lr_yi(p) === 0) {
      return 'SQL service response time (ms per call)';
    }
    return 'DB time per ' + ['call', 'execution', '1,000 logical reads'][lr_xi(p)] + ' (ms)';
  }
  function lr_q(q) {
    return to_char_fixed(q, 1) + '&times;';
  }
  function lr_chg(c, m) {
    if (c == null || m == null || m === 0) {
      return null;
    }
    if (c / m >= 2) {
      return lr_q(c / m);
    }
    return (c >= m ? '+' : '&minus;') + to_char_fixed(Math.abs(c - m) / m * 100, 0) + '%';
  }
  /* PERCENTILE_CONT(q) WITHIN GROUP (ORDER BY v) (MEDIAN = 0.5). */
  function _pctl(sorted_vals, q) {
    const n = sorted_vals.length;
    const rn = q * (n - 1);
    const [lo, hi] = [Math.floor(rn), Math.ceil(rn)];
    if (lo === hi) {
      return sorted_vals[lo];
    }
    return sorted_vals[lo] + (rn - lo) * (sorted_vals[hi] - sorted_vals[lo]);
  }
  /* user calls, executions, logical reads per second, response time (cs per
     call), DB time (cs per second) */
  const METRICS = ['User Calls Per Sec', 'Executions Per Sec', 'Logical Reads Per Sec', 'SQL Service Response Time', 'Database Time Per Sec'];
  /* the same with the response time in milliseconds */
  const _ms = (v) => v.map((x, i) => i === 3 && x != null ? x * 10 : x);
  /* the PL/SQL's two passes: mean, then sample sd (n > 1). */
  function _mean_sd(vals) {
    let mu, sd;
    const n = vals.length;
    mu = sd = null;
    if (n > 0) {
      mu = sum(vals) / n;
    }
    if (n > 1) {
      sd = Math.sqrt(fsum(vals.map((v) => (v - mu) * (v - mu))) / (n - 1));
    }
    return [mu, sd];
  }
  /* whole minutes of s seconds as ROUND(days * 1440) gives them: from one day
     to 10,000 minutes a half goes the way the 38-digit day fraction ends */
  function minutes(s) {
    const n = Math.floor(s / 60), r = 2 * (2 * n + 1) % 9;
    return s % 60 === 30 && n >= 1440 && n < 10000 && r > 0 && r < 5 ? n : Math.round(s / 60);
  }
  function emit(w) {
    let _, bx, by, cur, cx, cy, dx, dy, k, ks, m, mux, muy, n, nr, p, pr, px, py, rn, rows, sdx, sdy, tail, toks, vd, x, y;
    const out = ['<!-- AWR-SECTION: 20_load_response BEGIN -->'];
    const wb = w.weeks_back;
    /* 1. the window averages */
    const [w_v, w_rs, w_m] = [new Map(), new Map(), new Map()];
    for (const win of w.windows) {
      k = win.week_offset;
      w_v.set(k, win.valid_flag);
      w_rs.set(k, win.skip_reason);
      m = w.window_metrics(win);
      w_m.set(k, m != null ? _ms(METRICS.map((n) => m.sysmetric.get(n) ?? null)) : Array(5).fill(null));
    }
    /* 2. every snapshot interval of the span (restart-guarded) */
    const t_lo = w.span_start;
    const t_hi = w.target_end + 900;
    const pts = w.metric_points(METRICS, t_lo, t_hi).map((p) => [minutes(Math.floor(p.end) - t_lo), p.cur, _ms(p.m)]);
    const nb = pts.length;
    const p_cnt = new Map();
    let [best, dflt] = [0, -1];
    for (p = 0; p < 6; p++) {
      p_cnt.set(p, pts.filter(([, , m]) => lr_yv(p, m) != null).length);
      if (p_cnt.get(p) > best) {
        [best, dflt] = [p_cnt.get(p), p];
      }
    }
    /* 3. the normal curve */
    const curve = new Map();
    if (best >= 12) {
      for (p = 0; p < 6; p++) {
        const xy = [];
        for ([, cur, m] of pts) {
          if (cur !== 0) {
            continue;
          }
          x = lr_xv(p, m);
          if (x == null) {
            continue;
          }
          y = lr_yv(p, m);
          if (y != null) {
            xy.push([x, y]);
          }
        }
        n = xy.length;
        if (n < 12) {
          continue;
        }
        sort_by(xy);
        const nbins = Math.min(8, Math.floor(n / 6));
        const bins = new Map();
        for ([rn, [x, y]] of enumerate(xy, 1)) {
          setdefault(bins, Math.floor((rn - 1) * nbins / n), []).push([x, y]);
        }
        rows = [];
        for (const b of sorted([...bins.keys()])) {
          const xs = sorted(bins.get(b).map((v) => v[0]));
          const ys = sorted(bins.get(b).map((v) => v[1]));
          rows.push([_pctl(xs, 0.5), _pctl(ys, 0.5), _pctl(ys, 0.25), _pctl(ys, 0.75)]);
        }
        curve.set(p, rows);
      }
    }
    function lr_exp(p, x) {
      const c = curve.get(p) ?? null;
      if (x == null || c == null || c.length < 2) {
        return null;
      }
      if (x <= c[0][0]) {
        return c[0][1];
      }
      if (x >= c.at(-1)[0]) {
        return c.at(-1)[1];
      }
      for (let b = 1; b < c.length; b++) {
        if (x <= c[b][0]) {
          if (c[b][0] === c[b - 1][0]) {
            return at(c, b)[1];
          }
          return c[b - 1][1] + (c[b][1] - c[b - 1][1]) * (x - c[b - 1][0]) / (c[b][0] - c[b - 1][0]);
        }
      }
      return c.at(-1)[1];
    }
    function priors(p) {
      const [px, py, pr] = [[], [], []];
      for (let k = 1; k <= wb; k++) {
        if ((w_v.get(k) ?? null) === 'Y') {
          const [x, y] = [lr_xv(p, w_m.get(k)), lr_yv(p, w_m.get(k))];
          if (x != null && y != null) {
            px.push(x);
            py.push(y);
            const ec = lr_exp(p, x);
            if (ec != null && ec > 0) {
              pr.push(y / ec);
            }
          }
        }
      }
      return [px, py, pr];
    }
    /* 4. the verdict per pair */
    const [p_r, p_ls, p_e] = [new Map(), new Map(), new Map()];
    for (p = 0; p < 6; p++) {
      p_e.set(p, null);
      p_r.set(p, null);
      p_ls.set(p, null);
      if (p_cnt.get(p) <= 0) {
        continue;
      }
      cx = cy = null;
      if ((w_v.get(0) ?? null) === 'Y') {
        [cx, cy] = [lr_xv(p, w_m.get(0)), lr_yv(p, w_m.get(0))];
      }
      p_e.set(p, lr_exp(p, cx));
      [px, py, pr] = priors(p);
      [n, nr] = [px.length, pr.length];
      [mux, sdx] = _mean_sd(px);
      [muy, sdy] = _mean_sd(py);
      const [mur, sdr] = _mean_sd(pr);
      const d10 = (v) => v == null ? null : v / 10;
      bx = policy_bucket('METRIC', XNAME[lr_xi(p)], null, cx, mux, sdx, n);
      by = policy_bucket('METRIC', 'SQL Service Response Time', null, d10(cy), d10(muy), d10(sdy), n);
      const e = p_e.get(p);
      if (cx == null || cy == null) {
        vd = 'no Current value: the Current window was skipped or has no system metrics';
      } else if (n < 3) {
        vd = (n === 0 ? 'no valid prior window' : 'only ' + String(n) + ' valid prior window' + (n === 1 ? '' : 's')) + ': too little history to tell more load from slower calls';
      } else if (['large', 'moderate'].includes(bx) && cx > mux) {
        if (['large', 'moderate'].includes(by)) {
          if (e != null && e > 0 && mur != null) {
            const bz = policy_bucket('METRIC', 'SQL Service Response Time', null, cy / 10, e * mur / 10, sdr == null ? null : e * sdr / 10, nr);
            if (['large', 'moderate'].includes(bz)) {
              vd = 'more load (' + lr_chg(cx, mux) + ') <b>and</b> slower than that load explains: each ' + lr_noun(p) + ' <b>' + lr_q(cy / e) + '</b> the normal for that load';
            } else {
              vd = 'more load (' + lr_chg(cx, mux) + '), response time as expected for that load';
            }
          } else {
            vd = 'more load (' + lr_chg(cx, mux) + ') and each ' + lr_noun(p) + ' <b>' + lr_q(cy / muy) + '</b> slower (too few intervals to tell what that load explains)';
          }
        } else {
          vd = 'more load (' + lr_chg(cx, mux) + '), response time as expected for that load';
        }
      } else if (['large', 'moderate'].includes(bx) && cx < mux) {
        vd = 'less load (' + lr_chg(cx, mux) + ')' + (['large', 'moderate'].includes(by) ? ', yet each ' + lr_noun(p) + ' <b>' + lr_q(cy / muy) + '</b> slower' : '');
      } else if (['large', 'moderate'].includes(by)) {
        vd = 'load is normal, each ' + lr_noun(p) + ' <b>' + lr_q(cy / muy) + '</b> slower';
      } else if (by === 'improved') {
        vd = 'load is normal, each ' + lr_noun(p) + ' faster than usual';
      } else {
        vd = 'normal: load and response time both within their usual range';
      }
      if (n >= 3 && cy != null && ['large', 'moderate'].includes(by) && wb >= 1) {
        vd += '<span data-mk-at="0" data-mk-pre=" after " hidden></span>';
      }
      p_ls.set(p, vd);
      let det = '';
      if (cx != null && cy != null) {
        det = ' Current: ' + fmt_num(cx) + ' ' + XUNIT[lr_xi(p)] + (n >= 2 ? ' (normal ' + range_txt(mux, sdx) + ')' : '') + ', ' + fmt_num(cy) + ' ' + lr_yunit(p) + (n >= 2 ? ' (normal ' + range_txt(muy, sdy) + ')' : '') + (e != null ? '; the curve expects ' + fmt_num(e) + ' ms at that load' : '') + '.';
      }
      p_r.set(p, vd.slice(0, 1).toUpperCase() + vd.slice(1) + '.' + det);
    }
    /* 5. markup */
    out.push('<section id="load-response" class="vw in-s in-a lib" style="--os:10"><h2>Load vs response time<small class="h2sub">More load, or something broken? Each snapshot interval as a dot: how busy against how long each call took</small></h2>');
    if (nb === 0) {
      out.push('<p class="note">No system metrics (DBA_HIST_SYSMETRIC_SUMMARY) in the report span, so there is nothing to plot.</p>');
      out.push(lib_ls('load-response', 'no system metrics in the span') + '</section>');
    } else if (best < 6) {
      out.push('<p class="note">' + (best === 0 ? 'No load in the span: every snapshot interval had zero user calls, executions and logical reads.' : 'Only ' + String(best) + ' snapshot interval' + (best === 1 ? '' : 's') + ' with load in the span: too few to draw.') + '</p>');
      out.push(lib_ls('load-response', best === 0 ? 'no load in the span' : 'too few intervals with load') + '</section>');
    } else {
      let line = '<div class="lr-chart" data-def="' + String(dflt) + '"><div class="lr-ctl"><span class="lr-seg" role="group" aria-label="Load measure"><span class="lr-sl">Load</span>';
      for (let xi = 0; xi < 3; xi++) {
        line += '<button type="button" data-x="' + String(xi) + '" aria-pressed="' + (xi === lr_xi(dflt) ? 'true' : 'false') + '"' + (p_cnt.get(xi) === 0 && at(p_cnt, xi + 3) === 0 ? ' disabled' : '') + '>' + ['User calls', 'Executions', 'Logical reads'][xi] + '</button>';
      }
      line += '</span><span class="lr-seg" role="group" aria-label="Response measure"><span class="lr-sl">Response</span><button type="button" data-y="0" aria-pressed="' + (lr_yi(dflt) === 0 ? 'true' : 'false') + '" title="SQL Service Response Time: database time per user call, as SYSMETRIC reports it">Service time per call</button><button type="button" data-y="1" aria-pressed="' + (lr_yi(dflt) === 1 ? 'true' : 'false') + '" title="Database Time Per Sec divided by the load: DB time per unit of the chosen load">DB time per unit</button></span></div><div class="lr-lg"><span><i class="lr-k kc"></i>Current window</span><span><i class="lr-k kp"></i>' + String(wb) + ' prior window' + (wb === 1 ? '' : 's') + '</span><span><i class="lr-k kb"></i>every snapshot interval in the span</span><span><i class="lr-k kn"></i>normal for that load</span><span><i class="lr-k kd"></i>middle half (25th&ndash;75th percentile)</span></div><div class="lr-plot"></div></div>';
      out.push(line);
      out.push('<p class="lr-rd"><b>Reads as:</b> <span class="lr-rt">' + p_r.get(dflt) + '</span></p>');
      const stride = nb > 6000 ? Math.ceil(nb / 6000) : 1;
      out.push('<div class="lr-tw"><table id="lr-tbl" class="lr-tbl" data-nosort><caption>Per window, ' + XLAB[lr_xi(dflt)] + ' against ' + lr_ylab(dflt) + '. &ldquo;Normal for that load&rdquo; = the dashed curve at the window&#39;s load.</caption><thead><tr><th>Window</th><th>When</th><th class="num">Load (' + XUNIT[lr_xi(dflt)] + ')</th><th class="num">vs normal</th><th class="num">Response (' + lr_yunit(dflt) + ')</th><th class="num">vs normal</th><th class="num">Normal for that load</th></tr></thead><tbody>');
      [px, py] = priors(dflt);
      n = px.length;
      [mux, sdx] = _mean_sd(px);
      [muy, sdy] = _mean_sd(py);
      rows = tail = 0;
      bx = by = null;
      for (k = 0; k <= wb; k++) {
        rows += 1;
        x = y = null;
        if ((w_v.get(k) ?? null) === 'Y') {
          [x, y] = [lr_xv(dflt, w_m.get(k)), lr_yv(dflt, w_m.get(k))];
        }
        line = '<tr id="' + anchor_id('lr', 'w' + String(k)) + '"' + (k === 0 ? ' class="cur"' : '') + (rows > 13 ? ' data-tail="Y"' : '') + '>' + '<td data-w="' + String(k) + '">' + (k === 0 ? '<b>Current</b>' : wg_off(w, k)) + '</td>' + '<td data-w="' + String(k) + '">' + wg_title(w, k) + '</td>';
        if ((w_v.get(k) ?? null) !== 'Y') {
          line += '<td class="num" data-w="' + String(k) + '" colspan="5"><span class="lr-sk">skipped' + (has(get(w_rs, k)) ? ': ' + esc(at(w_rs, k)) : '') + '</span></td>';
        } else {
          if (k === 0) {
            bx = policy_bucket('METRIC', XNAME[lr_xi(dflt)], null, x, mux, sdx, n);
            by = policy_bucket('METRIC', 'SQL Service Response Time', null, y == null ? null : y / 10, muy == null ? null : muy / 10, sdy == null ? null : sdy / 10, n);
          }
          ks = String(k);
          if (k === 0) {
            dx = delta_span(x, mux, ['large', 'moderate'].includes(bx) ? 'moderate' : null) + ' <span class="lr-z">' + band_ztxt(band_z(x, mux, sdx)) + '</span>';
            dy = delta_span(y, muy, by) + ' <span class="lr-z">' + band_ztxt(band_z(y, muy, sdy)) + '</span>';
          } else {
            dx = delta_span(x, mux, null, 'Y');
            dy = delta_span(y, muy, null, 'Y');
          }
          line += '<td class="num" data-w="' + ks + '">' + fmt_num(x) + '</td>' + '<td class="num" data-w="' + ks + '">' + dx + '</td>' + '<td class="num" data-w="' + ks + '">' + fmt_num(y) + '</td>' + '<td class="num" data-w="' + ks + '">' + dy + '</td>' + '<td class="num" data-w="' + ks + '">' + fmt_num(lr_exp(dflt, x)) + '</td>';
        }
        out.push(line + '</tr>');
        if (rows > 13) {
          tail += 1;
        }
      }
      out.push('<tr class="lr-nrm"><td colspan="2">Normal (prior mean, ' + String(n) + ' window' + (n === 1 ? '' : 's') + ')</td>' + '<td class="num">' + fmt_num(mux) + '</td><td class="num">' + range_txt(mux, sdx) + '</td>' + '<td class="num">' + fmt_num(muy) + '</td><td class="num">' + range_txt(muy, sdy) + '</td>' + '<td></td></tr>');
      out.push('</tbody></table></div>');
      if (tail > 0) {
        out.push('<span class="expander" data-for="lr-tbl" data-n="' + String(tail) + '" data-noun="older windows">&#9656; Show ' + String(tail) + ' older windows</span>');
      }
      out.push('<details class="lr-all"><summary>Every measure, per window</summary><div class="lr-tw"><table class="lr-tbl2" data-nosort><thead><tr><th>Window</th><th class="num">User calls/s</th><th class="num">Executions/s</th><th class="num">Logical reads/s</th><th class="num">SQL service response time (ms per call)</th><th class="num">DB time (average active sessions)</th></tr></thead><tbody>');
      for (k = 0; k <= wb; k++) {
        ks = String(k);
        line = '<tr><td data-w="' + ks + '">' + (k === 0 ? 'Current' : wg_off(w, k)) + ' <span class="lr-dt">' + wg_date(w, k) + '</span></td>';
        if ((w_v.get(k) ?? null) !== 'Y') {
          line += '<td class="num" data-w="' + ks + '" colspan="5"><span class="lr-sk">skipped</span></td>';
        } else {
          m = w_m.get(k);
          line += [m[0], m[1], m[2], m[3], m[4] == null ? null : m[4] / 100].map((v) => '<td class="num" data-w="' + ks + '">' + fmt_num(v) + '</td>').join('');
        }
        out.push(line + '</tr>');
      }
      out.push('</tbody></table></div></details>');
      /* 6. the payload */
      out.push('<script>(window.AWR_DATA=window.AWR_DATA||{}).loadresp={def:' + String(dflt) + ',t0:"' + strftime(t_lo, '%Y-%m-%d %H:%M') + '",n:' + String(nb) + ',stride:' + String(stride) + ',p:[');
      for (p = 0; p < 6; p++) {
        line = '{n:' + String(p_cnt.get(p)) + ',xl:"' + XLAB[lr_xi(p)] + '",yl:"' + json_escape(lr_ylab(p)) + '",xu:"' + XUNIT[lr_xi(p)] + '",yu:"' + json_escape(lr_yunit(p)) + '",e:' + jn(p_e.get(p)) + ',c:[';
        const c = curve.get(p) ?? null;
        if (c != null && c.length >= 2) {
          line += c.map((b) => '[' + jn(b[0]) + ',' + jn(b[1]) + ',' + jn(b[2]) + ',' + jn(b[3]) + ']').join(',');
        }
        line += '],r:"' + json_escape(p_r.get(p) || '') + '"}' + (p < 5 ? ',' : '');
        out.push(line);
      }
      out.push('],w:[');
      for (k = wb; k > -1; k--) {
        line = '{o:' + String(k) + ',l:"' + (k === 0 ? 'Current' : json_escape(wg_off(w, k))) + '",t:"' + json_escape(wg_title(w, k)) + '",v:"' + (w_v.get(k) ?? 'N') + '",m:[';
        if ((w_v.get(k) ?? null) === 'Y') {
          line += w_m.get(k).map((v) => jn(v)).join(',');
        }
        out.push(line + ']}' + (k > 0 ? ',' : ''));
      }
      out.push('],');
      const kept = enumerate(pts).filter(([i, pt]) => mod(i, stride) === 0 || pt[1] === 1).map(([i, pt]) => pt);
      for (let a = 0; a < 7; a++) {
        if (a === 0) {
          toks = kept.map((pt) => String(pt[0]));
        } else if (a === 1) {
          toks = kept.map((pt) => String(pt[1]));
        } else {
          toks = kept.map((pt) => jn(pt[2][a - 2]));
        }
        out.push((a === 0 ? 'bt' : a === 1 ? 'bc' : 'b' + String(a - 2)) + ':[');
        out.push(...chrome.put_clob_chunked(toks.join(',')));
        out.push(']' + (a < 6 ? ',' : ''));
      }
      out.push('};</script>');
      out.push(lib_ls('load-response', p_ls.get(dflt)) + '</section>');
    }
    out.push(chrome.lib_script('js_loadresp.plsql'));
    out.push('<!-- AWR-SECTION: 20_load_response END -->');
    return out.join('\n');
  }
  return { jn, lr_xi, lr_yi, lr_xv, lr_yv, XNAME, XLAB, XUNIT, lr_noun, lr_yunit, lr_ylab, lr_q, lr_chg, _pctl, _mean_sd, emit };
})();

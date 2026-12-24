/* Twin of sql/02_load_profile.sql: DBA_HIST_SYSSTAT per-second pivot
over the comprehensive template's sysstat_load_targets.sql, then (plan
043) the time model table and the DB time card's time model row. */
mods.s02_load_profile = (function () {
  const { esc, is_essential, anchor_id, lib_ls, policy_bucket, load_total, band_cells, band_head, band_span, band_z, delta_span, ent, fmt_num, fmt_num_title, fv, mean_sd, nbu, num6, ora_round, to_char_fixed } = HL;
  const { q10 } = MD;
  const { header, row_cells, spark_vals, prior_cells } = mods._pivot;
  const _ORDER = { 'DB time': 1, 'DB CPU': 2, 'redo size': 3, 'session logical reads': 4, 'physical reads': 5, 'physical read total bytes': 6, 'physical writes': 7, 'physical write total bytes': 8, 'user calls': 9, 'execute count': 10, 'user commits': 11, 'user rollbacks': 12, 'parse count (total)': 13, 'parse count (hard)': 14, 'parse count (failures)': 15, 'logons cumulative': 16, 'opened cursors cumulative': 17, 'redo writes': 18, 'sorts (memory)': 19, 'sorts (disk)': 20, 'sorts (rows)': 21, 'table scans (long tables)': 22, 'table fetch by rowid': 23 };
  const _BYTES = new Set(['redo size', 'physical read total bytes', 'physical write total bytes', 'bytes sent via SQL*Net to client', 'bytes received via SQL*Net from client']);
  const _CS = new Set(['DB time', 'DB CPU', 'CPU used by this session']);
  function emit(w) {
    const out = ['<!-- AWR-SECTION: 02_load_profile BEGIN -->'];
    out.push('<section id="load" class="vw in-s in-a lib" style="--os:7"><h2>Load profile<small class="h2sub">System statistics per second, Current against its normal range</small></h2>');
    out.push('<table id="load-profile">' + header(w, true) + '<tbody>');
    for (const stat of sorted(w.load_targets, (s) => [_ORDER[s] ?? 99, s])) {
      const vals = w.window_series((m, s = stat) => m.dur_sec > 0 ? load_total(m, s) : null).map((v, k) => v == null ? null : v / w.windows[k].dur_sec);
      const label = stat;
      const unit = _BYTES.has(stat) ? 'bytes/s' : _CS.has(stat) ? 'cs/s' : '/s';
      const row = '<tr id="' + anchor_id('load', stat) + '" data-imp="' + is_essential('LOAD', stat) + '"><td>' + esc(label) + '</td>' + '<td' + (unit === 'cs/s' ? ' title="centiseconds per second (1/100 s of DB time per elapsed second)"' : '') + '>' + unit + '</td>' + row_cells(vals, label, (c, mu, sd, n, s = stat) => policy_bucket('LOAD', s, null, c, mu, sd, n)) + '</tr>';
      out.push(row);
    }
    out.push('</tbody></table>');
    const ls = _time_model(w, out);
    out.push(lib_ls('load', String(w.load_targets.length) + ' counters per second' + ls) + '</section>');
    out.push('<!-- AWR-SECTION: 02_load_profile END -->');
    return out.join('\n');
  }
  /* plan 043: the time model.  The SQL's tm_targets, in tree order:
     (ord, lvl, name, parent, fg, card word) */
  const TM = [[1, 1, 'DB time', null, 'F', 'DB time'], [2, 2, 'DB CPU', 'DB time', 'F', 'CPU'], [3, 2, 'sql execute elapsed time', 'DB time', 'F', 'SQL'], [4, 2, 'parse time elapsed', 'DB time', 'F', 'Parse'], [5, 3, 'hard parse elapsed time', 'parse time elapsed', 'F', 'Parse'], [6, 4, 'hard parse (sharing criteria) elapsed time', 'hard parse elapsed time', 'F', 'Parse'], [7, 5, 'hard parse (bind mismatch) elapsed time', 'hard parse (sharing criteria) elapsed time', 'F', 'Parse'], [8, 3, 'failed parse elapsed time', 'parse time elapsed', 'F', 'Parse'], [9, 4, 'failed parse (out of shared memory) elapsed time', 'failed parse elapsed time', 'F', 'Parse'], [10, 2, 'PL/SQL execution elapsed time', 'DB time', 'F', 'PL/SQL'], [11, 2, 'PL/SQL compilation elapsed time', 'DB time', 'F', 'PL/SQL'], [12, 2, 'inbound PL/SQL rpc elapsed time', 'DB time', 'F', 'PL/SQL'], [13, 2, 'Java execution elapsed time', 'DB time', 'F', 'Java'], [14, 2, 'connection management call elapsed time', 'DB time', 'F', 'Connection'], [15, 2, 'sequence load elapsed time', 'DB time', 'F', 'Sequence'], [16, 2, 'repeated bind elapsed time', 'DB time', 'F', 'Bind'], [17, 1, 'background elapsed time', null, 'B', 'Background'], [18, 2, 'background cpu time', 'background elapsed time', 'B', 'Background'], [19, 3, 'RMAN cpu time (backup/restore)', 'background cpu time', 'B', 'Background']];
  /* the statistic names are matched without case, as the SQL does */
  function _tm_window(w, m) {
    return w.once('tm ' + m.week_offset, () => new Map([...m.time_model].map(([n, us]) => [n.toLowerCase(), us])));
  }
  function _tm_pct(cur, dbt_cur, fg) {
    let t;
    if (fg === 'B') {
      return '<td class="num tm-pct" title="background time is outside DB time">&mdash;</td>';
    }
    if (cur == null || dbt_cur == null || dbt_cur <= 0) {
      return '<td class="num tm-pct">&mdash;</td>';
    }
    const p = cur / dbt_cur * 100;
    if (p === 0) {
      t = '0%';
    } else if (p < 0.05) {
      t = '&lt;0.1%';
    } else {
      t = to_char_fixed(ora_round(p, 1), 1) + '%';
    }
    return '<td class="num tm-pct">' + t + '</td>';
  }
  /* Every time model row (the SQL's fetch loop), tree order. */
  function tm_rows(w) {
    const series = (name) => w.window_series((m) => {
      const v = _tm_window(w, m).get(name.toLowerCase());
      return v == null || !(m.dur_sec > 0) ? null : v / 1000000 / m.dur_sec;
    });
    const rows = [];
    for (const [ord_, lvl, nm, par, fg, wd] of TM) {
      const vals = series(nm);
      const [mu, sd, n] = mean_sd(vals.slice(1));
      const present = vals.filter((x) => x != null);
      rows.push({ ord: ord_, lvl: lvl, nm: nm, par: par, fg: fg, wd: wd, vals: vals, cur: vals[0], mu: mu, sd: sd, n: n, found: present.length, amax: present.length > 0 ? max_by(present.map((x) => Math.abs(x))) : null });
    }
    return rows;
  }
  /* The second table of section 02 and the card row source; returns the
     library row's clause ('' when no row qualifies). */
  function _time_model(w, out) {
    let x;
    const rows = tm_rows(w);
    const dbt = rows[0];
    const rise = dbt.cur != null && dbt.mu != null ? dbt.cur - dbt.mu : null;
    function tm_rise(x) {
      if (x.fg !== 'F' || x.lvl < 2 || ['db cpu', 'sql execute elapsed time'].includes(x.nm.toLowerCase()) || x.cur == null || x.mu == null) {
        return null;
      }
      return x.cur - x.mu;
    }
    function tm_ok(x) {
      const v = tm_rise(x);
      return v != null && rise != null && rise > 0 && v >= 0.01 && v >= 0.05 * rise;
    }
    /* the largest rise (ties: the deeper row); then, wording only, the child
       that carries at least 80% of it and meets the rule too */
    let [pick, best] = [null, null];
    for (x of rows) {
      if (tm_ok(x) && (pick == null || tm_rise(x) > best || tm_rise(x) === best && at(x, 'lvl') > at(pick, 'lvl'))) {
        [pick, best] = [x, tm_rise(x)];
      }
    }
    while (pick != null) {
      let [ch, chr_] = [null, null];
      for (x of iter(rows)) {
        if (at(x, 'par') === at(pick, 'nm') && has(tm_ok(x)) && tm_rise(x) >= 0.8 * tm_rise(pick) && (chr_ == null || tm_rise(x) > chr_)) {
          [ch, chr_] = [x, tm_rise(x)];
        }
      }
      if (ch == null) {
        break;
      }
      pick = ch;
    }
    out.push('<h3 id="load-tm-h">Time model: what the sessions were doing</h3>');
    if (dbt.found === 0) {
      out.push('<p class="note tm-none">No time model rows (<code>DBA_HIST_SYS_TIME_MODEL</code>) for the compared windows.</p>');
      return '';
    }
    out.push('<p class="note tm-intro">Where DB time went by activity, from the time model (<code>DBA_HIST_SYS_TIME_MODEL</code>), in average active sessions. The rows <b>overlap</b>: an indented row is part of the row above it, and the rows under DB time neither add up to it nor exclude each other, so never add them up. Background rows are outside DB time. Not scored.</p>');
    let hdr = '<thead><tr><th>Statistic</th><th class="num" data-w="0">Current (AAS)</th><th class="num" title="Current, as a share of the Current window&#39;s DB time; the rows overlap, so the shares never add up to 100%">% of DB time</th>' + band_head() + '<th class="trend">Trend</th>';
    for (let k = 1; k <= w.weeks_back; k++) {
      hdr += '<th class="num" data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + '</th>';
    }
    hdr += '</tr></thead>';
    out.push('<table id="load-time-model" class="tm-tbl" data-nocount data-nosort>' + hdr + '<tbody>');
    let [zero, miss, bg1] = [[], [], true];
    for (x of rows) {
      if (x.found === 0) {
        miss.push('<code>' + esc(at(x, 'nm')) + '</code>');
        continue;
      }
      if (!x.amax) {
        zero.push('<code>' + esc(x.nm) + '</code>');
        continue;
      }
      let cls = 'tm-l' + String(x.lvl);
      if (x.fg === 'B') {
        cls += ' tm-bg' + (bg1 ? ' tm-bg1' : '');
        bg1 = false;
      }
      out.push('<tr id="' + anchor_id('tm', x.nm) + '" class="' + cls + '" data-lvl="' + String(x.lvl) + '" data-fg="' + x.fg + '"' + (x.par ? ' data-par="' + anchor_id('tm', x.par) + '"' : '') + ' data-cur="' + num6(x.cur) + '" data-mu="' + num6(x.mu) + '">' + '<td><span class="tm-n">' + esc(x.nm) + '</span></td>' + '<td class="num" data-w="0"' + fmt_num_title(x.cur) + '><b>' + fmt_num(x.cur) + '</b></td>' + _tm_pct(x.cur, dbt.cur, x.fg) + band_cells(x.cur, x.mu, x.sd, x.n, null, 'N', '', 'Y') + '<td class="trend" data-spark="' + spark_vals(x.vals) + '" data-spark-title="' + esc(x.nm) + ' (AAS)"></td>' + prior_cells(x.vals) + '</tr>');
    }
    out.push('</tbody></table>');
    if (zero.length > 0 || has(miss)) {
      let t = '';
      if (zero.length > 0) {
        t += 'Not shown, zero in every window: ' + zero.join(', ') + '.';
      }
      if (zero.length > 0 && miss.length > 0) {
        t += ' ';
      }
      if (miss.length > 0) {
        t += 'Not found in <code>DBA_HIST_SYS_TIME_MODEL</code> for the compared windows: ' + iter(miss).join(', ') + '.';
      }
      out.push('<p class="note tm-drop">' + t + '</p>');
    }
    if (pick == null) {
      return '';
    }
    const shr = ora_round(tm_rise(pick) / rise * 100, 0);
    const st = shr > 100 ? 'more than the whole DB-time rise' : shr < 1 ? 'under 1% of the DB-time rise' : String(Math.trunc(shr)) + '% of the DB-time rise';
    out.push('<div id="tm-ev-src" hidden><div class="evr ev-tm" data-tm="' + anchor_id('tm', at(pick, 'nm')) + '" data-cur="' + num6(at(pick, 'cur')) + '" data-mu="' + num6(at(pick, 'mu')) + '" data-rise="' + num6(rise) + '" title="Time model (DBA_HIST_SYS_TIME_MODEL): the activity whose time rose most, besides DB CPU and SQL execution. Its time is part of DB time and overlaps the other rows of the time model. Not scored.">' + '<dt>' + esc(at(pick, 'wd')) + '</dt><dd><span class="id txt">' + ent(esc(at(pick, 'nm')), anchor_id('tm', at(pick, 'nm')), 'metric') + '</span><span class="de">' + nbu(fv(at(pick, 'cur'), 'AAS') + ', was ' + fv(at(pick, 'mu'), 'AAS') + '; ' + st) + '</span></dd><div class="m">' + delta_span(at(pick, 'cur'), at(pick, 'mu'), null, 'Y') + band_span(band_z(at(pick, 'cur'), at(pick, 'mu'), at(pick, 'sd')), null, 'sm', 'N', 10) + '<span class="ns">not scored</span></div></div></div>');
    out.push('<script>(function(){var d=document,x=d.getElementById("tm-ev-src");if(!x)return;var c=d.getElementById("f-dbtime"),dl=c?c.querySelector("dl.ev"):null;if(dl){while(x.firstChild)dl.appendChild(x.firstChild);}x.parentNode.removeChild(x);})();</script>');
    return '; time model: ' + esc(at(pick, 'nm')) + ' +' + fmt_num(tm_rise(pick)) + '&nbsp;AAS';
  }
  return { _ORDER, _BYTES, _CS, emit, TM, _tm_window, _tm_pct, tm_rows, _time_model };
})();

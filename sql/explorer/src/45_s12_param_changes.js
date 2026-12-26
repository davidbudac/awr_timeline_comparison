/* sql/12_param_changes.sql: initialization parameters whose value differs
across the compared windows, read at each window's END snapshot (every
window, valid or not), rendered as a parameter x window pivot. */
mods.s12_param_changes = (function () {
  const TAG = '12_param_changes';
  function _cell_html(has, val, is_cur, chg, k) {
    let body;
    let cls = 'pval';
    if (is_cur) {
      cls += ' cur';
    }
    if (chg) {
      cls += ' chg';
    }
    if (!has) {
      body = '<span class="muted">&mdash;</span>';
    } else if (val == null) {
      body = '<span class="muted">(unset)</span>';
    } else {
      body = '<code>' + HL.esc(val) + '</code>';
    }
    return '<td class="' + cls + '" data-w="' + String(k) + '">' + (chg ? '<span class="g" title="differs from the Current value">&ne;</span> ' : '') + body + '</td>';
  }
  /* 12's pv_txt: a byte count (all digits, >= 1 MB) reads as MB / GB. */
  function _pv_txt(v) {
    if (v == null) {
      return '(unset)';
    }
    if (has(v.match(/^(?:[0-9]{7,})$/))) {
      const n = Math.trunc(v);
      if (n >= 1073741824) {
        return HL.to_char_trim(HL.ora_round(n / 1073741824, 1), 1, undefined, undefined, 1) + ' GB';
      }
      if (n >= 1048576) {
        return HL.to_char_trim(HL.ora_round(n / 1048576, 1), 1, undefined, undefined, 1) + ' MB';
      }
    }
    return v;
  }
  function _pv_at(cells, name, k) {
    if (!cells.has([name, k])) {
      return '__NONE__';
    }
    const v = cells.get([name, k]);
    return v == null ? '__NULL__' : v;
  }
  function _pv_html(v) {
    if (v === '__NONE__') {
      return '&ndash;';
    }
    if (v === '__NULL__') {
      return '(unset)';
    }
    return HL.esc(_pv_txt(v));
  }
  /* The Summary view's configuration card (hidden, moved into 07's slot). */
  function _config_card(w, L, changed, cells, seen_pa) {
    let base, ch, i, k, last, lvl, name, prev, start, v;
    const wb = w.weeks_back;
    const cur = changed.filter((n) => wb >= 1 && _pv_at(cells, n, 0) !== _pv_at(cells, n, 1));
    const nch = changed.length;
    L.push(HL.lib_ls('param-changes', '<b>' + String(nch) + '</b>' + (nch === 1 ? ' differs' : ' differ') + ', ' + (cur.length === 0 ? 'none' : String(cur.length)) + ' in Current'));
    L.push('<article class="panel fc chg" id="f-config" aria-labelledby="f-config-h" hidden><header class="fc-h"><div class="fc-k"><span class="sv"><b class="gk">&ne;</b>Configuration</span></div></header><h3 id="f-config-h">' + String(nch) + ' parameter' + (nch === 1 ? ' differs' : 's differ') + ' across the compared windows</h3><p class="takeaway">' + (cur.length === 1 ? 'Only ' + HL.ent('<code>' + HL.esc(cur.at(-1)) + '</code>', HL.anchor_uniq(HL.param_anchor(cur.at(-1)), cur.at(-1), seen_pa), 'parameter') + ' changed into the Current window.' : len(cur) > 1 ? String(len(cur)) + ' of them changed into the Current window.' : 'None changed into the Current window: every change is older.') + '</p>');
    L.push(HL.wg_ruler_put(w, '<div class="cfg-wg"><div class="wg fit"' + HL.wg_attr(w) + ' role="table" aria-label="Parameter values per compared window">', '<span class="ct">Parameter</span>', '<span class="gt">Changed</span>'));
    for (name of changed.slice(0, 8)) {
      base = _pv_at(cells, name, wb);
      /* wg_buf pieces (h.wg_lines) */
      [prev, last, ch] = [null, null, []];
      for (k = wb; k > -1; k--) {
        v = _pv_at(cells, name, k);
        start = k === wb || v !== prev;
        if (start && k < wb) {
          last = k;
        }
        lvl = v === base ? 'lo' : 'hi';
        ch.push('<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '"><i class="st ' + lvl + (start && k < wb ? ' rise' : '') + '" aria-hidden="true"></i>' + (start && k < wb ? '<i class="nd" aria-hidden="true"></i>' : '') + (start || k === 0 ? '<span class="pv ' + lvl + '" title="' + HL.esc({ __NONE__: 'not recorded', __NULL__: '(unset)' }[v] ?? v) + '">' + _pv_html(v) + '</span>' : '') + '</div>');
        prev = v;
      }
      const gut = '<div class="g" role="cell"><div class="gl1"><span class="d1">' + (last == null ? 'varies' : last === 0 ? 'changed in Current' : 'changed ' + HL.wg_date(w, last)) + '</span></div>' + (last != null ? '<div class="gx"><span data-mk-at="' + String(last) + '" data-mk-icon hidden></span></div>' : '') + '</div>';
      L.push('<div class="r p" data-name="' + HL.esc(name) + '" role="row"><div class="l" role="rowheader"><span class="nm">' + HL.ent('<code>' + HL.esc(name) + '</code>', HL.anchor_uniq(HL.param_anchor(name), name, seen_pa), 'parameter') + '</span><span class="sub">' + _pv_html(base) + ' &rarr; ' + _pv_html(_pv_at(cells, name, 0)) + '</span></div>');
      L.push(HL.wg_lines(ch));
      L.push(gut + '</div>');
    }
    L.push('</div></div>' + (nch > 8 ? '<p class="cfg-more">and ' + String(nch - 8) + ' more in <a href="#param-changes">Parameters</a></p>' : '') + '<footer class="fc-f"><a class="jump" href="#timeline" data-tl="tl-' + HL.anchor_uniq(HL.param_anchor(changed[0]), changed[0], seen_pa) + '">Timeline &rarr;</a><span class="evl"><a href="#param-changes">Parameters</a></span></footer></article>');
    L.push('<script>(function(){var s=document.getElementById("changes-slot"),c=document.getElementById("f-config");if(!s||!c)return;s.appendChild(c);c.hidden=false;var x=document.getElementById("s-changes");if(x)x.hidden=false;})();</script>');
    /* v1.6.0 Timeline: the Configuration lane (every changed parameter, at most 20) */
    const nt = Math.min(20, changed.length);
    for ([i, name] of enumerate(changed.slice(0, 20), 1)) {
      base = _pv_at(cells, name, wb);
      /* wg_buf pieces (h.wg_lines) */
      [prev, last, ch] = [null, null, []];
      for (k = wb; k > -1; k--) {
        v = _pv_at(cells, name, k);
        start = k === wb || v !== prev;
        if (start && k < wb) {
          last = k;
        }
        lvl = v === base ? 'lo' : 'hi';
        ch.push('<div class="c' + (k === 0 ? ' cur' : '') + '" data-w="' + String(k) + '" data-pv="' + _pv_html(v) + '"><i class="st ' + lvl + (start && k < wb ? ' rise' : '') + '" aria-hidden="true"></i>' + (start && k < wb ? '<i class="nd" aria-hidden="true"></i>' : '') + (start || k === 0 ? '<span class="pv ' + lvl + '">' + _pv_html(v) + '</span>' : '') + '</div>');
        prev = v;
      }
      L.push(HL.wg_lines([(i === 1 ? HL.tl_open('config') : '') + '<div class="r p" id="tl-' + HL.anchor_uniq(HL.param_anchor(name), name, seen_pa) + '" data-name="' + HL.esc(name) + '" role="row">' + HL.tl_lab(HL.ent(HL.esc(name), HL.anchor_uniq(HL.param_anchor(name), name, seen_pa), 'parameter'), _pv_html(base) + ' &rarr; ' + _pv_html(_pv_at(cells, name, 0)))].concat(ch).concat(['<div class="g" role="cell"><div class="gl1"><span class="d1">' + (last == null ? 'varies' : last === 0 ? 'changed in Current' : 'changed ' + HL.wg_date(w, last)) + '</span></div>' + (last != null ? '<div class="gx"><span data-mk-at="' + String(last) + '" data-mk-icon hidden></span></div>' : '') + '</div></div>' + (i === nt ? HL.tl_close() : '')])));
    }
  }
  function emit(w) {
    let chg, k, name, v;
    /* v_seen_pa (anchor_uniq memo): pa_id() */
    const seen_pa = new Map();
    const L = ['<!-- AWR-SECTION: ' + TAG + ' BEGIN -->'];
    L.push('<section id="param-changes" class="vw in-s in-a lib" style="--os:9"><h2>Parameters<small class="h2sub">Initialization parameters whose value differs across the windows</small></h2>');
    /* pv / changed: the value per (parameter, window) of the parameters with
       more than one value, or missing at some window */
    const cells = w.params();
    const changed = [...new Set([...cells.keys()].map(([name]) => name))];
    const n_changed = changed.length;
    if (n_changed === 0) {
      L.push('<p style="color:var(--muted)">No system parameters changed across the compared windows.</p>' + HL.lib_ls('param-changes', 'none differ') + '</section>');
      L.push('<!-- AWR-SECTION: ' + TAG + ' END -->');
      return iter(L).join('\n');
    }
    let hdr = '<thead><tr><th>Parameter</th><th data-w="0">Current</th>';
    for (k = 1; k <= w.weeks_back; k++) {
      hdr += '<th data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + '</th>';
    }
    hdr += '</tr></thead>';
    L.push('<table id="param-changes-table">' + hdr + '<tbody>');
    for (name of changed) {
      const cur_has = cells.has([name, 0]);
      const cur_val = cells.get([name, 0]) ?? null;
      let row = '<tr id="' + HL.anchor_uniq(HL.param_anchor(name), name, seen_pa) + '"><td class="pname"><code>' + HL.esc(name) + '</code></td>';
      row += _cell_html(cur_has, cur_val, true, false, 0);
      for (k = 1; k <= w.weeks_back; k++) {
        const has = cells.has([name, k]);
        const val = cells.get([name, k]) ?? null;
        if (has !== cur_has) {
          chg = true;
        } else if (!has) {
          chg = false;
        } else {
          chg = (val == null ? '__NULL__' : val) !== (cur_val == null ? '__NULL__' : cur_val);
        }
        const cell = _cell_html(has, val, false, chg, k);
        if (row.length + cell.length > 30000) {
          L.push(row);
          row = '';
        }
        row += cell;
      }
      row += '</tr>';
      L.push(row);
    }
    L.push('</tbody></table>');
    L.push('<p style="font-size:12px;color:var(--muted)">' + String(n_changed) + ' parameter' + (n_changed === 1 ? '' : 's') + ' changed across the compared windows.</p>');
    L.push('</section>');
    _config_card(w, L, changed, cells, seen_pa);
    L.push('<!-- AWR-SECTION: ' + TAG + ' END -->');
    return L.join('\n');
  }
  return { _pv_txt, emit };
})();

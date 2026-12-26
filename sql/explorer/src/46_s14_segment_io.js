/* sql/14_segment_io.sql: Segment I/O, top-N per dimension and window: four
dimensions (PREADS / PWRITES / RREQ / WREQ), each with a per-segment detail
table and a chart, and a chart-only rollup per object type over ALL segments. */
mods.s14_segment_io = (function () {
  const _iodims = mods._iodims;
  /* code, ord, label, unit  (dims CTE) */
  const DIMS = [['PREADS', 1, 'By physical reads', 'blocks'], ['PWRITES', 2, 'By physical writes', 'blocks'], ['RREQ', 3, 'By physical read requests', 'requests'], ['WREQ', 4, 'By physical write requests', 'requests']];
  /* TO_CHAR(v, 'FM99999999999999990') token (integer). */
  function _tok(v) {
    return v == null ? null : HL.to_char_int(v);
  }
  function _parse(t) {
    return Number(t);
  }
  /* agg: per valid window, segment -> values, type, tablespace; and the
     per-type totals (the rollup covers ALL segments) */
  function _segment_values(w) {
    const t = w.T.seg, by_win = new Map(), types_by_win = new Map();
    for (const win of w.valid_windows) { by_win.set(win.week_offset, new Map()); types_by_win.set(win.week_offset, new Map()); }
    const add = (m, k, i) => {
      const a = setdefault(m, k, { PREADS: 0, PWRITES: 0, RREQ: 0, WREQ: 0, type: '', ts: '' });
      a.PREADS += t.pr[i]; a.PWRITES += t.pw[i]; a.RREQ += t.rr[i]; a.WREQ += t.wr[i];
      return a;
    };
    w.rows_in('seg', ([name, type, ts], i, r) => {
      const a = add(by_win.get(r.k), name, i);
      if (type > a.type) a.type = type;
      if (ts > a.ts) a.ts = ts;
      add(types_by_win.get(r.k), type, i);
    });
    return [by_win, types_by_win];
  }
  function emit(w) {
    let _label, _ord, _unit, code, e, entry, label, tokens, unit;
    const out = [];
    const put = (x) => out.push(x);
    const top_n = w.top_n;
    put('<!-- AWR-SECTION: 14_segment_io BEGIN -->');
    put('<section id="segment-io" class="vw in-s in-a lib" style="--os:5"><h2>Segment I/O<small class="h2sub">Top ' + String(top_n) + ' segments by I/O per window; ranked, not scored</small></h2>');
    const [aid_by_name, aid_used] = [new Map(), new Map()];
    const [weeks_j, weeks_iso_j] = _iodims.weeks_json(w);
    const [by_win, types_by_win] = _segment_values(w);
    const codes = DIMS.map(([c]) => c);
    const picked = _iodims.rank_pick(by_win, codes, top_n);
    const [dim_label, dim_unit] = [new Map(), new Map()];
    const [segs_acc, types_acc] = [new Map(), new Map()];
    /* ---- per-dimension detail tables (the big cursor) ------------------- */
    let any_rows = false;
    const tl_rows = [];
    let ls = null;
    for ([code, _ord, label, unit] of DIMS) {
      const entries = _iodims.per_entity(picked.get(code), w.weeks_back);
      if (entries.length === 0) {
        continue;
      }
      if (any_rows) {
        put('</tbody></table></details>');
      }
      any_rows = true;
      dim_label.set(code, label);
      dim_unit.set(code, unit);
      segs_acc.set(code, { json: null, kept: 0, total: 0 });
      setdefault(types_acc, code, { json: null, kept: 0, total: 0 });
      put('<h3>' + label + '</h3>');
      put('<div class="topsql-toggle" data-segio-target="' + code + '"><span>Break down by:</span><button type="button" data-mode="segs" class="active">Segment</button><button type="button" data-mode="types">Object type</button></div>');
      put('<div class="chart-wrap chart-medium" id="segio-chart-' + code + '"></div>');
      put('<details>');
      put('<summary>Detail table</summary>');
      const header = _iodims.header_row(w, '<th>Segment</th><th>Type</th>', 'Current (' + unit + ')');
      put('<table id="segio-detail-' + code + '">' + header + '<tbody>');
      for (e of entries) {
        const [object_type, tablespace] = ['type', 'ts'].map((f) => max_by(range(w.weeks_back + 1).filter((k) => e.rnks[k] != null).map((k) => by_win.get(k).get(e.name)[f])));
        tokens = e.vals.map((v) => _tok(v));
        entry = '{"name":"' + HL.json_escape(e.name) + '","type":"' + HL.json_escape(object_type) + '","cur":' + (e.cur_rnk != null ? String(e.cur_rnk) : 'null') + ',"vals":[' + _iodims.chart_vals(tokens) + ']}';
        _iodims.json_accumulate(segs_acc, code, entry);
        const new_ = _iodims.new_in_cur(e.cur_val, tokens, _parse);
        let aid = null;
        if (!aid_by_name.has(e.name)) {
          aid = HL.anchor_id('sg', e.name);
          if (aid_used.has(aid)) {
            aid = aid + '-' + String(len(aid_by_name) + 1);
          }
          aid_by_name.set(e.name, aid);
          aid_used.set(aid, e.name);
        }
        let row = '<tr' + (aid ? ' id="' + aid + '"' : '') + '><td class="mono"><span title="tablespace ' + HL.esc(tablespace) + '">' + HL.esc(e.name) + '</span>' + (new_ ? ' <span class="badge info" title="in the top-N only in the current window">new</span>' : '') + '</td>' + '<td>' + HL.esc(object_type) + '</td>' + _iodims.cur_cell(e.cur_val, e.cur_rnk);
        row += _iodims.week_cells(w, tokens, e.rnks, _parse);
        row += '</tr>';
        put(row);
        /* v1.6.0 Timeline: "Where the reads land" (ranked, not scored) */
        if (code === 'PREADS' && tl_rows.length < 2 && e.cur_val != null) {
          const csv = HL.tl_csv(w, tokens.map((t) => t == null ? '' : t).join(','), 'Y');
          if (tl_rows.length === 0) {
            const mu0 = HL.tl_mu(w, csv);
            ls = '<code>' + HL.esc(e.name) + '</code> ' + HL.fmt_num(e.cur_val) + ' blocks read' + (mu0 != null ? ' vs ' + HL.fmt_num(mu0) : ', new in the top ' + String(w.top_n));
          }
          tl_rows.push(HL.tl_bars(w, csv, HL.tl_mu(w, csv), null, null, HL.tl_lab(HL.ent(HL.esc(e.name), aid_by_name.get(e.name), 'segment'), HL.esc(object_type).toLowerCase() + ', blocks read', HL.esc(e.name)), HL.tl_gutp(e.cur_val, HL.tl_mu(w, csv), '#' + String(e.cur_rnk) + ' by physical reads'), 'tl-' + aid_by_name.get(e.name), 'o', HL.esc(e.name), 'blocks read'));
        }
      }
    }
    if (any_rows) {
      put('</tbody></table></details>');
    } else {
      put('<p style="font-size:12px;color:var(--muted)">No segment-level I/O recorded for any compared window (DBA_HIST_SEG_STAT empty for these snapshots, or no valid windows).</p>');
    }
    for (const [i, r] of enumerate(tl_rows, 1)) {
      put((i === 1 ? HL.tl_open('objects') : '') + r + (i === tl_rows.length ? HL.tl_close() : ''));
    }
    /* ---- second pass: per-object-type rollup (chart only) --------------- */
    const tpicked = _iodims.rank_pick(types_by_win, codes, top_n);
    for ([code, _ord, _label, _unit] of DIMS) {
      for (e of _iodims.per_entity(tpicked.get(code), w.weeks_back)) {
        tokens = e.vals.map((v) => _tok(v));
        entry = '{"name":"' + HL.json_escape(e.name) + '","cur":' + (e.cur_rnk != null ? String(e.cur_rnk) : 'null') + ',"vals":[' + _iodims.chart_vals(tokens) + ']}';
        _iodims.json_accumulate(types_acc, code, entry);
      }
    }
    /* ---- one ECharts line chart per dimension --------------------------- */
    if (dim_label.size > 0) {
      put('<script>(function(){');
      put('AWR_DATA.segIo={weeks:' + weeks_j + ',weeksIso:' + weeks_iso_j + ',topN:' + String(top_n) + ',dims:{');
      /* v_dim_label.FIRST/NEXT: INDEX BY VARCHAR2 walks keys in string order */
      let first = true;
      for (code of sorted([...dim_label.keys()])) {
        if (!first) {
          put(',');
        }
        const [s, t] = [segs_acc.get(code), types_acc.get(code) ?? { json: null, kept: 0, total: 0 }];
        put('"' + code + '":{"label":"' + dim_label.get(code) + '","unit":"' + dim_unit.get(code) + '","segsKept":' + String(s.kept) + ',"segsTotal":' + String(s.total) + ',"typesKept":' + String(t.kept) + ',"typesTotal":' + String(t.total) + ',');
        put('"segs":[' + (s.json || '') + '],');
        put('"types":[' + (t.json || '') + ']}');
        first = false;
      }
      const entries_pl = chrome.put_lines(chrome.sql_path('sql/14_segment_io.sql'));
      out.push(..._iodims.lift_script(entries_pl, '}};', '})();</script>'));
    }
    put(HL.lib_ls('segment-io', ls || 'no segment-level I/O recorded') + '</section>');
    put('<!-- AWR-SECTION: 14_segment_io END -->');
    return out.join('\n');
  }
  return { _segment_values, emit };
})();

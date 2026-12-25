/* sql/15_file_io.sql: File I/O, top-N per dimension and window: four
dimensions (READMB / WRITEMB / RREQ / WREQ) of the data and temp files, each
with a detail table and a chart; the I/O by file type feeds the chart toggle
and one combined detail table. */
mods.s15_file_io = (function () {
  const _iodims = mods._iodims;
  /* code, ord, label, unit  (file-level dims CTE) */
  const DIMS = [['READMB', 1, 'By data read (MB)', 'MB'], ['WRITEMB', 2, 'By data written (MB)', 'MB'], ['RREQ', 3, 'By read requests', 'requests'], ['WREQ', 4, 'By write requests', 'requests']];
  /* the file-type pass has its own (shorter) labels */
  const FT_DIMS = [['READMB', 1, 'Data read (MB)', 'MB'], ['WRITEMB', 2, 'Data written (MB)', 'MB'], ['RREQ', 3, 'Read requests', 'reqs'], ['WREQ', 4, 'Write requests', 'reqs']];
  const _CODES = DIMS.map(([c]) => c);
  /* RTRIM(TO_CHAR(ROUND(v,1),'FM99999999999999990D9'), '.') */
  function _tok(v) {
    return v == null ? null : HL.to_char_trim(HL.ora_round(v, 1), 1);
  }
  function _parse(t) {
    return Number(t);
  }
  function _file_short(name) {
    return name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  }
  /* deltas -> agg, for the files and for the file types: [by_win, ft_by_win] */
  function _values(w) {
    const by_win = new Map(), ft_by_win = new Map();
    const files = w.deltas('file', ['rd', 'wr', 'brd', 'bwr'], (g) => g.join('\t'), true), types = w.deltas('ftype', ['rmb', 'wmb', 'rr', 'wr'], null, true);
    for (const { week_offset: k } of w.valid_windows) {
      const m = new Map(), mb = (blocks, size) => blocks * size / 1048576;
      for (const [[, , , name, ts, size], rd, wt, brd, bwr] of files[k].values()) {
        const a = setdefault(m, name, { READMB: 0, WRITEMB: 0, RREQ: 0, WREQ: 0, ts: null });
        a.READMB += mb(brd, +size); a.WRITEMB += mb(bwr, +size); a.RREQ += rd; a.WREQ += wt;
        if (ts != null && (a.ts == null || ts > a.ts)) a.ts = ts;
      }
      by_win.set(k, m);
      ft_by_win.set(k, new Map([...types[k]].map(([n, [, r, w_, rr, wr]]) => [n, { READMB: r, WRITEMB: w_, RREQ: rr, WREQ: wr }])));
    }
    return [by_win, ft_by_win];
  }
  function emit(w) {
    let _ord, _unit, code, e, entry, header, label, row, tokens, unit;
    const out = [];
    const put = (x) => out.push(x);
    const top_n = w.top_n;
    put('<!-- AWR-SECTION: 15_file_io BEGIN -->');
    put('<section id="file-io" class="vw in-s in-a lib" style="--os:6"><h2>File I/O<small class="h2sub">Top ' + String(top_n) + ' data and temp files by I/O per window, and I/O by file type; ranked, not scored</small></h2>');
    const [aid_by_name, aid_used] = [new Map(), new Map()];
    const [weeks_j, weeks_iso_j] = _iodims.weeks_json(w);
    const [by_win, ft_by_win] = _values(w);
    const picked = _iodims.rank_pick(by_win, _CODES, top_n);
    const [dim_label, dim_unit] = [new Map(), new Map()];
    const [files_acc, ftypes_acc] = [new Map(), new Map()];
    /* ---- per-dimension detail tables (top-N files) ---------------------- */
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
      files_acc.set(code, { json: null, kept: 0, total: 0 });
      setdefault(ftypes_acc, code, { json: null, kept: 0, total: 0 });
      put('<h3>' + label + '</h3>');
      put('<div class="topsql-toggle" data-fileio-target="' + code + '"><span>Break down by:</span><button type="button" data-mode="files" class="active">File</button><button type="button" data-mode="ftypes">File type</button></div>');
      put('<div class="chart-wrap chart-medium" id="fileio-chart-' + code + '"></div>');
      put('<details>');
      put('<summary>Detail table</summary>');
      header = _iodims.header_row(w, '<th>File</th><th>Tablespace</th>', 'Current (' + unit + ')');
      put('<table id="fileio-detail-' + code + '">' + header + '<tbody>');
      for (e of entries) {
        const filename = e.name;
        const short = _file_short(filename);
        const tsname = max_by(range(w.weeks_back + 1).filter((k) => e.rnks[k] != null).map((k) => by_win.get(k).get(filename).ts).filter((x) => x != null), null, null);
        tokens = e.vals.map((v) => _tok(v));
        entry = '{"name":"' + HL.json_escape(short) + '","cur":' + (e.cur_rnk != null ? String(e.cur_rnk) : 'null') + ',"vals":[' + _iodims.chart_vals(tokens) + ']}';
        _iodims.json_accumulate(files_acc, code, entry);
        const new_ = _iodims.new_in_cur(e.cur_val, tokens, _parse);
        let aid = null;
        if (!aid_by_name.has(filename)) {
          aid = HL.file_anchor(filename);
          if (aid_used.has(aid)) {
            aid = aid + '-' + String(len(aid_by_name) + 1);
          }
          aid_by_name.set(filename, aid);
          aid_used.set(aid, filename);
        }
        row = '<tr' + (aid ? ' id="' + aid + '"' : '') + '><td class="mono"><span title="' + HL.esc(filename) + '">' + HL.esc(short) + '</span>' + (new_ ? ' <span class="badge info" title="in the top-N only in the current window">new</span>' : '') + '</td>' + '<td>' + HL.esc(tsname != null ? tsname : '(unknown)') + '</td>' + _iodims.cur_cell(e.cur_val, e.cur_rnk);
        row += _iodims.week_cells(w, tokens, e.rnks, _parse);
        row += '</tr>';
        put(row);
        /* v1.6.0 Timeline: "Where the reads land" (ranked, not scored) */
        if (code === 'READMB' && tl_rows.length < 1 && e.cur_val != null) {
          const csv = HL.tl_csv(w, tokens.map((t) => t == null ? '' : t).join(','), 'Y');
          if (tl_rows.length === 0) {
            const mu0 = HL.tl_mu(w, csv);
            ls = '<code>' + HL.esc(short) + '</code> ' + HL.fmt_num(e.cur_val) + ' MB read' + (mu0 != null ? ' vs ' + HL.fmt_num(mu0) : ', new in the top ' + String(w.top_n));
          }
          tl_rows.push(HL.tl_bars(w, csv, HL.tl_mu(w, csv), null, null, HL.tl_lab(HL.ent(HL.esc(short), aid_by_name.get(filename), 'file'), 'datafile, MB read', HL.esc(filename)), HL.tl_gutp(e.cur_val, HL.tl_mu(w, csv), '#' + String(e.cur_rnk) + ' by MB read'), 'tl-' + aid_by_name.get(filename), 'o', HL.esc(short), 'MB read'));
        }
      }
    }
    if (any_rows) {
      put('</tbody></table></details>');
    } else {
      put('<p style="font-size:12px;color:var(--muted)">No per-file I/O recorded for any compared window (DBA_HIST_FILESTATXS empty for these snapshots, or no valid windows).</p>');
    }
    for (const [i, r] of enumerate(tl_rows, 1)) {
      put((i === 1 ? HL.tl_open('objects') : '') + r + (i === tl_rows.length ? HL.tl_close() : ''));
    }
    /* ---- second pass: per-file-type breakdown (chart + combined table) -- */
    const ft_picked = _iodims.rank_pick(ft_by_win, _CODES, top_n);
    let ft_table = false;
    for ([code, _ord, label, _unit] of FT_DIMS) {
      for (e of _iodims.per_entity(ft_picked.get(code), w.weeks_back)) {
        tokens = e.vals.map((v) => _tok(v));
        entry = '{"name":"' + HL.json_escape(e.name) + '","cur":' + (e.cur_rnk != null ? String(e.cur_rnk) : 'null') + ',"vals":[' + _iodims.chart_vals(tokens) + ']}';
        _iodims.json_accumulate(ftypes_acc, code, entry);
        if (!ft_table) {
          ft_table = true;
          put('<details>');
          put('<summary>I/O by file type &mdash; detail table (all four dimensions)</summary>');
          header = _iodims.header_row(w, '<th>Metric</th><th>File type</th>', 'Current');
          put('<table id="fileio-detail-ftype">' + header + '<tbody>');
        }
        row = '<tr><td>' + label + '</td><td class="mono">' + HL.esc(e.name) + '</td>' + _iodims.cur_cell(e.cur_val, e.cur_rnk);
        row += _iodims.week_cells(w, tokens, e.rnks, _parse);
        row += '</tr>';
        put(row);
      }
    }
    if (ft_table) {
      put('</tbody></table></details>');
    }
    /* ---- one ECharts line chart per dimension --------------------------- */
    if (dim_label.size > 0) {
      put('<script>(function(){');
      put('AWR_DATA.fileIo={weeks:' + weeks_j + ',weeksIso:' + weeks_iso_j + ',topN:' + String(top_n) + ',dims:{');
      /* v_dim_label.FIRST/NEXT: INDEX BY VARCHAR2 walks keys in string
         order -- READMB, RREQ, WREQ, WRITEMB (not the ord order). */
      let first = true;
      for (code of sorted([...dim_label.keys()])) {
        if (!first) {
          put(',');
        }
        const [f, t] = [files_acc.get(code), ftypes_acc.get(code) ?? { json: null, kept: 0, total: 0 }];
        put('"' + code + '":{"label":"' + dim_label.get(code) + '","unit":"' + dim_unit.get(code) + '","filesKept":' + String(f.kept) + ',"filesTotal":' + String(f.total) + ',"ftypesKept":' + String(t.kept) + ',"ftypesTotal":' + String(t.total) + ',');
        put('"files":[' + (f.json || '') + '],');
        put('"ftypes":[' + (t.json || '') + ']}');
        first = false;
      }
      const entries_pl = chrome.put_lines(chrome.sql_path('sql/15_file_io.sql'));
      out.push(..._iodims.lift_script(entries_pl, '}};', '})();</script>'));
    }
    put(HL.lib_ls('file-io', ls || 'no per-file I/O recorded') + '</section>');
    put('<!-- AWR-SECTION: 15_file_io END -->');
    return out.join('\n');
  }
  return { _values, emit };
})();

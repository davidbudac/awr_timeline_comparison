/* Shared engine for the two "top-N per dimension, per window" I/O trend
sections (sql/14_segment_io.sql, sql/15_file_io.sql).  Both SQL files
build the same CTE shape -- agg -> ranked -> picked -> grid -> per_x --
and walk the cursor the same way (per-dim <h3> + toggle + chart div +
collapsed detail table, per-row positional week CSVs, a JSON entry per
series, a per-dim c_json_cap accumulator).  The only differences are the
dimension codes/labels, the name/meta columns, and the CSV number
token, so those are parameters here.

Not a section: gen_demo_report.py never imports this module directly. */
mods._iodims = (function () {
  /* PL/SQL VARCHAR2 headroom cap shared by 06/14/15 (c_json_cap). */
  const JSON_CAP = 32500;
  /* (v_weeks_json, v_weeks_iso_json): window labels oldest -> newest
     (LISTAGG ... ORDER BY week_offset DESC) as JSON string arrays. */
  function weeks_json(w) {
    const [labels, isos] = [[], []];
    for (let k = w.weeks_back; k > -1; k--) {
      const t = w.target_end - w.step_hours * k * 3600;
      labels.push('"' + w.axis_label(t) + '"');
      isos.push('"' + HL.ts_min(t) + '"');
    }
    return ['[' + labels.join(',') + ']', '[' + isos.join(',') + ']'];
  }
  /* '<thead>...</thead>' with the Current + one-per-prior-window
     data-w columns (REGEXP_SUBSTR('tildeoffset_labels', ...) twin). */
  function header_row(w, first_cols, cur_label) {
    let h = '<thead><tr>' + first_cols + '<th class="num" data-w="0">' + cur_label + '</th>';
    for (let k = 1; k <= w.weeks_back; k++) {
      h += '<th class="num" data-w="' + String(k) + '">&minus;' + w.offset_labels[k - 1] + '</th>';
    }
    return h + '</tr></thead>';
  }
  /* values_by_win[week_offset][name] = {dim_code: value} (valid windows
     only).  Returns picked[dim][(week_offset, name)] = (value, rnk) for
     ROW_NUMBER() OVER (PARTITION BY week_offset ORDER BY value DESC, name)
     <= top_n AND value > 0. */
  function rank_pick(values_by_win, dims, top_n) {
    const picked = new Map(dims.map((d) => [d, new TMap()]));
    for (const [off, names] of values_by_win) {
      for (const d of dims) {
        const order = sorted([...names], (kv) => [-at(kv[1], d), kv[0]]);
        for (const [rnk, [name, vals]] of enumerate(order, 1)) {
          if (rnk > top_n) {
            break;
          }
          if (at(vals, d) > 0) {
            picked.get(d).set([off, name], [at(vals, d), rnk]);
          }
        }
      }
    }
    return picked;
  }
  /* The per_seg / per_file / per_type CTE for one dim: one entry per
     distinct name with cur_val / cur_rnk / best_rank / best_value and the
     positional per-offset value + rank lists (index = week_offset, None
     = not in the top-N that window).  Sorted like the SQL ORDER BY:
     cur_rnk NULLS LAST, best_rank, best_value DESC, name. */
  function per_entity(picked_dim, weeks_back) {
    const names = sorted([...new Set([...picked_dim.keys()].map(([, name]) => name))]);
    const out = [];
    for (const name of names) {
      const vals = Array(weeks_back + 1).fill(null);
      const rnks = Array(weeks_back + 1).fill(null);
      for (let off = 0; off <= weeks_back; off++) {
        const p = picked_dim.get([off, name]) ?? null;
        if (p != null) {
          const t1 = p;
          vals[off] = t1[0];
          rnks[off] = t1[1];
        }
      }
      const present = vals.filter((v) => v != null);
      out.push({ name: name, cur_val: vals[0], cur_rnk: rnks[0], best_rank: min_by(rnks.filter((r) => r != null)), best_value: max_by(present), vals: vals, rnks: rnks });
    }
    sort_by(out, (e) => [e.cur_rnk != null ? 0 : 1, e.cur_rnk != null ? e.cur_rnk : 0, e.best_rank, -e.best_value, e.name]);
    return out;
  }
  /* The v_chart_vals loop: oldest -> newest, 'null' for an empty slot.
     `tokens` is the week_vals CSV split into slots (index = week_offset),
     already formatted as the SQL's TO_CHAR token or None. */
  function chart_vals(tokens) {
    return tokens.slice().reverse().map((t) => t == null ? 'null' : t).join(',');
  }
  /* The v_dim_*_json / kept / total bookkeeping under c_json_cap. */
  function json_accumulate(acc, dim, entry) {
    const a = setdefault(acc, dim, { json: null, kept: 0, total: 0 });
    a.total += 1;
    if (a.json == null) {
      a.json = entry;
      a.kept += 1;
    } else if (a.json.length + entry.length + 1 <= JSON_CAP) {
      a.json += ',' + entry;
      a.kept += 1;
    }
  }
  /* The FOR k IN 1 .. v_weeks_back <td> loop for one row: value parsed
     back from its CSV token (so it renders the token's precision) plus
     the '#rank' skip badge. */
  function week_cells(w, tokens, rnks, parse) {
    let s = '';
    for (let k = 1; k <= w.weeks_back; k++) {
      const t = tokens[k];
      if (t == null || t === '') {
        s += '<td class="num" data-w="' + String(k) + '">&mdash;';
      } else {
        s += '<td class="num" data-w="' + String(k) + '">' + HL.fmt_num(parse(t));
      }
      if (rnks[k] != null) {
        s += ' <span class="badge skip">#' + String(rnks[k]) + '</span>';
      }
      s += '</td>';
    }
    return s;
  }
  /* X2 'new in current': a value now, null/0 in every prior slot. */
  function new_in_cur(cur_val, tokens, parse) {
    if (cur_val == null || cur_val <= 0) {
      return false;
    }
    for (const t of tokens.slice(1)) {
      if (t != null && t !== '' && parse(t) > 0) {
        return false;
      }
    }
    return true;
  }
  function cur_cell(cur_val, cur_rnk) {
    return '<td class="num" data-w="0"' + HL.fmt_num_title(cur_val) + '><b>' + HL.fmt_num(cur_val) + (cur_rnk != null ? ' <span class="badge info">#' + String(cur_rnk) + '</span>' : '') + '</b></td>';
  }
  /* Literal PUT_LINE texts from the entry whose text == start_text
     through the one == end_text (inclusive). */
  function lift_script(entries, start_text, end_text) {
    const texts = entries.map(([t]) => t);
    const i = texts.indexOf(start_text);
    const j = texts.indexOf(end_text, i);
    return texts.slice(i, j + 1);
  }
  return { JSON_CAP, weeks_json, header_row, rank_pick, per_entity, chart_vals, json_accumulate, week_cells, new_in_cur, cur_cell, lift_script };
})();

/* Twin of sql/28_release_delta.sql (Before and after a release).

Emits the per-window values of every canonical LOAD / METRIC row and the
wait-class rollups (07's recompute, reused from s07_summary._unified_rows)
as window.AWR_DATA.reldelta, the client view's skeleton, the JS-off table
(Current vs mean / sd of all prior windows) and the generated script.  The
split itself (the model's Release 4.2 marker sits between the last prior
window and Current) is computed by sql/lib/js_reldelta.plsql in the page. */
mods.s28_release_delta = (function () {
  const { _unified_rows } = mods.s07_summary;
  const _SQL = 'sql/28_release_delta.sql';
  /* The literal PUT_LINE of the SQL that starts with `start`. */
  function _lit(start) {
    for (const [t, ok] of chrome.put_lines(chrome.sql_path(_SQL))) {
      if (ok && t.startsWith(start)) {
        return t;
      }
    }
    throw new Error(start);
  }
  function _jnum(v) {
    return v == null ? 'null' : HL.wg_tok(v);
  }
  function emit(w) {
    const out = ['<!-- AWR-SECTION: 28_release_delta BEGIN -->'];
    const nvalid = w.windows.filter((x) => x.valid).length;
    const nprior = w.windows.filter((x) => x.valid && x.week_offset > 0).length;
    const rows = _unified_rows(w);
    const keys = sorted([...rows.keys()]);
    out.push('<section id="release-delta" class="vw in-s in-a lib" style="--os:18"><h2>Before and after a release<small class="h2sub">Each metric\'s mean after a release against its mean and usual variation before it</small></h2>');
    if (keys.length === 0 || nvalid < 3) {
      out.push('<p class="note">' + (!has(keys) ? 'No metric values: no valid compared window.' : pyfmt('Only %d valid compared window%s: a split needs at least two windows before it and one after it.', [nvalid, nvalid === 1 ? '' : 's'])) + '</p>');
      out.push(HL.lib_ls('release-delta', !has(keys) ? 'no valid compared window' : pyfmt('too few valid windows to split (%d)', [nvalid])));
      out.push('</section>');
    } else {
      const parts = [];
      const tbl = [];
      let nmet = 0;
      for (const [dom, name] of keys) {
        const pol = HL.metric_policy(dom, name);
        if (pol[1] !== 'Y') {
          continue;
        }
        nmet += 1;
        const s = HL.metric_scale(dom, name);
        const u = HL.metric_unit(dom, name);
        const by = rows.get([dom, name]);
        const vals = sorted([...by.keys()]).map((k) => pyfmt('"%d":%s', [k, _jnum(by.get(k))])).join(',');
        parts.push('{"d":"' + dom[0] + '","n":"' + HL.json_escape(name) + '","l":"' + HL.json_escape(HL.metric_label(dom, name)) + '","u":"' + HL.json_escape(u) + '","s":' + _jnum(s) + ',"dir":"' + pol[2] + '","mp":' + _jnum(pol[3]) + ',"ma":' + _jnum(pol[4]) + ',"id":"' + HL.finding_anchor(dom, name) + '","v":{' + vals + '}}');
        const cur = by.get(0) ?? null;
        const [mu, sd, n] = HL.mean_sd([...by].filter(([k, v]) => k > 0).map(([k, v]) => v));
        function mul(v) {
          return v == null ? null : v * s;
        }
        tbl.push('<tr><td>' + HL.ent(HL.esc(HL.metric_label(dom, name)), HL.finding_anchor(dom, name), 'metric') + '</td><td class="num" data-w="0"' + HL.fmt_num_title(mul(cur)) + '>' + HL.fv(mul(cur), u) + '</td>' + '<td class="num">' + HL.fv(mul(mu), u) + '</td>' + '<td class="num">' + HL.fv(mul(sd), u) + '</td>' + '<td class="num">' + String(n) + '</td></tr>');
      }
      out.push('<script>window.AWR_DATA=window.AWR_DATA||{};window.AWR_DATA.reldelta={"nv":' + String(nvalid) + ',"m":[' + parts.join(',') + ']};</script>');
      out.push(HL.lib_ls('release-delta', pyfmt('%d metrics over %d valid windows; pick a release marker or a window boundary to split them', [nmet, nvalid])));
      out.push('<p class="note rd-nojs">The split before / after a release is computed by the page script, so it needs JavaScript. The table compares Current with the mean and sd of all ' + String(nprior) + ' valid prior windows.</p>');
      out.push(_lit('<div class="rd-app" hidden>'));
      out.push('<details class="rd-all"><summary>Current against all ' + String(nprior) + ' prior windows (no split), ' + String(nmet) + ' metrics</summary><div class="tblwrap"><table class="rd-tall" data-nocount><thead><tr><th>Metric</th><th class="num cur-col" data-w="0">Current</th><th class="num">Prior mean</th><th class="num">Prior sd</th><th class="num">n</th></tr></thead><tbody>');
      out.push(...tbl);
      out.push('</tbody></table></div></details></section>');
    }
    out.push(chrome.lib_script('js_reldelta.plsql'));
    out.push('<!-- AWR-SECTION: 28_release_delta END -->');
    return out.join('\n');
  }
  return { _SQL, _lit, _jnum, emit };
})();

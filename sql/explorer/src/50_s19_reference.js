/* Twin of sql/19_reference.sql -- the "About this report" fold (v1.6.0),
shown in every view.  Static
markup: every literal PUT_LINE is lifted verbatim from the SQL (DEFINE
tokens substituted from the World); only the day-profile note (an
IF tildeprofile_days > 0 block) and the run-metadata line are ported by hand. */
mods.s19_reference = (function () {
  const { esc, ts_sec } = HL;
  const SQL = chrome.sql_path('sql/19_reference.sql');
  function emit(w) {
    const subst = { target_end_resolved: ts_sec(w.target_end), win_label: w.win_label, step_label: w.step_label, profile_days: String(w.profile_days), top_n: String(w.top_n), run_id: w.run_id, generated_at_s: w.generated_at };
    const out = [];
    for (let [text, literal] of chrome.put_lines(SQL)) {
      /* the run-metadata line (DBMS_XMLGEN.CONVERT('tildetemplate_name')) */
      if (!literal) {
        text = '<p class="ab-meta">Run <code>\x7erun_id</code> &middot; template <code>' + esc(w.template) + '</code> &middot; top_n \x7etop_n' + ' &middot; generated \x7egenerated_at_s by ' + esc(w.caller_user) + (w.meta.sqlmon === 'N' ? ' &middot; SQL Monitor skipped (<code>sqlmon=N</code>)' : '') + ' &middot; read-only against ' + '<code>DBA_HIST_*</code>, no scratch schema.</p>';
      }
      if (text.startsWith('<dt>Day profile</dt>') && w.profile_days <= 0) {
        continue;
      }
      for (const [k, v] of Object.entries(subst)) {
        text = text.replaceAll('\x7e' + k, v);
      }
      out.push(text);
    }
    return out.join('\n');
  }
  return { SQL, emit };
})();

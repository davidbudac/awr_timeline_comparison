#!/usr/bin/env bash
#
# lint.sh -- static checks for the SQL*Plus footguns documented in CONTRIBUTING.md.
#
# Every check here encodes a "Things NOT to do" rule or a gotcha that has
# actually bitten a session: bad @@ include paths, stray tilde substitutions
# (which hang the run at an "Enter value for ..." prompt), flat template
# includes, dbid equality instead of dbid_list membership, leading-underscore
# SQL identifiers (ORA-00911), and the literal 7 as cadence multiplier.
#
# Pure grep/awk -- no database needed. Exit 0 = clean, 1 = findings.
# Run from anywhere; it cd's to the repo root.

set -uo pipefail
cd "$(dirname "$0")"

fail=0
# A finding raised inside a `... | while read` loop runs in a subshell, where
# fail=1 is lost; the flag file carries it back to the final exit code.
failflag=$(mktemp "${TMPDIR:-/tmp}/awr_lint.XXXXXX") || exit 2
trap 'rm -f "$failflag"' EXIT
finding() {                     # finding <check-name> <file:line-ish> <message>
    printf 'LINT [%s] %s\n    %s\n' "$1" "$2" "$3"
    fail=1
    echo x >> "$failflag"
}

# All SQL*Plus-parsed sources (the drivers + every section/lib/template file).
sql_files() {
    printf '%s\n' awr_trend.sql awr_explorer.sql sql/defaults.sql awr_fleet_extract.sql
    find sql -type f \( -name '*.sql' -o -name '*.plsql' \) | sort
}

# ----------------------------------------------------------------------
# 1. @@ include paths.  Nested @@ resolves against the OUTERMOST caller
#    (the driver at project root), so only @@sql/... and the three resolved
#    substitution forms are legal.  @@lib/... or @@../... silently include
#    the wrong file (or nothing).
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    file=${hit%%:*}; rest=${hit#*:}; lineno=${rest%%:*}
    inc=$(sed -E 's/^[^:]+:[0-9]+:[[:space:]]*//' <<<"$hit")
    case "$inc" in
        @@sql/*|@@~template_dir/*|@@~marker_include*|@@~sqlmon_include*|@@~design_head*|@@~design_tail*|@@~chk_next*|@@~ix_page*|@@~ix_look*|@@~page_echarts*) : ;;
        *) finding include-path "$file:$lineno" \
             "include '$inc' does not resolve from the project root; use @@sql/lib/<file> or @@~template_dir/<file> (see CONTRIBUTING.md)";;
    esac
done < <(sql_files | xargs grep -nE '^[[:space:]]*@@' /dev/null 2>/dev/null)

# ----------------------------------------------------------------------
# 2. Curated target lists are per-template: a flat @@sql/lib/..._targets.sql
#    bypasses the template mechanism.  Must go through ~template_dir.
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    finding flat-template-include "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "curated target lists must be included via @@~template_dir/<file>.sql, never a flat sql/lib path"
done < <(sql_files | xargs grep -nE '^[[:space:]]*@@sql/lib/(templates/)?[A-Za-z0-9_]*_targets\.sql' 2>/dev/null)

# ----------------------------------------------------------------------
# 3. Stray tilde substitutions.  Sections run under SET DEFINE '~', so any
#    ~word whose word is not a known DEFINE / COLUMN ... NEW_VALUE variable
#    triggers an interactive "Enter value for ..." prompt that silently
#    truncates the section (or aborts a heredoc run with SP2-0310).
# ----------------------------------------------------------------------
known_vars=$(
    { sql_files | xargs grep -hoiE '^[[:space:]]*DEFINE[[:space:]]+[A-Za-z0-9_]+' 2>/dev/null | awk '{print $2}'
      sql_files | xargs grep -hoiE 'NEW_VALUE[[:space:]]+[A-Za-z0-9_]+'            2>/dev/null | awk '{print $2}'
    } | tr '[:upper:]' '[:lower:]' | sort -u
)
while IFS= read -r hit; do
    file=${hit%%:*}; rest=${hit#*:}; lineno=${rest%%:*}; var=${hit##*:}; var=${var#"~"}
    if ! grep -qx "$(tr '[:upper:]' '[:lower:]' <<<"$var")" <<<"$known_vars"; then
        finding stray-tilde "$file:$lineno" \
            "'~$var' is not a known substitution variable -- a literal tilde here hangs the run at a var prompt (write the tilde out in prose)"
    fi
done < <(sql_files | xargs grep -noE '~[A-Za-z_][A-Za-z0-9_]*' 2>/dev/null)

# 3b. Tilde followed by a DIGIT (e.g. a stray '~6x' or '~24000' in a comment).
#     Under SET DEFINE '~' these read as undefined positional params (~1, ~2,
#     ...) and hang the run at a prompt -> SP2-0546/EOF, silently truncating
#     the section.  The ONLY legitimate ~digit is marker.sql's ~1/~2 positional
#     params (it runs under SET DEFINE '~' by design), so exclude just that file.
while IFS= read -r hit; do
    file=${hit%%:*}
    case "$file" in */lib/marker.sql) continue ;; esac
    rest=${hit#*:}; lineno=${rest%%:*}
    finding stray-tilde-digit "$file:$lineno" \
        "'~<digit>' reads as an undefined positional param under SET DEFINE '~' and hangs the run (write the number out in prose, e.g. 'up to 6x')"
done < <(sql_files | xargs grep -noE '~[0-9]' 2>/dev/null)

# ----------------------------------------------------------------------
# 4. AWR filters must use dbid IN (~dbid_list), never equality against the
#    single primary ~dbid (breaks non-CDB -> PDB migrated history).
#    Joins like s.dbid = b.dbid are fine and not matched.
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    finding dbid-equality "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "AWR filter compares dbid = ~dbid; use dbid IN (~dbid_list) so history spanning a DBID change stays visible"
done < <(sql_files | xargs grep -niE 'dbid[[:space:]]*=[[:space:]]*~dbid\b' 2>/dev/null)

# ----------------------------------------------------------------------
# 5. Leading-underscore SQL identifiers raise ORA-00911 (Oracle identifiers
#    can't start with '_'; DEFINE names like _dbg_msg are fine -- this only
#    checks column aliases and COLUMN commands).
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    finding underscore-identifier "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "SQL identifier starts with '_' (ORA-00911); rename it (e.g. dbg_ts, not _dbg_ts)"
done < <(sql_files | xargs grep -niE '(\bAS[[:space:]]+_[A-Za-z]|^[[:space:]]*COLUMN[[:space:]]+_[A-Za-z])' 2>/dev/null)

# ----------------------------------------------------------------------
# 6. Cadence must be ~step_hours-driven; a literal 7 as a day/week multiplier
#    silently reintroduces the weekly-only assumption.  Comment lines are
#    skipped; flag arithmetic like "* 7" / "7 *" in the numbered sections.
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    finding literal-7-cadence "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "literal 7 used as a multiplier; the cadence is ~step_hours/24 (step may be hours/days/weeks)"
done < <(grep -nE '\*[[:space:]]*7\b|\b7[[:space:]]*\*' sql/[0-9][0-9]_*.sql sql/explorer/*.sql sql/fleet/[0-9][0-9]_*.sql sql/lib/windows_cte.sql 2>/dev/null | grep -vE '^[^:]+:[0-9]+:[[:space:]]*--')

# ----------------------------------------------------------------------
# 7. Every numbered section must pin SET DEFINE '~' (they are @@-included
#    into a session where '&' may have been restored).
# ----------------------------------------------------------------------
for f in sql/[0-9][0-9]_*.sql sql/explorer/[0-9][0-9]_*.sql sql/fleet/[0-9][0-9]_*.sql; do
    grep -qE "^[[:space:]]*SET[[:space:]]+DEFINE[[:space:]]+'~'" "$f" ||
        finding missing-set-define "$f" "section does not SET DEFINE '~'"
done

# ----------------------------------------------------------------------
# 8. Every template dir ships the full trio of target lists (a missing file
#    aborts the run only at include time, deep inside a section).
# ----------------------------------------------------------------------
for d in sql/lib/templates/*/; do
    for t in sysstat_load_targets sysmetric_targets wait_event_targets; do
        [ -f "$d$t.sql" ] || finding template-incomplete "$d" "missing $t.sql"
    done
done

# ----------------------------------------------------------------------
# 9. LISTAGG drops NULL measures outright -- no token, no delimiter -- so
#    aggregating a nullable token as LISTAGG(CASE ... THEN '' ...) left-
#    compacts the positional per-week CSV and silently shifts every later
#    slot (values render under the wrong week; chart points drift to the
#    wrong window).  Emitters must fold the delimiter into the measure:
#    SUBSTR(LISTAGG(','||token) WITHIN GROUP (...), 2).  A non-null
#    sentinel token like THEN 'null' is fine.  See sql/lib/nth_csv.plsql.
# ----------------------------------------------------------------------
while IFS= read -r loc; do
    finding listagg-null-token "$loc" \
        "nullable LISTAGG token ('' is NULL; LISTAGG drops it and its delimiter, misaligning the positional CSV); use SUBSTR(LISTAGG(','||token) ..., 2) -- see sql/lib/nth_csv.plsql"
done < <(sql_files | xargs grep -n -A4 'LISTAGG *(' /dev/null 2>/dev/null \
         | grep "THEN ''" | sed -E 's/^([^:-]+)[:-]([0-9]+)[:-].*/\1:\2/' | sort -u)

# ----------------------------------------------------------------------
# 10. The bash wrappers run on AIX/Solaris DB hosts, where GNU-only tool
#     flags fail -- often silently when stderr is discarded.  Bit us twice
#     (2026-07-22): grep -oE broke FLEET-COUNTS scoring, then
#     find -maxdepth/-print0 broke the detail-report harvest ("found 0"
#     with the report sitting right there).  the test DB host has GNU coreutils and
#     will NEVER surface this class.  Flag: grep -o, sed -E/-r,
#     find -maxdepth/-mindepth/-print0, date -d outside the guarded probe
#     idiom (a line that self-tests `date -d "2000-01-01 ..."` first is
#     allowed), and tar -z/-j/-J (AIX 7.2 tar has no compression flag at
#     all -- use tar piped through gzip instead, see the ARCHIVE/
#     FLEET_ARCHIVE archive_report / archive_fleet_run helpers for the
#     pattern), and du -h (AIX has -k / -m / -g).  Comment lines are skipped.
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    finding gnu-only-flag "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "GNU-only flag or unsupported tar compression flag in a bash wrapper (breaks on AIX/Solaris find/grep/sed/date, or AIX tar, which has no -z/-j/-J at all; use POSIX flags, bash =~, a plain glob, or tar piped through gzip)"
done < <(grep -nE 'grep +(-[A-Za-z]+ +)*-[A-Za-z]*o|sed +(-[a-z]+ +)*-[Er]\b|find +[^|;]*-(maxdepth|mindepth|print0)|date +-d\b|\btar\b[[:space:]]+-?[A-Za-z]*[zjJ][A-Za-z]*\b|\bdu +(-[a-z]+ +)*-[a-z]*h' \
             run_awr_fleet.sh run_awr_trend.sh fleet_status.sh tui/awr_tui.sh 2>/dev/null \
         | grep -vE '^[^:]+:[0-9]+:[[:space:]]*#' \
         | grep -vF '2000-01-01')

# ----------------------------------------------------------------------
# 11. Fleet detail-report links must stay bare relative names inside the
#     per-run folder (detail_<alias>.html), never the old flat
#     awr_fleet_detail_<alias>_run<id>.html naming or a reports/-prefixed
#     href -- either would break the folder's relocatability (CONTRIBUTING.md
#     "Fleet report" per-run-folder layout).
# ----------------------------------------------------------------------
while IFS= read -r hit; do
    finding fleet-detail-href "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "old flat 'awr_fleet_detail_<alias>_run<id>' naming reappeared in run_awr_fleet.sh -- detail report paths/hrefs must use the per-run folder's bare 'detail_<alias>.html'"
done < <(grep -n 'awr_fleet_detail_' run_awr_fleet.sh 2>/dev/null)

while IFS= read -r hit; do
    finding fleet-detail-href-prefix "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" \
        "detail-report href carries a 'reports/' prefix -- it must be a bare relative name so the per-run folder stays relocatable"
done < <(grep -n 'href="reports/' run_awr_fleet.sh 2>/dev/null)

# ----------------------------------------------------------------------
# 12. Every LOAD / METRIC name in every template's target list must have
#     a policy line in sql/lib/metric_policy.plsql (family / direction /
#     floors); an unmapped name falls through to the generic default and
#     never folds or gets a direction.
# ----------------------------------------------------------------------
for d in sql/lib/templates/*/; do
    for t in sysstat_load_targets sysmetric_targets; do
        f="$d$t.sql"
        [ -f "$f" ] || continue
        while IFS= read -r name; do
            [ -n "$name" ] || continue
            if ! grep -qF "WHEN '$name'" sql/lib/metric_policy.plsql; then
                finding metric-policy "$f" \
                    "target name '$name' has no line in sql/lib/metric_policy.plsql (add a WHEN 'name' THEN RETURN pol(...) line)"
            fi
        done < <(sed -n "s/^[[:space:]]*SELECT '\([^']*\)'.*/\1/p" "$f")
    done
done

# ----------------------------------------------------------------------
# 13. sql/lib/score_cells.plsql calls policy_bucket(), so every file that
#     includes it must include sql/lib/metric_policy.plsql first.
# ----------------------------------------------------------------------
for f in $(grep -l '@@sql/lib/score_cells.plsql' sql/*.sql sql/fleet/*.sql awr_fleet_extract.sql 2>/dev/null); do
    a=$(grep -n '@@sql/lib/metric_policy.plsql' "$f" | head -1 | cut -d: -f1)
    b=$(grep -n '@@sql/lib/score_cells.plsql' "$f" | head -1 | cut -d: -f1)
    if [ -z "$a" ] || [ "$a" -gt "$b" ]; then
        finding policy-include-order "$f:${b:-0}" \
            "sql/lib/score_cells.plsql is included without sql/lib/metric_policy.plsql before it (policy_bucket would be undefined)"
    fi
done

# ----------------------------------------------------------------------
# 14. PL/SQL forbids a variable / TYPE declaration AFTER a subprogram in
#     the same DECLARE section (PLS-00103 "expecting begin function pragma
#     procedure").  Every sql/lib/*.plsql include declares subprograms, so
#     inside a top-level DECLARE ... BEGIN block nothing that looks like a
#     declaration may follow the first such include or FUNCTION/PROCEDURE.
#     Bit 00/02/03/07/17 live on the test DB (v1.5.0).
# ----------------------------------------------------------------------
for f in $(sql_files); do
    awk -v file="$f" '
        /^DECLARE[[:space:]]*$/ { inblk=1; seen=0; next }
        /^BEGIN[[:space:]]*$/   { inblk=0; next }
        inblk {
            ind = match($0, /[^ ]/) - 1
            if (ind > 4 || $0 ~ /^[[:space:]]*--/) next
            if ($0 ~ /^[[:space:]]*(FUNCTION|PROCEDURE)[[:space:]]/ || $0 ~ /^[[:space:]]*@@sql\/lib\/[^ ]*\.plsql/) {
                if (!seen) seen = NR; next
            }
            if (seen && $0 ~ /^[[:space:]]+(TYPE[[:space:]]|[A-Za-z_][A-Za-z0-9_]*[[:space:]]+(CONSTANT[[:space:]]+)?(NUMBER|VARCHAR2|PLS_INTEGER|BINARY_INTEGER|BOOLEAN|DATE|TIMESTAMP|CLOB|[A-Za-z_]+_t|[A-Za-z_]+_rec|[A-Za-z_]+_tab)[[:space:](;])/) {
                printf "%s:%d: declaration after a subprogram (first subprogram/include at line %d)\n", file, NR, seen
            }
        }' "$f" | while IFS= read -r line; do
        finding plsql-decl-order "${line%%: *}" "${line#*: }"
    done
done

# ----------------------------------------------------------------------
# 15. Oracle reserved words used as PL/SQL identifiers / SQL aliases.
#     SHARE (LOCK TABLE ... IN SHARE MODE) bit the findings record on the test DB.
# ----------------------------------------------------------------------
for f in $(sql_files); do
    case "$f" in sql/explorer/app.plsql|sql/explorer/tidy.plsql) continue;; esac   # JavaScript in DBMS_OUTPUT lines
    grep -n -i -E '(^[[:space:]]+share[[:space:]]+(NUMBER|VARCHAR2|PLS_INTEGER)|[[:space:]]AS[[:space:]]+share[[:space:]]*(,|$)|\.share\)|,[[:space:]]*share[[:space:]]*(,|$))' "$f" \
      | grep -v -- '--' | while IFS= read -r line; do
        finding reserved-word "$f:${line%%:*}" "'share' is an Oracle reserved word; use 'shr' (${line#*:})"
    done
done

# ----------------------------------------------------------------------
# 16. sql/lib/metric_policy.plsql opens with a TYPE (policy_rec), which
#     PL/SQL forbids after any subprogram -- so in every DECLARE block it
#     must be the FIRST subprogram-declaring item (before any inline
#     FUNCTION/PROCEDURE and before every other sql/lib/*.plsql include),
#     and after every plain variable (check 14).
# ----------------------------------------------------------------------
for f in $(grep -l '@@sql/lib/metric_policy.plsql' $(sql_files) 2>/dev/null); do
    awk -v file="$f" '
        /^DECLARE[[:space:]]*$/ { inblk=1; first=0; next }
        /^BEGIN[[:space:]]*$/   { inblk=0; next }
        inblk && (match($0, /[^ ]/) - 1) <= 4 && ($0 ~ /^[[:space:]]*(FUNCTION|PROCEDURE)[[:space:]]/ || $0 ~ /^[[:space:]]*@@sql\/lib\/[^ ]*\.plsql/) {
            if (!first) first = NR
            if ($0 ~ /metric_policy\.plsql/ && first != NR)
                printf "%s:%d: sql/lib/metric_policy.plsql must precede the first FUNCTION/PROCEDURE/.plsql include of its DECLARE block (line %d)\n", file, NR, first
        }' "$f" | while IFS= read -r line; do
        finding policy-include-first "${line%%: *}" "${line#*: }"
    done
done

# ----------------------------------------------------------------------
# 17. sql/lib/band_glyph.plsql calls fmt_num() (normal-range text), and
#     sql/lib/score_cells.plsql delegates to band_cells(): in every file
#     fmt_num must be included before band_glyph, and band_glyph before
#     score_cells (else PLS-00313 at compile time on the DB).
# ----------------------------------------------------------------------
for f in $(grep -l -E '@@sql/lib/(band_glyph|score_cells)\.plsql' $(sql_files) 2>/dev/null); do
    fn=$(grep -n '@@sql/lib/fmt_num.plsql' "$f" | head -1 | cut -d: -f1)
    bg=$(grep -n '@@sql/lib/band_glyph.plsql' "$f" | head -1 | cut -d: -f1)
    sc=$(grep -n '@@sql/lib/score_cells.plsql' "$f" | head -1 | cut -d: -f1)
    if [ -n "$sc" ] && { [ -z "$bg" ] || [ "$bg" -gt "$sc" ]; }; then
        finding band-include-order "$f:$sc" "sql/lib/score_cells.plsql needs sql/lib/band_glyph.plsql included before it"
    fi
    if [ -n "$bg" ] && { [ -z "$fn" ] || [ "$fn" -gt "$bg" ]; }; then
        finding band-include-order "$f:$bg" "sql/lib/band_glyph.plsql needs sql/lib/fmt_num.plsql included before it"
    fi
done

# ----------------------------------------------------------------------
# 18. The v1.5.0 Normal / Full view model is retired (v1.6.0): sections
#     declare view membership with class="vw in-s|in-t|in-a" and the chrome
#     keeps the view in localStorage "awr-view".  The old hooks must not
#     come back (they would silently match nothing), nor the dev_bucket
#     heat tint the band glyph replaced.
# ----------------------------------------------------------------------
for f in awr_trend.sql sql/*.sql sql/lib/*.plsql; do
    grep -n -E 'data-normal|full-only|"awr-mode"|data-dev=|dev_attr\(' "$f" | grep -v -E '^[0-9]+:[[:space:]]*--' \
      | while IFS= read -r line; do
        finding retired-view-hook "$f:${line%%:*}" "v1.5.0 view hook (data-normal / full-only / awr-mode / data-dev) -- use class=\"vw in-s|in-t|in-a\" (CONTRIBUTING.md, views)"
    done
done

# ----------------------------------------------------------------------
# 19. Every report <section> opts into its views explicitly: a numbered
#     section must carry class="vw ..." (or be the view-less About
#     section, shown in every view).
# ----------------------------------------------------------------------
for f in sql/[0-9]*.sql; do
    grep -n "<section id=" "$f" | grep -v 'class="vw ' | grep -v -E 'id="about"' \
      | while IFS= read -r line; do
        finding section-view-class "$f:${line%%:*}" "<section> without class=\"vw in-s|in-t|in-a\" -- declare which views show it"
    done
done

# ----------------------------------------------------------------------
# 20. sql/lib/wingrid.plsql (the window component) and
#     sql/lib/finding_cards.plsql (Summary vocabulary) call fmt_num(): in
#     every file that includes either, fmt_num must come first (else
#     PLS-00313 at compile time on the DB).
# ----------------------------------------------------------------------
for f in $(grep -l -E '@@sql/lib/(wingrid|finding_cards)\.plsql' $(sql_files) 2>/dev/null); do
    fn=$(grep -n '@@sql/lib/fmt_num.plsql' "$f" | head -1 | cut -d: -f1)
    for lib in wingrid finding_cards; do
        ln=$(grep -n "@@sql/lib/$lib.plsql" "$f" | head -1 | cut -d: -f1)
        if [ -n "$ln" ] && { [ -z "$fn" ] || [ "$fn" -gt "$ln" ]; }; then
            finding summary-include-order "$f:$ln" "sql/lib/$lib.plsql needs sql/lib/fmt_num.plsql included before it"
        fi
    done
done

# ----------------------------------------------------------------------
# 21. Entity links (a.ent, v1.6.0) have ONE emitter, ent() in
#     sql/lib/finding_cards.plsql, fed an id from sql/lib/anchor_id.plsql
#     (anchor_id / finding_anchor), so a link and its target row can never
#     drift.  A hand-written class="ent" anywhere else is flagged.
# ----------------------------------------------------------------------
for f in awr_trend.sql sql/*.sql sql/lib/*.plsql; do
    [ "$f" = "sql/lib/finding_cards.plsql" ] && continue
    grep -n 'class="ent"' "$f" | grep -v -E '^[0-9]+:[[:space:]]*--' \
      | while IFS= read -r line; do
        finding ent-emitter "$f:${line%%:*}" "hand-written class=\"ent\" -- use ent(html, anchor_id(kind, name), kind) (sql/lib/finding_cards.plsql)"
    done
done

# ----------------------------------------------------------------------
# 22. sql/lib/timeline.plsql (the Timeline view's grid rows) calls
#     fmt_num, band_glyph (band_z / band_span / delta_span), ent() from
#     finding_cards and wg_tok / wg_date from wingrid: in every file that
#     includes it, all five must come first (else PLS-00313 at compile
#     time on the DB), anchor_id too (its callers build the row ids).
# ----------------------------------------------------------------------
for f in $(grep -l '@@sql/lib/timeline.plsql' $(sql_files) 2>/dev/null); do
    tl=$(grep -n '@@sql/lib/timeline.plsql' "$f" | head -1 | cut -d: -f1)
    for lib in fmt_num band_glyph anchor_id finding_cards wingrid; do
        ln=$(grep -n "@@sql/lib/$lib.plsql" "$f" | head -1 | cut -d: -f1)
        if [ -z "$ln" ] || [ "$ln" -gt "$tl" ]; then
            finding timeline-include-order "$f:$tl" "sql/lib/timeline.plsql needs sql/lib/$lib.plsql included before it"
        fi
    done
done

# ----------------------------------------------------------------------
# 23. A Timeline lane source (tl_open) must be closed (tl_close) in the
#     same file, and never be emitted inside a table: the inert
#     <template> would still parse, but a <script> in a <tbody> is easy to
#     misplace.  Cheap proxy: every file with tl_open( has tl_close.
# ----------------------------------------------------------------------
for f in $(grep -l "tl_open(" sql/[0-9]*.sql 2>/dev/null); do
    if ! grep -q "tl_close" "$f"; then
        finding timeline-source "$f" "tl_open(...) without tl_close -- the lane's rows never leave their <template>"
    fi
done

# ----------------------------------------------------------------------
# 24. Generated client scripts must match their readable source.  The
#     PUT_LINE bodies of sql/lib/js_timeline.plsql, js_wingrid.plsql (...)
#     are generated from sql/lib/src/<name>.js, and the design stylesheet
#     sql/lib/css_design.plsql from sql/lib/src/css_design.css, by
#     tools/js2plsql.sh (also rejects a tilde or an over-long line); edit
#     the source and regenerate.
# ----------------------------------------------------------------------
if ! sh tools/js2plsql.sh --check >/dev/null 2>"${TMPDIR:-/tmp}/lint_js2plsql.$$"; then
    while IFS= read -r l; do
        finding generated-js "tools/js2plsql.sh" "$l"
    done < "${TMPDIR:-/tmp}/lint_js2plsql.$$"
fi
rm -f "${TMPDIR:-/tmp}/lint_js2plsql.$$"

# ----------------------------------------------------------------------
# 25. No non-ASCII byte in anything the single-DB report emits.  SQL*Plus
#     converts PUT_LINE text to the client character set, and on a client
#     that is not UTF-8 (the test DB's) every multi-byte character arrives as
#     "?" -- phase 3/4 shipped literal dashes / triangles in js_timeline
#     and the Timeline's skipped-window cells read "???".  Use an HTML
#     entity (&ndash; &sigma;) in markup and a \uXXXX escape in JS.
#     Comment lines (--) are exempt; the fleet files are out of scope.
# ----------------------------------------------------------------------
for f in awr_trend.sql awr_explorer.sql sql/[0-9]*.sql sql/explorer/*.sql sql/_style.sql sql/lib/*.plsql sql/lib/*.sql sql/lib/src/*.js sql/lib/src/*.css; do
    [ -f "$f" ] || continue
    LC_ALL=C grep -n "$(printf '[\200-\377]')" "$f" | grep -v -E '^[0-9]+:[[:space:]]*(--|//)' \
      | while IFS= read -r line; do
        finding non-ascii "$f:${line%%:*}" "non-ASCII character in emitted text -- use an HTML entity (markup) or a \\uXXXX escape (JS); non-UTF-8 SQL*Plus clients print ?"
    done
done

# ----------------------------------------------------------------------
# 26. 'DB CPU' is a TIME MODEL statistic: DBA_HIST_SYSSTAT has no such row,
#     so a SYSSTAT read of it silently returns nothing (v1.6.0 review #1:
#     the verdict's and the DB time card's "mostly wait / mostly CPU"
#     never fired on a real DB).  (a) Every single-DB file that includes
#     the template's sysstat_load_targets.sql must read it through
#     @@sql/lib/load_pairs_cte.sql (which routes DB time / DB CPU to
#     DBA_HIST_SYS_TIME_MODEL), unless it reads no SYSSTAT at all (03 uses
#     the list as names only) or is the explorer's counters part, which
#     loads both views whole; (b) no 'DB CPU' filter within 8 lines after
#     a dba_hist_sysstat reference (the NOT IN exclusion is allowed).
#     Fleet files are fleet-owned and out of scope.
# ----------------------------------------------------------------------
for f in awr_trend.sql sql/[0-9]*.sql sql/explorer/*.sql sql/lib/*.sql sql/lib/*.plsql; do
    [ -f "$f" ] || continue
    if grep -qE '^[[:space:]]*@@~template_dir/sysstat_load_targets\.sql' "$f" \
       && ! grep -qE '^[[:space:]]*@@sql/lib/load_pairs_cte\.sql' "$f" \
       && [ "$f" != sql/explorer/10_counters.sql ] \
       && grep -v -E '^[[:space:]]*--' "$f" | grep -i -E 'dba_hist_sysstat' >/dev/null; then
        finding sysstat-db-cpu "$f" "includes sysstat_load_targets.sql without @@sql/lib/load_pairs_cte.sql -- 'DB CPU' is not a SYSSTAT row; read LOAD targets through the include"
    fi
    awk -v f="$f" '
        /^[[:space:]]*--/ { next }
        tolower($0) ~ /dba_hist_sysstat/ { near = 8; next }
        near > 0 { near--; if ($0 ~ /'"'"'DB CPU'"'"'/ && $0 !~ /NOT IN/) print f ":" NR }
    ' "$f" | while IFS= read -r hit; do
        finding sysstat-db-cpu "$hit" "'DB CPU' read from DBA_HIST_SYSSTAT -- it exists only in DBA_HIST_SYS_TIME_MODEL (microseconds); see sql/lib/load_pairs_cte.sql"
    done
done

# ----------------------------------------------------------------------
# 27. A scoring section (one that includes metric_policy.plsql) that reads
#     wait time from DBA_HIST_SYSTEM_EVENT / BG_EVENT_SUMMARY must honor the
#     template's wait-event allow-list (@@~template_dir/wait_event_targets.sql
#     + the '*' sentinel idiom): v1.6.0 review #3 -- 00's verdict summed
#     every event while 07's cards used the curated list, so under
#     template=simple|dev the hero could name a card 07 never drew.
# ----------------------------------------------------------------------
for f in sql/[0-9]*.sql sql/explorer/*.sql; do
    grep -q 'metric_policy\.plsql' "$f" || continue
    # (awk, not grep -v | grep -q: under pipefail the early-exiting grep -q
    #  SIGPIPEs the first grep and the pipeline reads as "no match")
    awk '/^[[:space:]]*--/ { next } tolower($0) ~ /(from|join)[[:space:]]+dba_hist_(system_event|bg_event_summary)/ { hit = 1 } END { exit !hit }' "$f" || continue
    if ! grep -qE '^[[:space:]]*@@~template_dir/wait_event_targets\.sql' "$f"; then
        finding wait-targets "$f" "scores wait time from DBA_HIST_SYSTEM_EVENT / BG_EVENT_SUMMARY without the template's wait_event_targets.sql filter"
    fi
done

# ----------------------------------------------------------------------
# 28. Day / month NAMES follow the session's NLS_DATE_LANGUAGE: on a Czech
#     / German / French client TO_CHAR(d, 'Dy DD Mon') is localized and can
#     be non-ASCII ("?" on a non-UTF-8 SQL*Plus client, lint 25) and it
#     disagrees with the English DOW / MON arrays of the report's JS
#     (v1.6.0 review #9).  A TO_CHAR mask that names a day or month (Dy /
#     Day / Mon / Month, or the ~period_axis_fmt DEFINE, which is 'Mon DD')
#     must pass 'NLS_DATE_LANGUAGE=ENGLISH' on the same line.  The driver
#     also pins the session (its resolving SELECT stays parallel to the
#     fleet extract, so it is out of scope here); fleet files likewise.
# ----------------------------------------------------------------------
for f in sql/[0-9]*.sql sql/explorer/*.sql sql/lib/*.plsql sql/lib/*.sql; do
    [ -f "$f" ] || continue
    case "$f" in sql/lib/js_*|sql/lib/css_*) continue;; esac   # generated client JS / CSS / base64 fonts, no TO_CHAR
    grep -nE "'(FM|fm)?[^']*(Dy|DY|Day|DAY|Mon|MON|Month|MONTH)[^']*'|'~period_axis_fmt'" "$f" \
      | grep -E "'[^']*(DD|HH24|YYYY|FM)[^']*'|'(FM)?(Dy|DY|Day|DAY|Mon|MON|Month|MONTH)'|'~period_axis_fmt'" \
      | grep -v -E '^[0-9]+:[[:space:]]*--' | grep -v 'NLS_DATE_LANGUAGE' \
      | while IFS= read -r line; do
        finding date-language "$f:${line%%:*}" "TO_CHAR with a day / month name mask and no 'NLS_DATE_LANGUAGE=ENGLISH' -- the name follows the client's language (non-ASCII -> ?)"
    done
done

# ----------------------------------------------------------------------
# 29. Offset labels ("-1w", "-36h") come from off_label() in
#     sql/lib/off_label.plsql, for any window count.  The old 16-entry
#     offset_labels DEFINE left every header past window 16 a bare minus
#     (v1.6.0 review #5).  (a) sql/lib/wingrid.plsql calls off_label, so
#     every file that includes wingrid must include off_label.plsql BEFORE
#     it (PLS-00313 otherwise); (b) a file calling off_label( must include
#     the lib.  The stray-tilde check (3) already rejects the retired
#     DEFINE if it comes back.
# ----------------------------------------------------------------------
for f in sql/[0-9]*.sql; do
    ol=$(grep -n '^[[:space:]]*@@sql/lib/off_label.plsql' "$f" | head -1 | cut -d: -f1)
    wl=$(grep -n '^[[:space:]]*@@sql/lib/wingrid.plsql' "$f" | head -1 | cut -d: -f1)
    if [ -n "$wl" ] && { [ -z "$ol" ] || [ "$ol" -gt "$wl" ]; }; then
        finding off-label "$f:$wl" "sql/lib/wingrid.plsql needs sql/lib/off_label.plsql included before it"
    fi
    if [ -z "$ol" ] && awk '/^[[:space:]]*--/ { next } /off_label\(/ { hit = 1 } END { exit !hit }' "$f"; then
        finding off-label "$f" "calls off_label() without @@sql/lib/off_label.plsql"
    fi
done

# ----------------------------------------------------------------------
# 30. Entity ids are a pure function of (kind, FULL name), shared by the
#     target row and every link (sql/lib/anchor_id.plsql, v1.6.0 review
#     #7).  A file's id is file_anchor(full path) -- the short name repeats
#     across containers -- and a parameter's is param_anchor(name) -- a
#     leading underscore is significant.  So anchor_id('fl', ...) and
#     anchor_id('pa', ...) may appear only inside anchor_id.plsql.
# ----------------------------------------------------------------------
for f in awr_trend.sql sql/[0-9]*.sql sql/lib/*.plsql; do
    [ "$f" = sql/lib/anchor_id.plsql ] && continue
    grep -n -E "anchor_id\('(fl|pa)'" "$f" | grep -v -E '^[0-9]+:[[:space:]]*--' \
      | while IFS= read -r line; do
        finding anchor-rule "$f:${line%%:*}" "use file_anchor(full path) / param_anchor(name), not anchor_id('fl'|'pa', ...) -- a link and its target must share one pure-function id"
    done
done

# ----------------------------------------------------------------------
# 31. An empty string IS NULL in Oracle, so "x <> ''" (or "x != ''") is
#     never TRUE and "IF x IS NOT NULL AND x <> '' THEN" never runs its
#     branch.  That dead guard hid 06's plan-change badges, the prior-window
#     rank chips of 04 / 05 / 06 / 14 / 15 and made every 14 / 15 row "new"
#     (found on the test DB 2026-09-27).  "IS NOT NULL" is the whole test.
#     ('''' -- an escaped quote -- is not an empty string and is skipped,
#     as is ''Name'' inside a dynamic statement and the page script of the
#     explorer, which is JavaScript.)
# ----------------------------------------------------------------------
for f in $(sql_files); do
    case "$f" in sql/explorer/app.plsql|sql/explorer/tidy.plsql) continue;; esac
    grep -n -E "(<>|!=)[[:space:]]*''([^'A-Za-z]|$)" "$f" | grep -v -E '^[0-9]+:[[:space:]]*--' \
      | while IFS= read -r line; do
        finding empty-string "$f:${line%%:*}" "comparison with '' is never TRUE in Oracle ('' IS NULL); use IS NOT NULL"
    done
done

# ----------------------------------------------------------------------
# 32. The rail's links (nav.toc a, every state: hover / .on / focus) show
#     their state through background and font weight only.  A left border
#     or an inset box-shadow on the rounded pill drew a dark crescent on
#     its left edge (owner request, v1.6.0).  Any nav.toc a rule block in
#     sql/_style.sql carrying border-left or an inset shadow is flagged.
# ----------------------------------------------------------------------
awk '
    /nav\.toc a/ && /\{/ { inr = 1 }
    inr && /border-left|inset/ { printf "%d\n", NR }
    inr && /\}/ { inr = 0 }
' sql/_style.sql | while IFS= read -r ln; do
    finding rail-marker "sql/_style.sql:$ln" "no border-left / inset box-shadow on a rail link state (it drew a crescent on the rounded pill)"
done

# ----------------------------------------------------------------------
# 33. The embedded fonts of the quiet / dashboard designs
#     (sql/lib/css_fonts.plsql) and of tidy (css_fonts_plex.plsql) must
#     match vendor/fonts/*.woff2: the files are generated by
#     tools/fonts2plsql.sh, run it after replacing a font.
#     And the design include chain stays whole: the driver resolves
#     design_head / design_tail to these files, so each must exist.
# ----------------------------------------------------------------------
if ! sh tools/fonts2plsql.sh --check >/dev/null 2>"${TMPDIR:-/tmp}/lint_fonts.$$"; then
    while IFS= read -r l; do
        finding generated-fonts "tools/fonts2plsql.sh" "$l"
    done < "${TMPDIR:-/tmp}/lint_fonts.$$"
fi
rm -f "${TMPDIR:-/tmp}/lint_fonts.$$"
for f in sql/lib/no_design.sql sql/lib/design_head.sql sql/lib/design_tail.sql \
         sql/lib/css_fonts.plsql sql/lib/css_fonts_plex.plsql sql/lib/css_design.plsql sql/lib/js_design.plsql; do
    [ -f "$f" ] || finding design-include "$f" "missing: awr_trend.sql's design_head / design_tail chain includes it"
done

# ----------------------------------------------------------------------
# 34. The visualization sections (20-30) and the fleet co-anomaly grid
#     ship generated stylesheets / scripts.  sql/lib/viz_head.sql must
#     include only files that exist (a missing one aborts the run), and the
#     fleet's generated pair must match its source
#     (sql/fleet/src/fleet_js2plsql.sh, the fleet-owned copy of js2plsql).
# ----------------------------------------------------------------------
while IFS= read -r inc; do
    f=${inc#@@}
    [ -f "$f" ] || finding viz-include "sql/lib/viz_head.sql" "includes $f, which does not exist"
done < <(grep -E '^@@' sql/lib/viz_head.sql 2>/dev/null)
if [ -f sql/fleet/src/fleet_js2plsql.sh ]; then
    if ! sh sql/fleet/src/fleet_js2plsql.sh --check >/dev/null 2>"${TMPDIR:-/tmp}/lint_fleetjs.$$"; then
        while IFS= read -r l; do
            finding generated-fleet-js "sql/fleet/src/fleet_js2plsql.sh" "$l"
        done < "${TMPDIR:-/tmp}/lint_fleetjs.$$"
    fi
    rm -f "${TMPDIR:-/tmp}/lint_fleetjs.$$"
fi

# ----------------------------------------------------------------------
# 35. Optional grants.  DBA_HIST_EVENT_HISTOGRAM (22), DBA_HIST_SERVICE_NAME and
#     DBA_HIST_PDB_INSTANCE (29), DBA_HIST_OSSTAT, DBA_HIST_PGASTAT,
#     DBA_HIST_MEM_DYNAMIC_COMP, DBA_HIST_MEMORY_RESIZE_OPS and
#     DBA_HIST_UNDOSTAT (30) are not in the required grant list of REFERENCE.md;
#     nor are DBA_HIST_SQL_PLAN, DBA_OBJECTS, DBA_INDEXES,
#     DBA_TAB_STATISTICS, DBA_TAB_STATS_HISTORY and their CDB_ twins (no
#     section reads these today, the check stays in case one does; the
#     fleet / side/ are not scanned).  A section may read any of them
#     only through dynamic SQL inside a handler for ORA-00942 / ORA-01031:
#     a static FROM would abort the whole report (WHENEVER SQLERROR EXIT)
#     for an analyst user without the grant.  A dynamic
#     statement sits in a string literal, so its line carries a quote.
#     The explorer's data parts read every view through ix_cum / ix_tab
#     (sql/lib/ix_put.plsql): dynamic, with that handler.
# ----------------------------------------------------------------------
while IFS= read -r line; do
    finding optional-grant-static "${line%%:*}:$(printf '%s' "$line" | cut -d: -f2)" "static read of an optional-grant view -- use dynamic SQL and catch ORA-00942 / ORA-01031"
done < <(grep -n -i -E '(from|join)[[:space:]]+dba_hist_(event_histogram|sql_plan|service_name|pdb_instance|osstat|pgastat|mem_dynamic_comp|memory_resize_ops|undostat)\b|(from|join)[[:space:]]+(dba|cdb)_(objects|indexes|tab_statistics|tab_stats_history)\b' sql/[0-9][0-9]_*.sql sql/lib/*.sql 2>/dev/null | grep -v "'" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*--')

# ----------------------------------------------------------------------
# 36. Grant lists.  REFERENCE.md "Grants" and sql/check/main.sql (what
#     ./run_awr_trend.sh --check tests) must name the same views, required
#     and optional apart: a view in one list only would make the check call a
#     user ready who is not, or ask for a grant nobody documented.
# ----------------------------------------------------------------------
doc_grants() {   # doc_grants req|opt -- views of the REFERENCE.md block
    awk -v want="$1" '
        /^## Grants/ { g = 1; next }  /^## / { g = 0 }
        g && /^-- Optional:/ { opt = 1 }
        g && /^GRANT SELECT ON/ { if ((opt ? "opt" : "req") == want) print $4 }
    ' REFERENCE.md | sort
}
chk_grants() {   # chk_grants req|opt -- views of the preflight list
    awk -v want="$1" '
        /v_req t_list/ { l = "req" }  /v_opt t_list/ { l = "opt" }
        l == want { s = $0; while (match(s, /\047[^\047]*\047/)) {
            v = substr(s, RSTART + 1, RLENGTH - 2); s = substr(s, RSTART + RLENGTH)
            sub(/\|.*/, "", v); if (v ~ /^(DBA_HIST|V_\$)/) print v } }
        /\);/ { l = "" }
    ' sql/check/main.sql | sort
}
for k in req opt; do
    d="$(doc_grants "$k")"; c="$(chk_grants "$k")"
    [ -n "$d" ] && [ "$d" = "$c" ] || finding grant-lists "sql/check/main.sql" "the $k grant list differs from REFERENCE.md 'Grants': $(printf '%s\n%s\n' "$d" "$c" | sort | uniq -u | tr '\n' ' ')"
done

# ----------------------------------------------------------------------
# 37. The packed page.  Between sql/lib/page_open.sql and
#     sql/lib/pack_page.sql the output collects in the session's memory, so
#     no file included there may SET SERVEROUTPUT: SQL*Plus would print what
#     is there, unpacked and before its place.  Only those two set it (and
#     the drivers, once, before the page).
# ----------------------------------------------------------------------
while IFS= read -r line; do
    finding serveroutput "$(cut -d: -f1,2 <<<"$line")" "SET SERVEROUTPUT inside the packed page (see sql/lib/page_open.sql)"
done < <(find sql -type f \( -name '*.sql' -o -name '*.plsql' \) ! -path 'sql/fleet/*' ! -path 'sql/check/*' ! -name page_open.sql ! -name pack_page.sql -print \
    | sort | xargs grep -n -i -E '^[[:space:]]*SET[[:space:]].*SERVEROUT' /dev/null 2>/dev/null)
for f in awr_trend.sql awr_explorer.sql; do
    [ "$(grep -c -i -E '^[[:space:]]*SET[[:space:]]+SERVEROUT' "$f")" = 1 ] || finding serveroutput "$f" "one SET SERVEROUTPUT, before the page"
    for inc in page_head pack_page; do
        grep -q "^@@sql/lib/$inc.sql" "$f" || finding packed-page "$f" "does not include sql/lib/$inc.sql"
    done
done

# ----------------------------------------------------------------------
# 38. A comment that ends in ";" inside a top-level SQL statement.  SQL*Plus
#     ends the statement there (it does not know comments when it looks for
#     the ";"), and the run stops with ORA-00936 and an empty log.  Inside a
#     PL/SQL block, which ends at "/", it is harmless.  dbid_resolve.sql is
#     included in the middle of such a statement.
# ----------------------------------------------------------------------
while IFS= read -r line; do
    finding comment-ends-statement "$line" "a comment inside a SELECT ends in ';' -- SQL*Plus would cut the statement there"
done < <(sql_files | xargs awk '
    FNR == 1 { plsql = 0; sql = (FILENAME ~ /dbid_resolve\.sql$/) }
    /^(DECLARE|BEGIN)/ { plsql = 1 }
    /^\// { plsql = 0; next }
    plsql { next }
    /^(SELECT|WITH)([ \t(]|$)/ { sql = 1 }
    sql && /--.*;[ \t]*$/ { print FILENAME ":" FNR; next }
    sql && /;[ \t]*$/ { sql = 0 }
')

# ----------------------------------------------------------------------
# 39. The AWR repository (repo/) carries every AWR view the report reads:
#     repo/ddl/views.conf lists them, repo/ddl/tables.sql is generated from
#     it, and repo/source_user.sql and the grant list of REFERENCE.md name them.  A
#     section that starts to read another DBA_HIST_* view would otherwise
#     fail, or show a "needs SELECT on" note, only when it runs against a
#     repository.  To add one: views.conf, then
#     tools/gen_repo_ddl.sh --columns <connect to a 19c database>.
#     DBA_HIST_SQL_PLAN is named but not read: the preflight check tests its
#     grant, for a query the reader of a report copies and runs.  A FROM or
#     JOIN on it is still found.
# ----------------------------------------------------------------------
if [ -f repo/ddl/views.conf ]; then
    views=$(tools/list_awr_views.sh && tools/list_awr_views.sh --mentions | grep -v '^DBA_HIST_SQL_PLAN$') || finding repo-view "tools/list_awr_views.sh" "failed"
    for v in $(printf '%s\n' "$views" | sort -u); do
        grep -q "^$v " repo/ddl/views.conf || finding repo-view "repo/ddl/views.conf" "the report reads $v, the repository does not carry it"
    done
    for v in $(grep -v '^ *#' repo/ddl/views.conf | cut -d'|' -f1); do
        grep -q "'$v'" repo/source_user.sql || finding repo-grant "repo/source_user.sql" "no grant on $v, which the repository pulls"
        grep -q "^GRANT SELECT ON $v " REFERENCE.md || finding repo-grant "REFERENCE.md" "$v is not in the grant list"
    done
    if ! msg=$(tools/gen_repo_ddl.sh --check 2>&1); then
        finding generated-repo-ddl "tools/gen_repo_ddl.sh" "$msg"
    fi
    # SQL*Plus reads these on any client: ASCII only, and failures must stop
    for f in repo/*.sql repo/lib/*.sql repo/ddl/*.sql repo/test/*.sql; do
        LC_ALL=C grep -q "[^ -~$(printf '\t')]" "$f" && finding repo-ascii "$f" "non-ASCII byte in a SQL*Plus script"
        case "$f" in repo/*/*|repo/*_pkg.sql) ;; *) grep -q '^WHENEVER SQLERROR EXIT' "$f" || finding repo-sqlerror "$f" "no WHENEVER SQLERROR EXIT" ;; esac
    done
fi

[ -s "$failflag" ] && fail=1
if [ "$fail" -eq 0 ]; then
    echo "lint: clean ($(sql_files | wc -l | tr -d ' ') files checked)"
fi
exit "$fail"

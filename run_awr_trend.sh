#!/usr/bin/env bash
#
# Convenience wrapper around awr_explorer.sql (the default: loads 8 weeks of
# AWR, the page compares) and awr_trend.sql (REPORT=classic: one comparison,
# scored in the database).
#
# Usage:
#   ./run_awr_trend.sh <connect_string> [target_end] [win_hours] [weeks_back] \
#                      [top_n] [inst_num] [step] [step_unit] [template] [debug] \
#                      [marker_file] [profile_days]
#   ./run_awr_trend.sh                    # guided start (at a terminal)
#   ./run_awr_trend.sh --check <connect_string> [target_end]   # preflight
#   ./run_awr_trend.sh --configure        # interactive configurator (see below)
#   ./run_awr_trend.sh --help
#
# step / step_unit set the cadence between comparison windows.  Defaults
# step=1, step_unit=w reproduce the original "same hour-of-week, N prior
# weeks" behaviour.  step_unit is one of: h (hours), d (days), w (weeks).
#
# template selects which set of metrics + wait events to display.
# Defaults to 'comprehensive' (the full curated lists, identical to the
# pre-template behaviour).  'simple' shows a small triage-friendly
# subset.  'dev' is an application-developer's view (SQL/throughput/
# contention, no host/OS/storage-engine internals).  See
# sql/lib/templates/<name>/ for the metric/wait lists.
#
# debug = Y prints one-line timestamped progress markers to standard
# output as each section begins (helpful on large DBs where some sections
# take minutes).  The HTML report is unaffected.  Default: Y.
#
# marker_file is an optional path to a timeline-marker config file
# (datetime + label milestones drawn as vertical lines on the dated
# charts).  Default: empty (no markers).  See markers.example.sql.
#
# profile_days enables the optional "Day profile" section: every hour of
# the 24 h ending at target_end is scored against the same hour-of-day on
# the N prior days (1-day cadence, independent of step/step_unit), shown
# as an hour-of-day x metric heatmap.  0 (default) = section off; the
# report is then byte-identical to a run without the feature.
#
# --configure / -c / --interactive / -i  drops into an interactive
# "configurator": it walks you through every option (with explanations,
# sensible defaults and input validation), then prints a ready-to-paste
# ./run_awr_trend.sh command AND the equivalent pure-SQL*Plus block, and
# offers to run the report straight away.  Running it with no arguments
# at an interactive terminal offers the same thing.
#
# Examples:
#   ./run_awr_trend.sh user/pw@svc
#   ./run_awr_trend.sh user/pw@svc '2026-04-15 09:00' 1 4 10 0
#   ./run_awr_trend.sh / '2026-04-15 09:00'                   # OS auth, ordinary user
#   ./run_awr_trend.sh '/ as sysdba' '2026-04-15 09:00'       # OS auth AS SYSDBA (quote it)
#   # Last 4 consecutive 1-hour windows ending at the prior full hour:
#   ./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 h
#   # Every other day for the past 7 days:
#   ./run_awr_trend.sh user/pw@svc AUTO 1 7 10 0 2 d
#   # Lean triage report for the prior hour:
#   ./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w simple
#   # Same as defaults but with progress markers on stdout:
#   ./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w comprehensive Y
#   # With user-defined milestone markers on the timeline charts:
#   ./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w comprehensive N my_markers.sql
#   # Add the Day profile: each hour of the last 24 h vs the 7 prior days:
#   ./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w comprehensive Y '' 7
#   # Same, but file-free (markers inline in the MARKERS env var):
#   MARKERS='2026-06-10 09:00|Release 2.0;;2026-06-11 03:00|Patch 19.22' \
#       ./run_awr_trend.sh user/pw@svc AUTO
#   # Also zip the finished report alongside it:
#   ARCHIVE=zip ./run_awr_trend.sh user/pw@svc AUTO
#   # Skip the SQL Monitor section (DBA_HIST_REPORTS can be slow to read):
#   SQLMON=N ./run_awr_trend.sh user/pw@svc AUTO
#   # Another look for the report (tidy / classic / quiet / dashboard):
#   DESIGN=dashboard ./run_awr_trend.sh user/pw@svc AUTO
#   # One fixed comparison, scored in the database (a smaller file):
#   REPORT=classic ./run_awr_trend.sh user/pw@svc
#   # Don't remember the argument order?  Let the configurator drive:
#   ./run_awr_trend.sh --configure
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ---- canonical defaults (kept in sync with sql/defaults.sql) ----------------
DEF_TARGET_END='AUTO'
DEF_WIN_HOURS='1'
DEF_WEEKS_BACK='4'
DEF_TOP_N='10'
DEF_INST_NUM='0'
DEF_STEP='1'
DEF_STEP_UNIT='w'
DEF_TEMPLATE='comprehensive'
DEF_DEBUG='Y'
DEF_MARKER_FILE=''
DEF_PROFILE_DAYS='0'

# File-free inline timeline markers travel in the MARKERS environment
# variable (not a positional arg, so the positional order stays symmetric
# with awr_trend.sql), e.g.
#   MARKERS='2026-06-10 09:00|Release 2.0;;2026-06-11 03:00|Patch' \
#       ./run_awr_trend.sh / AUTO
# Parsed in-session by sql/lib/markers_inline.sql; a marker_file positional
# arg, when given, takes precedence.  LABEL must avoid a straight single
# quote, '|', ';;' and '~' (see sql/lib/markers_inline.sql).  Default empty.
: "${MARKERS:=}"

# Where the report loads Apache ECharts from travels in the ECHARTS
# environment variable (an env var, like MARKERS, so the positional order
# stays symmetric with awr_trend.sql).  Three forms:
#   empty (default) -> public CDN (cdn.jsdelivr.net), unchanged behaviour
#   http(s)://...   -> used verbatim as the <script src> (internal mirror)
#   a file path     -> the driver emits it as the src, then this wrapper
#                      INLINES the file's bytes into the finished report so the
#                      HTML is a single, self-contained, offline-capable file.
# e.g.  ECHARTS=vendor/echarts.min.js ./run_awr_trend.sh / AUTO
# The value must not contain a double quote.  Default empty.
: "${ECHARTS:=}"

# Whether to also zip/tar the finished report travels in the ARCHIVE
# environment variable (an env var, like MARKERS/ECHARTS, so the positional
# order stays symmetric with awr_trend.sql).  Case-insensitive:
#   empty / 0 / N / no / off   -> disabled (default; byte-identical behaviour)
#   1 / Y / yes / on / auto    -> auto-pick: zip if on PATH, else tar+gzip,
#                                 else plain tar (a one-line stderr note
#                                 explains any fallback)
#   zip                        -> require zip (error if not on PATH)
#   tgz                        -> tar piped through gzip (.tar.gz; requires
#                                 gzip on PATH)
#   tar                        -> plain, uncompressed tar
# The archive is written as reports/<report-basename>.<zip|tar.gz|tar>,
# built from the FINAL report (after any ECharts inlining), with the report
# as the archive's only, bare-filename entry (no reports/ prefix).  A bad
# value, or an explicitly-requested tool missing from PATH, is caught before
# sqlplus ever runs (exit 2).  An archiving failure after a successful run
# does not undo the report -- it's a warning on stderr and the script exits 4.
# e.g.  ARCHIVE=zip ./run_awr_trend.sh / AUTO
: "${ARCHIVE:=}"

# Whether to run the SQL Monitor section (18) travels in the SQLMON
# environment variable (an env var, like ARCHIVE, so the positional order
# stays symmetric with awr_trend.sql).  Case-insensitive:
#   empty / 1 / Y / yes / on / true  -> run it (default)
#   0 / N / no / off / false         -> skip it: no SQL Monitor section, no
#                                       SQL Monitor pills in the verdict, so
#                                       DBA_HIST_REPORTS is never read (its
#                                       XML parsing can take minutes)
# Rides into the sqlmon DEFINE; normalised to Y / N by norm_sqlmon.
: "${SQLMON:=}"

# The report's look travels in the DESIGN environment variable (an env var
# for the same reason).  Presentation only -- every number is in all of them:
#   tidy              one quiet page of rows: every change on one shared scale,
#                     each row opens to its evidence.  REPORT=explorer only,
#                     and its default; draws its own charts, so ECHARTS does
#                     not matter
#   classic           rail, finding cards, Summary / Timeline / All sections;
#                     the default for REPORT=classic
#   quiet  (or a)     same layout, neutral shadcn-like skin (zinc, Geist)
#   dashboard (c)     that skin + a scan-first Summary: KPI cards, the
#                     findings as an expandable table, a Ctrl+K "Jump to"
#                     palette instead of the left rail
# Rides into the design DEFINE; normalised by norm_design.
: "${DESIGN:=}"

# Which AWR DBID(s) to read travels in the DBIDS environment variable.  Empty
# (the default) lets the driver choose from the data, see
# sql/lib/dbid_resolve.sql.  One DBID or a comma list pins the report, e.g.
#   DBIDS=3730626044 ./run_awr_trend.sh user/pw@pdb
: "${DBIDS:=}"

# Which report to write travels in the REPORT environment variable:
#   empty / explorer  awr_explorer.sql: loads HISTORY_DAYS of AWR into the
#                     page and scores there; a Compare panel on top picks the
#                     Current window, the cadence and the weeks or days to
#                     leave out.  Every argument is optional and only sets what
#                     the page opens on (default)
#   classic           awr_trend.sql: the same report for one comparison, fixed
#                     by the arguments and scored in the database
# e.g.  REPORT=classic ./run_awr_trend.sh user/pw@svc
DEF_REPORT='explorer'
: "${REPORT:=}"

# Days of AWR the explorer loads, counted back from the newest snapshot (58 =
# 8 weeks and 2 days).  Stretched when the arguments ask for more.
DEF_HISTORY_DAYS='58'
: "${HISTORY_DAYS:=$DEF_HISTORY_DAYS}"

# ---- optional terminal styling (degrades to plain text) --------------------
# NB: a missing capability must never be fatal.  Some terminfo entries (notably
# several AIX terminal types) lack the half-bright `dim` cap, so `tput dim`
# exits non-zero; without the `|| true` guards the assignment would inherit
# that status and, under `set -e`, kill the whole script silently before it
# ever reaches the dispatch below.  `|| true` makes each cap degrade to ''.
if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && tput sgr0 >/dev/null 2>&1; then
    BOLD="$(tput bold 2>/dev/null || true)"
    DIM="$(tput dim 2>/dev/null || true)"
    RST="$(tput sgr0 2>/dev/null || true)"
else
    BOLD=''; DIM=''; RST=''
fi

usage() {
    cat <<USAGE
${BOLD}AWR timeline comparison${RST} — wrapper around awr_trend.sql / awr_explorer.sql

Usage:
  ./run_awr_trend.sh <connect> [target_end] [win_hours] [weeks_back] \\
                     [top_n] [inst_num] [step] [step_unit] [template] \\
                     [debug] [marker_file] [profile_days]
  ./run_awr_trend.sh                    guided start: pick a question
  ./run_awr_trend.sh --check <connect> [target_end]
                                        test the connection, the grants and the
                                        AWR history, and name the comparison to
                                        start with (SELECT only, a few seconds)
  ./run_awr_trend.sh --configure        interactive configurator, every option
  ./run_awr_trend.sh --help             this help

Positional arguments (all but <connect> are optional, left to right):
  connect       user/pw@svc, /, or any sqlplus connect string   (required)
  target_end    AUTO = prior full hour, or 'YYYY-MM-DD HH24:MI'  [${DEF_TARGET_END}]
                (snapped back to the last snapshot at/before it if none
                exists within 15 min)
  win_hours     width of each compared window, in hours          [${DEF_WIN_HOURS}]
  weeks_back    number of prior windows to compare against       [${DEF_WEEKS_BACK}]
  top_n         Top-N rows per ranking in Top SQL / waits        [${DEF_TOP_N}]
  inst_num      RAC: 0 = aggregate all, >0 = one instance        [${DEF_INST_NUM}]
  step          cadence count between adjacent windows           [${DEF_STEP}]
  step_unit     cadence unit: h (hours), d (days), w (weeks)     [${DEF_STEP_UNIT}]
  template      metric/wait set: $(list_templates | sed 's/ /, /g')   [${DEF_TEMPLATE}]
  debug         Y prints per-section progress markers to stdout  [${DEF_DEBUG}]
  marker_file   optional timeline-marker config file path        [none]
  profile_days  Day profile: prior days to score each hour of the [${DEF_PROFILE_DAYS}]
                last 24 h against (0 = section off)

Environment variables:
  MARKERS       file-free timeline markers, "WHEN|LABEL" pairs joined by ";;",
                e.g. MARKERS='2026-06-10 09:00|Release 2.0;;...'  (marker_file,
                if given, wins).  LABEL must avoid ' | ;; and ~.
  ECHARTS       where to load the ECharts library from.  Empty = public CDN.
                An http(s) URL is used as-is (internal mirror).  A local file
                path is inlined into the report -> a single self-contained,
                offline HTML file.  e.g. ECHARTS=vendor/echarts.min.js
  ARCHIVE       also zip/tar the finished report.  Empty/0/N/no/off (default)
                = disabled.  1/Y/yes/on/auto = auto-pick zip, else tar+gzip,
                else plain tar.  zip / tgz / tar force that format (zip/tgz
                error out if the required tool isn't on PATH).  Written as
                reports/<report-basename>.<zip|tar.gz|tar>, entry = the bare
                report filename.  e.g. ARCHIVE=zip
                A bad ARCHIVE value or a missing required tool exits 2 before
                sqlplus runs (as does sqlplus not being on PATH); an archive failure AFTER a successful report
                exits 4 (the report itself still succeeded).
  SQLMON        N/no/0/off/false skips the SQL Monitor section (18) and its
                verdict pills, so DBA_HIST_REPORTS is never read (it can take
                minutes on a busy DB).  Empty/Y (default) = run it.
                e.g. SQLMON=N
  DESIGN        the report's look (presentation only, same numbers):
                tidy | classic | quiet | dashboard.  tidy = one quiet page of
                rows, every change on one shared scale, each row opens to its
                evidence (the default; REPORT=explorer only); classic = a
                rail, finding cards and three views (the default for
                REPORT=classic); quiet = the classic layout in a neutral,
                shadcn-like skin; dashboard = that skin plus KPI cards, an
                expandable findings table and a Ctrl+K "Jump to" palette
                instead of the left rail.  e.g. DESIGN=classic
  DBIDS         which AWR DBID(s) to read, one or a comma list.  Empty
                (default) = chosen from the data; when two histories cover
                the same time (a PDB with its own snapshots also sees the
                CDB root's) one is used and a note under the verdict says so.
                e.g. DBIDS=3730626044
  REPORT        which report to write:
                explorer (default)  HISTORY_DAYS of AWR go into the file: pick
                                    the window, the comparison and the days to
                                    leave out in the page.  The arguments only
                                    set what it opens on.
                classic             the same report for one comparison, fixed
                                    by the arguments.  e.g. REPORT=classic
  HISTORY_DAYS  explorer only: days of AWR to load               [${DEF_HISTORY_DAYS}]

First time on this database?  Run  ./run_awr_trend.sh --check <connect>
USAGE
}

# Discover the templates that actually ship under sql/lib/templates/ so the
# configurator and help stay in sync if new ones are added.
list_templates() {
    local d found=''
    for d in "$SCRIPT_DIR"/sql/lib/templates/*/; do
        [[ -d "$d" ]] || continue
        found+="$(basename "$d") "
    done
    [[ -n "$found" ]] || found='comprehensive simple dev '
    printf '%s' "${found% }"
}

# ---------------------------------------------------------------------------
# check_oracle_env -- fail-fast preflight: is `sqlplus` runnable from PATH?
# Without it every sqlplus call dies with shell exit 127 ("command not found")
# and the failure surfaces only as an opaque downstream symptom.  Passes
# silently when `command -v sqlplus` succeeds (ORACLE_HOME is NOT required --
# Instant Client works without it); otherwise prints a hint tailored to
# ORACLE_HOME and return 2 (nothing ran).
# ---------------------------------------------------------------------------
check_oracle_env() {
    command -v sqlplus >/dev/null 2>&1 && return 0
    {
        echo "error: sqlplus was not found on PATH -- nothing was run."
        if [[ -n "${ORACLE_HOME:-}" && -x "$ORACLE_HOME/bin/sqlplus" ]]; then
            echo "  sqlplus exists at $ORACLE_HOME/bin/sqlplus but $ORACLE_HOME/bin is not on PATH."
            echo "  Fix:  export PATH=\"\$ORACLE_HOME/bin:\$PATH\""
        elif [[ -n "${ORACLE_HOME:-}" ]]; then
            echo "  ORACLE_HOME is set to '$ORACLE_HOME' but it has no bin/sqlplus --"
            echo "  ORACLE_HOME looks wrong (or the client is not installed there)."
        else
            echo "  Neither ORACLE_HOME is set nor is sqlplus on PATH.  For a full install:"
            echo "    export ORACLE_HOME=/u01/app/oracle/product/19c/dbhome_1"
            echo "    export PATH=\$ORACLE_HOME/bin:\$PATH"
            echo "  (or run  . oraenv  to set them).  For Instant Client only PATH is"
            echo "  needed (plus LD_LIBRARY_PATH, or LIBPATH on AIX)."
        fi
        echo "  Note: cron, sudo, non-login shells and the server/ scheduler often do not"
        echo "  source your profile.  Verify with:  command -v sqlplus"
    } >&2
    return 2
}

# ---------------------------------------------------------------------------
# run_report <connect> <target_end> <win_hours> <weeks_back> <top_n>
#            <inst_num> <step> <step_unit> <template> <debug> <marker_file>
#            <profile_days>
#
# Sets every awr_trend.sql substitution variable and runs the driver.
# This is the single place the report is actually generated; both the
# positional path and the configurator call it.
# ---------------------------------------------------------------------------
# is_url <value> — true when <value> looks like an http(s) URL (used verbatim
# as the <script src>), false when it's a local file path (to be inlined).
# Case-insensitive (HTTPS://... is a URL too) and treats a protocol-relative
# //host/path as a URL, so only genuine local file paths get inlined.
is_url() { local v="${1,,}"; [[ "$v" == http://* || "$v" == https://* || "$v" == //* ]]; }

# pack_lib <libfile> <tmpfile> — the library as one packed element (id
# "awr-lib"): gzip, then 9 bytes as 11 printable characters, as
# sql/lib/pack.plsql writes the page.  AWR_Z.page() in
# sql/lib/src/js_unpack.js opens it.  Fails, printing nothing, without gzip
# or od.
pack_lib() {
    local gz="$2" n
    command -v gzip >/dev/null 2>&1 && command -v od >/dev/null 2>&1 || return 1
    gzip -9 < "$1" > "$gz" && [[ -s "$gz" ]] || { rm -f "$gz"; return 1; }
    n=$(( $(wc -c < "$gz") ))
    {
        od -An -v -tu1 < "$gz"
        printf '%s\n' 0 0 0 0 0 0 0 0
    } | awk -v n="$n" '
        BEGIN {
            for (i = 32; i < 127; i++) if (i != 60) abc = abc sprintf("%c", i)
            for (i = 0; i < 8836; i++) two[i] = substr(abc, int(i / 94) + 1, 1) substr(abc, i % 94 + 1, 1)
            print "<script type=\"text/plain\" class=\"awr-z\" id=\"awr-lib\" data-n=\"" n "\">"
        }
        {
            for (f = 1; f <= NF; f++) {
                b[k++] = $f
                if (k < 9) continue
                k = 0
                # 72 bits as three times 24; divided by 94 * 94 five times
                x = (b[0] * 256 + b[1]) * 256 + b[2]
                y = (b[3] * 256 + b[4]) * 256 + b[5]
                z = (b[6] * 256 + b[7]) * 256 + b[8]
                s = ""
                for (i = 0; i < 5; i++) {
                    q = int(x / 8836); y += (x - q * 8836) * 16777216; x = q
                    q = int(y / 8836); z += (y - q * 8836) * 16777216; y = q
                    q = int(z / 8836); s = two[z - q * 8836] s; z = q
                }
                line = line substr(abc, z + 1, 1) s
                if (++g % 200 == 0) { print line "."; line = "" }
            }
        }
        END { if (line != "") print line "."; print "</script>" }'
    rm -f "$gz"
}

# inline_echarts <html> <libfile> — replace the single
#   <script src="<libfile>" ...></script>
# line that sql/lib/page_head.sql emitted with the library itself, turning the
# report into one self-contained, offline-capable HTML file.  The HTML is
# split at the marker line and the packed library is spliced between head and
# tail; without gzip its bytes go in as they are, in a plain <script>.
inline_echarts() {
    local html="$1" lib="$2" marker lineno
    marker="src=\"$lib\""
    lineno="$(grep -nF "$marker" "$html" | head -1 | cut -d: -f1 || true)"
    if [[ -z "$lineno" ]]; then
        echo "warning: could not find the ECharts <script src=\"$lib\"> line in" \
             "$(basename "$html"); left linked, not inlined." >&2
        return 0
    fi
    {
        head -n "$((lineno - 1))" "$html"
        pack_lib "$lib" "$html.lib" || {
            printf '<script>\n'
            cat "$lib"
            printf '\n</script>\n'
        }
        tail -n "+$((lineno + 1))" "$html"
    } > "$html.inlining" && mv "$html.inlining" "$html"
    echo "Inlined ECharts ($lib) into $(basename "$html") — report is self-contained."
}

# newest_report — path to the most recently generated reports/*.html file, or
# empty when none exist.  Single-sourced so the ECharts-inlining step and the
# archiving step (both in run_report) operate on the exact same just-
# generated file, computed once.
newest_report() {
    ls -t "$SCRIPT_DIR"/reports/*.html 2>/dev/null | head -1 || true
}

# resolve_archive_fmt <value> — validates ARCHIVE and prints the resolved
# format tag on stdout: '' (disabled), 'zip', 'tgz', or 'tar'.  An explicit
# zip/tgz choice errors (on stderr, return 1) when its tool isn't on PATH;
# auto/1/Y/yes/on picks the best available tool, noting any fallback off zip
# on stderr.  An unrecognized value errors the same way.  Callers must check
# the return status -- run_report reacts to a non-zero return with `return 2`
# so a bad ARCHIVE is caught before sqlplus ever runs (mirrors the ECHARTS
# quote-check / marker_file existence check immediately above it).
# norm_sqlmon <value> -- prints Y or N for SQLMON; exits 1 on anything else.
norm_sqlmon() {
    case "$1" in
        ''|[Yy]|[Yy][Ee][Ss]|1|[Oo][Nn]|[Tt]|[Tt][Rr][Uu][Ee]) echo Y ;;
        [Nn]|[Nn][Oo]|0|[Oo][Ff][Ff]|[Ff]|[Ff][Aa][Ll][Ss][Ee]) echo N ;;
        *) echo "error: SQLMON='$1' must be Y/yes/1/on (default) or N/no/0/off." >&2
           return 1 ;;
    esac
}

# norm_dbids <value> -- prints the DBIDS list without spaces; exits 1 when it
# is not a comma list of numbers.
norm_dbids() {
    local v="${1// /}"
    [[ -z "$v" || "$v" =~ ^[0-9]+(,[0-9]+)*$ ]] || {
        echo "error: DBIDS='$1' must be one DBID or a comma list of DBIDs." >&2
        return 1
    }
    printf '%s\n' "$v"
}

# def_design <report> -- the look a report gets when DESIGN is empty (the
# drivers resolve an empty design the same way).
def_design() {
    if [[ "$1" == classic ]]; then echo classic; else echo tidy; fi
}

# norm_design <value> <report> -- prints tidy / classic / quiet / dashboard for
# DESIGN; exits 1 on anything else (the driver would abort on it too), and on
# tidy for the classic report, which has no such page.
norm_design() {
    case "${1,,}" in
        '')                def_design "$2" ;;
        classic)           echo classic ;;
        quiet|a)           echo quiet ;;
        dashboard|dash|c)  echo dashboard ;;
        tidy)
            if [[ "$2" == classic ]]; then
                echo "error: DESIGN=tidy is a look of the explorer report; drop REPORT=classic or pick classic, quiet or dashboard." >&2
                return 1
            fi
            echo tidy ;;
        *) echo "error: DESIGN='$1' must be tidy, classic, quiet or dashboard (empty = the report's default)." >&2
           return 1 ;;
    esac
}

# norm_report <value> -- prints explorer / classic for REPORT; exits 1 on
# anything else.
norm_report() {
    case "${1,,}" in
        '')                echo "$DEF_REPORT" ;;
        explorer|explore)  echo explorer ;;
        classic|trend)     echo classic ;;
        *) echo "error: REPORT='$1' must be explorer (default) or classic." >&2
           return 1 ;;
    esac
}

# norm_history_days <value> -- prints HISTORY_DAYS without leading zeros;
# exits 1 unless it is a whole number of days from 1 to 3660.
norm_history_days() {
    if [[ "$1" =~ ^[0-9]{1,4}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 3660 )); then
        echo "$(( 10#$1 ))"
        return 0
    fi
    echo "error: HISTORY_DAYS='$1' must be a whole number of days from 1 to 3660." >&2
    return 1
}

report_desc() {
    case "$1" in
        classic)  echo "one comparison, set by the arguments, scored in the database" ;;
        explorer) echo "loads weeks of AWR; pick what to compare in the page" ;;
    esac
}

design_desc() {
    case "$1" in
        classic)   echo "a rail, finding cards, Summary / Timeline / All sections" ;;
        quiet)     echo "the classic layout in a neutral, shadcn-like skin" ;;
        dashboard) echo "KPI cards, expandable findings table, Ctrl+K palette" ;;
        tidy)      echo "one quiet page of rows, every change on one shared scale" ;;
    esac
}

resolve_archive_fmt() {
    local raw="$1" v="${1,,}"
    case "$v" in
        ''|0|n|no|off)
            printf ''
            ;;
        1|y|yes|on|auto)
            if command -v zip >/dev/null 2>&1; then
                printf 'zip'
            elif command -v gzip >/dev/null 2>&1; then
                echo "note: ARCHIVE='$raw' — 'zip' not found on PATH; falling back to tar+gzip (.tar.gz)." >&2
                printf 'tgz'
            else
                echo "note: ARCHIVE='$raw' — neither 'zip' nor 'gzip' found on PATH; falling back to plain tar (.tar)." >&2
                printf 'tar'
            fi
            ;;
        zip)
            command -v zip >/dev/null 2>&1 || {
                echo "error: ARCHIVE=zip requires 'zip' on PATH, which was not found." >&2
                return 1
            }
            printf 'zip'
            ;;
        tgz)
            command -v gzip >/dev/null 2>&1 || {
                echo "error: ARCHIVE=tgz requires 'gzip' on PATH, which was not found." >&2
                return 1
            }
            printf 'tgz'
            ;;
        tar)
            printf 'tar'
            ;;
        *)
            echo "error: ARCHIVE='$raw' must be one of: (empty)/0/N/no/off, 1/Y/yes/on/auto, zip, tgz, tar." >&2
            return 1
            ;;
    esac
}

# archive_report <html> <fmt> — zips/tars <html> as a sibling under reports/,
# named after its own basename (no reports/ prefix inside the archive: the
# tool runs from inside reports/ in a subshell so the entry is the bare
# filename).  Any pre-existing archive of the same name is removed first (so
# zip doesn't "update" into a stale one).  Prints "Archive: reports/<name>.
# <ext>" on success, plus a one-line note when ECHARTS is empty (the archived
# HTML still links the public CDN for charts).  Never fatal to the run: on
# failure it warns on stderr and returns 1 for the caller to turn into exit 4.
archive_report() {
    local html="$1" fmt="$2" file base name ext ok=1
    file="$(basename "$html")"
    base="${file%.html}"
    case "$fmt" in
        zip) ext='zip' ;;
        tgz) ext='tar.gz' ;;
        tar) ext='tar' ;;
        *) return 1 ;;
    esac
    name="$base"
    rm -f "$SCRIPT_DIR/reports/$name.$ext"
    case "$fmt" in
        zip) ( cd "$SCRIPT_DIR/reports" && zip -q "$name.zip" "$file" ) || ok=0 ;;
        tgz) ( cd "$SCRIPT_DIR/reports" && tar -cf - "$file" | gzip -c > "$name.tar.gz" ) || ok=0 ;;
        tar) ( cd "$SCRIPT_DIR/reports" && tar -cf "$name.tar" "$file" ) || ok=0 ;;
    esac
    if [[ "$ok" -eq 1 && -s "$SCRIPT_DIR/reports/$name.$ext" ]]; then
        echo "Archive: reports/$name.$ext"
        if [[ -z "$ECHARTS" ]]; then
            echo "Note: the HTML inside links ECharts from the public CDN;" \
                 "set ECHARTS=vendor/echarts.min.js for a fully offline file."
        fi
        return 0
    fi
    echo "warning: could not create archive reports/$name.$ext" >&2
    return 1
}

# show_result <html> -- the report's own answer on the terminal: its verdict
# sentence, the finding counts and how many prior windows were usable, read
# from the finished file (h1.verdict and the awr-findings JSON block).  Prints
# nothing it cannot find, and never fails the run.  The explorer scores in the
# browser, so its file has neither: say what it holds instead.
show_result() {
    local html="$1" json verdict cards large moderate valid back
    [[ -r "$html" ]] || return 0
    if [[ "$REPORT" == explorer ]]; then
        echo "${BOLD}Loaded:${RST}    up to $HISTORY_DAYS days of AWR, scored when you open the file"
        echo "${BOLD}Compare:${RST}   'Change' at the top of the page picks any other hours or days"
        show_file "$html"
        return 0
    fi
    verdict="$(grep '<h1 class="verdict' "$html" | head -1 \
        | sed -e 's/<[^>]*>//g' -e 's/&times;/x/g' -e 's/&ndash;/-/g' -e 's/&mdash;/-/g' \
              -e "s/&rsquo;/'/g" -e 's/&#39;/'"'"'/g' -e 's/&quot;/"/g' -e 's/&sigma;/ sigma/g' \
              -e 's/&nbsp;/ /g' -e 's/&gt;/>/g' -e 's/&lt;/</g' -e 's/&amp;/\&/g' || true)"
    json="$(awk '/id="awr-findings"/ { p = 1 } p { print } p && /<\/script>/ { exit }' "$html" || true)"
    _num() { printf '%s\n' "$json" | sed -n 's/.*"'"$1"'":\([0-9][0-9]*\).*/\1/p' | head -1; }
    cards="$(_num cards || true)"; large="$(_num large || true)"; moderate="$(_num moderate || true)"
    valid="$(_num valid_prior_windows || true)"; back="$(_num weeks_back || true)"

    [[ -n "$verdict" ]] && echo "${BOLD}Verdict:${RST}   $verdict"
    if [[ -n "$valid" && "$valid" -lt 3 ]]; then
        echo "${BOLD}Findings:${RST}  not scored. $valid of $back prior windows had usable snapshots, 3 are needed."
        echo "           Find a comparison your AWR history can carry:"
        echo "             ./run_awr_trend.sh --check <connect>"
    elif [[ -n "$cards" ]]; then
        echo "${BOLD}Findings:${RST}  $cards ($large large, $moderate moderate), scored against $valid of $back prior windows"
    fi
    show_file "$html"
    return 0
}

# show_file <html> -- the last lines after a run: the file to open.
show_file() {
    local html="$1" n
    echo "${BOLD}Open:${RST}      $html"
    # First report in this checkout: say where the reading guide is.
    n="$(ls "$SCRIPT_DIR"/reports/*.html 2>/dev/null | wc -l | tr -d ' ' || true)"
    if [[ "$n" == 1 ]]; then
        echo "${DIM}It is one HTML file: copy it to your desktop and open it in a browser."
        echo "How to read it: https://davidbudac.github.io/awr_timeline_comparison/start.html#read${RST}"
    fi
    return 0
}

# explain_failure <exit status> -- a failed run prints little: the driver runs
# with TERMOUT OFF, and the exit status is the ORA number mod 256.  Say what
# the common ones mean and point to --check.  The connect string is never
# echoed (this output lands in cron logs).
explain_failure() {
    {
        case "$1" in
            1)   echo "SQL*Plus could not log in (see the ORA- line above), or stopped early." ;;
            174) echo "The run stopped: ORA-00942, a view the report needs is not readable." ;;
            150) echo "The run stopped: ORA-06550, a section did not compile. Nearly always a view it needs is not readable." ;;
            7)   echo "The run stopped: ORA-01031, a privilege is missing." ;;
            *)   echo "The run stopped with SQL*Plus exit status $1; the report is missing or incomplete." ;;
        esac
        echo "To see what is wrong:  ./run_awr_trend.sh --check <connect>"
    } >&2
}

run_report() {
    local CONN="$1" TARGET_END="$2" WIN_HOURS="$3" WEEKS_BACK="$4" TOP_N="$5" \
          INST_NUM="$6" STEP="$7" STEP_UNIT="$8" TEMPLATE="$9" DEBUG="${10}" \
          MARKER_FILE="${11}" PROFILE_DAYS="${12:-$DEF_PROFILE_DAYS}"

    check_oracle_env || return 2

    cd "$SCRIPT_DIR"
    mkdir -p reports

    # Fail fast on the two runtime footguns that otherwise surface as a broken
    # or markerless report only after sqlplus has spun up (F12):
    #   * echarts must be quote-free -- it rides into a "double-quoted" <script
    #     src> and a '~echarts' DEFINE; a " would break both.
    #   * a non-existent marker_file dies mid-run with a bare SP2-0310 and
    #     silently produces a markerless report -- stat it up front instead.
    if [[ "$ECHARTS" == *'"'* ]]; then
        echo "error: ECHARTS ('$ECHARTS') must not contain a double-quote (\")." >&2
        return 2
    fi
    if [[ -n "$MARKER_FILE" && ! -r "$MARKER_FILE" ]]; then
        echo "error: marker_file '$MARKER_FILE' does not exist or is not readable." >&2
        return 2
    fi
    local ARCHIVE_FMT
    ARCHIVE_FMT="$(resolve_archive_fmt "$ARCHIVE")" || return 2
    SQLMON="$(norm_sqlmon "$SQLMON")" || return 2
    DBIDS="$(norm_dbids "$DBIDS")" || return 2
    REPORT="$(norm_report "$REPORT")" || return 2
    DESIGN="$(norm_design "$DESIGN" "$REPORT")" || return 2
    HISTORY_DAYS="$(norm_history_days "$HISTORY_DAYS")" || return 2

    local DRIVER='awr_trend.sql'
    [[ "$REPORT" == explorer ]] && DRIVER='awr_explorer.sql'

    # awr_trend.sql does not DEFINE defaults itself; we set them here and the
    # driver inherits them from this sqlplus session.  We load sql/defaults.sql
    # FIRST as a safety net: it DEFINEs every substitution var to a canonical
    # value, so even if a var is ever omitted from the explicit list below the
    # driver still finds a value instead of blocking on an invisible
    # "Enter value for ...:" prompt (the driver runs under SET TERMOUT OFF, so
    # such a prompt is silent and hangs the run).  The explicit DEFINEs that
    # follow override the defaults with the caller's chosen values.
    # rc is run_report's return value (the configurator tests it, and it is the
    # script's exit status on the positional path), so nothing below may clobber
    # it.  `|| rc=$?`: under set -e a failed run would otherwise end the script
    # here, before the message about DBIDS.
    local rc=0
    sqlplus -S -L "$CONN" <<EOF || rc=$?
@sql/defaults.sql
DEFINE target_end = '${TARGET_END}'
DEFINE win_hours  = ${WIN_HOURS}
DEFINE weeks_back = ${WEEKS_BACK}
DEFINE top_n      = ${TOP_N}
DEFINE inst_num   = ${INST_NUM}
DEFINE dbids      = '${DBIDS}'
DEFINE step       = ${STEP}
DEFINE step_unit  = '${STEP_UNIT}'
DEFINE template   = '${TEMPLATE}'
DEFINE debug      = '${DEBUG}'
DEFINE marker_file = '${MARKER_FILE}'
DEFINE profile_days = ${PROFILE_DAYS}
DEFINE markers = '${MARKERS}'
DEFINE echarts = '${ECHARTS}'
DEFINE sqlmon = '${SQLMON:-Y}'
DEFINE design = '${DESIGN}'
DEFINE history_days = ${HISTORY_DAYS}
@@${DRIVER}
EXIT
EOF

    # Discover the just-generated report once so the inlining step and the
    # archiving step below both operate on the exact same file.
    local newest=''
    [[ "$rc" -eq 0 ]] && newest="$(newest_report)"
    # A DBIDS list that matches no snapshot aborts in the driver with
    # ORA-01722 (exit status 1722 mod 256), which SQL*Plus does not print
    # under TERMOUT OFF.
    if [[ "$rc" -eq 186 && -n "$DBIDS" ]]; then
        echo "error: the run stopped early (ORA-01722).  Most likely no DBID in" \
             "DBIDS='$DBIDS' owns AWR snapshots in this container; check with:" >&2
        echo "  SELECT dbid, COUNT(*) FROM dba_hist_snapshot GROUP BY dbid;" >&2
    fi

    # When the run succeeded and `echarts` is a LOCAL FILE path (not empty,
    # not a URL), inline its bytes into the just-generated report so the HTML
    # is fully self-contained and renders charts offline.  URLs and the
    # empty/CDN default are left exactly as the driver emitted them.  Design
    # tidy uses no ECharts at all.
    if [[ "$rc" -eq 0 && -n "$ECHARTS" && "$DESIGN" != tidy ]] && ! is_url "$ECHARTS"; then
        if [[ -r "$ECHARTS" ]]; then
            [[ -n "$newest" ]] && inline_echarts "$newest" "$ECHARTS"
        else
            echo "warning: ECHARTS file '$ECHARTS' is not readable; the report" \
                 "links to it as a <script src> rather than inlining it." >&2
        fi
    fi

    # Archive the FINAL report (after any ECharts inlining above) when ARCHIVE
    # requested one.  An archiving failure never undoes the successful report
    # -- it just changes the script's exit status to 4 (documented in usage()).
    if [[ "$rc" -eq 0 && -n "$ARCHIVE_FMT" && -n "$newest" ]]; then
        archive_report "$newest" "$ARCHIVE_FMT" || rc=4
    fi

    if [[ -n "$newest" ]]; then
        show_result "$newest"
    elif [[ "$rc" -ne 0 && ! ( "$rc" -eq 186 && -n "$DBIDS" ) ]]; then
        explain_failure "$rc"
    fi

    return "$rc"
}

# ===========================================================================
# Interactive configurator
# ===========================================================================

# shq <value> — render <value> as a single shell token, quoting only when
# necessary, so the printed command is copy-paste-correct.
shq() {
    local s="$1"
    if [[ -z "$s" || "$s" == *[!A-Za-z0-9_@/.:,=+-]* ]]; then
        s="'${s//\'/\'\\\'\'}'"
    fi
    printf '%s' "$s"
}

# Abort cleanly when the user hits Ctrl-D / Ctrl-C at a prompt.
_abort() { printf '\n'; echo 'Configurator aborted; nothing was run.' >&2; exit 130; }

# --- validators: print a hint and return 1 on bad input --------------------
v_nonempty()  { [[ -n "$1" ]] && return 0; echo "  -> a value is required." >&2; return 1; }
v_posint()    { [[ "$1" =~ ^[1-9][0-9]*$ ]] && return 0; echo "  -> enter a positive whole number." >&2; return 1; }
v_nonneg()    { [[ "$1" =~ ^[0-9]+$ ]] && return 0; echo "  -> enter 0 or a positive whole number." >&2; return 1; }
# Positive decimal (> 0): the engine accepts fractional win_hours / step
# (0.25 = a 15-minute window / cadence), so these must not be whole-number-only.
# Requires a valid number shape AND at least one non-zero digit (rejects 0, 0.0).
v_posdec()    { { [[ "$1" =~ ^([0-9]+|[0-9]*\.[0-9]+|[0-9]+\.[0-9]*)$ ]] && [[ "$1" =~ [1-9] ]]; } \
                  && return 0; echo "  -> enter a positive number (e.g. 1, or 0.25 for 15 min)." >&2; return 1; }
v_step_unit() { case "$1" in h|d|w) return 0;; esac; echo "  -> enter h, d or w." >&2; return 1; }
v_cadence()   { [[ "$1" =~ ^[1-4]$ ]] && return 0; echo "  -> enter 1, 2, 3 or 4." >&2; return 1; }
v_design()    { case "$1" in 1|2|3|classic|quiet|dashboard) return 0;; 4|tidy) [[ "$REPORT" == explorer ]] && return 0;; esac; echo "  -> enter one of the numbers above, or a name." >&2; return 1; }
v_report()    { case "$1" in 1|2|classic|explorer) return 0;; esac; echo "  -> enter 1 or 2 (or classic / explorer)." >&2; return 1; }
v_history_days() { norm_history_days "$1" >/dev/null; }
v_dbids()     { norm_dbids "$1" >/dev/null; }
v_target_end() {
    [[ "$1" =~ ^[Aa][Uu][Tt][Oo]$ ]] && return 0
    if [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}$ ]]; then
        # Shape is right; also reject impossible instants (2026-06-31, hour 25).
        # Uses GNU `date -d`; if this box's date can't parse a known-good instant
        # (non-GNU date), skip the calendar check rather than reject valid input.
        if date -d "2000-01-01 00:00" >/dev/null 2>&1 && ! date -d "$1" >/dev/null 2>&1; then
            echo "  -> '$1' is not a real calendar date/time." >&2
            return 1
        fi
        return 0
    fi
    echo "  -> enter AUTO, or a quoted instant like 2026-04-15 09:00." >&2
    return 1
}

# prompt_value <varname> <prompt> <default> [validator]
# Empty input keeps the default.  Loops until the validator passes.
prompt_value() {
    local __var="$1" __msg="$2" __def="$3" __val="${4:-}" __in
    while true; do
        printf '%s' "$__msg"
        [[ -n "$__def" ]] && printf ' %s[%s]%s' "$DIM" "$__def" "$RST"
        printf ': '
        IFS= read -r __in || _abort
        [[ -z "$__in" ]] && __in="$__def"
        if [[ -n "$__val" ]] && ! "$__val" "$__in"; then
            continue
        fi
        printf -v "$__var" '%s' "$__in"
        return 0
    done
}

# prompt_yesno <varname> <prompt> <default Y|N>  -> stores Y or N
prompt_yesno() {
    local __var="$1" __msg="$2" __def="$3" __in
    while true; do
        printf '%s %s[%s]%s: ' "$__msg" "$DIM" "$__def" "$RST"
        IFS= read -r __in || _abort
        [[ -z "$__in" ]] && __in="$__def"
        case "$__in" in
            [Yy]|[Yy][Ee][Ss]|1|[Oo][Nn]|[Tt]|[Tt][Rr][Uu][Ee]) printf -v "$__var" 'Y'; return 0;;
            [Nn]|[Nn][Oo]|0|[Oo][Ff][Ff]|[Ff]|[Ff][Aa][Ll][Ss][Ee]) printf -v "$__var" 'N'; return 0;;
            *) echo "  -> answer y or n." >&2;;
        esac
    done
}

template_desc() {
    case "$1" in
        comprehensive) echo "full curated lists (27 stats, 23 metrics, all waits)";;
        simple)        echo "triage subset (9 stats, 8 metrics, ~10 waits)";;
        dev)           echo "app-developer view (SQL / throughput / contention)";;
        *)             echo "custom template";;
    esac
}

# Sets STEP and STEP_UNIT from a friendly cadence menu.
choose_cadence() {
    local cur=1
    case "$STEP_UNIT" in w) cur=1;; d) cur=2;; h) cur=3;; esac
    [[ "$STEP" != "1" ]] && cur=4
    echo
    echo "${BOLD}Cadence${RST} — spacing between adjacent comparison windows:"
    echo "  1) Weekly   same clock-hour, N prior weeks   (step 1 w, the default)"
    echo "  2) Daily    same clock-hour, N prior days    (step 1 d)"
    echo "  3) Hourly   consecutive hours, straight back (step 1 h)"
    echo "  4) Custom   choose the step count and unit yourself"
    local choice
    prompt_value choice "Choose 1-4" "$cur" v_cadence
    case "$choice" in
        1) STEP=1; STEP_UNIT=w;;
        2) STEP=1; STEP_UNIT=d;;
        3) STEP=1; STEP_UNIT=h;;
        4) prompt_value STEP      "  Step count between windows (fractions ok, e.g. 0.25)" "$STEP" v_posdec
           prompt_value STEP_UNIT "  Step unit (h=hours, d=days, w=weeks)" "$STEP_UNIT" v_step_unit;;
    esac
}

# Sets REPORT (and HISTORY_DAYS for the explorer) from a numbered menu.
choose_report() {
    local cur=1 choice was="$REPORT"
    [[ "$REPORT" == classic ]] && cur=2
    echo "${BOLD}-- Report --${RST}"
    echo "  1) explorer   $(report_desc explorer)"
    echo "  2) classic    $(report_desc classic)"
    prompt_value choice "Choose 1-2" "$cur" v_report
    case "$choice" in
        1|explorer) REPORT=explorer;;
        2|classic)  REPORT=classic;;
    esac
    # a look left at the default follows the report
    [[ "$DESIGN" == "$(def_design "$was")" ]] && DESIGN="$(def_design "$REPORT")"
    if [[ "$REPORT" == explorer ]]; then
        prompt_value HISTORY_DAYS "Days of AWR to load (58 = 8 weeks and 2 days)" "$HISTORY_DAYS" v_history_days
        HISTORY_DAYS="$(norm_history_days "$HISTORY_DAYS")"
        echo "${DIM}The questions below only set what the page opens on; Enter accepts all.${RST}"
    fi
}

# Sets DESIGN from a numbered menu (accepts a number or the name).
choose_design() {
    # tidy is a page of the explorer report only
    local -a looks=(classic quiet dashboard)
    [[ "$REPORT" == explorer ]] && looks=(tidy "${looks[@]}")
    local cur=1 i choice
    echo
    echo "${BOLD}Design${RST} — the report's look (every number is in all of them):"
    for i in "${!looks[@]}"; do
        [[ "${looks[$i]}" == "$DESIGN" ]] && cur=$((i + 1))
        printf '  %d) %-10s %s\n' "$((i + 1))" "${looks[$i]}" "$(design_desc "${looks[$i]}")"
    done
    prompt_value choice "Choose 1-${#looks[@]}" "$cur" v_design
    [[ "$choice" == [1-4] ]] && choice="${looks[$((choice - 1))]}"
    DESIGN="$choice"
}

# Sets TEMPLATE from a numbered menu (accepts a number or the name).
choose_template() {
    echo
    echo "${BOLD}Template${RST} — which metric + wait-event set to render:"
    local i t def_idx=1
    for i in "${!TEMPLATES[@]}"; do
        t="${TEMPLATES[$i]}"
        [[ "$t" == "$TEMPLATE" ]] && def_idx=$((i + 1))
        printf '  %d) %-14s %s%s%s\n' "$((i + 1))" "$t" "$DIM" "$(template_desc "$t")" "$RST"
    done
    local choice
    while true; do
        printf 'Choose 1-%d or a name %s[%d]%s: ' "${#TEMPLATES[@]}" "$DIM" "$def_idx" "$RST"
        IFS= read -r choice || _abort
        [[ -z "$choice" ]] && choice="$def_idx"
        if [[ "$choice" =~ ^[0-9]+$ ]] && [[ "$choice" -ge 1 ]] && [[ "$choice" -le "${#TEMPLATES[@]}" ]]; then
            TEMPLATE="${TEMPLATES[$((choice - 1))]}"; return 0
        fi
        for t in "${TEMPLATES[@]}"; do
            [[ "$choice" == "$t" ]] && { TEMPLATE="$t"; return 0; }
        done
        echo "  -> enter 1-${#TEMPLATES[@]} or one of: ${TEMPLATES[*]}" >&2
    done
}

# Optional marker file.  Blank keeps the current value; '-' or 'none' clears it.
prompt_marker() {
    local in
    while true; do
        printf 'Timeline-marker config file (optional)'
        if [[ -n "$MARKER_FILE" ]]; then
            printf ' %s[%s; "-" to clear]%s' "$DIM" "$MARKER_FILE" "$RST"
        else
            printf ' %s[none]%s' "$DIM" "$RST"
        fi
        printf ': '
        IFS= read -r in || _abort
        [[ -z "$in" ]] && return 0                       # keep current
        case "$in" in
            -|[Nn][Oo][Nn][Ee]) MARKER_FILE=''; return 0;;
        esac
        if [[ ! -f "$in" ]]; then
            echo "  -> note: '$in' not found right now; it must exist before you run." >&2
        fi
        MARKER_FILE="$in"
        return 0
    done
}

# Build the minimal copy-paste ./run_awr_trend.sh command: emit positional
# args up to the last one that differs from its default (connect is always
# present).
build_shell_cmd() {
    local -a vals=("$CONN" "$TARGET_END" "$WIN_HOURS" "$WEEKS_BACK" "$TOP_N" \
                   "$INST_NUM" "$STEP" "$STEP_UNIT" "$TEMPLATE" "$DEBUG" "$MARKER_FILE" "$PROFILE_DAYS")
    local -a defs=("" "$DEF_TARGET_END" "$DEF_WIN_HOURS" "$DEF_WEEKS_BACK" "$DEF_TOP_N" \
                   "$DEF_INST_NUM" "$DEF_STEP" "$DEF_STEP_UNIT" "$DEF_TEMPLATE" "$DEF_DEBUG" "$DEF_MARKER_FILE" \
                   "$DEF_PROFILE_DAYS")
    local last=0 i
    for (( i = 1; i < ${#vals[@]}; i++ )); do
        [[ "${vals[$i]}" != "${defs[$i]}" ]] && last=$i
    done
    # File-free inline markers ride in the MARKERS env var, so prefix the
    # command with a MARKERS='...' assignment when one is set (and no
    # marker_file path overrides it).
    local out=''
    [[ -n "$MARKERS" ]] && out+="MARKERS=$(shq "$MARKERS") "
    [[ -n "$ECHARTS" ]] && out+="ECHARTS=$(shq "$ECHARTS") "
    [[ -n "$ARCHIVE" ]] && out+="ARCHIVE=$(shq "$ARCHIVE") "
    [[ "$SQLMON" == N ]] && out+="SQLMON=N "
    [[ "$DESIGN" != "$(def_design "$REPORT")" ]] && out+="DESIGN=$DESIGN "
    [[ -n "$DBIDS" ]] && out+="DBIDS=$DBIDS "
    [[ "$REPORT" != "$DEF_REPORT" ]] && out+="REPORT=$REPORT "
    [[ "$REPORT" == explorer && "$HISTORY_DAYS" != "$DEF_HISTORY_DAYS" ]] && out+="HISTORY_DAYS=$HISTORY_DAYS "
    out+='./run_awr_trend.sh'
    for (( i = 0; i <= last; i++ )); do
        out+=" $(shq "${vals[$i]}")"
    done
    printf '%s\n' "$out"
}

# Print the pure-SQL*Plus equivalent (no shell wrapper).
build_sqlplus_block() {
    local driver='awr_trend.sql'
    [[ "$REPORT" == explorer ]] && driver='awr_explorer.sql'
    cat <<SQLBLK
sqlplus -S -L $(shq "$CONN") <<'EOF'
-- Load canonical defaults FIRST so every var has a value; the DEFINEs below
-- then override with your chosen values.  Without this, a missing DEFINE makes
-- the driver hang on a silent "Enter value for ...:" prompt (TERMOUT is OFF).
@sql/defaults.sql
DEFINE target_end = '${TARGET_END}'
DEFINE win_hours  = ${WIN_HOURS}
DEFINE weeks_back = ${WEEKS_BACK}
DEFINE top_n      = ${TOP_N}
DEFINE inst_num   = ${INST_NUM}
DEFINE dbids      = '${DBIDS}'
DEFINE step       = ${STEP}
DEFINE step_unit  = '${STEP_UNIT}'
DEFINE template   = '${TEMPLATE}'
DEFINE debug      = '${DEBUG}'
DEFINE marker_file = '${MARKER_FILE}'
DEFINE profile_days = ${PROFILE_DAYS}
DEFINE markers = '${MARKERS}'
DEFINE echarts = '${ECHARTS}'
DEFINE sqlmon = '${SQLMON:-Y}'
DEFINE design = '${DESIGN}'
DEFINE history_days = ${HISTORY_DAYS}
@@${driver}
EXIT
EOF
SQLBLK
    # The pure-SQL*Plus path can't inline a local ECharts file (that step lives
    # in the wrapper), so a local path here just becomes the <script src>.  Flag
    # it so the user isn't surprised the offline report still references a file.
    if [[ -n "$ECHARTS" ]] && ! is_url "$ECHARTS"; then
        echo "# NB: echarts='$ECHARTS' is a local path; the SQL*Plus path links"
        echo "#     to it as a <script src> but does NOT inline it.  Use the shell"
        echo "#     wrapper (block A) for a single self-contained file, or set"
        echo "#     echarts to an http(s) mirror URL here."
    fi
}

# Human-readable "what windows will I get" + AWR-retention nudge.
print_span_hint() {
    local mult=168
    if [[ "$REPORT" == explorer ]]; then
        echo "Loads:     the last ${HISTORY_DAYS} days of AWR (what retention still holds)."
        echo "Opens on:  current window + ${WEEKS_BACK} prior, spaced ${STEP}${STEP_UNIT} apart; change it in the page."
        return 0
    fi
    case "$STEP_UNIT" in h) mult=1;; d) mult=24;; w) mult=168;; esac
    echo "Windows:   current window + ${WEEKS_BACK} prior, spaced ${STEP}${STEP_UNIT} apart."
    # Bash arithmetic is integer-only: a fractional step / win_hours (0.25 =
    # 15 min, both accepted by v_posdec) or a leading zero must never reach
    # $(( )) -- the error would abort the dispatch case and fall through into
    # the positional path.
    if [[ "$STEP" =~ ^[1-9][0-9]*$ && "$WIN_HOURS" =~ ^[1-9][0-9]*$ ]]; then
        local step_hours=$(( STEP * mult ))
        local span_hours=$(( WEEKS_BACK * step_hours + WIN_HOURS ))
        local span_days=$(( span_hours / 24 ))
        local rem_hours=$(( span_hours % 24 ))
        local span_txt="${span_hours} h"
        [[ "$span_days" -gt 0 ]] && span_txt="${span_days} d ${rem_hours} h (${span_hours} h)"
        echo "Span:      reaches back ~${span_txt}; AWR retention must cover it."
        [[ "$span_days" -ge 8 ]] && \
            echo "           ${DIM}(default 19c retention is 8 days — check dba_hist_wr_control.)${RST}"
    else
        echo "Span:      reaches back ${WEEKS_BACK} x ${STEP}${STEP_UNIT} + ${WIN_HOURS} h; AWR retention must cover it."
    fi
    return 0
}

print_summary() {
    echo
    echo "${BOLD}========================  Configuration  ========================${RST}"
    printf '  %-14s %s  %s%s%s\n' 'report' "$REPORT" "$DIM" "$(report_desc "$REPORT")" "$RST"
    [[ "$REPORT" == explorer ]] && printf '  %-14s %s\n' 'history_days' "$HISTORY_DAYS"
    printf '  %-14s %s\n' 'connect'     "$CONN"
    printf '  %-14s %s\n' 'target_end'  "$TARGET_END"
    printf '  %-14s %s h\n' 'win_hours'   "$WIN_HOURS"
    printf '  %-14s %s\n' 'weeks_back'  "$WEEKS_BACK"
    printf '  %-14s %s\n' 'top_n'       "$TOP_N"
    printf '  %-14s %s%s\n' 'inst_num'    "$INST_NUM" "$([[ "$INST_NUM" == 0 ]] && echo '  (aggregate across RAC instances)')"
    printf '  %-14s %s %s\n' 'cadence'     "$STEP" "$STEP_UNIT"
    printf '  %-14s %s  %s%s%s\n' 'template'    "$TEMPLATE" "$DIM" "$(template_desc "$TEMPLATE")" "$RST"
    printf '  %-14s %s\n' 'debug'       "$DEBUG"
    printf '  %-14s %s\n' 'marker_file' "${MARKER_FILE:-(none)}"
    printf '  %-14s %s\n' 'profile_days' "$([[ "$PROFILE_DAYS" == 0 ]] && echo '0  (day profile off)' || echo "$PROFILE_DAYS  (each hour of the last 24 h vs $PROFILE_DAYS prior days)")"
    [[ -n "$MARKERS" ]] && printf '  %-14s %s\n' 'markers' "$MARKERS"
    [[ -n "$ECHARTS" ]] && printf '  %-14s %s\n' 'echarts' "$ECHARTS"
    [[ -n "$ARCHIVE" ]] && printf '  %-14s %s\n' 'archive' "$ARCHIVE"
    printf '  %-14s %s\n' 'sqlmon' "$([[ "$SQLMON" == N ]] && echo 'N  (SQL Monitor section skipped)' || echo 'Y')"
    printf '  %-14s %s  %s%s%s\n' 'design' "$DESIGN" "$DIM" "$(design_desc "$DESIGN")" "$RST"
    [[ -n "$DBIDS" ]] && printf '  %-14s %s\n' 'dbids' "$DBIDS"
    echo "${BOLD}=================================================================${RST}"
    print_span_hint
    echo
    echo "${BOLD}A) Shell wrapper${RST} — copy & paste, or re-run later:"
    echo
    echo "    $(build_shell_cmd)"
    echo
    echo "${BOLD}B) Pure SQL*Plus${RST} — no shell wrapper (e.g. a Windows host).  Paste"
    echo "   the whole block; at a SQL> prompt run @sql/defaults.sql first, then the"
    echo "   DEFINE lines, then the driver on the @@ line (defaults prevent silent var prompts):"
    echo
    build_sqlplus_block | sed 's/^/    /'
    echo
}

# seed_defaults -- working values for the interactive paths from the canonical
# defaults (CONN starts empty / is reused).
seed_defaults() {
    IFS=' ' read -r -a TEMPLATES <<< "$(list_templates)"
    CONN="${CONN:-}"
    TARGET_END="$DEF_TARGET_END"; WIN_HOURS="$DEF_WIN_HOURS"; WEEKS_BACK="$DEF_WEEKS_BACK"
    TOP_N="$DEF_TOP_N"; INST_NUM="$DEF_INST_NUM"; STEP="$DEF_STEP"; STEP_UNIT="$DEF_STEP_UNIT"
    TEMPLATE="$DEF_TEMPLATE"; DEBUG="$DEF_DEBUG"; MARKER_FILE="$DEF_MARKER_FILE"
    PROFILE_DAYS="$DEF_PROFILE_DAYS"
    SQLMON="$(norm_sqlmon "$SQLMON")" || exit 2
    DBIDS="$(norm_dbids "$DBIDS")" || exit 2
    REPORT="$(norm_report "$REPORT")" || exit 2
    DESIGN="$(norm_design "$DESIGN" "$REPORT")" || exit 2
    HISTORY_DAYS="$(norm_history_days "$HISTORY_DAYS")" || exit 2
}

# run_configured -- run the report with the working values.
run_configured() {
    echo
    echo "Running the report$([[ "$DEBUG" == Y ]] && echo ' (one progress line per section)')..."
    run_report "$CONN" "$TARGET_END" "$WIN_HOURS" "$WEEKS_BACK" "$TOP_N" \
               "$INST_NUM" "$STEP" "$STEP_UNIT" "$TEMPLATE" "$DEBUG" "$MARKER_FILE" \
               "$PROFILE_DAYS"
}

configure() {
    seed_defaults
    configure_loop
}

# configure_loop -- every option, starting from the working values.
configure_loop() {
    echo "${BOLD}AWR timeline comparison — interactive configurator${RST}"
    echo "${DIM}Press Enter to accept the [default] shown for each question.  Ctrl-C to abort.${RST}"
    echo

    while true; do
        echo "${BOLD}-- Connection --${RST}"
        echo "${DIM}user/pw@svc, a TNS alias, / for OS auth as an ordinary user, or${RST}"
        echo "${DIM}'/ as sysdba' (quote it) for OS auth as SYSDBA.  Note: a password${RST}"
        echo "${DIM}here ends up in the printed command.${RST}"
        prompt_value CONN "Database connect string" "$CONN" v_nonempty

        echo
        choose_report

        echo
        echo "${BOLD}-- Comparison windows --${RST}"
        echo "${DIM}AUTO ends each report at the prior full hour.  Or pin an explicit end,${RST}"
        echo "${DIM}e.g. 2026-04-15 09:00 (24-hour clock).  Snapped back to the last${RST}"
        echo "${DIM}snapshot at/before it if none exists within 15 min.${RST}"
        prompt_value TARGET_END "Window end (AUTO or 'YYYY-MM-DD HH24:MI')" "$TARGET_END" v_target_end
        echo "${DIM}Fractions allowed: 0.25 = 15 min, 0.5 = 30 min.${RST}"
        prompt_value WIN_HOURS  "Window width in hours" "$WIN_HOURS" v_posdec

        choose_cadence

        echo
        prompt_value WEEKS_BACK "Number of prior windows to compare against" "$WEEKS_BACK" v_posint

        echo
        echo "${BOLD}-- Detail & scope --${RST}"
        prompt_value TOP_N    "Top-N rows per ranking (Top SQL / waits)" "$TOP_N" v_posint
        echo "${DIM}RAC: 0 aggregates across all instances; >0 filters to that instance.${RST}"
        prompt_value INST_NUM "RAC instance number (0 = aggregate)" "$INST_NUM" v_nonneg
        echo "${DIM}Which AWR history: leave empty unless a report's note says it read the wrong one.${RST}"
        prompt_value DBIDS "AWR DBID, or a comma list (empty = automatic)" "$DBIDS" v_dbids
        DBIDS="$(norm_dbids "$DBIDS")"

        choose_template

        echo
        echo "${BOLD}-- Extras --${RST}"
        prompt_yesno DEBUG "Print per-section progress markers to stdout?" "$DEBUG"
        prompt_marker
        prompt_value PROFILE_DAYS "Day profile: score each hour of the last 24 h against how many prior days? (0 = off)" "$PROFILE_DAYS" v_nonneg
        echo "${DIM}SQL Monitor reads DBA_HIST_REPORTS XML, which can take minutes on a busy DB.${RST}"
        prompt_yesno SQLMON "Include the SQL Monitor section?" "$SQLMON"
        choose_design

        print_summary

        local action
        prompt_value action "${BOLD}Now what?${RST} [r]un it / re-[e]dit / [q]uit (keep the commands above)" "r"
        case "$action" in
            [Rr]|[Rr][Uu][Nn])
                local rc=0
                run_configured || rc=$?
                return "$rc"
                ;;
            [Qq]|[Qq][Uu][Ii][Tt])
                echo "Not run.  Re-use either block above whenever you like."
                return 0
                ;;
            *)  # anything else: re-edit (loop), reusing current answers as defaults
                echo
                echo "${DIM}-- editing again; current answers are the new defaults --${RST}"
                ;;
        esac
    done
}

# ===========================================================================
# Preflight and guided start
# ===========================================================================

# preflight <target_end> -- run sql/check/main.sql for $CONN and print it.
# Sets CHECK_STATUS (ready / nohistory / blocked, empty when SQL*Plus failed)
# and CHECK_ARGS (win_hours weeks_back top_n inst_num step step_unit of the
# recommended comparison) from its two '#' lines.
CHECK_STATUS=''
CHECK_ARGS=''
preflight() {
    local out rc=0 line
    CHECK_STATUS=''; CHECK_ARGS=''
    check_oracle_env || return 2
    DBIDS="$(norm_dbids "$DBIDS")" || return 2
    cd "$SCRIPT_DIR"
    out="$(sqlplus -S -L "$CONN" <<EOF
@sql/defaults.sql
DEFINE target_end = '$1'
DEFINE dbids = '${DBIDS}'
@sql/check/main.sql
EXIT
EOF
)" || rc=$?
    while IFS= read -r line; do
        case "$line" in
            '#status '*) CHECK_STATUS="${line#'#status '}" ;;
            '#args '*)   CHECK_ARGS="${line#'#args '}" ;;
            *)           printf '%s\n' "$line" ;;
        esac
    done <<< "$out"
    if [[ "$rc" -ne 0 || -z "$CHECK_STATUS" ]]; then
        echo
        case "$out" in
            *ORA-01017*) echo "  Wrong user or password. For OS authentication as SYSDBA, quote it: '/ as sysdba'" ;;
            *ORA-12154*) echo "  The name after @ is not in tnsnames.ora. Try user/pw@//host:1521/service" ;;
            *ORA-12514*) echo "  The listener does not know this service. On the database host, see: lsnrctl services" ;;
            *ORA-12541*|*ORA-12170*|*ORA-12543*) echo "  No listener answers at that host and port." ;;
            *ORA-12162*|*ORA-01034*) echo "  No instance: is ORACLE_SID set, and is the database open?" ;;
            *ORA-28000*) echo "  The account is locked." ;;
            *) echo "  The check itself stopped (SQL*Plus exit status $rc)." ;;
        esac
        return 1
    fi
    [[ "$CHECK_STATUS" == ready ]]
}

# use_check_args -- the recommended comparison into the working values.
use_check_args() {
    read -r WIN_HOURS WEEKS_BACK TOP_N INST_NUM STEP STEP_UNIT <<< "$CHECK_ARGS"
}

# offer_run -- print the command for the working values; at a terminal, ask
# whether to run it.  [e] opens the full configurator on the same values.
offer_run() {
    local action
    echo
    echo "    $(build_shell_cmd)"
    echo
    [[ -t 0 && -t 1 ]] || return 0
    prompt_value action "[r]un it, [e]dit every option, or [q]uit" "r"
    case "$action" in
        [Rr]|[Rr][Uu][Nn]|[Yy]|[Yy][Ee][Ss]) run_configured ;;
        [Ee]|[Ee][Dd][Ii][Tt]) echo; configure_loop ;;
        *) echo "Not run." ;;
    esac
}

# check_command <connect> [target_end] -- ./run_awr_trend.sh --check
check_command() {
    seed_defaults
    CONN="${1:-}"; TARGET_END="${2:-$DEF_TARGET_END}"
    if [[ -z "$CONN" ]]; then
        if [[ -t 0 && -t 1 ]]; then
            prompt_value CONN "Database connect string (user/pw@svc, or / as sysdba)" "" v_nonempty
        else
            echo "usage: ./run_awr_trend.sh --check <connect> [target_end]" >&2
            return 2
        fi
    fi
    v_target_end "$TARGET_END" || return 2
    local rc=0
    preflight "$TARGET_END" || rc=1
    # For tui/awr_tui.sh: the two machine-readable lines instead of the
    # command, which holds the connect string.
    if [[ "${CHECK_LINES:-}" == 1 ]]; then
        [[ -z "$CHECK_ARGS" ]] || echo "#args $CHECK_ARGS"
        [[ -z "$CHECK_STATUS" ]] || echo "#status $CHECK_STATUS"
        return "$rc"
    fi
    [[ "$rc" -eq 0 ]] || return 1
    use_check_args
    offer_run
}

# start_menu -- what you get with no arguments at a terminal: a question to
# pick instead of twelve options.  Every choice ends in offer_run, so the
# command it stands for is always shown before anything runs.
start_menu() {
    local choice when label days now then
    seed_defaults
    cat <<MENU
${BOLD}AWR timeline comparison${RST}
Compares one window of your database with the same window on earlier weeks,
days or hours, scores what moved, and writes one HTML report. It only reads.
The page opens on the comparison you pick here; you can change it there.

${BOLD}What do you want to know?${RST}
  1) Is the last hour normal?         checks the database first, then picks
                                      the comparison its history can carry
  2) Was last night's batch normal?   the same hours on the 7 days before
  3) What did a release change?       days before and after, release marked
  4) What just went wrong?            the last hour against the 8 before it
  5) Which hour of the day changed?   all 24 hours against the 7 days before

  6) Set every option myself
  7) Only check the connection, grants and AWR history
MENU
    v_menu() { [[ "$1" =~ ^[1-7]$ ]] && return 0; echo "  -> enter a number from 1 to 7." >&2; return 1; }
    v_when() {
        [[ "$1" =~ ^[Aa][Uu][Tt][Oo]$ ]] && { echo "  -> a time, like 2026-04-15 09:00." >&2; return 1; }
        v_target_end "$1"
    }
    v_label() { [[ -n "$1" && "$1" != *[\'\|\~\&\;\"]* ]] && return 0; echo "  -> a short label without quotes, | ; & or a tilde." >&2; return 1; }
    prompt_value choice "Choose 1-7" "1" v_menu
    echo
    if [[ "$choice" == 6 ]]; then configure_loop; return; fi

    echo "${DIM}user/pw@svc, /@tns_alias (wallet), or / as sysdba on the database host.${RST}"
    prompt_value CONN "Database connect string" "$CONN" v_nonempty
    case "$choice" in
        1)  preflight AUTO || return 1
            use_check_args ;;
        2)  prompt_value TARGET_END "When did the batch end?" "$(date '+%Y-%m-%d') 06:00" v_when
            prompt_value WIN_HOURS "How many hours did it run?" "2" v_posdec
            WEEKS_BACK=7; STEP=1; STEP_UNIT=d ;;
        3)  prompt_value when "When was the release? (YYYY-MM-DD HH:MM)" "$(date '+%Y-%m-%d') 00:00" v_when
            prompt_value label "What to call it on the charts" "Release" v_label
            MARKERS="$when|$label"
            # At least 5 days before the release; 7 when this box's date
            # cannot do the arithmetic (non-GNU).
            days=2
            if date -d "2000-01-01 00:00" >/dev/null 2>&1 && then="$(date -d "$when" '+%s')"; then
                now="$(date '+%s')"
                days=$(( (now - then) / 86400 + 1 ))
                [[ "$days" -lt 0 ]] && days=0
            fi
            WEEKS_BACK=$(( days + 5 )); STEP=1; STEP_UNIT=d ;;
        4)  WEEKS_BACK=8; STEP=1; STEP_UNIT=h ;;
        5)  WEEKS_BACK=7; STEP=1; STEP_UNIT=d; PROFILE_DAYS=7 ;;
        7)  preflight AUTO || return 1
            use_check_args ;;
    esac
    offer_run
}

# ===========================================================================
# Dispatch
# ===========================================================================
case "${1:-}" in
    -c|--configure|-i|--interactive|configure)
        configure
        exit $?
        ;;
    --check|check)
        check_command "${2:-}" "${3:-}"
        exit $?
        ;;
    -h|--help)
        usage
        exit 0
        ;;
    '')
        # No arguments: the guided start at an interactive terminal,
        # otherwise print usage and exit 1.
        if [[ -t 0 && -t 1 ]]; then
            start_menu
            exit $?
        fi
        usage
        exit 1
        ;;
esac

# ---- positional (non-interactive) path -------------------------------------
CONN="$1"
TARGET_END="${2:-$DEF_TARGET_END}"
WIN_HOURS="${3:-$DEF_WIN_HOURS}"
WEEKS_BACK="${4:-$DEF_WEEKS_BACK}"
TOP_N="${5:-$DEF_TOP_N}"
INST_NUM="${6:-$DEF_INST_NUM}"
STEP="${7:-$DEF_STEP}"
STEP_UNIT="${8:-$DEF_STEP_UNIT}"
TEMPLATE="${9:-$DEF_TEMPLATE}"
DEBUG="${10:-$DEF_DEBUG}"
MARKER_FILE="${11:-$DEF_MARKER_FILE}"
PROFILE_DAYS="${12:-$DEF_PROFILE_DAYS}"

# ---- validate the positional args before building the heredoc --------------
# Numerics are interpolated UNQUOTED into the DEFINE block and the string values
# go into single-quoted DEFINEs, so a stray word, an embedded single quote, or a
# newline would either abort the driver or inject raw SQL*Plus lines (e.g. a
# HOST command).  The configurator loops on bad input; the positional path has
# no human in the loop, so it must fail fast with a message naming the argument
# (F9).  Reuse the same v_* validators the configurator uses.
_pos_die() { echo "error: argument '$1' = $(printf %q "$2") is invalid -- $3" >&2; exit 2; }
_pos_clean() {  # reject newline / single-quote in a heredoc-bound string arg
    case "$2" in *"'"*) _pos_die "$1" "$2" "must not contain a single quote";; esac
    case "$2" in *$'\n'*) _pos_die "$1" "$2" "must not contain a newline";; esac
}
# The connect string holds a password: validate it like _pos_clean does, but
# never echo it.
case "$CONN" in *"'"*)  _pos_die connect '<hidden>' "must not contain a single quote";; esac
case "$CONN" in *$'\n'*) _pos_die connect '<hidden>' "must not contain a newline";; esac
_pos_clean target_end  "$TARGET_END"
_pos_clean step_unit   "$STEP_UNIT"
_pos_clean template    "$TEMPLATE"
_pos_clean debug       "$DEBUG"
_pos_clean marker_file "$MARKER_FILE"

[[ -n "$CONN" ]]                       || _pos_die connect     "$CONN"       "a connect string is required"
v_target_end "$TARGET_END" 2>/dev/null || _pos_die target_end  "$TARGET_END" "use AUTO or a real 'YYYY-MM-DD HH24:MI' instant"
v_posdec    "$WIN_HOURS"   2>/dev/null || _pos_die win_hours   "$WIN_HOURS"  "a positive number of hours (e.g. 1 or 0.25)"
v_posint    "$WEEKS_BACK"  2>/dev/null || _pos_die weeks_back  "$WEEKS_BACK" "a positive whole number"
v_posint    "$TOP_N"       2>/dev/null || _pos_die top_n       "$TOP_N"      "a positive whole number"
v_nonneg    "$INST_NUM"    2>/dev/null || _pos_die inst_num    "$INST_NUM"   "0 (aggregate) or a positive instance number"
v_posdec    "$STEP"        2>/dev/null || _pos_die step        "$STEP"       "a positive number"
v_step_unit "$STEP_UNIT"   2>/dev/null || _pos_die step_unit   "$STEP_UNIT"  "one of h, d, w"
v_nonneg    "$PROFILE_DAYS" 2>/dev/null || _pos_die profile_days "$PROFILE_DAYS" "0 (off) or a positive number of prior days"

run_report "$CONN" "$TARGET_END" "$WIN_HOURS" "$WEEKS_BACK" "$TOP_N" \
           "$INST_NUM" "$STEP" "$STEP_UNIT" "$TEMPLATE" "$DEBUG" "$MARKER_FILE" \
           "$PROFILE_DAYS"

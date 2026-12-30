#!/usr/bin/env bash
#
# Fleet report: one lean, offline-complete HTML report across many databases.
#
# Runs sql/fleet's lean per-DB extract (awr_fleet_extract.sql) against every
# alias in a fleet.conf file, in parallel, then stitches the per-DB HTML
# fragments it spools into a single combined report — worst database first.
# Companion to run_awr_trend.sh (the single-DB, full-detail tool); see
# CONTRIBUTING.md for the fragment/sentinel/FLEET-COUNTS contract this script and
# sql/fleet/*.sql agree on.
#
# Usage:
#   ./run_awr_fleet.sh <fleet.conf> [target_end] [win_hours] [weeks_back] \
#                      [top_n] [step] [step_unit]
#   ./run_awr_fleet.sh --assemble <workdir>   # re-run just the assembler
#                                              # (debugging: sentinel/
#                                              # truncation/score checks
#                                              # without re-querying any DB)
#   ./run_awr_fleet.sh --help
#
# inst_num is not a fleet parameter: every DB is queried with inst_num=0
# (aggregate across RAC) — a fleet triage pass has no business drilling into
# one instance.
#
# Optional per-DB detailed reports: a fleet.conf line may carry a third field,
# "alias|connect|detail", flagging that DB for a FULL single-DB report
# (awr_trend.sql) generated in the same run and linked from that DB's row in
# the fleet report (see FLEET_DETAIL* below to force/disable this fleet-wide,
# or to tune the detailed run).
#
# Environment variables:
#   FLEET_PAR        max concurrent per-DB sqlplus runs           [4]
#   FLEET_TIMEOUT    per-DB wall-clock limit in seconds, enforced  [900]
#                    via `timeout`/`gtimeout` if either is on PATH;
#                    otherwise a one-time warning is printed and
#                    runs are unbounded.
#   FLEET_TEMPLATE   sql/lib/templates/<name> to use per DB        [fleet]
#   FLEET_KEEP_WORK  1 = never delete the per-run workdir under
#                    reports/fleet_work_<run_id>/, even when every
#                    DB succeeded                                  [0]
#   FLEET_QUIET      1 = silence the timestamped run narration
#                    (per-DB start/finish lines + phase timings on
#                    stderr); the stdout summary + "Report:" line
#                    and all warnings still print                  [0]
#   MARKERS          inline fleet-wide timeline markers, one string,
#                    "WHEN|LABEL;;WHEN|LABEL" (WHEN='YYYY-MM-DD HH:MM')
#   MARKER_FILE      a file of "WHEN|LABEL" lines; wins over MARKERS
#   FLEET_DETAIL     all = force a detailed report for every DB, none =
#                    disable detailed reports fleet-wide, empty = honor
#                    each fleet.conf line's own |detail flag           []
#   FLEET_DETAIL_TIMEOUT   per-DB wall-clock limit (seconds) for the
#                          detailed run, same timeout/gtimeout mechanism
#                          as FLEET_TIMEOUT; 0 = no limit            [3600]
#   FLEET_DETAIL_TEMPLATE  awr_trend.sql template for the detailed run
#                                                            [comprehensive]
#   FLEET_DETAIL_DESIGN    the detailed report's look: classic | quiet |
#                          dashboard (awr_trend.sql's `design` var)  [classic]
#   FLEET_DETAIL_SQLMON    Y | N: N skips the detailed report's SQL Monitor
#                          section (awr_trend.sql's `sqlmon` var); falls
#                          back to SQLMON when unset                     [Y]
#   FLEET_DETAIL_ECHARTS   passed to the single-DB report's `echarts` var;
#                          empty (default) = inline vendor/echarts.min.js
#                          for a fully offline detailed report (falls back
#                          to the public CDN, with a warning, if that file
#                          is missing); 'cdn' = force the public CDN (the
#                          pre-this-feature empty-value behavior); http(s)
#                          URL = internal mirror; any other local file path
#                          = inlined into the detailed report            []
#   FLEET_PROFILE_DAYS  0 (default) = off; N > 0 adds a "Day profile" band
#                       to every DB's detail row -- each hour of the 24 h
#                       ending at target_end scored against the same hour
#                       on the N prior days (inline-SVG heatmap) -- and
#                       passes profile_days=N into the detailed reports.
#                       Informational: never changes a row's score.     [0]
#   FLEET_ARCHIVE    also zip/tar the ENTIRE per-run output folder
#                    (reports/awr_fleet_<ts>_run<id>/, index.html + every
#                    detail_<alias>.html) as a sibling archive.  Same
#                    value semantics as the single-DB ARCHIVE var: empty/
#                    0/N/no/off = disabled (default); 1/Y/yes/on/auto =
#                    auto-pick zip, else tar+gzip, else plain tar; zip /
#                    tgz / tar force that format (error if the required
#                    tool isn't on PATH).  The folder itself is the
#                    archive's single top-level entry.  Applied after
#                    both a live run and `--assemble`                   []
#
# Examples:
#   ./run_awr_fleet.sh fleet.conf
#   ./run_awr_fleet.sh fleet.conf AUTO 1 4 10 1 h
#   FLEET_PAR=8 FLEET_TIMEOUT=300 ./run_awr_fleet.sh fleet.conf
#   ./run_awr_fleet.sh --assemble reports/fleet_work_20260714120000123
#   # Force a detailed report for every DB, using the app-developer template:
#   FLEET_DETAIL=all FLEET_DETAIL_TEMPLATE=dev ./run_awr_fleet.sh fleet.conf
#   # Also zip the whole run folder alongside it:
#   FLEET_ARCHIVE=zip ./run_awr_fleet.sh fleet.conf
#
# Exit codes:
#   0   report written, at least one DB reported OK
#   2   usage error, a bad fleet.conf / argument, or sqlplus not on PATH
#       (nothing run)
#   3   report written, but every DB failed (unreachable/truncated/error)
#   4   report written (>=1 DB OK), but FLEET_ARCHIVE was requested and
#       archiving the run folder failed
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# ---- canonical defaults (kept in sync with sql/fleet/defaults.sql) ---------
DEF_TARGET_END='AUTO'
DEF_WIN_HOURS='1'
DEF_WEEKS_BACK='4'
DEF_TOP_N='10'
DEF_STEP='1'
DEF_STEP_UNIT='w'

# ---- fleet report version ---------------------------------------------------
FLEET_VERSION='0.7.0'

# ---- fleet-specific env vars ------------------------------------------------
FLEET_PAR="${FLEET_PAR:-4}"
FLEET_TIMEOUT="${FLEET_TIMEOUT:-900}"
FLEET_TEMPLATE="${FLEET_TEMPLATE:-fleet}"
FLEET_KEEP_WORK="${FLEET_KEEP_WORK:-0}"
# FLEET_QUIET=1 silences the timestamped run narration (per-DB start/finish
# lines, phase timings) that otherwise streams to stderr; the machine-readable
# per-DB summary + "Report: <path>" on stdout and all warnings are unaffected.
FLEET_QUIET="${FLEET_QUIET:-0}"
# FLEET_ARCHIVE: also zip/tar the entire per-run output folder (see the
# header comment above for full value semantics).  Empty/disabled by
# default -- byte-identical behaviour to before this var existed.
FLEET_ARCHIVE="${FLEET_ARCHIVE:-}"

# ---- optional per-DB detailed (full single-DB) report -----------------------
# FLEET_DETAIL: '' = honor each fleet.conf line's own "|detail" flag (default),
# 'all' forces a detailed run for every alias, 'none' disables it fleet-wide.
# Applied to the parsed per-alias DETAILS[] array in parse_conf() so every
# downstream consumer (manifest, run_one_db, the assembler) sees only the
# effective flag.
FLEET_DETAIL="${FLEET_DETAIL:-}"
FLEET_DETAIL_TIMEOUT="${FLEET_DETAIL_TIMEOUT:-3600}"
FLEET_DETAIL_TEMPLATE="${FLEET_DETAIL_TEMPLATE:-comprehensive}"
FLEET_DETAIL_DESIGN="${FLEET_DETAIL_DESIGN:-classic}"
FLEET_DETAIL_SQLMON="${FLEET_DETAIL_SQLMON:-${SQLMON:-Y}}"
FLEET_DETAIL_ECHARTS="${FLEET_DETAIL_ECHARTS:-}"

# ---- optional Day profile band (sql/fleet/06_day_profile.sql) --------------
# Rides UNQUOTED into the `profile_days` DEFINE of both the extract and the
# detailed run, so it must be a plain non-negative integer.  0 = off (every
# fragment byte-identical to a run without the feature).
FLEET_PROFILE_DAYS="${FLEET_PROFILE_DAYS:-0}"

# ---- fleet-wide timeline markers (wrapper-owned; the extract SQL never sees
#      them). MARKER_FILE (a file of "WHEN|LABEL" lines) wins over MARKERS
#      (an inline "WHEN|LABEL;;WHEN|LABEL" list, same format as the single-DB
#      `markers` var). Parsed + sanitized by parse_markers into MK_WHEN[] /
#      MK_LABEL[], persisted to the workdir, emitted at assembly time as
#      window.FLEET_MARKERS + the masthead marker legend, and positioned in
#      each DB's report-span ASH timeline by js_fleet_charts.plsql.
MARKERS="${MARKERS:-}"
MARKER_FILE="${MARKER_FILE:-}"

[[ "$FLEET_PAR" =~ ^[1-9][0-9]*$ ]] || {
    echo "error: FLEET_PAR must be a positive integer (got '$FLEET_PAR')" >&2; exit 2; }
[[ "$FLEET_TIMEOUT" =~ ^[1-9][0-9]*$ ]] || {
    echo "error: FLEET_TIMEOUT must be a positive integer (got '$FLEET_TIMEOUT')" >&2; exit 2; }
[[ "$FLEET_KEEP_WORK" =~ ^[01]$ ]] || {
    echo "error: FLEET_KEEP_WORK must be 0 or 1 (got '$FLEET_KEEP_WORK')" >&2; exit 2; }
[[ "$FLEET_QUIET" =~ ^[01]$ ]] || {
    echo "error: FLEET_QUIET must be 0 or 1 (got '$FLEET_QUIET')" >&2; exit 2; }
case "${FLEET_DETAIL,,}" in
    ''|all|none) : ;;
    *) echo "error: FLEET_DETAIL must be 'all', 'none', or empty (got '$FLEET_DETAIL')" >&2; exit 2 ;;
esac
[[ "$FLEET_DETAIL_TIMEOUT" =~ ^[0-9]+$ ]] || {
    echo "error: FLEET_DETAIL_TIMEOUT must be a non-negative integer, 0 = no limit (got '$FLEET_DETAIL_TIMEOUT')" >&2; exit 2; }
[[ "$FLEET_PROFILE_DAYS" =~ ^[0-9]+$ ]] || {
    echo "error: FLEET_PROFILE_DAYS must be a non-negative integer, 0 = no day profile (got '$FLEET_PROFILE_DAYS')" >&2; exit 2; }
# FLEET_DETAIL_TEMPLATE rides into a single-quoted DEFINE in run_one_detail's
# heredoc (same footgun as FLEET_TEMPLATE / _pos_clean elsewhere in this file).
case "$FLEET_DETAIL_TEMPLATE" in
    *"'"*|*$'\n'*|*$'\t'*)
        echo "error: FLEET_DETAIL_TEMPLATE must not contain a single quote, newline, or tab (got '$FLEET_DETAIL_TEMPLATE')" >&2
        exit 2 ;;
esac
# FLEET_DETAIL_DESIGN rides into the detailed run's `design` DEFINE; the same
# names (and short forms) as run_awr_trend.sh's DESIGN, normalised here so a
# typo fails before any DB is queried rather than aborting every detail run.
case "${FLEET_DETAIL_DESIGN,,}" in
    classic)          FLEET_DETAIL_DESIGN=classic ;;
    quiet|a)          FLEET_DETAIL_DESIGN=quiet ;;
    dashboard|dash|c) FLEET_DETAIL_DESIGN=dashboard ;;
    *) echo "error: FLEET_DETAIL_DESIGN must be classic, quiet or dashboard (got '$FLEET_DETAIL_DESIGN')" >&2; exit 2 ;;
esac
# FLEET_DETAIL_SQLMON rides into the detailed run's `sqlmon` DEFINE (the same
# falsy forms awr_trend.sql accepts); normalised to Y / N so a typo fails
# before any DB is queried.  It does not touch the fleet's own always-on
# SQL Monitor band (sql/fleet/06b_sqlmon.sql).
case "${FLEET_DETAIL_SQLMON,,}" in
    y|yes|1|on|true|t)  FLEET_DETAIL_SQLMON=Y ;;
    n|no|0|off|false|f) FLEET_DETAIL_SQLMON=N ;;
    *) echo "error: FLEET_DETAIL_SQLMON must be Y or N (got '$FLEET_DETAIL_SQLMON')" >&2; exit 2 ;;
esac
# FLEET_DETAIL_ECHARTS rides into a double-quoted <script src> AND a single-
# quoted DEFINE (see run_awr_trend.sh's ECHARTS validation for the <script
# src> half of this); either quote character would break one of the two.
case "$FLEET_DETAIL_ECHARTS" in
    *'"'*|*"'"*)
        echo "error: FLEET_DETAIL_ECHARTS must not contain a double quote (\") or single quote (') (got '$FLEET_DETAIL_ECHARTS')" >&2
        exit 2 ;;
esac
# FLEET_ARCHIVE shape-only check (same enumerated set as the single-DB
# ARCHIVE var); done here, up front with the other env-var checks, so a typo
# is caught before anything runs.  The deeper tool-availability check (does
# the chosen/auto-picked format actually have zip/gzip on PATH) happens later
# via resolve_fleet_archive_fmt, once per invocation, right before it's used
# (both the --assemble and the live-run dispatch paths) -- doing it here too
# would print its fallback "note:" even for a plain --help.
case "${FLEET_ARCHIVE,,}" in
    ''|0|n|no|off|1|y|yes|on|auto|zip|tgz|tar) : ;;
    *) echo "error: FLEET_ARCHIVE must be one of: (empty)/0/N/no/off, 1/Y/yes/on/auto, zip, tgz, tar (got '$FLEET_ARCHIVE')" >&2
       exit 2 ;;
esac

# ---- optional terminal styling (degrades to plain text) --------------------
# Same guarded pattern as run_awr_trend.sh: a missing terminfo cap (e.g. `tput
# dim` on some AIX types) must never be fatal under set -e -- see that
# script's header comment for the full rationale.
if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && tput sgr0 >/dev/null 2>&1; then
    BOLD="$(tput bold 2>/dev/null || true)"
    RST="$(tput sgr0 2>/dev/null || true)"
else
    BOLD=''; RST=''
fi

# ---- run narration (verbose progress + timing) -----------------------------
# `say` prints a wall-clock-stamped progress line to stderr so stdout keeps
# carrying only the machine-readable per-DB summary + "Report: <path>" line
# (still cleanly pipeable).  Silenced by FLEET_QUIET=1.  Durations are measured
# with bash's builtin $SECONDS (seconds since shell start, inherited correctly
# by the per-DB background subshells) rather than `date +%s` -- older AIX
# `date` lacks %s, exactly the kind of GNU-ism CONTRIBUTING.md warns about -- while
# the HH:MM:SS stamp uses a plain, portable strftime `date`.
say() {
    [[ "$FLEET_QUIET" == 1 ]] && return 0
    printf '%s[%s]%s %s\n' "$BOLD" "$(date '+%H:%M:%S')" "$RST" "$*" >&2
}
# fmt_dur <whole-seconds> -> "Ns" under a minute, else "Mm SSs".
fmt_dur() {
    local s="$1"
    [[ "$s" =~ ^[0-9]+$ ]] || { printf '%ss' "$s"; return; }
    if [[ "$s" -ge 60 ]]; then printf '%dm %02ds' "$((s / 60))" "$((s % 60))"
    else printf '%ds' "$s"; fi
}

usage() {
    cat <<USAGE
${BOLD}AWR fleet report${RST} v${FLEET_VERSION} — one combined report across many databases

Usage:
  ./run_awr_fleet.sh <fleet.conf> [target_end] [win_hours] [weeks_back] \\
                     [top_n] [step] [step_unit]
  ./run_awr_fleet.sh --assemble <workdir>   re-run just the assembler
  ./run_awr_fleet.sh --help                 this help

Positional arguments (all but <fleet.conf> are optional, left to right):
  fleet.conf    "alias|connect[|detail]" per line -- see fleet.conf.example
                                                                   (required)
  target_end    AUTO = prior full hour, or 'YYYY-MM-DD HH24:MI'  [${DEF_TARGET_END}]
                (per DB, snapped back to its last snapshot at/before it if
                none exists within 15 min)
  win_hours     width of each compared window, in hours          [${DEF_WIN_HOURS}]
  weeks_back    number of prior windows to compare against       [${DEF_WEEKS_BACK}]
  top_n         Top-N rows per Top-SQL ranking                   [${DEF_TOP_N}]
  step          cadence count between adjacent windows           [${DEF_STEP}]
  step_unit     cadence unit: h (hours), d (days), w (weeks)     [${DEF_STEP_UNIT}]

Environment variables:
  FLEET_PAR        max concurrent per-DB sqlplus runs                    [4]
  FLEET_TIMEOUT    per-DB wall-clock limit in seconds (needs timeout/
                   gtimeout on PATH; otherwise unbounded, warned once)  [900]
  FLEET_TEMPLATE   sql/lib/templates/<name> to use per DB           [fleet]
  FLEET_KEEP_WORK  1 = keep the workdir even when every DB succeeded   [0]
  FLEET_QUIET      1 = silence timestamped progress narration; the
                   stdout summary + "Report:" line still print          [0]
  MARKERS          inline timeline markers "WHEN|LABEL;;WHEN|LABEL"
                   (WHEN = 'YYYY-MM-DD HH:MM'); drawn on every DB's
                   report-span ASH timeline, and in the masthead legend
  MARKER_FILE      a file of "WHEN|LABEL" lines; wins over MARKERS
  FLEET_DETAIL     all|none|'' -- force/disable/honor-per-line the
                   optional full single-DB detailed report              []
  FLEET_DETAIL_TIMEOUT   per-DB detailed-run wall-clock limit, seconds;
                         0 = no limit                               [3600]
  FLEET_DETAIL_TEMPLATE  awr_trend.sql template for the detailed run
                                                          [comprehensive]
  FLEET_DETAIL_DESIGN    the detailed report's look: classic, quiet or
                         dashboard                               [classic]
  FLEET_DETAIL_SQLMON    N = skip the detailed report's SQL Monitor
                         section; unset = SQLMON, else Y               [Y]
  FLEET_DETAIL_ECHARTS   echarts source for the detailed report; empty
                         (default) = inline vendor/echarts.min.js (fully
                         offline; falls back to CDN with a warning if
                         missing), 'cdn' = force the public CDN, http(s)
                         URL = mirror, local path = inlined             []
  FLEET_PROFILE_DAYS  N > 0 adds a "Day profile" band per DB (each hour of
                      the last 24 h vs the same hour on the N prior days,
                      heatmap) and profile_days=N to detailed reports;
                      0 = off.  Never affects the score               [0]
  FLEET_ARCHIVE    also zip/tar the ENTIRE per-run output folder (the
                   report folder itself as the archive's one top-level
                   entry).  Empty/0/N/no/off (default) = disabled; 1/Y/
                   yes/on/auto = auto-pick zip, else tar+gzip, else plain
                   tar; zip / tgz / tar force that format (error if the
                   required tool isn't on PATH).  Applied after both a
                   live run and --assemble                              []

Score shown per DB in the report: 10*critical + 3*warning + min(25, top-SQL
points); an unreachable/truncated DB scores as an error row (sorts first).
Rows are collapsed by default -- click a row to expand its detail panel.
A DB flagged "|detail" in fleet.conf (or forced via FLEET_DETAIL=all) also
gets a full single-DB report (awr_trend.sql) generated alongside the fleet
report and linked from that DB's row.

Exit codes: 0 = report written, >=1 DB OK; 2 = usage/config error or sqlplus
not on PATH (nothing run); 3 = report written but every DB failed; 4 = report written (>=1 DB
OK) but FLEET_ARCHIVE was requested and archiving the run folder failed.
USAGE
}

# ---------------------------------------------------------------------------
# Validators / sanitizers copied from run_awr_trend.sh (that file dispatches
# at parse time so it cannot be `source`d) -- see run_awr_trend.sh:289-313 for
# v_target_end/v_posdec/v_posint/v_step_unit, and run_awr_trend.sh:662-688 for
# the _pos_clean/_pos_die pattern.  Kept byte-for-byte identical in behaviour
# except _pos_clean here also rejects a literal tab, because a conf field
# flows into this script's own tab-delimited manifest.tsv (run_awr_trend.sh
# has no equivalent file, so it never needed that check).
# ---------------------------------------------------------------------------
v_nonempty()  { [[ -n "$1" ]] && return 0; echo "  -> a value is required." >&2; return 1; }
v_posint()    { [[ "$1" =~ ^[1-9][0-9]*$ ]] && return 0; echo "  -> enter a positive whole number." >&2; return 1; }
v_posdec()    { { [[ "$1" =~ ^([0-9]+|[0-9]*\.[0-9]+|[0-9]+\.[0-9]*)$ ]] && [[ "$1" =~ [1-9] ]]; } \
                  && return 0; echo "  -> enter a positive number (e.g. 1, or 0.25 for 15 min)." >&2; return 1; }
v_step_unit() { case "$1" in h|d|w) return 0;; esac; echo "  -> enter h, d or w." >&2; return 1; }
v_target_end() {
    [[ "$1" =~ ^[Aa][Uu][Tt][Oo]$ ]] && return 0
    if [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}$ ]]; then
        if date -d "2000-01-01 00:00" >/dev/null 2>&1 && ! date -d "$1" >/dev/null 2>&1; then
            echo "  -> '$1' is not a real calendar date/time." >&2
            return 1
        fi
        return 0
    fi
    echo "  -> enter AUTO, or a quoted instant like 2026-04-15 09:00." >&2
    return 1
}

_pos_die() { echo "error: argument '$1' = $(printf %q "$2") is invalid -- $3" >&2; exit 2; }
_pos_clean() {  # reject newline / single-quote / tab in a heredoc-bound string arg
    case "$2" in *"'"*) _pos_die "$1" "$2" "must not contain a single quote";; esac
    case "$2" in *$'\n'*) _pos_die "$1" "$2" "must not contain a newline";; esac
    case "$2" in *$'\t'*) _pos_die "$1" "$2" "must not contain a tab";; esac
}
# _pos_clean_conn -- _pos_clean for a connect string: same three checks, but
# the message shows the MASKED value, never the raw one (it holds a password).
# Printed as-is, not through _pos_die's printf %q, which would turn the mask
# into scott/\*\*\*@svc.
_pos_clean_conn() {
    local what="$1" val="$2" why=''
    case "$val" in *$'\t'*) why="must not contain a tab";; esac
    case "$val" in *$'\n'*) why="must not contain a newline";; esac
    case "$val" in *"'"*) why="must not contain a single quote";; esac
    [[ -z "$why" ]] && return 0
    echo "error: argument '$what' = $(mask_conn "$val") is invalid -- $why" >&2
    exit 2
}

# html_escape -- pipe filter, bash-side equivalent of the SQL side's
# DBMS_XMLGEN.CONVERT(...) convention (CONTRIBUTING.md "HTML emission"): every
# string that came from outside this script (alias, masked connect, log
# tail) must be escaped before landing in the assembled HTML.  & first, so
# the entities inserted by the later substitutions are not themselves
# re-escaped.
html_escape() {
    sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

# mask_conn <connect> -- password-masked display string for drill-down lines
# and error cards.  Wallet / OS-authenticated connects ('/', '/@tns_alias',
# '/ as sysdba') have no password segment and pass through untouched;
# user/pw@svc becomes user/***@svc; a bare user/pw (no @svc) becomes
# user/***; anything else (a bare TNS alias, external auth) is left as-is.
mask_conn() {
    local c="$1"
    [[ "$c" == /* ]] && { printf '%s' "$c"; return; }
    # greedy up to the LAST @: a password may itself contain @
    if [[ "$c" =~ ^([^/]+)/.*@([^@]*)$ ]]; then
        printf '%s/***@%s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
        return
    fi
    if [[ "$c" =~ ^([^/]+)/.+$ ]]; then
        printf '%s/***' "${BASH_REMATCH[1]}"
        return
    fi
    printf '%s' "$c"
}

# ---------------------------------------------------------------------------
# is_url <value> / inline_fleet_echarts <html> <libfile> -- fleet-owned copies
# of run_awr_trend.sh's is_url / inline_echarts (CONTRIBUTING.md forbids touching
# that file for a fleet feature, so the mechanism is copied here verbatim
# rather than sourced or shared).  Used only for the optional per-DB detailed
# report's FLEET_DETAIL_ECHARTS var -- see that file's identically-named
# functions for the full rationale.
# ---------------------------------------------------------------------------
is_url() { local v="${1,,}"; [[ "$v" == http://* || "$v" == https://* || "$v" == //* ]]; }

inline_fleet_echarts() {
    local html="$1" lib="$2" marker lineno
    [[ -z "$lib" ]] && return 0
    is_url "$lib" && return 0
    marker="src=\"$lib\""
    lineno="$(grep -nF "$marker" "$html" | head -1 | cut -d: -f1 || true)"
    if [[ -z "$lineno" ]]; then
        echo "warning: could not find the ECharts <script src=\"$lib\"> line in" \
             "$(basename "$html"); left linked, not inlined." >&2
        return 0
    fi
    {
        head -n "$((lineno - 1))" "$html"
        printf '<script>\n'
        cat "$lib"
        printf '\n</script>\n'
        tail -n "+$((lineno + 1))" "$html"
    } > "$html.inlining" && mv "$html.inlining" "$html"
    echo "Inlined ECharts ($lib) into $(basename "$html") -- detailed report is self-contained."
}

# resolve_detail_echarts_eff -- resolves the EFFECTIVE echarts source for
# detailed reports into the global DETAIL_ECHARTS_EFF, offline-by-default:
#   FLEET_DETAIL_ECHARTS empty    -> vendor/echarts.min.js (inlined) when
#                                    that file exists and is readable; else
#                                    a warning and fall back to the public
#                                    CDN (empty), the pre-this-feature
#                                    empty-value behavior.
#   FLEET_DETAIL_ECHARTS == 'cdn' (case-insensitive) -> '' (force the public
#                                    CDN; the escape hatch back to the old
#                                    default).
#   anything else (http(s) URL or an explicit local path) -> honored
#                                    verbatim, exactly as before.
# Must run BEFORE any DB is queried (same fail-fast rationale as
# resolve_detail_echarts_path below, which validates DETAIL_ECHARTS_EFF once
# this has resolved it).
resolve_detail_echarts_eff() {
    local v="$FLEET_DETAIL_ECHARTS" lv p
    lv="${v,,}"
    if [[ -z "$v" ]]; then
        p="$SCRIPT_DIR/vendor/echarts.min.js"
        if [[ -r "$p" ]]; then
            DETAIL_ECHARTS_EFF='vendor/echarts.min.js'
        else
            echo "warning: vendor/echarts.min.js not found or not readable;" \
                 "detailed reports will link the public ECharts CDN instead" \
                 "of inlining it. Set FLEET_DETAIL_ECHARTS explicitly, or" \
                 "'cdn' to silence this warning." >&2
            DETAIL_ECHARTS_EFF=''
        fi
    elif [[ "$lv" == 'cdn' ]]; then
        DETAIL_ECHARTS_EFF=''
    else
        DETAIL_ECHARTS_EFF="$v"
    fi
}

# resolve_detail_echarts_path -- when DETAIL_ECHARTS_EFF is set and is not
# an http(s) URL, it must be a readable local file (relative paths resolved
# against the project root) BEFORE any DB is queried -- a bad path caught only
# after every extract has run would waste the whole run.  Empty / URL values
# need no local file and are left alone (the DEFINE already handles them).
# Must run AFTER resolve_detail_echarts_eff.
resolve_detail_echarts_path() {
    [[ -z "$DETAIL_ECHARTS_EFF" ]] && return 0
    is_url "$DETAIL_ECHARTS_EFF" && return 0
    local p="$DETAIL_ECHARTS_EFF"
    [[ "$p" == /* ]] || p="$SCRIPT_DIR/$p"
    if [[ ! -r "$p" ]]; then
        echo "error: FLEET_DETAIL_ECHARTS '$FLEET_DETAIL_ECHARTS' resolved to" \
             "'$DETAIL_ECHARTS_EFF', which does not exist or is not readable." >&2
        exit 2
    fi
}

# ---------------------------------------------------------------------------
# resolve_fleet_archive_fmt <value> -- fleet-owned copy of
# run_awr_trend.sh's resolve_archive_fmt (CONTRIBUTING.md forbids touching that
# file for a fleet feature, so this is copied rather than sourced -- see
# that function for the full rationale).  Validates FLEET_ARCHIVE and prints
# the resolved format tag on stdout: '' (disabled), 'zip', 'tgz', or 'tar'.
# The enumerated-value shape was already checked up front with the other
# env-var checks (see the FLEET_ARCHIVE case block near the top of this
# file); this additionally requires the chosen/auto-picked tool to actually
# be on PATH, printing a one-line stderr fallback note when auto/1/Y/...
# quietly drops off zip.  Non-zero return -> caller must not proceed (exit
# 2), matching resolve_detail_echarts_path's fail-fast contract.
# ---------------------------------------------------------------------------
resolve_fleet_archive_fmt() {
    local raw="$1" v="${1,,}"
    case "$v" in
        ''|0|n|no|off)
            printf ''
            ;;
        1|y|yes|on|auto)
            if command -v zip >/dev/null 2>&1; then
                printf 'zip'
            elif command -v gzip >/dev/null 2>&1; then
                echo "note: FLEET_ARCHIVE='$raw' -- 'zip' not found on PATH; falling back to tar+gzip (.tar.gz)." >&2
                printf 'tgz'
            else
                echo "note: FLEET_ARCHIVE='$raw' -- neither 'zip' nor 'gzip' found on PATH; falling back to plain tar (.tar)." >&2
                printf 'tar'
            fi
            ;;
        zip)
            command -v zip >/dev/null 2>&1 || {
                echo "error: FLEET_ARCHIVE=zip requires 'zip' on PATH, which was not found." >&2
                return 1
            }
            printf 'zip'
            ;;
        tgz)
            command -v gzip >/dev/null 2>&1 || {
                echo "error: FLEET_ARCHIVE=tgz requires 'gzip' on PATH, which was not found." >&2
                return 1
            }
            printf 'tgz'
            ;;
        tar)
            printf 'tar'
            ;;
        *)
            echo "error: FLEET_ARCHIVE='$raw' must be one of: (empty)/0/N/no/off, 1/Y/yes/on/auto, zip, tgz, tar." >&2
            return 1
            ;;
    esac
}

# ---------------------------------------------------------------------------
# archive_fleet_run <run_dir> <fmt> -- zips/tars the ENTIRE per-run output
# folder <run_dir> (reports/awr_fleet_<ts>_run<id>, holding index.html plus
# every detail_<alias>.html) as the sibling archive
# reports/awr_fleet_<ts>_run<id>.<zip|tar.gz|tar>, with the folder itself as
# the archive's ONE top-level entry (extracting reproduces
# awr_fleet_<ts>_run<id>/index.html etc. unpacked alongside each other,
# never bare files at the archive root).  The tool runs from inside
# reports/ in a subshell for the same bare-entry reason as
# run_awr_trend.sh's archive_report.  Any pre-existing archive of the same
# name is removed first (so zip doesn't "update" into a stale one).  Prints
# "Archive: <path>" plus a `say` narration line with the archive's size on
# success (wc -c: AIX du has no -h, and stat differs across OSes).  Never fatal: warns
# on stderr and returns 1 on failure, for the caller to turn into exit 4.
# The fleet_work_<id>/ extract workdir is a different directory and is
# never included.
# ---------------------------------------------------------------------------
archive_fleet_run() {
    local run_dir="$1" fmt="$2" parent base name ext ok=1 sz
    parent="$(dirname "$run_dir")"
    base="$(basename "$run_dir")"
    name="$base"
    case "$fmt" in
        zip) ext='zip' ;;
        tgz) ext='tar.gz' ;;
        tar) ext='tar' ;;
        *) return 1 ;;
    esac
    rm -f "$parent/$name.$ext"
    case "$fmt" in
        zip) ( cd "$parent" && zip -q -r "$name.zip" "$base" ) || ok=0 ;;
        tgz) ( cd "$parent" && tar -cf - "$base" | gzip -c > "$name.tar.gz" ) || ok=0 ;;
        tar) ( cd "$parent" && tar -cf "$name.tar" "$base" ) || ok=0 ;;
    esac
    if [[ "$ok" -eq 1 && -s "$parent/$name.$ext" ]]; then
        echo "Archive: $parent/$name.$ext"
        sz=$(( ($(wc -c < "$parent/$name.$ext") + 1023) / 1024 ))
        if ((sz < 1024)); then sz="$sz KB"; else sz="$((sz / 1024)).$((sz % 1024 * 10 / 1024)) MB"; fi
        say "Archive written: $parent/$name.$ext ($sz)"
        return 0
    fi
    echo "warning: could not create archive $parent/$name.$ext" >&2
    return 1
}

# ---------------------------------------------------------------------------
# check_oracle_env -- fail-fast preflight: is `sqlplus` runnable from PATH?
# Without it every sqlplus call dies with shell exit 127 ("command not found")
# and the failure surfaces only as an opaque downstream symptom.  Passes
# silently when `command -v sqlplus` succeeds (ORACLE_HOME is NOT required --
# Instant Client works without it); otherwise prints a hint tailored to
# ORACLE_HOME and exit 2 (nothing ran).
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
    exit 2
}

# ---------------------------------------------------------------------------
# parse_markers -- fills the global arrays MK_WHEN[] / MK_LABEL[] (parallel)
# from MARKER_FILE (a file of "WHEN|LABEL" lines) or, failing that, MARKERS
# (an inline "WHEN|LABEL;;WHEN|LABEL" list -- same format as the single-DB
# `markers` var).  Precedence MARKER_FILE > MARKERS, matching the single-DB
# report.  WHEN must be 'YYYY-MM-DD HH:MM' (whitespace-collapsed); LABEL is
# sanitized of the reserved chars < > & ' " ~ \ so it is safe both in the
# masthead HTML legend and inside the window.FLEET_MARKERS JS string.  A
# malformed marker is warned about and skipped, never fatal.  The extract SQL
# never sees markers -- they are positioned entirely client-side.
# ---------------------------------------------------------------------------
_add_marker() {
    local item="$1" when label
    case "$item" in *'|'*) : ;; *)
        echo "warning: marker '$item' has no WHEN|LABEL separator; skipped." >&2; return ;;
    esac
    when="${item%%|*}"
    label="${item#*|}"
    when="$(printf '%s' "$when" | tr -s '[:space:]' ' ' | sed -e 's/^ //' -e 's/ $//')"
    label="$(printf '%s' "$label" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/[<>&"'\''~\\]//g')"
    if [[ ! "$when" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}$ ]]; then
        echo "warning: marker time '$when' is not 'YYYY-MM-DD HH:MM'; skipped." >&2; return
    fi
    MK_WHEN+=("$when")
    MK_LABEL+=("$label")
}
parse_markers() {
    MK_WHEN=(); MK_LABEL=()
    local line rest chunk
    if [[ -n "$MARKER_FILE" ]]; then
        [[ -r "$MARKER_FILE" ]] || { echo "error: MARKER_FILE '$MARKER_FILE' does not exist or is not readable." >&2; exit 2; }
        while IFS= read -r line || [[ -n "$line" ]]; do
            line="${line%$'\r'}"
            [[ -z "${line//[[:space:]]/}" ]] && continue
            [[ "$line" =~ ^[[:space:]]*# ]] && continue
            _add_marker "$line"
        done < "$MARKER_FILE"
    elif [[ -n "$MARKERS" ]]; then
        rest="$MARKERS"
        while [[ -n "$rest" ]]; do
            if [[ "$rest" == *';;'* ]]; then chunk="${rest%%;;*}"; rest="${rest#*;;}"; else chunk="$rest"; rest=''; fi
            [[ -z "${chunk//[[:space:]]/}" ]] && continue
            _add_marker "$chunk"
        done
    fi
}

# ---------------------------------------------------------------------------
# resolve_timeout_bin -- sets TIMEOUT_BIN to 'timeout' or 'gtimeout' if
# either is on PATH, else '' with a one-time warning.  A missing timeout
# binary must never be fatal (FLEET_TIMEOUT just stops being enforced).
#
# TIMEOUT_FG is '--foreground' when that timeout supports it (GNU coreutils
# 8.13+), else ''.  Without it GNU timeout moves sqlplus into a NEW process
# group, so Ctrl-C on this script, or a caller that signals this script's
# process group (the fleet server does), kills the wrapper but leaves every
# sqlplus running until its own timeout expires.  Probed, never assumed:
# BusyBox timeout has no such flag.
# ---------------------------------------------------------------------------
resolve_timeout_bin() {
    TIMEOUT_FG=''
    if command -v timeout >/dev/null 2>&1; then
        TIMEOUT_BIN=timeout
    elif command -v gtimeout >/dev/null 2>&1; then
        TIMEOUT_BIN=gtimeout
    else
        TIMEOUT_BIN=''
        echo "warning: neither 'timeout' nor 'gtimeout' found on PATH;" \
             "FLEET_TIMEOUT=${FLEET_TIMEOUT}s will not be enforced (runs unbounded)." >&2
    fi
    if [[ -n "$TIMEOUT_BIN" ]] && "$TIMEOUT_BIN" --foreground 5 true >/dev/null 2>&1; then
        TIMEOUT_FG='--foreground'
    fi
}

# ---------------------------------------------------------------------------
# parse_conf <fleet.conf> -- fills the global arrays ALIASES / CONNS /
# CONN_DISPS / DETAILS (parallel, conf order).  "alias|connect[|detail]" per
# line; blank lines and lines whose first non-blank char is '#' are ignored.
# Aliases must match [A-Za-z0-9_.-]{1,30} and be unique; connect strings must
# not embed a quote, newline or tab (see _pos_clean).  Any violation dies with
# exit 2 (usage/conf error) and names the offending line.
#
# The optional third field is not a separate '|'-delimited token in the
# strict sense -- it's detected as a trailing "|detail" suffix (case-
# insensitive, whitespace around the token tolerated) on the remainder after
# the alias.  We deliberately do NOT try to detect "an unknown third field":
# a connect string could in principle contain '|', so anything not matching
# this exact suffix is just part of the connect string (documented in
# fleet.conf.example).  FLEET_DETAIL ('all'/'none'/'') overrides every
# per-line flag once parsing is done, so every downstream consumer (manifest,
# run_one_db, the assembler) sees only the effective flag.
# ---------------------------------------------------------------------------
parse_conf() {
    local conf="$1" lineno=0 line alias conn seen=':' detail_flag
    [[ -r "$conf" ]] || { echo "error: fleet.conf '$conf' does not exist or is not readable." >&2; exit 2; }
    ALIASES=(); CONNS=(); CONN_DISPS=(); DETAILS=()
    while IFS= read -r line || [[ -n "$line" ]]; do
        lineno=$((lineno + 1))
        line="${line%$'\r'}"                                  # tolerate CRLF
        [[ -z "${line//[[:space:]]/}" ]] && continue           # blank
        [[ "$line" =~ ^[[:space:]]*# ]] && continue             # comment
        if [[ "$line" != *'|'* ]]; then
            echo "error: fleet.conf '$conf' line $lineno: expected 'alias|connect[|detail]' (no '|' found; line content not shown, it may hold a password)" >&2
            exit 2
        fi
        alias="${line%%|*}"
        conn="${line#*|}"
        alias="$(printf '%s' "$alias" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
        if [[ ! "$alias" =~ ^[A-Za-z0-9_.-]{1,30}$ ]]; then
            echo "error: fleet.conf '$conf' line $lineno: alias '$alias' invalid" \
                 "(must match [A-Za-z0-9_.-]{1,30})" >&2
            exit 2
        fi
        case "$seen" in *":$alias:"*)
            echo "error: fleet.conf '$conf' line $lineno: duplicate alias '$alias'" >&2
            exit 2
            ;;
        esac
        seen="${seen}${alias}:"

        detail_flag='N'
        if [[ "$conn" =~ ^(.*)\|[[:space:]]*[Dd][Ee][Tt][Aa][Ii][Ll][[:space:]]*$ ]]; then
            conn="${BASH_REMATCH[1]}"
            detail_flag='Y'
        fi

        [[ -n "$conn" ]] || { echo "error: fleet.conf '$conf' line $lineno: empty connect string for alias '$alias'" >&2; exit 2; }
        _pos_clean_conn "connect (alias $alias, line $lineno)" "$conn"
        ALIASES+=("$alias")
        CONNS+=("$conn")
        CONN_DISPS+=("$(mask_conn "$conn")")
        DETAILS+=("$detail_flag")
    done < "$conf"
    [[ "${#ALIASES[@]}" -gt 0 ]] || { echo "error: fleet.conf '$conf' has no usable entries." >&2; exit 2; }

    case "${FLEET_DETAIL,,}" in
        all)  local k; for k in "${!DETAILS[@]}"; do DETAILS[k]='Y'; done ;;
        none) local k; for k in "${!DETAILS[@]}"; do DETAILS[k]='N'; done ;;
    esac
}

# ---------------------------------------------------------------------------
# write_manifest <workdir> -- ALIASES/CONNS/CONN_DISPS/DETAILS (conf order) ->
# workdir/manifest.tsv (3 columns: alias, masked connect, detail flag Y/N),
# and the window/cadence/run params -> workdir/params.env.  Written up front
# (before any DB is queried) so `--assemble` can reconstruct conf order,
# masked connects, detail flags and the masthead window line from the workdir
# alone -- no need to keep fleet.conf around or re-parse it.  do_assemble
# tolerates a 2-column manifest from an older workdir (defaults the flag to N).
# REPORT_TS is persisted alongside RUN_ID so `--assemble` (which may run in a
# separate invocation, long after the live run) derives the exact same
# per-run output folder name, reports/awr_fleet_<REPORT_TS>_run<RUN_ID>/, that
# run_one_detail already wrote detail_<alias>.html into via the RUN_DIR
# global -- do_assemble falls back to a freshly-computed timestamp only for a
# pre-this-feature workdir that predates REPORT_TS ever being written.
# ---------------------------------------------------------------------------
write_manifest() {
    local work="$1" i
    : > "$work/manifest.tsv"
    for i in "${!ALIASES[@]}"; do
        printf '%s\t%s\t%s\n' "${ALIASES[$i]}" "${CONN_DISPS[$i]}" "${DETAILS[$i]}" >> "$work/manifest.tsv"
    done
    # Persist parsed markers so --assemble can rebuild window.FLEET_MARKERS +
    # the masthead legend from the workdir alone (one "WHEN\tLABEL" per line;
    # empty file when no markers were configured).
    : > "$work/markers.tsv"
    if [[ "${#MK_WHEN[@]}" -gt 0 ]]; then
        for i in "${!MK_WHEN[@]}"; do
            printf '%s\t%s\n' "${MK_WHEN[$i]}" "${MK_LABEL[$i]}" >> "$work/markers.tsv"
        done
    fi
    cat > "$work/params.env" <<EOF
TARGET_END='${TARGET_END}'
WIN_HOURS='${WIN_HOURS}'
WEEKS_BACK='${WEEKS_BACK}'
TOP_N='${TOP_N}'
STEP='${STEP}'
STEP_UNIT='${STEP_UNIT}'
FLEET_TEMPLATE='${FLEET_TEMPLATE}'
RUN_ID='${RUN_ID}'
REPORT_TS='${REPORT_TS}'
FLEET_DETAIL_TEMPLATE='${FLEET_DETAIL_TEMPLATE}'
FLEET_DETAIL_DESIGN='${FLEET_DETAIL_DESIGN}'
FLEET_DETAIL_SQLMON='${FLEET_DETAIL_SQLMON}'
FLEET_DETAIL_TIMEOUT='${FLEET_DETAIL_TIMEOUT}'
FLEET_DETAIL_ECHARTS='${FLEET_DETAIL_ECHARTS}'
DETAIL_ECHARTS_EFF='${DETAIL_ECHARTS_EFF}'
FLEET_PROFILE_DAYS='${FLEET_PROFILE_DAYS}'
EOF
}

# ---------------------------------------------------------------------------
# run_one_db <alias> <conn> <conn_disp> <detail_flag> <idx> <total> -- runs the
# lean fleet extract against one DB.  <idx>/<total> are display-only (the
# "[k/N]" progress counter in the narration).  Loads sql/defaults.sql then
# sql/fleet/defaults.sql
# as safety nets (same "defaults first, explicit DEFINEs override, driver as
# a SEPARATE start command" pattern as run_awr_trend.sh's run_report -- see
# that file's run_report comment for why loading both @files on one line is
# a silent no-op), sets inst_num=0 unconditionally (fleet always aggregates
# RAC), then @@awr_fleet_extract.sql.  stdout+stderr -> workdir/<alias>.log;
# exit status -> workdir/<alias>.rc (numeric only).  Never lets a per-DB
# failure escape as a script-fatal error (set -e is defeated by the
# `|| rc=$?` guard, mirroring run_awr_trend.sh's own idiom).
#
# When detail_flag='Y', also runs the optional full single-DB detailed report
# (run_one_detail) once the extract's rc is known -- inside this SAME
# background job, so FLEET_PAR still caps total concurrency (a detail run
# never adds a second job slot).  extract rc!=0 skips the detail run outright
# (nothing to drill into) and records 'skipped', not a numeric rc.
# ---------------------------------------------------------------------------
run_one_db() {
    local alias="$1" conn="$2" disp="$3" detail_flag="$4" idx="${5:-?}" total="${6:-?}"
    local log="$WORK/$alias.log" rcfile="$WORK/$alias.rc"
    local rc=0 t0=$SECONDS secs
    local -a cmd=(sqlplus -S -L "$conn")
    [[ -n "$TIMEOUT_BIN" ]] && cmd=("$TIMEOUT_BIN" ${TIMEOUT_FG:+"$TIMEOUT_FG"} "$FLEET_TIMEOUT" "${cmd[@]}")

    say "[$idx/$total] $alias: extract started ($disp)"
    "${cmd[@]}" > "$log" 2>&1 <<SQLEOF || rc=$?
@sql/defaults.sql
@sql/fleet/defaults.sql
DEFINE target_end = '${TARGET_END}'
DEFINE win_hours  = ${WIN_HOURS}
DEFINE weeks_back = ${WEEKS_BACK}
DEFINE top_n      = ${TOP_N}
DEFINE inst_num   = 0
DEFINE step       = ${STEP}
DEFINE step_unit  = '${STEP_UNIT}'
DEFINE template   = '${FLEET_TEMPLATE}'
DEFINE profile_days = ${FLEET_PROFILE_DAYS}
DEFINE fleet_alias     = '${alias}'
DEFINE fleet_workdir   = '${WORK}'
DEFINE fleet_conn_disp = '${disp}'
@@awr_fleet_extract.sql
EXIT
SQLEOF
    printf '%s\n' "$rc" > "$rcfile"
    secs=$((SECONDS - t0))
    # Persist the per-DB extract duration so the assembler (and --assemble on a
    # kept workdir) can show "took=..." in the summary line.
    printf '%s\n' "$secs" > "$WORK/$alias.secs"
    if [[ "$rc" -eq 0 ]]; then
        say "[$idx/$total] $alias: extract OK in $(fmt_dur "$secs")"
    else
        say "[$idx/$total] $alias: extract FAILED (rc=$rc) after $(fmt_dur "$secs") -- see $log"
    fi

    if [[ "$detail_flag" == 'Y' ]]; then
        if [[ "$rc" -eq 0 ]]; then
            run_one_detail "$alias" "$conn"
        else
            printf 'skipped\n' > "$WORK/$alias.detail.rc"
        fi
    fi
}

# ---------------------------------------------------------------------------
# run_one_detail <alias> <conn> -- generates the FULL single-DB report
# (awr_trend.sql) for one DB flagged "|detail", using the exact same
# window/cadence params as the fleet extract (inst_num pinned to 0, matching
# the fleet-wide "aggregate across RAC" stance).  Runs from an isolated
# per-alias cwd (symlinks to the project's driver + sql/ dir) so:
#   (a) awr_trend.sql's self-named `reports/awr_trend_<db>_<dbid>_<ts>_run<id>
#       .html` output can be captured without knowing its name up front,
#   (b) parallel detail runs under FLEET_PAR>1 never race on a shared
#       reports/ dir or a shared filename,
#   (c) no absolute project paths ever ride into the sqlplus heredoc (a
#       tilde/ampersand substitution hazard per CONTRIBUTING.md's tilde gotcha).
# Two separate @ start commands (defaults, then the driver) mirror
# run_awr_trend.sh's run_report -- see that function's comment for why both
# on one line is a silent no-op.  On success, the single resulting *.html is
# moved into RUN_DIR (the same reports/awr_fleet_<ts>_run<id>/ folder the
# console report lands in, as detail_<alias>.html) so the chip/drill href can
# stay a bare relative name; the isolated dir is removed.  On failure (or if
# inlining leaves the isolated dir around because of an unexpected *.html
# count) the dir is LEFT for
# debugging, mirroring the single-DB workdir-on-error convention.  Writes the
# numeric rc (or nothing -- the caller already wrote 'skipped') to
# workdir/<alias>.detail.rc.
# ---------------------------------------------------------------------------
run_one_detail() {
    local alias="$1" conn="$2"
    local ddir="$WORK/detail_$alias"
    local dlog="$WORK/$alias.detail.log"
    local drc="$WORK/$alias.detail.rc"
    local rc=0 t0=$SECONDS secs

    mkdir -p "$ddir/reports"
    ln -s "$SCRIPT_DIR/awr_trend.sql" "$ddir/awr_trend.sql"
    ln -s "$SCRIPT_DIR/sql" "$ddir/sql"

    local -a cmd=(sqlplus -S -L "$conn")
    [[ -n "$TIMEOUT_BIN" && "$FLEET_DETAIL_TIMEOUT" -gt 0 ]] && cmd=("$TIMEOUT_BIN" ${TIMEOUT_FG:+"$TIMEOUT_FG"} "$FLEET_DETAIL_TIMEOUT" "${cmd[@]}")

    say "$alias: detailed single-DB report started (template $FLEET_DETAIL_TEMPLATE)"

    # The log redirection sits on the SUBSHELL, not the inner command: dlog is
    # a workdir-relative path that must resolve against this function's cwd
    # (the project root), not against ddir after the subshell's cd.
    ( cd "$ddir" && "${cmd[@]}" <<SQLEOF
@sql/defaults.sql
DEFINE target_end = '${TARGET_END}'
DEFINE win_hours  = ${WIN_HOURS}
DEFINE weeks_back = ${WEEKS_BACK}
DEFINE top_n      = ${TOP_N}
DEFINE inst_num   = 0
DEFINE step       = ${STEP}
DEFINE step_unit  = '${STEP_UNIT}'
DEFINE template   = '${FLEET_DETAIL_TEMPLATE}'
DEFINE profile_days = ${FLEET_PROFILE_DAYS}
DEFINE markers    = '${DETAIL_MARKERS}'
DEFINE echarts    = '${DETAIL_ECHARTS_EFF}'
DEFINE design     = '${FLEET_DETAIL_DESIGN}'
DEFINE sqlmon     = '${FLEET_DETAIL_SQLMON}'
@awr_trend.sql
EXIT
SQLEOF
    ) > "$dlog" 2>&1 || rc=$?

    local dest=''
    if [[ "$rc" -eq 0 ]]; then
        # Plain glob, not find: AIX find lacks -maxdepth/-print0, and the
        # isolated reports/ dir can only ever hold the driver's single spool.
        local -a htmls=( "$ddir"/reports/*.html )
        [[ -e "${htmls[0]}" ]] || htmls=()
        if [[ "${#htmls[@]}" -eq 1 ]]; then
            dest="${RUN_DIR}/detail_${alias}.html"
            mv "${htmls[0]}" "$dest"
            inline_fleet_echarts "$dest" "$DETAIL_ECHARTS_EFF"
            rm -rf "$ddir"
        else
            rc=1
            echo "error: expected exactly one *.html under $ddir/reports, found ${#htmls[@]}." >> "$dlog"
        fi
    fi

    printf '%s\n' "$rc" > "$drc"
    secs=$((SECONDS - t0))
    if [[ "$rc" -eq 0 ]]; then
        say "$alias: detailed report OK in $(fmt_dur "$secs") -> $dest"
    elif [[ "$rc" -eq 124 ]]; then
        say "$alias: detailed report TIMED OUT after $(fmt_dur "$secs") (FLEET_DETAIL_TIMEOUT=${FLEET_DETAIL_TIMEOUT}s) -- see $dlog"
    else
        say "$alias: detailed report FAILED (rc=$rc) after $(fmt_dur "$secs") -- see $dlog"
    fi
}

# ---------------------------------------------------------------------------
# detail_state <workdir> <alias> -- 'ok' | 'skipped' | 'timeout' | 'failed'.
# Only meaningful when the alias's detail flag is 'Y' (callers check the flag
# first).  Single-sourced by detail_bits (HTML chip/line for the report) and
# detail_status_word (the per-DB stdout summary line) so the two can never
# disagree about success/failure.  Needs RUN_DIR_ASM in scope -- do_assemble
# sets it (from REPORT_TS+RUN_ID, either sourced from params.env or freshly
# computed) before either caller runs, to the SAME reports/awr_fleet_<ts>_run
# <id>/ folder run_one_detail wrote detail_<alias>.html into via its own
# RUN_DIR global on the live-run path.
# ---------------------------------------------------------------------------
detail_state() {
    local work="$1" alias="$2" drc dpath
    drc="$(cat "$work/$alias.detail.rc" 2>/dev/null || true)"
    dpath="${RUN_DIR_ASM}/detail_${alias}.html"
    if [[ "$drc" == '0' && -s "$dpath" ]]; then
        printf 'ok'
    elif [[ "$drc" == 'skipped' ]]; then
        printf 'skipped'
    elif [[ "$drc" == '124' ]]; then
        printf 'timeout'
    else
        printf 'failed'
    fi
}

# ---------------------------------------------------------------------------
# detail_bits <workdir> <alias> <flag> -- sets globals DCHIP / DCHIP_TOP /
# DLINE: the HTML snippets that replace the __FLEET_DETAIL_CHIP__ /
# __FLEET_DETAIL_CHIP_TOP__ / __FLEET_DETAIL_LINE__ placeholders 01_row.sql /
# 07_close.sql emit unconditionally in every OK fragment.  flag='N' (no
# detail requested) -> all three empty.  flag='Y' -> inspects detail_state to
# decide the success/skipped/failed rendering.
#
# F4: DCHIP_TOP is the top-right "primary" restyling of the same success
# state, shown at the top of the expanded detail panel (class="detail-chip
# primary", text "Open full report") -- everywhere else (no detail requested,
# skipped/timeout/failed) it reuses the exact same small dfail pill as DCHIP
# so the panel's top-right slot still communicates status, just not as a CTA.
#
# The success-case chips carry an inline onclick="event.stopPropagation()":
# each sits inside (or, for DCHIP_TOP, directly above) a tr.dbrow, whose
# delegated click handler (in js_fleet_charts.plsql, fleet-owned but NOT
# touched by this feature) toggles the row open on any click inside it.
# Stopping propagation here keeps the click from ever reaching that
# document-level handler, so clicking either chip navigates instead of
# toggling -- without touching the shared JS file. preventDefault() is never
# called, so the anchor's normal navigation is unaffected.
# ---------------------------------------------------------------------------
detail_bits() {
    local work="$1" alias="$2" flag="$3"
    DCHIP=''; DCHIP_TOP=''; DLINE=''
    [[ "$flag" == 'Y' ]] || return 0

    local state href aliasE title ecode last_marker=''
    state="$(detail_state "$work" "$alias")"
    aliasE="$(printf '%s' "$alias" | html_escape)"

    # Last driver progress marker (sql/lib/debug_log.sql format, e.g.
    # "[awr_trend 10:40:31.808] section 07 summary (...)") from the detail
    # run's log -- shown on a timeout/failure so the user sees how far the
    # single-DB driver got.  debug='Y' is sql/defaults.sql's default, but
    # nothing here assumes it's on, so this may legitimately come up empty.
    # Sanitized of the DCHIP/DLINE-forbidden '|', '&', '\' before html_escape.
    if [[ -f "$work/$alias.detail.log" ]]; then
        # `|| true` guards set -e/pipefail when the log has no marker at all
        # (killed before the first section, or debug off) -- same pattern as
        # the ecode grep below.
        last_marker="$({ grep '^\[awr_trend ' "$work/$alias.detail.log" || true; } | tail -1 | tr -d '|&\\' | html_escape)"
    fi

    case "$state" in
        ok)
            # Bare relative name -- detail_<alias>.html sits in the SAME
            # folder as index.html (the report being assembled), which is the
            # whole point of the per-run folder layout: the report stays
            # relocatable without any absolute or reports/-prefixed path.
            href="detail_${alias}.html"
            DCHIP="<a class=\"dchip\" href=\"$href\" onclick=\"event.stopPropagation()\" title=\"Open the full single-DB AWR report for $aliasE\">report</a>"
            # The arrow is the raw UTF-8 glyph (U+2197 NORTH EAST ARROW), not
            # an &#8599; entity: DCHIP_TOP is later used as a sed REPLACEMENT
            # string (do_assemble), where a literal '&' means "insert the
            # whole match" -- same reason the rest of this function stays
            # '&'-free (see the function banner above).
            DCHIP_TOP="<a class=\"detail-chip primary\" href=\"$href\" onclick=\"event.stopPropagation()\" title=\"Open the full single-DB AWR report for $aliasE\">Open full report ↗</a>"
            DLINE="<div class=\"detail-link\">Full single-DB report: <a href=\"$href\">$href</a></div>"
            ;;
        skipped)
            DCHIP='<span class="dchip dfail" title="extract failed before the detail run could start">detail skipped (extract failed)</span>'
            DCHIP_TOP="$DCHIP"
            DLINE='<div class="detail-link muted">Detailed report skipped (extract failed).</div>'
            ;;
        timeout)
            DCHIP="<span class=\"dchip dfail\" title=\"timed out after ${FLEET_DETAIL_TIMEOUT}s -- raise FLEET_DETAIL_TIMEOUT (0 = no limit)\">detail timed out</span>"
            DCHIP_TOP="$DCHIP"
            DLINE="<div class=\"detail-link muted\">Detailed report timed out after ${FLEET_DETAIL_TIMEOUT}s (FLEET_DETAIL_TIMEOUT; 0 = no limit)."
            [[ -n "$last_marker" ]] && DLINE="$DLINE Last progress: <code>${last_marker}</code>"
            DLINE="$DLINE</div>"
            ;;
        *)
            title="rc=$(cat "$work/$alias.detail.rc" 2>/dev/null || echo N/A)"
            ecode=''
            if [[ -f "$work/$alias.detail.log" ]]; then
                # grep -E (POSIX) finds the first offending line; bash =~ then
                # slices out just the ORA-/TNS- token -- avoids GNU-only grep -o.
                ecode="$(grep -E 'ORA-[0-9]|TNS-[0-9]' "$work/$alias.detail.log" | head -1 || true)"
                if [[ "$ecode" =~ (ORA|TNS)-[0-9]+ ]]; then ecode="${BASH_REMATCH[0]}"; else ecode=''; fi
            fi
            [[ -n "$ecode" ]] && title="$title; $ecode"
            DCHIP="<span class=\"dchip dfail\" title=\"$(printf '%s' "$title" | html_escape)\">detail failed</span>"
            DCHIP_TOP="$DCHIP"
            DLINE="<div class=\"detail-link muted\">Full single-DB report failed ($(printf '%s' "$title" | html_escape))."
            [[ -n "$last_marker" ]] && DLINE="$DLINE Last progress: <code>${last_marker}</code>"
            DLINE="$DLINE</div>"
            ;;
    esac
}

# detail_status_word <workdir> <flag> <alias> -- 'ok'|'skipped'|'timeout'|'failed'|'-'
# for the per-DB stdout summary line ('-' = detail not requested).
detail_status_word() {
    local work="$1" flag="$2" alias="$3"
    [[ "$flag" == 'Y' ]] || { printf -- '-'; return 0; }
    detail_state "$work" "$alias"
}

# ---------------------------------------------------------------------------
# score_bar_html <crit> <warn> <ptscap> <max> -- F2's __FLEET_SBAR__ content:
# a three-segment bar sized as each component's share of the run-wide max
# score (so bars are only comparable within one report render, never across
# runs). Pure integer bash arithmetic (no bc/awk); truncation is fine for a
# decorative bar. max=0 (an all-quiet fleet, every score 0) yields three
# zero-width segments, which is correct since every row's own score is 0 too.
# The interpunct is the raw UTF-8 "\xc2\xb7" character, not an &middot;
# entity: the caller feeds this string into a sed REPLACEMENT string, where a
# literal '&' means "insert the whole match" (same reason detail_bits above
# stays '&'-free).
# ---------------------------------------------------------------------------
score_bar_html() {
    local crit="$1" warn="$2" ptscap="$3" max="$4"
    local cc=$(( 10 * crit )) wc=$(( 3 * warn )) sc="$ptscap"
    local pc=0 pw=0 ps=0
    if [[ "$max" -gt 0 ]]; then
        pc=$(( cc * 100 / max )); pw=$(( wc * 100 / max )); ps=$(( sc * 100 / max ))
    fi
    printf '<span class="score-bar" title="crit %s \xc2\xb7 warn %s \xc2\xb7 sql %s"><i style="width:%s%%;background:var(--crit)"></i><i style="width:%s%%;background:var(--warn)"></i><i style="width:%s%%;background:var(--accent)"></i></span>' \
        "$cc" "$wc" "$sc" "$pc" "$pw" "$ps"
}

# ---------------------------------------------------------------------------
# do_assemble <workdir> -- classifies every alias in workdir/manifest.tsv,
# scores the OK ones, and writes
# reports/awr_fleet_<ts>_run<RUN_ID>/index.html (the per-run folder that also
# holds every detail_<alias>.html run_one_detail wrote).  report_ts is read
# from the sourced params.env (REPORT_TS, written by write_manifest) so
# `--assemble` reconstructs the SAME folder name a live run already used --
# it falls back to a freshly-computed timestamp only for a workdir written
# before REPORT_TS existed, matching that pre-existing workdir's own
# (necessarily different, since it never had a shared folder) report name.
# The global RUN_DIR_ASM is set to that folder so detail_state/detail_bits
# (called later in this function) can locate each alias's detail report.
# Sets the globals ASSEMBLE_REPORT_PATH / ASSEMBLE_OK_COUNT /
# ASSEMBLE_ERR_COUNT / ASSEMBLE_DETAIL_FAIL_COUNT / ASSEMBLE_DETAIL_TIMEOUT_COUNT
# for the caller (ASSEMBLE_DETAIL_FAIL_COUNT counts requested-but-not-
# successful detail reports -- skipped, timed out, or failed -- so the caller
# can decide to keep the workdir for debugging without touching the exit
# code; ASSEMBLE_DETAIL_TIMEOUT_COUNT is the subset of those that hit
# FLEET_DETAIL_TIMEOUT specifically, so the caller can print a targeted
# hint).  Also
# prints one summary line per DB (conf order) to stdout, now with a trailing
# detail=ok|skipped|timeout|failed|- column.  Pure function of the workdir's contents,
# so it is exactly what `--assemble` re-runs for debugging.
# ---------------------------------------------------------------------------
do_assemble() {
    local work="$1"
    [[ -f "$work/manifest.tsv" ]] || { echo "error: '$work/manifest.tsv' not found -- not a fleet workdir." >&2; exit 2; }
    [[ -f "$work/params.env"  ]] || { echo "error: '$work/params.env' not found -- not a fleet workdir." >&2; exit 2; }
    # shellcheck disable=SC1091
    source "$work/params.env"

    local -a A_ALIAS=() A_DISP=() A_DETAIL=()
    local a d det
    while IFS=$'\t' read -r a d det || [[ -n "$a" ]]; do
        [[ -z "$a" ]] && continue
        A_ALIAS+=("$a"); A_DISP+=("$d"); A_DETAIL+=("${det:-N}")
    done < "$work/manifest.tsv"

    # Rebuild the marker arrays from the workdir so --assemble reproduces the
    # exact window.FLEET_MARKERS + masthead legend without re-parsing env vars.
    MK_WHEN=(); MK_LABEL=()
    if [[ -f "$work/markers.tsv" ]]; then
        local mw ml
        while IFS=$'\t' read -r mw ml || [[ -n "$mw" ]]; do
            [[ -z "$mw" ]] && continue
            MK_WHEN+=("$mw"); MK_LABEL+=("$ml")
        done < "$work/markers.tsv"
    fi

    declare -A DISP IS_ERR REASON RCV SCORE CRIT WARN SUPP NTOP PTS PTSCAP DETAILFLAG
    local max_score=0   # F2: run-wide max score, for scaling every row's score-bar
    local i alias frag chrome log rc reason line1 line2 crit warn supp n pts pts_capped score

    # -- "Compared windows" masthead strip: canonical window list (arrays
    # indexed by week_offset) from the FIRST OK fragment that carries any
    # FLEET-WINDOW comment, plus cross-DB validity tallies from every OK
    # fragment. win_mismatch flags a per-DB snap-to-grid divergence (see
    # sql/fleet/01_row.sql's FLEET-WINDOW contract comment).
    declare -A WIN_DOW WIN_BEGIN WIN_END WIN_REASON WIN_VALID WIN_TOTAL
    local win_canon_alias='' win_maxoff=-1 win_mismatch=0

    for i in "${!A_ALIAS[@]}"; do
        alias="${A_ALIAS[$i]}"
        DISP["$alias"]="${A_DISP[$i]}"
        DETAILFLAG["$alias"]="${A_DETAIL[$i]:-N}"
        frag="$work/$alias.frag.html"
        rc="$(cat "$work/$alias.rc" 2>/dev/null || true)"
        reason=''
        RCV["$alias"]="${rc:-N/A}"

        if [[ -z "$rc" || "$rc" != "0" ]]; then
            reason="sqlplus exit ${rc:-N/A}"
        fi
        if [[ ! -s "$frag" ]]; then
            reason="${reason:+$reason; }fragment missing"
        elif ! grep -qF "<!-- AWR-DB: ${alias} OK -->" "$frag"; then
            reason="${reason:+$reason; }sentinel missing (truncated spool)"
        fi

        if [[ -n "$reason" ]]; then
            IS_ERR["$alias"]=1
            REASON["$alias"]="$reason"
            continue
        fi
        IS_ERR["$alias"]=0

        # ---- FLEET-WINDOW comments (Compared-windows masthead strip) -----
        # Same bash-regex parsing approach as FLEET-COUNTS above (grep -F to
        # locate lines, =~ to pull fields -- no grep -o / sed -E). Missing
        # lines are NOT an error: an older workdir re-assembled with
        # --assemble predates this feature, so it simply contributes
        # nothing here and the strip is omitted below.
        # [|] not \| for the literal pipes: backslash-pipe in an ERE is
        # undefined by POSIX (glibc tolerates it, AIX may not); a bracket
        # expression is portable everywhere bash's =~ runs.
        local re_win='off=([0-9]+)[|]dow=([A-Za-z]+)[|]begin=([^|]+)[|]end=([^|]+)[|]valid=([YN])[|]reason=([^|]*) -->'
        local wline woff wdow wbeg wend wvalid wreason
        while IFS= read -r wline; do
            [[ "$wline" =~ $re_win ]] || continue
            woff="${BASH_REMATCH[1]}"; wdow="${BASH_REMATCH[2]}"
            wbeg="${BASH_REMATCH[3]}"; wend="${BASH_REMATCH[4]}"
            wvalid="${BASH_REMATCH[5]}"; wreason="${BASH_REMATCH[6]}"
            if [[ -z "$win_canon_alias" ]]; then
                win_canon_alias="$alias"
            fi
            if [[ "$alias" == "$win_canon_alias" ]]; then
                WIN_DOW["$woff"]="$wdow"; WIN_BEGIN["$woff"]="$wbeg"
                WIN_END["$woff"]="$wend"; WIN_REASON["$woff"]="$wreason"
                [[ "$woff" -gt "$win_maxoff" ]] && win_maxoff=$woff
            elif [[ -n "${WIN_BEGIN[$woff]:-}" ]] \
                 && { [[ "${WIN_BEGIN[$woff]}" != "$wbeg" ]] || [[ "${WIN_END[$woff]}" != "$wend" ]]; }; then
                # A later OK frag resolved a different begin/end instant for
                # the same offset -- per-DB target_end snap-to-grid landed on
                # a different snapshot. Flag it; times shown stay the
                # canonical (first-frag) ones.
                win_mismatch=1
            fi
            WIN_TOTAL["$woff"]=$(( ${WIN_TOTAL[$woff]:-0} + 1 ))
            [[ "$wvalid" == 'Y' ]] && WIN_VALID["$woff"]=$(( ${WIN_VALID[$woff]:-0} + 1 ))
        done < <(grep -F 'FLEET-WINDOW ' "$frag" || true)

        crit=0; warn=0; supp=0; n=0; pts=0
        # Parse the machine-readable FLEET-COUNTS comments with bash's own regex
        # engine (grep -F to locate the line, then =~ to pull the fields) so we
        # depend on neither `grep -o` nor `sed -E` -- both are GNU-only and absent
        # on AIX/Solaris, where -o aborts grep and -E is unrecognized by sed.
        local re_find='crit=([0-9]+) warn=([0-9]+) suppressed=([0-9]+)'
        local re_top='topsql n=([0-9]+) pts=([0-9]+)'
        line1="$(grep -F 'FLEET-COUNTS findings' "$frag" | tail -1 || true)"
        if [[ "$line1" =~ $re_find ]]; then
            crit="${BASH_REMATCH[1]}"; warn="${BASH_REMATCH[2]}"; supp="${BASH_REMATCH[3]}"
        else
            echo "warning: $alias: findings FLEET-COUNTS comment not found in fragment; scoring crit=warn=suppressed=0." >&2
        fi
        line2="$(grep -F 'FLEET-COUNTS topsql' "$frag" | tail -1 || true)"
        if [[ "$line2" =~ $re_top ]]; then
            n="${BASH_REMATCH[1]}"; pts="${BASH_REMATCH[2]}"
        else
            echo "warning: $alias: topsql FLEET-COUNTS comment not found in fragment; scoring n=pts=0." >&2
        fi
        pts_capped=$pts; [[ "$pts_capped" -gt 25 ]] && pts_capped=25
        score=$(( 10 * crit + 3 * warn + pts_capped ))

        CRIT["$alias"]=$crit; WARN["$alias"]=$warn; SUPP["$alias"]=$supp
        NTOP["$alias"]=$n; PTS["$alias"]=$pts; PTSCAP["$alias"]=$pts_capped; SCORE["$alias"]=$score
        [[ "$score" -gt "$max_score" ]] && max_score=$score
    done

    # -- chrome: first successful alias in conf order with a non-empty chrome file
    local chrome_alias='' n_ok=0 n_err=0 n_crit=0 n_warn=0 n_quiet=0
    for i in "${!A_ALIAS[@]}"; do
        alias="${A_ALIAS[$i]}"
        if [[ "${IS_ERR[$alias]}" == 0 ]]; then
            n_ok=$((n_ok + 1))
            if [[ -z "$chrome_alias" && -s "$work/$alias.chrome.html" ]]; then
                chrome_alias="$alias"
            fi
            if   [[ "${SCORE[$alias]}" -ge 10 ]]; then n_crit=$((n_crit + 1))
            elif [[ "${SCORE[$alias]}" -ge 1  ]]; then n_warn=$((n_warn + 1))
            else n_quiet=$((n_quiet + 1))
            fi
        else
            n_err=$((n_err + 1))
        fi
    done

    # -- sort OK aliases by score DESC, ties broken by conf order (stable) --
    local -a sort_keys=()
    for i in "${!A_ALIAS[@]}"; do
        alias="${A_ALIAS[$i]}"
        [[ "${IS_ERR[$alias]}" == 0 ]] && sort_keys+=("$(printf '%06d\t%06d\t%s' "${SCORE[$alias]}" "$i" "$alias")")
    done
    local -a sorted_ok=()
    if [[ "${#sort_keys[@]}" -gt 0 ]]; then
        while IFS=$'\t' read -r _ _ alias; do
            sorted_ok+=("$alias")
        done < <(printf '%s\n' "${sort_keys[@]}" | sort -t $'\t' -k1,1nr -k2,2n)
    fi

    mkdir -p reports
    local generated_at report_ts run_dir report
    generated_at="$(date '+%Y-%m-%d %H:%M:%S %z')"
    # REPORT_TS comes from the sourced params.env (written by write_manifest
    # on the live-run path); the date fallback only fires for a workdir from
    # before REPORT_TS existed, re-assembled standalone via `--assemble`.
    report_ts="${REPORT_TS:-$(date +%Y%m%d%H%M)}"
    run_dir="reports/awr_fleet_${report_ts}_run${RUN_ID}"
    mkdir -p "$run_dir"
    RUN_DIR_ASM="$run_dir"
    report="${run_dir}/index.html"

    # Wait-class palette for the masthead legend -- LOCKSTEP with
    # sql/lib/js_wait_colors.plsql and sql/fleet/js_fleet_charts.plsql (keep
    # the hexes identical across all three; do not diverge).
    local -a WC_LEGEND=(
        "CPU:#3FB344" "Scheduler:#88C070" "User I/O:#4A90D9" "System I/O:#1F4E89"
        "Concurrency:#8B0000" "Application:#D62728" "Commit:#E89B40"
        "Configuration:#793C32" "Administrative:#7B6FA8" "Network:#967259"
        "Queueing:#E89BB7" "Cluster:#E5C228" "Other:#C77CB0"
    )

    {
        if [[ -n "$chrome_alias" ]]; then
            cat "$work/$chrome_alias.chrome.html"
        else
            # No DB succeeded -- minimal chrome so the report is still a valid,
            # readable HTML page (coverage principle: every conf entry appears
            # as a row even when the whole fleet is dark).  The ops-console CSS
            # lives only in a successful DB's chrome copy, so error rows here
            # fall back to browser-default table styling -- still legible.
            cat <<'FALLBACK_CHROME'
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AWR Fleet Report</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;margin:0;padding:1.25rem;
       max-width:1220px;color:#222;background:#fff;}
  h1{font-size:1.3rem;margin:0 0 .4rem;}
  .masthead{border:1px solid #ccc;border-radius:8px;padding:14px 16px;margin-bottom:14px;}
  table.fleet{width:100%;border-collapse:collapse;font-size:13px;}
  table.fleet th,table.fleet td{padding:6px 9px;border-bottom:1px solid #e0e0e0;text-align:left;}
  tr.detailrow.hidden{display:none;}
  .logtail{white-space:pre-wrap;background:#f6f6f6;border:1px solid #d33;border-radius:5px;
           padding:8px 10px;font-family:ui-monospace,Menlo,monospace;font-size:11px;}
  .stat-badge{display:inline-block;border:1px solid #ccc;border-radius:6px;padding:5px 10px;margin-right:6px;}
  footer.fleet-footer{margin-top:1.5rem;font-size:.75rem;color:#666;text-align:center;}
</style>
</head>
<body>
FALLBACK_CHROME
        fi

        # ---- window.FLEET_MARKERS (positioned client-side by the renderer) --
        # MK_WHEN/MK_LABEL are already sanitized of < > & ' " ~ \, so they are
        # safe both here (double-quoted JS string) and in the HTML legend below.
        printf '<script>window.FLEET_MARKERS=['
        local j sep=''
        if [[ "${#MK_WHEN[@]}" -gt 0 ]]; then
            for j in "${!MK_WHEN[@]}"; do
                printf '%s{"t":"%s","l":"%s"}' "$sep" "${MK_WHEN[$j]}" "${MK_LABEL[$j]}"
                sep=','
            done
        fi
        printf '];</script>\n'

        # ---- masthead ----
        printf '<div class="masthead"><div class="mh-top"><div class="mh-title">\n'
        printf '<h1>AWR Fleet Report</h1>\n'
        printf '<div class="sub">Multi-database health triage &middot; z-score anomaly scan vs %s prior window(s)</div>\n' \
            "$(printf '%s' "$WEEKS_BACK" | html_escape)"
        # Day-profile note only when the knob was on for this run (params.env
        # carries it for --assemble; an older workdir has no line -> stays 0).
        profile_note=''
        if [[ "${FLEET_PROFILE_DAYS:-0}" != 0 ]]; then
            profile_note=" &middot; day profile: $(printf '%s' "$FLEET_PROFILE_DAYS" | html_escape) prior days"
        fi
        printf '<div class="run">Window <b>%sh ending %s</b> &middot; cadence %s%s &middot; %s prior window(s) &middot; top_n %s &middot; template %s%s &middot; generated <span class="tnum">%s</span></div>\n' \
            "$(printf '%s' "$WIN_HOURS" | html_escape)" "$(printf '%s' "$TARGET_END" | html_escape)" \
            "$(printf '%s' "$STEP" | html_escape)" "$(printf '%s' "$STEP_UNIT" | html_escape)" \
            "$(printf '%s' "$WEEKS_BACK" | html_escape)" "$(printf '%s' "$TOP_N" | html_escape)" \
            "$(printf '%s' "$FLEET_TEMPLATE" | html_escape)" "$profile_note" "$(printf '%s' "$generated_at" | html_escape)"
        printf '</div>\n'
        # Theme toggle (reuses the shared .theme-icon-btn; icon swap is pure CSS
        # off body.dark). Sun/moon SVGs copied from sql/00_params.sql.
        printf '<button type="button" id="themeToggle" class="theme-icon-btn" aria-pressed="false" aria-label="Toggle dark mode" title="Switch between light and dark color theme">'
        printf '<svg class="icon-sun" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
        printf '<svg class="icon-moon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M20.5 14.7A8.5 8.5 0 0 1 9.3 3.5a8.5 8.5 0 1 0 11.2 11.2z" fill="currentColor"/></svg>'
        printf '</button>\n'
        printf '</div>\n'   # .mh-top
        # summary stat badges
        printf '<div class="badges">\n'
        printf '<div class="stat-badge"><div class="n tnum">%s</div><div class="l">Databases</div></div>\n' "${#A_ALIAS[@]}"
        printf '<div class="stat-badge crit"><div class="n tnum">%s</div><div class="l">Crit</div></div>\n' "$n_crit"
        printf '<div class="stat-badge warn"><div class="n tnum">%s</div><div class="l">Warn</div></div>\n' "$n_warn"
        printf '<div class="stat-badge ok"><div class="n tnum">%s</div><div class="l">Quiet</div></div>\n' "$n_quiet"
        printf '<div class="stat-badge dead"><div class="n tnum">%s</div><div class="l">Unreach</div></div>\n' "$n_err"
        printf '</div>\n'   # .badges

        # ---- "Compared windows" strip, built from the FLEET-WINDOW
        # comments parsed above. Omitted entirely when no OK fragment had
        # any (older workdir re-assembled before this feature, or an
        # all-down fleet) -- report stays exactly as before in that case.
        if [[ "$win_maxoff" -ge 0 ]]; then
            printf '<div class="win-strip"><h3>Compared windows</h3><div class="win-chips">\n'
            local woff2 wk label dowv beginv endv datepart endpart v_cnt t_cnt \
                  cls wvtxt tooltip classes
            for (( woff2 = win_maxoff; woff2 >= 0; woff2-- )); do
                [[ -n "${WIN_BEGIN[$woff2]:-}" ]] || continue
                dowv="${WIN_DOW[$woff2]}"; beginv="${WIN_BEGIN[$woff2]}"; endv="${WIN_END[$woff2]}"
                if [[ "$woff2" -eq 0 ]]; then
                    label='current'
                else
                    # STEP may be fractional (0.25 = 15 min) or carry a
                    # leading zero; bash arithmetic is integer-only, and an
                    # error here would lose the whole assembled report.
                    if [[ "$STEP" =~ ^[1-9][0-9]*$ ]]; then
                        wk=$(( woff2 * STEP ))
                        label="-${wk}${STEP_UNIT}"
                    else
                        label="-${woff2}x${STEP}${STEP_UNIT}"
                    fi
                fi
                datepart="${beginv:0:10}"
                if [[ "${endv:0:10}" == "$datepart" ]]; then
                    endpart="${endv:11:5}"
                else
                    endpart="$endv"
                fi
                v_cnt="${WIN_VALID[$woff2]:-0}"; t_cnt="${WIN_TOTAL[$woff2]:-0}"
                cls=''; wvtxt=''; tooltip=''
                if [[ "$v_cnt" -eq 0 ]]; then
                    cls='skip'; wvtxt='skipped'
                    tooltip="${WIN_REASON[$woff2]:-}"
                elif [[ "$v_cnt" -lt "$t_cnt" ]]; then
                    cls='part'; wvtxt="${v_cnt}/${t_cnt} DBs"
                    tooltip="Valid on ${v_cnt} of ${t_cnt} database(s)"
                fi
                classes="win-chip"
                [[ -n "$cls" ]] && classes="$classes $cls"
                [[ "$woff2" -eq 0 ]] && classes="$classes cur"
                printf '<div class="%s" title="%s"><span class="wo">%s</span> %s <time class="tnum">%s &rarr; %s</time>' \
                    "$classes" "$(printf '%s' "$tooltip" | html_escape)" \
                    "$(printf '%s' "$label" | html_escape)" "$(printf '%s' "$dowv" | html_escape)" \
                    "$(printf '%s' "$beginv" | html_escape)" "$(printf '%s' "$endpart" | html_escape)"
                [[ -n "$wvtxt" ]] && printf '<span class="wv">%s</span>' "$(printf '%s' "$wvtxt" | html_escape)"
                printf '</div>\n'
            done
            printf '</div>\n'   # .win-chips
            if [[ "$win_mismatch" -eq 1 ]]; then
                printf '<div class="win-note">Window instants differ across databases (per-DB snapshot snapping) &mdash; times shown from <b>%s</b>; see each row&#39;s drill panel.</div>\n' \
                    "$(printf '%s' "$win_canon_alias" | html_escape)"
            fi
            printf '</div>\n'   # .win-strip
        fi

        # legends: wait-class palette + timeline markers
        printf '<div class="legends">\n'
        printf '<div class="legend-blk" style="flex:2 1 380px"><h3>Wait-class palette (ASH ribbons)</h3><div class="wc-legend">'
        local wc name hex
        for wc in "${WC_LEGEND[@]}"; do
            name="${wc%%:*}"; hex="${wc#*:}"
            printf '<div class="wc-item"><span class="wc-swatch" style="background:%s"></span>%s</div>' \
                "$hex" "$(printf '%s' "$name" | html_escape)"
        done
        printf '</div></div>\n'
        printf '<div class="legend-blk" style="flex:1 1 220px"><h3>Timeline markers</h3><div class="mk-legend">'
        if [[ "${#MK_WHEN[@]}" -gt 0 ]]; then
            local mcol
            for j in "${!MK_WHEN[@]}"; do
                if [[ $((j % 2)) -eq 0 ]]; then mcol='var(--accent)'; else mcol='var(--warn)'; fi
                printf '<div class="mk-item"><span class="mk-glyph" style="color:%s">|</span> %s <time>%s</time></div>' \
                    "$mcol" "$(printf '%s' "${MK_LABEL[$j]}" | html_escape)" "$(printf '%s' "${MK_WHEN[$j]}" | html_escape)"
            done
        else
            printf '<div class="mk-empty">No timeline markers configured.</div>'
        fi
        printf '</div></div>\n'
        printf '</div>\n'   # .legends
        printf '</div>\n'   # .masthead

        # ---- co-anomaly grid (#coanom): DBs x time buckets on one absolute
        # time axis, so a problem several databases share (storage, network,
        # a host, a batch window) lines up as a column.  Markup skeleton +
        # the row order only; the cells are derived client-side by
        # sql/fleet/js_fleet_coanom.plsql (in the chrome) from the
        # window.FLEET_ASH payloads every fragment already carries -- no
        # extract change, no FLEET-COUNTS, no score / sort / exit-code
        # impact, and an older workdir re-assembled with --assemble keeps
        # working (an older chrome without the renderer just leaves the
        # one-line note).  Rows = the table's order: error rows (conf
        # order) then OK rows score-desc.  Aliases match
        # ^[A-Za-z0-9_.-]{1,30}$ (parse_conf), safe in a JS string as is.
        printf '<div class="coanom" id="coanom" role="region" aria-labelledby="ca-h">\n'
        printf '<h2 id="ca-h">Abnormal at the same time<small>one row per database, one column per time bucket; a column lit in several rows points at a shared cause</small></h2>\n'
        if [[ "$n_ok" -gt 0 ]]; then
            printf '<p class="ca-nojs">This grid is drawn in the browser from each database&#39;s ASH payload and needs JavaScript; the table below is unaffected.</p>\n'
        else
            printf '<p class="ca-nojs">No database returned data, so there is nothing to line up in time.</p>\n'
        fi
        printf '<p class="ca-sum"></p>\n'
        printf '<div class="ca-filt" hidden><span class="ca-ft"></span><button type="button" class="ca-clear">Show all databases</button></div>\n'
        printf '<div class="ca-lg"><span>how unusual for that database:</span>'
        printf '<span><i class="ca-sw n"></i>normal</span><span><i class="ca-sw r"></i>raised (z 2&ndash;3)</span>'
        printf '<span><i class="ca-sw f"></i>far out (z 3&ndash;6)</span><span><i class="ca-sw x"></i>extreme (z &ge; 6)</span>'
        printf '<span><i class="ca-sw na"></i>no data</span><span><i class="ca-sw hl"></i>shared bucket</span></div>\n'
        printf '<div class="ca-body"></div>\n'
        printf '<p class="ca-meta"></p>\n'
        printf '<div id="ca-live" class="ca-live" aria-live="polite"></div>\n'
        printf '<script>window.FLEET_COANOM={rows:['
        local casep='' caal
        for i in "${!A_ALIAS[@]}"; do
            caal="${A_ALIAS[$i]}"
            [[ "${IS_ERR[$caal]}" == 1 ]] || continue
            printf '%s["%s",1]' "$casep" "$caal"; casep=','
        done
        for caal in "${sorted_ok[@]}"; do
            printf '%s["%s",0]' "$casep" "$caal"; casep=','
        done
        printf ']};</script>\n'
        printf '</div>\n'   # #coanom

        # ---- F1 toolbar: filter / sort / show / expand-collapse ----
        # Pure markup here -- all behavior is wired client-side in
        # js_fleet_charts.plsql's wireToolbar() against these ids/data-*
        # attributes, reading the row data straight out of the already-
        # rendered table cells (no new payload).
        printf '<div class="toolbar" id="fleetToolbar">\n'
        printf '<input type="search" id="dbFilter" placeholder="Filter databases%s" aria-label="Filter databases by name">\n' "&#8230;"
        printf '<div class="toolbar-group" role="group" aria-label="Sort by"><span class="tb-label">Sort</span>'
        printf '<button type="button" class="tb-pill active" data-sort="score">Score</button>'
        printf '<button type="button" class="tb-pill" data-sort="name">Name</button>'
        printf '<button type="button" class="tb-pill" data-sort="aas">AAS</button>'
        printf '<button type="button" class="tb-pill" data-sort="errors">Errors first</button></div>\n'
        printf '<div class="toolbar-group" role="group" aria-label="Show"><span class="tb-label">Show</span>'
        printf '<button type="button" class="tb-pill active" data-show="all">All</button>'
        printf '<button type="button" class="tb-pill" data-show="crit">Crit</button>'
        printf '<button type="button" class="tb-pill" data-show="warn">Warn+</button></div>\n'
        printf '<div class="toolbar-group">'
        printf '<button type="button" class="tb-btn" id="expandAll">Expand all</button>'
        printf '<button type="button" class="tb-btn" id="collapseAll">Collapse all</button></div>\n'
        printf '</div>\n'   # .toolbar

        # ---- console table ----
        printf '<div class="console"><table class="fleet"><thead><tr>'
        printf '<th style="width:22px"></th>'
        printf '<th style="width:150px">Database</th>'
        printf '<th class="r" style="width:56px" title="10 &times; crit + 3 &times; warn + min(25, top-SQL points)">Score</th>'
        printf '<th class="c" style="width:86px">Crit / Warn</th>'
        printf '<th class="r" style="width:62px">AAS</th>'
        printf '<th style="min-width:220px">Worst finding</th>'
        printf '<th class="c" style="width:122px">DB time trend</th>'
        printf '<th class="c" style="width:186px">ASH by wait class (span)</th>'
        printf '</tr></thead><tbody>\n'

        # error rows first (conf order): a red dbrow + a hidden detail row with
        # the masked connect and last-15 log lines.
        local ecode aliasE dispE reasonE rcvE
        for i in "${!A_ALIAS[@]}"; do
            alias="${A_ALIAS[$i]}"
            [[ "${IS_ERR[$alias]}" == 1 ]] || continue
            aliasE="$(printf '%s' "$alias" | html_escape)"
            dispE="$(printf '%s' "${DISP[$alias]}" | html_escape)"
            reasonE="$(printf '%s' "${REASON[$alias]}" | html_escape)"
            rcvE="$(printf '%s' "${RCV[$alias]}" | html_escape)"
            ecode='ERR'
            if [[ -f "$work/$alias.log" ]]; then
                ecode="$(grep -E 'ORA-[0-9]|TNS-[0-9]' "$work/$alias.log" | head -1 || true)"
                if [[ "$ecode" =~ (ORA|TNS)-[0-9]+ ]]; then ecode="${BASH_REMATCH[0]}"; else ecode='ERR'; fi
            fi
            printf '<tr class="dbrow deadrow" data-db="%s">' "$aliasE"
            printf '<td><svg class="chev" viewBox="0 0 16 16"><path d="M6 4l5 4-5 4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></td>'
            printf '<td><span class="alias-cell"><span class="dot dead"></span><span class="alias">%s <span class="role">unreachable</span></span></span></td>' "$aliasE"
            printf '<td><span class="score s-dead">ERR</span></td>'
            printf '<td style="text-align:center"><span class="pill z">&mdash;</span></td>'
            printf '<td class="aas" style="color:var(--muted)">&mdash;</td>'
            printf '<td><span class="finding"><span class="zbadge c">%s</span><span class="txt">connect failed &mdash; rc=%s</span></span></td>' \
                "$(printf '%s' "$ecode" | html_escape)" "$rcvE"
            printf '<td style="text-align:center;color:var(--muted);font-size:11px">n/a</td>'
            printf '<td style="text-align:center;color:var(--muted);font-size:11px">no fragment</td>'
            printf '</tr>\n'
            printf '<tr class="detailrow dead hidden"><td colspan="8"><div class="detail">'
            printf '<div class="panel-h" style="color:var(--crit)">Connection error</div>'
            printf '<div class="err-conn">connect: <b>%s</b> &middot; rc=%s &mdash; %s</div>' "$dispE" "$rcvE" "$reasonE"
            if [[ -f "$work/$alias.log" ]]; then
                printf '<div class="logtail">%s</div>' "$(tail -n 15 "$work/$alias.log" | html_escape)"
            fi
            # A detail-flagged alias whose extract failed always lands here
            # (run_one_db only attempts the detail run when the extract's rc
            # is 0) -- detail_state resolves this to 'skipped' via the
            # <alias>.detail.rc sentinel run_one_db wrote unconditionally.
            detail_bits "$work" "$alias" "${DETAILFLAG[$alias]:-N}"
            [[ -n "$DLINE" ]] && printf '%s' "$DLINE"
            printf '</div></td></tr>\n'
        done

        # OK rows, score DESC (conf-order tie-break already applied to
        # sorted_ok).  Substitute the row placeholders the extract emitted --
        # they are single-sourced here so the row pills, color and sort order
        # never disagree.  All substituted values are numeric/alpha (no sed
        # metacharacters) EXCEPT the detail/score-bar placeholders, whose HTML
        # can contain '/' (hrefs) -- hence the '|' delimiter and the '&'-free
        # construction in detail_bits/score_bar_html (sed's replacement '&'
        # means "whole match", so a literal '&' there would corrupt the
        # substitution).
        local sscore ssev scpill swpill scrit swarn ssbar
        for alias in "${sorted_ok[@]}"; do
            sscore="${SCORE[$alias]}"; scrit="${CRIT[$alias]}"; swarn="${WARN[$alias]}"
            if   [[ "$sscore" -ge 10 ]]; then ssev=crit
            elif [[ "$sscore" -ge 1  ]]; then ssev=warn
            else ssev=ok; fi
            if [[ "$scrit" -gt 0 ]]; then scpill=c; else scpill=z; fi
            if [[ "$swarn" -gt 0 ]]; then swpill=w; else swpill=z; fi
            ssbar="$(score_bar_html "$scrit" "$swarn" "${PTSCAP[$alias]}" "$max_score")"
            detail_bits "$work" "$alias" "${DETAILFLAG[$alias]:-N}"
            sed -e "s/__FLEET_SCORE__/$sscore/g" \
                -e "s/__FLEET_SEV__/$ssev/g" \
                -e "s/__FLEET_CRIT__/$scrit/g" \
                -e "s/__FLEET_WARN__/$swarn/g" \
                -e "s/__FLEET_CPILL__/$scpill/g" \
                -e "s/__FLEET_WPILL__/$swpill/g" \
                -e "s|__FLEET_SBAR__|${ssbar}|g" \
                -e "s|__FLEET_DETAIL_CHIP__|${DCHIP}|g" \
                -e "s|__FLEET_DETAIL_CHIP_TOP__|${DCHIP_TOP}|g" \
                -e "s|__FLEET_DETAIL_LINE__|${DLINE}|g" \
                "$work/$alias.frag.html"
        done

        printf '</tbody></table></div>\n'
        printf '<div class="hint">Click any row to expand its ASH timeline, headline metrics, findings &amp; drill-down. Rows sorted by severity score.</div>\n'
        printf '<footer class="fleet-footer">AWR Fleet Report v%s &middot; self-contained &middot; inline-SVG charts, no external dependencies &middot; score = 10&times;crit + 3&times;warn + min(25, top-SQL points)</footer>\n' \
            "$FLEET_VERSION"
        printf '</body>\n</html>\n'
    } > "$report.tmp" && mv "$report.tmp" "$report"

    # Post-assembly guard: no row placeholder may survive substitution.  A
    # surviving __FLEET_* token means a frag emitted a placeholder the OK-row
    # sed loop above did not cover (or an error frag leaked one) -- a bug.
    if grep -q '__FLEET_' "$report" 2>/dev/null; then
        echo "warning: unresolved __FLEET_* placeholder(s) survived assembly in $report -- this is a bug." >&2
    fi

    local dstat detail_fail_count=0 detail_timeout_count=0 took secraw
    for i in "${!A_ALIAS[@]}"; do
        alias="${A_ALIAS[$i]}"
        dstat="$(detail_status_word "$work" "${DETAILFLAG[$alias]:-N}" "$alias")"
        # Per-DB extract duration from the .secs file run_one_db wrote; an
        # older workdir re-assembled with --assemble predates it -> "?".
        secraw="$(cat "$work/$alias.secs" 2>/dev/null || true)"
        if [[ "$secraw" =~ ^[0-9]+$ ]]; then took="$(fmt_dur "$secraw")"; else took='?'; fi
        if [[ "${DETAILFLAG[$alias]:-N}" == 'Y' && "$dstat" != 'ok' ]]; then
            detail_fail_count=$((detail_fail_count + 1))
            [[ "$dstat" == 'timeout' ]] && detail_timeout_count=$((detail_timeout_count + 1))
        fi
        if [[ "${IS_ERR[$alias]}" == 1 ]]; then
            printf '%-24s ERROR  rc=%-5s took=%-7s detail=%-7s %s\n' "$alias" "${RCV[$alias]}" "$took" "$dstat" "${REASON[$alias]}"
        else
            printf '%-24s OK     score=%-4s crit=%s warn=%s suppressed=%s topsql_n=%s topsql_pts=%s took=%s detail=%s\n' \
                "$alias" "${SCORE[$alias]}" "${CRIT[$alias]}" "${WARN[$alias]}" "${SUPP[$alias]}" "${NTOP[$alias]}" "${PTS[$alias]}" "$took" "$dstat"
        fi
    done
    echo "Report: $report"
    say "Assembly complete: $n_ok OK ($n_crit crit, $n_warn warn, $n_quiet quiet), $n_err unreachable/error."

    ASSEMBLE_REPORT_PATH="$report"
    ASSEMBLE_OK_COUNT="$n_ok"
    ASSEMBLE_ERR_COUNT="$n_err"
    ASSEMBLE_DETAIL_FAIL_COUNT="$detail_fail_count"
    ASSEMBLE_DETAIL_TIMEOUT_COUNT="$detail_timeout_count"
}

# ===========================================================================
# Dispatch
# ===========================================================================
case "${1:-}" in
    -h|--help)
        usage
        exit 0
        ;;
    --assemble)
        WORK="${2:-}"
        if [[ -z "$WORK" || ! -d "$WORK" ]]; then
            echo "error: --assemble requires an existing workdir (usage: --assemble <workdir>)." >&2
            exit 2
        fi
        # Resolved here (not just the shape-check up top) so a missing
        # explicitly-requested tool is caught before assembling, not after.
        ASM_ARCHIVE_FMT="$(resolve_fleet_archive_fmt "$FLEET_ARCHIVE")" || exit 2
        do_assemble "$WORK"
        asm_archive_ok=1
        if [[ -n "$ASM_ARCHIVE_FMT" ]]; then
            archive_fleet_run "$(dirname "$ASSEMBLE_REPORT_PATH")" "$ASM_ARCHIVE_FMT" || asm_archive_ok=0
        fi
        if [[ "$ASSEMBLE_OK_COUNT" -ge 1 ]]; then
            [[ "$asm_archive_ok" -eq 0 ]] && exit 4
            exit 0
        fi
        exit 3
        ;;
    '')
        usage >&2
        exit 2
        ;;
esac

# ---- positional (non-interactive) path -------------------------------------
CONF_PATH="$1"
TARGET_END="${2:-$DEF_TARGET_END}"
WIN_HOURS="${3:-$DEF_WIN_HOURS}"
WEEKS_BACK="${4:-$DEF_WEEKS_BACK}"
TOP_N="${5:-$DEF_TOP_N}"
STEP="${6:-$DEF_STEP}"
STEP_UNIT="${7:-$DEF_STEP_UNIT}"

_pos_clean target_end "$TARGET_END"
_pos_clean step_unit  "$STEP_UNIT"

v_target_end "$TARGET_END" 2>/dev/null || _pos_die target_end "$TARGET_END" "use AUTO or a real 'YYYY-MM-DD HH24:MI' instant"
v_posdec    "$WIN_HOURS"   2>/dev/null || _pos_die win_hours  "$WIN_HOURS"  "a positive number of hours (e.g. 1 or 0.25)"
v_posint    "$WEEKS_BACK"  2>/dev/null || _pos_die weeks_back "$WEEKS_BACK" "a positive whole number"
v_posint    "$TOP_N"       2>/dev/null || _pos_die top_n      "$TOP_N"      "a positive whole number"
v_posdec    "$STEP"        2>/dev/null || _pos_die step       "$STEP"       "a positive number"
v_step_unit "$STEP_UNIT"   2>/dev/null || _pos_die step_unit  "$STEP_UNIT"  "one of h, d, w"
_pos_clean fleet_template "$FLEET_TEMPLATE"

parse_conf "$CONF_PATH"
parse_markers

# Fail fast if sqlplus is not runnable, before any workdir is created.
check_oracle_env

# Fail fast on a bad FLEET_DETAIL_ECHARTS local path BEFORE any DB is queried
# (a whole fleet run is expensive to waste on a typo caught only afterwards).
resolve_detail_echarts_eff
resolve_detail_echarts_path

# Same fail-fast rationale for FLEET_ARCHIVE: an explicitly-requested zip/tgz
# with the tool missing from PATH is caught now, not after every DB has run.
ARCHIVE_FMT="$(resolve_fleet_archive_fmt "$FLEET_ARCHIVE")" || exit 2

# DETAIL_MARKERS: the already-sanitized fleet-wide MK_WHEN/MK_LABEL arrays,
# joined once as "WHEN|LABEL;;WHEN|LABEL" -- byte-identical format to the
# single-DB report's inline `markers` var (parse_markers already strips the
# reserved ' " ~ \ < > & chars the single-DB format also forbids), so it is
# safe to embed verbatim into every detail run's DEFINE.  Empty when no
# markers were configured.
DETAIL_MARKERS=''
for i in "${!MK_WHEN[@]}"; do
    DETAIL_MARKERS+="${DETAIL_MARKERS:+;;}${MK_WHEN[$i]}|${MK_LABEL[$i]}"
done

RUN_ID="$(date +%Y%m%d%H%M%S)$$"
REPORT_TS="$(date +%Y%m%d%H%M)"
# RUN_DIR: the one per-run output folder every artifact of this run lands in
# -- the assembled console report as index.html (written later by
# do_assemble, which recomputes this same path from REPORT_TS+RUN_ID) and
# each requested detail report as detail_<alias>.html (written by
# run_one_detail, which reads this global directly).  Created up front so
# run_one_detail's background jobs can write into it as soon as they finish,
# without racing do_assemble's own `mkdir -p` of the same path.
RUN_DIR="reports/awr_fleet_${REPORT_TS}_run${RUN_ID}"
WORK="reports/fleet_work_${RUN_ID}"
mkdir -p "$WORK" "$RUN_DIR"

write_manifest "$WORK"
resolve_timeout_bin

# ---- run banner ------------------------------------------------------------
FLEET_T0=$SECONDS
say "AWR fleet report v${FLEET_VERSION}: ${#ALIASES[@]} database(s); window ${WIN_HOURS}h ending ${TARGET_END}; cadence ${STEP}${STEP_UNIT}; ${WEEKS_BACK} prior window(s); top_n ${TOP_N}; template ${FLEET_TEMPLATE}."
if [[ -n "$TIMEOUT_BIN" ]]; then to_desc="${FLEET_TIMEOUT}s (via $TIMEOUT_BIN)"; else to_desc="disabled (no timeout/gtimeout on PATH)"; fi
say "Fan-out: up to ${FLEET_PAR} concurrent; per-DB timeout ${to_desc}; workdir ${WORK}."
n_detail=0; for _d in "${DETAILS[@]}"; do [[ "$_d" == 'Y' ]] && n_detail=$((n_detail + 1)); done
[[ "$n_detail" -gt 0 ]] && say "${n_detail} database(s) flagged for a full single-DB detailed report (template ${FLEET_DETAIL_TEMPLATE})."

# ---- parallel fan-out capped at FLEET_PAR ----------------------------------
# Background jobs + `wait -n` (bash 4.3+) cap concurrency without an external
# job-control tool; every wait is `|| true`-guarded so one bad DB (or one
# `wait -n` racing an already-reaped job) never aborts the fleet under
# set -e.  A per-DB failure is captured entirely inside run_one_db's own rc
# file -- nothing here needs to see it.  A requested detail run rides inside
# the SAME background job (run_one_db calls run_one_detail itself), so
# FLEET_PAR still caps total concurrency -- it never spawns a second slot.
running=0
_ntotal="${#ALIASES[@]}"
for i in "${!ALIASES[@]}"; do
    run_one_db "${ALIASES[$i]}" "${CONNS[$i]}" "${CONN_DISPS[$i]}" "${DETAILS[$i]}" "$((i + 1))" "$_ntotal" &
    running=$((running + 1))
    if [[ "$running" -ge "$FLEET_PAR" ]]; then
        wait -n || true
        running=$((running - 1))
    fi
done
wait || true

say "All per-DB extracts finished in $(fmt_dur "$((SECONDS - FLEET_T0))"). Assembling combined report..."
_ASM_T0=$SECONDS
do_assemble "$WORK"
say "Report assembled in $(fmt_dur "$((SECONDS - _ASM_T0))"); total runtime $(fmt_dur "$((SECONDS - FLEET_T0))")."

# Archive the whole per-run output folder (index.html + every
# detail_<alias>.html) when FLEET_ARCHIVE requested one.  Never undoes a
# successful report -- a failure here only flips the exit code below to 4.
archive_ok=1
if [[ -n "$ARCHIVE_FMT" ]]; then
    archive_fleet_run "$(dirname "$ASSEMBLE_REPORT_PATH")" "$ARCHIVE_FMT" || archive_ok=0
fi

# Keep the workdir when there's something worth debugging: any DB errored
# (pre-existing behaviour) OR any requested detail report did not complete
# successfully (so its .detail.log survives) -- either way FLEET_KEEP_WORK=1
# always wins regardless.  A detail failure never changes the exit code below
# (still 0 as long as >=1 DB row is OK).
if [[ "$ASSEMBLE_ERR_COUNT" -eq 0 && "${ASSEMBLE_DETAIL_FAIL_COUNT:-0}" -eq 0 && "$FLEET_KEEP_WORK" != 1 ]]; then
    rm -rf "$WORK"
elif [[ "$FLEET_KEEP_WORK" != 1 ]]; then
    echo "Keeping workdir '$WORK' for debugging (${ASSEMBLE_ERR_COUNT} DB error(s), ${ASSEMBLE_DETAIL_FAIL_COUNT:-0} detail failure(s))." >&2
fi

# A timeout is the one detail failure with an obvious, actionable fix (raise
# the limit or lift it), so it gets its own targeted stderr hint on top of the
# generic "Keeping workdir" message above.
if [[ "${ASSEMBLE_DETAIL_TIMEOUT_COUNT:-0}" -gt 0 ]]; then
    echo "Hint: ${ASSEMBLE_DETAIL_TIMEOUT_COUNT} detailed report(s) hit the ${FLEET_DETAIL_TIMEOUT}s FLEET_DETAIL_TIMEOUT. Re-run with a higher limit or FLEET_DETAIL_TIMEOUT=0 (no limit), or generate a single DB manually with the drill command shown in its row." >&2
fi

if [[ "$ASSEMBLE_OK_COUNT" -ge 1 ]]; then
    [[ "$archive_ok" -eq 0 ]] && exit 4
    exit 0
fi
exit 3

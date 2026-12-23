#!/usr/bin/env bash
#
# tools/test_dbid_resolve.sh <connect-string>
# Checks sql/lib/dbid_resolve.sql against synthetic snapshot histories.
#
# Needs a database to run the SQL, but reads no AWR and writes nothing: the
# include is taken as it is, with dba_hist_snapshot, CON_DBID and v$database
# replaced by generated rows and constants, and run as plain SELECTs.
# Not part of tools/check.sh, which needs no database.
#
#   tools/test_dbid_resolve.sh / as sysdba      tools/test_dbid_resolve.sh u/p@svc
#
# In every case CON_DBID is 100 unless given, the CDB root is 900.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 1 ]] || { sed -n '3,14p' "$0"; exit 2; }

SQL="$(mktemp)"; trap 'rm -f "$SQL"' EXIT
CASES=()

# hist <dbid> <from> <to> <minutes>: one history on a regular grid
hist() {
    printf "SELECT %s dbid, CAST(TO_DATE('%s','YYYY-MM-DD HH24:MI') + (LEVEL-1)*%s/1440 AS TIMESTAMP) end_interval_time, 1 instance_number FROM dual CONNECT BY TO_DATE('%s','YYYY-MM-DD HH24:MI') + (LEVEL-1)*%s/1440 <= TO_DATE('%s','YYYY-MM-DD HH24:MI') + 1/86400" \
        "$1" "$2" "$4" "$2" "$4" "$3"
}

# t <name> <target_end> <weeks_back> <step_unit> <dbids> <con_dbid> <expected> <history>...
# expected: dbid | dbid_list | dbid_skipped | report_dbid_list | eff_ts
t() {
    local name="$1" te="$2" wb="$3" su="$4" pin="$5" own="$6" want="$7" rows='' h
    shift 7
    for h in "$@"; do rows+="${rows:+ UNION ALL }SELECT * FROM ($h)"; done
    [[ -n "$rows" ]] || rows="SELECT * FROM ($(hist 1 '2026-01-01 00:00' '2026-01-01 00:00' 60)) WHERE 1=0"
    CASES+=("$name|$want")
    {
        printf "DEFINE target_end='%s'\nDEFINE win_hours=1\nDEFINE weeks_back=%s\nDEFINE step=1\nDEFINE step_unit='%s'\nDEFINE inst_num=0\nDEFINE dbids='%s'\n" "$te" "$wb" "$su" "$pin"
        echo "SELECT 'R|$((${#CASES[@]} - 1))|' || dbid || ' | ' || dbid_list || ' | ' || dbid_skipped || ' | ' || report_dbid_list || ' | ' || TO_CHAR(eff_ts,'MM-DD HH24:MI') FROM ("
        sed -e "s/^    WITH prm AS (/    WITH snap_t AS ($(printf '%s' "$rows" | sed 's/[\/&]/\\&/g')),\n    prm AS (/" \
            -e 's/dba_hist_snapshot/snap_t/' \
            -e "s/SYS_CONTEXT('USERENV','CON_DBID')/$own/" \
            -e 's/v\$database v/(SELECT 900 AS dbid FROM dual) v/' \
            sql/lib/dbid_resolve.sql | fold -s -w 2000
        echo ");"
    } >> "$SQL"
}

{ echo "SET DEFINE '~' VERIFY OFF FEEDBACK OFF HEADING OFF PAGESIZE 0 LINESIZE 400 TRIMSPOOL ON SQLBLANKLINES ON TAB OFF"
  echo "ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,';"; } > "$SQL"

E='2026-06-10 12:00'
root="$(hist 900 '2026-05-01 00:00' '2026-06-10 13:00' 60)"
own="$(hist 100 '2026-05-01 00:00' '2026-06-10 13:00' 60)"

# --- no overlap: every history is read, as before
t 'one history'                     "$E" 4 w '' 100 '100 | 100 |  | 100 | 06-10 12:00' "$own"
t 'PDB that sees only the root'     "$E" 4 w '' 100 '900 | 900 |  | 900 | 06-10 12:00' "$root"
t 'plugged-in non-CDB'              "$E" 4 w '' 100 '100 | 50,100 |  | 50,100 | 06-10 12:00' \
    "$(hist 50 '2026-05-01 00:00' '2026-06-01 00:00' 60)" "$(hist 100 '2026-06-01 01:00' '2026-06-10 13:00' 60)"
t 'plugged-in, end before the move' '2026-05-29 12:00' 2 w '' 100 '100 | 50,100 |  | 50,100 | 05-29 12:00' \
    "$(hist 50 '2026-05-01 00:00' '2026-06-01 00:00' 60)" "$(hist 100 '2026-06-01 01:00' '2026-06-10 13:00' 60)"
t 'no AWR at all'                   "$E" 4 w '' 100 '100 | 100 |  | 100 | 06-10 12:00'
t 'off-grid end snaps back'         '2026-06-10 12:40' 4 w '' 100 '100 | 100 |  | 100 | 06-10 12:00' "$own"

# --- overlap: one is chosen
t 'own and root both complete'      "$E" 4 w '' 100 '100 | 100 | 900 | 100,900 | 06-10 12:00' "$own" "$root"
t 'one manual own snapshot'         "$E" 4 w '' 100 '900 | 900 | 100 | 900 | 06-10 12:00' \
    "$(hist 100 '2026-05-20 06:48' '2026-05-20 06:48' 60)" "$root"
t 'own only 2 days old, weekly'     "$E" 4 w '' 100 '900 | 900 | 100 | 900 | 06-10 12:00' \
    "$(hist 100 '2026-06-08 12:00' '2026-06-10 13:00' 60)" "$root"
t 'own only 2 days old, hourly'     "$E" 4 h '' 100 '100 | 100 | 900 | 100,900 | 06-10 12:00' \
    "$(hist 100 '2026-06-08 12:00' '2026-06-10 13:00' 60)" "$root"
t 'own covers 3 of 4 priors'        "$E" 4 w '' 100 '100 | 100 | 900 | 100,900 | 06-10 12:00' \
    "$(hist 100 '2026-05-19 12:00' '2026-06-10 13:00' 60)" "$root"
t 'own stopped 5 days ago'          "$E" 4 h '' 100 '900 | 900 | 100 | 900 | 06-10 12:00' \
    "$(hist 100 '2026-05-01 00:00' '2026-06-05 12:00' 60)" "$root"
t 'plugged-in, root overlaps both'  "$E" 4 w '' 100 '100 | 50,100 | 900 | 50,100,900 | 06-10 12:00' \
    "$(hist 50 '2026-04-20 00:00' '2026-05-10 00:00' 60)" "$(hist 100 '2026-05-10 01:00' '2026-06-10 13:00' 60)" "$root"
t 'end follows the chosen history'  '2026-06-10 11:40' 4 w '' 100 '900 | 900 | 100 | 900 | 06-10 11:00' \
    "$(hist 100 '2026-06-10 11:38' '2026-06-10 11:38' 60)" "$root"
t 'imported AWR of another DB'      "$E" 4 w '' 900 '900 | 900 | 333 | 900 | 06-10 12:00' \
    "$root" "$(hist 333 '2026-05-05 00:00' '2026-06-01 00:00' 60)"

# --- dbids
t 'dbids picks the root'            "$E" 4 w '900' 100 '900 | 900 |  | 900 | 06-10 12:00' "$own" "$root"
t 'dbids picks the own history'     "$E" 4 w '100' 100 '100 | 100 |  | 100,900 | 06-10 12:00' "$own" "$root"
t 'dbids keeps an overlap'          "$E" 4 w ' 100, 900 ' 100 '900 | 100,900 |  | 100,900 | 06-10 12:00' "$own" "$root"
t 'dbids without snapshots aborts'  "$E" 4 w '777' 100 'ORA-01722' "$own" "$root"
echo EXIT >> "$SQL"

[[ -z "${KEEP_SQL:-}" ]] || cp "$SQL" "$KEEP_SQL"
OUT="$(sqlplus -S -L "$@" < "$SQL")"
fail=0
for i in "${!CASES[@]}"; do
    name="${CASES[$i]%%|*}"; want="${CASES[$i]#*|}"
    got="$(printf '%s\n' "$OUT" | sed -n "s/^R|$i|//p" | sed 's/ *$//')"
    # the aborting case is the only one without a row
    [[ -n "$got" ]] || got="$(printf '%s\n' "$OUT" | sed -n 's/^\(ORA-[0-9]*\).*/\1/p' | head -1)"
    if [[ "$got" == "$want" ]]; then echo "ok    $name"
    else fail=1; echo "FAIL  $name"; echo "      want: $want"; echo "      got:  ${got:-nothing}"; fi
done
[[ "$fail" -eq 0 ]] || { printf '%s\n' "$OUT" | grep -n 'ORA-\|SP2-' | head; exit 1; }

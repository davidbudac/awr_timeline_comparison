#!/usr/bin/env bash
# tools/test_repo_tools.sh -- tests tools/list_awr_views.sh and the column
# check of tools/gen_repo_ddl.sh on a copy of the tree, with a stand-in for
# sqlplus.  Needs no database; tools/check.sh runs it.
set -u
cd "$(dirname "$0")/.." || exit 2
tmp=$(mktemp -d) || exit 2
trap 'rm -rf "$tmp"' EXIT
fail=0
ok()  { echo "ok    $1"; }
bad() { echo "FAIL  $1"; fail=1; }

mkdir -p "$tmp/server" "$tmp/repo" "$tmp/bin"
cp -r awr_trend.sql awr_explorer.sql awr_fleet_extract.sql sql tools "$tmp/"
cp -r server/sql "$tmp/server/"
cp -r repo/ddl "$tmp/repo/"

# finds <case> <mode or ""> <view> <SQL line of a new section>
finds() {
    local out rc
    printf '%s\n' "$4" > "$tmp/sql/99_test.sql"
    out=$(timeout 60 bash "$tmp/tools/list_awr_views.sh" $2); rc=$?
    if [ "$rc" -eq 0 ] && grep -qx "$3" <<< "$out"; then ok "list_awr_views $2: $1"; else bad "list_awr_views $2: $1 (exit code $rc, 124 = it hangs)"; fi
}
for mode in '' --mentions; do
    finds 'plain FROM'             "$mode" DBA_HIST_LATCH      'SELECT 1 FROM dba_hist_latch l;'
    finds 'comma join'             "$mode" DBA_HIST_LATCH      'SELECT 1 FROM dual, dba_hist_latch l;'
    finds 'comma after a view'     "$mode" DBA_HIST_LATCH      'SELECT 1 FROM dba_hist_snapshot s, dba_hist_latch l;'
    finds 'third of a comma list'  "$mode" DBA_HIST_ROWCACHE_SUMMARY 'SELECT 1 FROM dba_hist_snapshot s, sys.dba_hist_latch l, dba_hist_rowcache_summary r;'
done
printf '%s\n' 'SELECT a, dba_hist_latch FROM dual; -- FROM dba_hist_latch' > "$tmp/sql/99_test.sql"
if grep -qx DBA_HIST_LATCH <<< "$(timeout 60 bash "$tmp/tools/list_awr_views.sh")"; then bad 'list_awr_views: a column or a comment is no read'; else ok 'list_awr_views: a column or a comment is no read'; fi

# The stand-in prints the committed columns, with 200 KB more: larger than a
# pipe, so that a reader that stops early would always break the writer.
f=$tmp/repo/ddl/columns_19c.txt
awk 'BEGIN { for (i = 1; i <= 5000; i++) printf "DBA_HIST_UNDOSTAT FILLER_COLUMN_%05d Y NUMBER\n", i }' >> "$f"
printf '#!/bin/sh\ncat > /dev/null\ncat "$FAKE_COLUMNS"\n' > "$tmp/bin/sqlplus"
chmod +x "$tmp/bin/sqlplus"
compare() { PATH="$tmp/bin:$PATH" FAKE_COLUMNS=$1 bash "$tmp/tools/gen_repo_ddl.sh" --compare / as sysdba 2>&1; }
if out=$(compare "$f"); then ok 'gen_repo_ddl --compare: equal columns'; else bad "gen_repo_ddl --compare: equal columns ($(head -c 200 <<< "$out"))"; fi
grep -v '^DBA_HIST_OSSTAT ' "$f" > "$tmp/less"
out=$(compare "$tmp/less"); rc=$?
if [ "$rc" -ne 0 ] && grep -q 'DBA_HIST_OSSTAT is not visible' <<< "$out"; then ok 'gen_repo_ddl --compare: a view that is not readable'; else bad 'gen_repo_ddl --compare: a view that is not readable'; fi
sed 's/^DBA_HIST_OSSTAT VALUE /DBA_HIST_OSSTAT VALUE_NEW /' "$f" > "$tmp/other"
if out=$(compare "$tmp/other"); then bad 'gen_repo_ddl --compare: another column name'; else ok 'gen_repo_ddl --compare: another column name'; fi
exit "$fail"

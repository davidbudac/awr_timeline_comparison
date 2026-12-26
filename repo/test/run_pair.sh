#!/usr/bin/env bash
# repo/test/run_pair.sh -- one report window, run through two connections.
#   A=<connect> B=<connect> OUT=<dir> repo/test/run_pair.sh <tag> <args of run_awr_trend.sh after the connect string...>
# Env vars such as SQLMON pass through; A_DBIDS is DBIDS for A only (a reader
# never needs it).  REPORT is classic unless set: that report has the
# sections repo/test/compare.py compares.  Run from the project root.  Writes
# OUT/<tag>.a.html, <tag>.b.html and their logs; a packed page is written
# unpacked (tools/unpack_report.py), so that grep and the comparison can read
# it.  Exit code 1 when a run wrote no report.
set -u
tag=$1; shift
bad=0
mkdir -p "$OUT"
for side in a b; do
    case $side in a) c=$A d=${A_DBIDS:-};; b) c=$B d='';; esac
    t0=$(date +%s)
    DBIDS=$d REPORT=${REPORT:-classic} ./run_awr_trend.sh "$c" "$@" > "$OUT/$tag.$side.log" 2>&1
    rc=$?
    f=$(sed -n 's/.*Report written to: *\(reports\/[^ ]*\.html\).*/\1/p' "$OUT/$tag.$side.log" | tail -1)
    if [ -n "$f" ] && grep -q 'id="awr-page"' "$f"; then
        python3 tools/unpack_report.py "$f" > "$OUT/$tag.$side.html" && rm -f "$f" || f=''
    elif [ -n "$f" ]; then
        mv "$f" "$OUT/$tag.$side.html" || f=''
    fi
    if [ -z "$f" ]; then
        echo "$tag $side rc=$rc NO REPORT, see $OUT/$tag.$side.log"
        bad=1
        continue
    fi
    echo "$tag $side rc=$rc $(( $(date +%s) - t0 ))s $(wc -c < "$OUT/$tag.$side.html") bytes, 'needs SELECT on': $(grep -c 'needs SELECT on' "$OUT/$tag.$side.html"), ORA-: $(grep -c 'ORA-[0-9]' "$OUT/$tag.$side.html")"
done
exit "$bad"

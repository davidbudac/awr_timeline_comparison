#!/usr/bin/env bash
# B-0 spike: one report window, run on the source and through the reader.
#   SRC=<connect of the source user> RDR=<connect of the reader> \
#   repo/spike/run_pair.sh <tag> <runs> <run_awr_trend.sh args after connect...>
# Env vars such as SQLMON pass through.  Run from the project root on the VM.
# Output: ~/awrspk_out/<tag>.<s|r><n>.html and .log (run order s1 r1 s2 r2:
# s1 against s2 shows what is not deterministic on one side alone).
# Exit code 1 when a run wrote no report.
set -u
bad=0
tag=$1 runs=$2; shift 2
out=~/awrspk_out; mkdir -p "$out"
n=1
while [ "$n" -le "$runs" ]; do
    for side in s r; do
        case $side in s) c=$SRC;; r) c=$RDR;; esac
        t0=$(date +%s)
        ./run_awr_trend.sh "$c" "$@" > "$out/$tag.$side$n.log" 2>&1
        rc=$?
        f=$(sed -n 's/.*Report written to: *\(reports\/[^ ]*\.html\).*/\1/p' "$out/$tag.$side$n.log" | tail -1)
        if [ -z "$f" ] || ! cp "$f" "$out/$tag.$side$n.html"; then
            echo "$tag $side$n rc=$rc NO REPORT, see $out/$tag.$side$n.log"
            bad=1
            continue
        fi
        echo "$tag $side$n rc=$rc $(( $(date +%s) - t0 ))s $f $(wc -c < "$out/$tag.$side$n.html")B ora=$(grep -c 'ORA-[0-9]' "$out/$tag.$side$n.html")"
    done
    n=$((n + 1))
done
exit "$bad"

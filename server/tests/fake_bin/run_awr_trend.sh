#!/usr/bin/env bash
# fake_bin/run_awr_trend.sh -- test double for the real run_awr_trend.sh,
# used only by server/tests. Takes the same 12 positionals and env vars,
# writes a small report with an awr-findings block and prints the same
# "Report written to:" line.
#
# Test knobs (env vars):
#   FAKE_SLEEP      seconds to sleep first
#   FAKE_RC         exit with this code, without writing a report
#   FAKE_NO_LINE    1 = write the report but do not announce it
#   FAKE_FINDINGS   file whose content replaces the default findings block
#   FAKE_ARGS_OUT   file that receives the argv and the env knobs, one per line
set -uo pipefail

if [[ -n "${FAKE_ARGS_OUT:-}" ]]; then
    {
        for a in "$@"; do printf 'arg=%s\n' "$a"; done
        for v in MARKERS ECHARTS SQLMON DESIGN DBIDS ARCHIVE REPORT HISTORY_DAYS; do printf '%s=%s\n' "$v" "${!v-<unset>}"; done
    } > "$FAKE_ARGS_OUT"
fi
[[ -n "${FAKE_SLEEP:-}" ]] && sleep "$FAKE_SLEEP"

echo "[awr_trend 10:00:01.123] 07 summary"
if [[ -n "${FAKE_RC:-}" ]]; then
    echo "ORA-01017: invalid username/password; logon denied"
    exit "$FAKE_RC"
fi

mkdir -p reports
REPORT="reports/awr_trend_FAKE_1_202601010000_run$$.html"
{
    echo '<html><body>fake single report'
    if [[ -n "${FAKE_FINDINGS:-}" ]]; then
        cat "$FAKE_FINDINGS"
    else
        echo '<script type="application/json" id="awr-findings">{"schema":1,"report":{"db_name":"FAKE","dbid":1,"target_end":"2026-01-01 00:00:00"},"counts":{"cards":2,"large":1,"moderate":1},"cards":['
        echo '{"id":"f-io","label":"Physical I/O","severity":"large","impact_aas":6.313},'
        echo '{"id":"f-q","label":"Queueing waits","severity":"moderate","impact_aas":null}'
        echo ']}</script>'
    fi
    echo '</body></html>'
} > "$REPORT"
[[ "${FAKE_NO_LINE:-}" == 1 ]] || printf '\n  Report written to: %s\n\n' "$REPORT"
exit 0

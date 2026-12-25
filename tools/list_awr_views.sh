#!/usr/bin/env bash
# tools/list_awr_views.sh [--mentions]
# Prints the AWR views the report reads, one per line, in upper case.  Needs
# no database.
#
# Sources: the two drivers, everything under sql/ and the server's calendar
# probe.  A view counts as read when its name follows FROM, JOIN or a comma of
# a FROM list, in static SQL or inside a dynamic SQL string.  Comments are
# skipped, and so is sql/lib/finding_hints.plsql: it holds the text of
# commands the reader of a report can copy, no SQL the report runs.
#
# --mentions prints every DBA_HIST_* name that occurs outside a comment
# instead, whatever stands before it.  lint.sh compares that longer list too,
# so a read in a form this script does not know cannot go unnoticed.
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")/.."

mode=reads
[ "${1:-}" = "--mentions" ] && mode=mentions

files() {
    printf '%s\n' awr_trend.sql awr_fleet_extract.sql server/sql/probe.sql
    find sql -type f \( -name '*.sql' -o -name '*.plsql' \) ! -name 'finding_hints.plsql' ! -name 'js_*' ! -name 'css_*'
}

# One line per file set, comments cut, upper case, so that a name on the line
# after its FROM is found as well.
files | sort | while IFS= read -r f; do
    sed -e 's/--.*$//' "$f"
    echo ';'
done | tr '\n\t' '  ' | tr '[:lower:]' '[:upper:]' | awk -v mode="$mode" '
    {
        s = $0
        seen = ""    # the end of the text before s, so a list is known as a whole
        while (match(s, /DBA_HIST_[A-Z0-9_]*[A-Z0-9]/)) {
            # match() below overwrites RSTART and RLENGTH
            name = substr(s, RSTART, RLENGTH)
            before = substr(s, 1, RSTART - 1)
            s = substr(s, RSTART + RLENGTH)
            if (length(before) > 400) before = substr(before, length(before) - 399)
            before = seen before
            seen = before name
            if (length(seen) > 400) seen = substr(seen, length(seen) - 399)
            sub(/(SYS\.|")+$/, "", before)
            ok = (mode == "mentions")
            if (before ~ /(FROM|JOIN) +$/) ok = 1
            # a, b in a FROM list: the last keyword before the comma is FROM
            else if (before ~ /, *$/) {
                t = before
                kw = ""
                while (match(t, /(FROM|SELECT|WHERE|ORDER BY|GROUP BY) /)) { kw = substr(t, RSTART, 4); t = substr(t, RSTART + RLENGTH) }
                if (kw == "FROM") ok = 1
            }
            if (ok) print name
        }
    }' | sort -u

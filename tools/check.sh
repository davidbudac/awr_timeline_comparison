#!/usr/bin/env bash
# tools/check.sh -- every DB-free check in one command (CI runs exactly this).
#   1. ./lint.sh                      static lint of the SQL*Plus sources
#   2. bash -n                        syntax of every tracked *.sh
#   3. strict Python parse            any SyntaxWarning in a tracked *.py is an error
#   4. server unit tests              python3 -m unittest (stdlib only)
#      terminal UI tests              tui/tests, in a pseudo terminal, about 45 s
#   5. generated docs                 demo pages, policy page + home page data match their
#                                     generators; sql/explorer/app.plsql matches its sources
#   6. client JS unit tests           tools/js_unit_tests.js, tools/js_explorer_tests.js
#                                     (the explorer's sections against their Python twins,
#                                     about 10 s); skipped without node
#   7. repository tools               tools/test_repo_tools.sh, on a temporary copy
# Read-only: writes nothing but Python bytecode caches.  Dev/CI tooling only;
# nothing in the report path may depend on it.
set -u
cd "$(dirname "$0")/.." || exit 2
fail=0
step() { printf '\n== %s\n' "$1"; }

step "lint.sh"
./lint.sh || fail=1

step "repository tools"
tools/test_repo_tools.sh || fail=1

step "bash -n (tracked *.sh)"
for f in $(git ls-files '*.sh'); do
    bash -n "$f" || { echo "syntax error: $f"; fail=1; }
done

step "python strict parse (tracked *.py)"
python3 -W error - <<'PY' || fail=1
import ast
import subprocess
import sys

bad = 0
files = subprocess.check_output(["git", "ls-files", "*.py"]).decode().split()
for path in files:
    with open(path, encoding="utf-8") as fh:
        src = fh.read()
    try:
        ast.parse(src, path)
    except (SyntaxError, Warning) as exc:
        print("%s: %s" % (path, exc))
        bad = 1
print("%d file(s) parsed" % len(files))
sys.exit(bad)
PY

step "server unit tests"
python3 -m unittest discover -s server/tests -t . || fail=1

step "terminal UI tests"
python3 -m unittest discover -s tui/tests -t . || fail=1

step "client JS unit tests (node)"
if command -v node >/dev/null 2>&1; then
    node tools/js_unit_tests.js || fail=1
    node tools/js_explorer_tests.js || fail=1
else
    echo "node not found: skipped"
fi

step "generated files are fresh (demo pages, policy page, home page data, explorer script)"
python3 tools/explorer_build.py --check || fail=1
python3 demo/gen_demo_report.py --check || fail=1
python3 demo/gen_demo_explorer.py --check || fail=1
python3 docs/gen_policy_doc.py --check || fail=1
python3 docs/gen_site_data.py --check || fail=1

echo
if [ "$fail" -eq 0 ]; then echo "check.sh: all checks passed"; else echo "check.sh: FAILED"; fi
exit "$fail"

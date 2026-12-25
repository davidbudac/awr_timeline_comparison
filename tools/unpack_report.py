#!/usr/bin/env python3
"""
Prints the page inside a report file as plain HTML.  awr_trend.sql writes the
page packed (sql/lib/pack.plsql) and the browser opens it, so an editor, grep
or diff on the file finds nothing; use them on this output.

    python3 tools/unpack_report.py reports/awr_trend_X.html > plain.html

An explorer report holds the pieces of the page and its script; the rows of
AWR are in elements of their own, which are left out here.  Developer tool:
no report run needs it.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "demo"))
from awrdemo import pack  # noqa: E402

if len(sys.argv) != 2:
    sys.exit(__doc__.strip())
with open(sys.argv[1], encoding="utf-8", errors="replace") as fh:
    html = fh.read()
if 'id="awr-page"' not in html:
    sys.exit("no packed page in " + sys.argv[1] + ": it is plain HTML already, or no report")
sys.stdout.reconfigure(encoding="utf-8")
sys.stdout.write(pack.read(html))

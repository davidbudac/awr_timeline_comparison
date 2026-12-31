#!/usr/bin/env python3
"""
Generate the DEMO explorer page: what awr_explorer.sql writes, fed from the
synthetic world of awrdemo/model.py.  No Oracle needed.

Everything but the numbers is lifted from awr_explorer.sql and the files it
includes (awrdemo/shell.py), so it cannot drift from the real report; the data
parts come from awrdemo/parts.py.  The page holds the last 58 days of the demo
database and opens on the defaults, like REPORT=explorer without arguments.

    python3 demo/gen_demo_explorer.py              # -> docs/examples/demo_busy_db_explorer.html (tidy)
                                                   #    and demo_busy_db_explorer_classic.html
    python3 demo/gen_demo_explorer.py --design=classic out.html   # one page; or tidy, quiet, dashboard
    python3 demo/gen_demo_explorer.py --design=classic --cdn out.html   # link ECharts instead of inlining it
    python3 demo/gen_demo_explorer.py --check      # write nothing, exit 1 if a page is stale
    python3 demo/gen_demo_explorer.py --fixture=weekly DIR
                                                   # for tools/js_explorer_tests.js: the data
                                                   # parts packed and as text, and the sections
                                                   # as the Python twins print them (or =daily)
"""
from __future__ import annotations

import importlib
import json
import multiprocessing
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import gen_demo_report as classic               # noqa: E402
from awrdemo import chrome, model, pack, parts, shell  # noqa: E402

EXAMPLES = os.path.join(chrome.ROOT, "docs", "examples")
# the committed pages: the default look, and the classic one of the same run
PAGES = {"tidy": os.path.join(EXAMPLES, "demo_busy_db_explorer.html"),
         "classic": os.path.join(EXAMPLES, "demo_busy_db_explorer_classic.html")}
HISTORY_DAYS = 58       # sql/defaults.sql: 8 weeks and 2 days

# the comparisons of the fixture: name -> (step in hours, prior windows, days the
# database holds: enough for the windows, a full history only costs time)
CASES = {"weekly": (168.0, 4, 30), "daily": (24.0, 7, 16)}


def markers(w) -> str:
    out = []
    for t, label in w.markers:
        lbl = label.replace("\\", "\\\\").replace('"', '\\"').replace("</", "<\\/")
        out.append('<script>window.AWR_MARKERS.push({t:"' + t.strftime("%Y-%m-%d %H:%M") + '",label:"' + lbl + '"});</script>')
    return "\n".join(out)


def each(fn, names) -> dict:
    """name -> fn(name), one process per name where the system can fork"""
    if "fork" not in multiprocessing.get_all_start_methods():
        return {n: fn(n) for n in names}
    with ProcessPoolExecutor(mp_context=multiprocessing.get_context("fork")) as ex:
        return dict(zip(names, ex.map(fn, names)))


def render(designs, cdn: bool = False):
    """(design, page) for each design; the data parts are the same in all of them"""
    w = model.world()
    # REPORT=explorer ./run_awr_trend.sh <connect>, no other argument
    p = parts.Parts(w, HISTORY_DAYS * 24, opens={"n": 4, "plain": 1})
    got = each(p.element, ["00_meta", *parts.FILE])
    for design in designs:
        html = shell.render(got.__getitem__, w.run_id, w.awr_version, design, "" if cdn else w.echarts, markers(w))
        # design tidy draws every chart itself and links no ECharts
        yield design, html if cdn or design == "tidy" else classic.inline_echarts(html, w.echarts)


def fixture(name: str, out: str) -> None:
    model.STEP_HOURS, model.WEEKS_BACK, days = CASES[name]
    model.SNAP_FIRST = model.TARGET_END - timedelta(days=days)
    w = model.World()
    p = parts.Parts(w, len(w.snaps) - 1, exact=True)
    os.makedirs(out, exist_ok=True)
    files = {part + ".tsv": text for part, text in each(p.text, list(parts.FILE.values())).items()}
    files.update({f"{part}.part": pack.data(part, files[part + ".tsv"]) for part in parts.FILE.values()})
    files["meta.json"] = p.meta().split("window.AWR_META=", 1)[1].rsplit(";", 1)[0]
    files["want.json"] = json.dumps({mod: importlib.import_module("awrdemo.sections." + mod).emit(w)
                                     for mod, _tag in classic.SECTIONS})
    for f, text in files.items():
        with open(os.path.join(out, f), "w", encoding="ascii") as fh:
            fh.write(text)


def main(argv) -> int:
    flags = {a.split("=", 1)[0]: a.partition("=")[2] for a in argv if a.startswith("--")}
    args = [a for a in argv if not a.startswith("--")]
    if "--fixture" in flags:
        fixture(flags["--fixture"], args[0])
        return 0
    pages = PAGES
    if args or "--design" in flags:
        design = flags.get("--design") or "tidy"
        if not args and design not in PAGES:
            print(f"--design={design} has no committed page: name a file to write.", file=sys.stderr)
            return 2
        pages = {design: args[0] if args else PAGES[design]}
    stale = 0
    for design, html in render(pages, "--cdn" in flags):
        path = pages[design]
        if "--check" in flags:
            try:
                with open(path, encoding="utf-8") as fh:
                    current = pack.unpack(fh.read())
            except OSError:
                current = None
            if current != pack.unpack(html):
                print(f"STALE: {path} is not what the generator produces now. "
                      "Run: python3 demo/gen_demo_explorer.py  and commit the result.")
                stale = 1
            else:
                print(f"up to date: {path}")
            continue
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(html)
        print(f"wrote {path} ({len(html.encode('utf-8')) / 1024:.0f} KB)")
    return stale


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

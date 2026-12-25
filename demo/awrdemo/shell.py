"""
Render what awr_explorer.sql writes, without Oracle: walk the driver from
SPOOL to SPOOL OFF, print its PUT_LINE texts and those of every file it
includes, and call `part(name)` where a data part (sql/explorer/NN_*.sql)
belongs.  What is printed between sql/lib/page_open.sql and
sql/lib/pack_page.sql goes into one packed element, as there.  Nothing of the
page is written down here, so the demo page and the real report cannot differ
in anything but the data.  classic() puts a page of the classic report into
the file awr_trend.sql writes around it.
"""
from __future__ import annotations

import re

from . import chrome, pack

_CASE = re.compile(r"CASE WHEN TRIM\('~echarts'\) IS NULL\s*THEN ('(?:[^']|'')*')\s*ELSE ('(?:[^']|'')*') END")


def _block(src: str, var: dict) -> list[str]:
    """The PUT_LINE texts of a stretch of PL/SQL."""
    src = _CASE.sub(lambda m: m.group(2 if var["echarts"] else 1), chrome._strip_comments(src))
    out, pos = [], 0
    while True:
        m = chrome._CALL.search(src, pos)
        if not m:
            return out
        pos = chrome._find_call_end(src, m.end() - 1)
        text, ok = chrome._eval_concat(src[m.end():pos - 1])
        if not ok:
            raise ValueError("not a literal PUT_LINE: " + src[m.start():pos][:120])
        out.append(re.sub(r"~(\w+)", lambda v: str(var[v.group(1)]), text))


OPEN = object()         # page_open.sql was here


def _file(rel: str, var: dict, part, markers: str) -> list[str]:
    if rel == "sql/lib/page_open.sql":
        return [OPEN]
    if rel == var["marker_include"]:
        return [markers] if markers else []
    if rel.startswith("sql/explorer/") and rel[13:15].isdigit():
        return [part(rel[13:-4])]
    with open(chrome.sql_path(rel), encoding="utf-8") as fh:
        return _walk(fh.read(), var, part, markers)


def _walk(src: str, var: dict, part, markers: str) -> list[str]:
    out, buf = [], []
    for line in src.split("\n"):
        if not line.startswith("@@"):
            buf.append(line)
            continue
        out += _block("\n".join(buf), var)
        buf = []
        rel = re.sub(r"~(\w+)", lambda v: str(var[v.group(1)]), line[2:].strip())
        if rel == "sql/lib/pack_page.sql":
            i = out.index(OPEN)
            out[i:] = [pack.page("\n".join(out[i + 1:]) + "\n")]
        elif rel != "sql/lib/debug_log.sql":
            out += _file(rel, var, part, markers)
    return out + _block("\n".join(buf), var)


def render(part, run_id: str, version: str, design: str = "classic", echarts: str = "", markers: str = "",
           sqlmon: bool = True) -> str:
    """part(name) -> the text SQL*Plus prints for sql/explorer/<name>.sql."""
    plain, tidy = design == "classic", design == "tidy"
    var = {"run_id": run_id, "awr_version": version, "echarts": echarts, "design_name": design,
           "ix_page": "sql/explorer/page_tidy.sql" if tidy else "sql/explorer/page_classic.sql",
           "ix_look": "sql/explorer/tidy.plsql" if tidy else "sql/lib/no_design.sql",
           "page_echarts": "sql/lib/no_design.sql" if tidy else "sql/lib/page_echarts.sql",
           "design_head": "sql/lib/no_design.sql" if plain else "sql/lib/design_head.sql",
           "design_tail": "sql/lib/no_design.sql" if plain else "sql/lib/design_tail.sql",
           "marker_include": "sql/lib/no_markers.sql",
           "sqlmon_include": "sql/explorer/50_sqlmon.sql" if sqlmon else "sql/lib/no_sqlmon.sql"}
    return "\n".join(_walk(_driver("awr_explorer.sql"), var, part, markers)) + "\n"


def _driver(name: str) -> str:
    with open(chrome.sql_path(name), encoding="utf-8") as fh:
        src = fh.read()
    a = src.index("SPOOL ~report_path\n") + len("SPOOL ~report_path\n")
    return src[a:src.index("\nSPOOL OFF")]


def classic(page: str, run_id: str, echarts: str) -> str:
    src, var = _driver("awr_trend.sql"), {"run_id": run_id, "echarts": echarts, "marker_include": "",
                                          "page_echarts": "sql/lib/page_echarts.sql"}
    a, b = "@@sql/lib/page_head.sql", "@@sql/lib/pack_page.sql"
    head = _walk(src[:src.index(a) + len(a)], var, None, "")
    return "\n".join(head[:-1] + [pack.page(page)] + _walk(src[src.index(b) + len(b):], var, None, "")) + "\n"

"""The snapshot calendar: which hours of a database have AWR snapshots.

server/sql/probe.sql writes it as JSON, this module builds the SQL*Plus input
that runs the probe, checks the answer and caches it per alias under
<data_dir>/calendar/. The calendar only helps to pick a target_end: nothing
that runs a report reads it.
"""

import datetime
import json
import os
import re
import tempfile
import time
from pathlib import Path

PROBE_SQL = "server/sql/probe.sql"

# What sql/lib/dbid_resolve.sql needs to choose the AWR history.
RESOLVER_PARAMS = ("target_end", "win_hours", "weeks_back", "step", "step_unit", "inst_num", "dbids")
_QUOTED = frozenset(["target_end", "step_unit", "dbids"])

STALE_AFTER_S = 24 * 3600
# A calendar longer than this is not believed (probe_days is limited to it).
MAX_DAYS = 4000

_HOUR_FMT = "%Y-%m-%d %H"
_NOW_FMT = "%Y-%m-%d %H:%M:%S"
_HOUR_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}")
_NOW_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}")
_SOURCE_RE = re.compile(r"[A-Z][A-Z0-9_]{0,19}")  # an alias of repo/add_source.sql
_DBID_RE = re.compile(r"[0-9]+")
_DBID_LIST_RE = re.compile(r"[0-9]+(,[0-9]+)*")
_FIRST_LINE = '{"schema":'
_LAST_LINE = '],"db_end":'


class CalendarError(ValueError):
    """The probe's answer is missing or not what probe.sql writes."""


def resolver_params(single_params):
    """The [single] defaults that decide which history a report reads."""
    return {k: single_params[k] for k in RESOLVER_PARAMS}


def sqlplus_input(conn, params, days):
    """Commands for `sqlplus -S /nolog`. The connect string goes in here and
    not on the command line, so `ps` does not show it. The caller has
    validated `params` (config.norm_single_params) and `conn` (fleetconf:
    no quote, no newline)."""
    lines = [
        "SET DEFINE OFF",  # a '&' in a password is not a variable
        "WHENEVER SQLERROR EXIT FAILURE",
        "WHENEVER OSERROR EXIT FAILURE",
        "CONNECT " + conn,
        "@sql/defaults.sql",
    ]
    for key in RESOLVER_PARAMS:
        lines.append(("DEFINE %s = '%s'" if key in _QUOTED else "DEFINE %s = %s") % (key, params[key]))
    lines.append("DEFINE probe_days = %d" % days)
    lines.append("@" + PROBE_SQL)
    lines.append("EXIT")
    return "\n".join(lines) + "\n"


def _reject_constant(name):
    raise ValueError("%s is not valid JSON" % name)


def _check_repo(repo):
    """What a reader of the AWR repository says about its source. The two
    times are empty until the first pull."""
    if not (isinstance(repo, dict) and isinstance(repo.get("source"), str) and _SOURCE_RE.fullmatch(repo["source"])):
        raise CalendarError("unexpected repo")
    out = {"source": repo["source"]}
    for key in ("last_snap_end", "last_pull"):
        try:
            if repo.get(key) != "":
                datetime.datetime.strptime(repo.get(key), _NOW_FMT)
        except (TypeError, ValueError):
            raise CalendarError("unexpected repo %s" % key)
        out[key] = repo[key]
    if not isinstance(repo.get("last_error"), str):
        raise CalendarError("unexpected repo last_error")
    out["last_error"] = repo["last_error"][:400]
    return out


def _check(data):
    """`data` reduced to the known fields, or CalendarError."""

    def need(ok, what):
        if not ok:
            raise CalendarError("unexpected %s" % what)

    need(isinstance(data, dict) and type(data.get("schema")) is int and data["schema"] == 1, "schema")

    def text(key, regex, empty=False):
        value = data.get(key)
        need(isinstance(value, str) and (regex.fullmatch(value) or (empty and value == "")), key)
        return value

    out = {
        "schema": 1,
        "db_now": text("db_now", _NOW_RE),  # read first
        "db_end": text("db_end", _NOW_RE),  # read last
        "dbid": text("dbid", _DBID_RE),
        "dbid_list": text("dbid_list", _DBID_LIST_RE),
        "dbid_skipped": text("dbid_skipped", _DBID_LIST_RE, empty=True),
        "repo": None,
        "hours": [],
    }
    for key in ("db_now", "db_end"):
        try:
            datetime.datetime.strptime(out[key], _NOW_FMT)
        except ValueError:
            raise CalendarError("unexpected %s" % key)
    # A calendar cached by an older version has no "repo".
    if data.get("repo") is not None:
        out["repo"] = _check_repo(data["repo"])
    need(isinstance(data.get("hours"), list), "hours")
    first = prev = None
    for row in data["hours"]:
        need(isinstance(row, list) and len(row) == 5, "hour")
        need(isinstance(row[0], str) and _HOUR_RE.fullmatch(row[0]), "hour")
        need(all(type(n) is int and n >= 0 for n in row[1:]), "hour")
        need(row[2] <= 1 and row[3] <= 1, "hour")
        try:
            hour = datetime.datetime.strptime(row[0], _HOUR_FMT)
        except ValueError:
            raise CalendarError("unexpected hour")
        need(prev is None or hour > prev, "order of the hours")
        first = first or hour
        need((hour - first).days <= MAX_DAYS, "number of days")
        prev = hour
        out["hours"].append(list(row))
    return out


def split_output(text):
    """(the JSON lines or None, every other line). Other lines can be there:
    a login script or a password warning prints before the probe does."""
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if l.startswith(_FIRST_LINE)), None)
    if start is None:
        return None, lines
    end = next((i for i in range(start, len(lines)) if lines[i].startswith(_LAST_LINE)), None)
    if end is None:
        return None, lines
    return "\n".join(lines[start : end + 1]), lines[:start] + lines[end + 1 :]


def parse_probe_output(text):
    """The calendar in what the probe printed. No hour at all is a valid
    answer (a database without snapshots)."""
    block, _rest = split_output(text)
    if block is None:
        raise CalendarError("no complete calendar in the output")
    try:
        data = json.loads(block, parse_constant=_reject_constant)
    except (ValueError, RecursionError):
        raise CalendarError("the calendar is not valid JSON")
    return _check(data)


# ---------------------------------------------------------------------------
# Cache
# ---------------------------------------------------------------------------


def cache_path(data_dir, alias):
    return Path(data_dir) / "calendar" / ("%s.json" % alias)


def save(data_dir, alias, calendar, params, started_at, now=None):
    """Atomic, like the run records. The probe read `db_now` and
    `db_end` between `started_at` and `taken_at`, see rerun.db_clock."""
    target = cache_path(data_dir, alias)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    data = dict(
        calendar, started_at=started_at, taken_at=time.time() if now is None else now, params=dict(params)
    )
    fd, tmp_name = tempfile.mkstemp(dir=str(target.parent), prefix=".tmp-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp_name, str(target))
    except BaseException:
        os.unlink(tmp_name)
        raise


def load(data_dir, alias):
    """The cached calendar with `started_at`, `taken_at` and `params`, or None
    when there is none or the file is damaged."""
    try:
        data = json.loads(cache_path(data_dir, alias).read_text(encoding="utf-8"))
        out = _check(data)
        out["started_at"] = float(data["started_at"])
        out["taken_at"] = float(data["taken_at"])
        out["params"] = dict(data["params"])
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return None
    return out


def age_s(calendar, now=None):
    return max(0.0, (time.time() if now is None else now) - calendar["taken_at"])


def is_stale(calendar, now=None):
    return age_s(calendar, now) > STALE_AFTER_S

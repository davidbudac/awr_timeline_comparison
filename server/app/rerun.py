"""From a finished single-database report to the next one: the changes the
toolbar of /view/<run_id> offers, and the rule that opens an existing report
instead of making the same one again. No I/O except the checks that a report
and a marker file exist.

Database times are naive local times of the database, as AWR stores them.
"""

import datetime
import statistics
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from . import config as config_mod
from . import paths, records

_MINUTE = "%Y-%m-%d %H:%M"
_SECOND = "%Y-%m-%d %H:%M:%S"

# Used while the snapshot interval of a database is not known.
DEFAULT_INTERVAL_S = 3600
_MIN_INTERVAL_S = 600  # the shortest interval AWR accepts


class ChangeError(ValueError):
    """The change cannot be applied to this run. The message says why."""


# ---------------------------------------------------------------------------
# Changes
# ---------------------------------------------------------------------------


def _parse(text, fmt=_MINUTE):
    try:
        return datetime.datetime.strptime(text, fmt)
    except (TypeError, ValueError):
        return None


def format_time(when):
    return when.isoformat(" ", "minutes")


def window_end(rec):
    """The end of the window of `rec`: what the report resolved it to, else
    the time that was asked for. None for AUTO without a findings block."""
    resolved = _parse(((rec.get("findings") or {}).get("target_end") or "")[:16])
    return resolved or _parse((rec.get("params") or {}).get("target_end"))


def window_width(params):
    """win_hours as a timedelta. target_end has no seconds, so a fraction is
    rounded to a whole minute, at least one."""
    minutes = int((Decimal(params["win_hours"]) * 60).to_integral_value(ROUND_HALF_UP))
    return datetime.timedelta(minutes=max(1, minutes))


def shifted_end(rec, direction):
    """The end of the window before (-1) or after (+1) the one of `rec`."""
    end = window_end(rec)
    if end is None:
        raise ChangeError("the end of this window is not known")
    try:
        return end + direction * window_width(rec["params"])
    except OverflowError:
        raise ChangeError("there is no such window")


def _weeks_back(params):
    return int(params["weeks_back"])


# action -> function(record) -> the parameters it sets
CHANGES = {
    "again": lambda rec: {},
    "earlier": lambda rec: {"target_end": format_time(shifted_end(rec, -1))},
    "later": lambda rec: {"target_end": format_time(shifted_end(rec, 1))},
    "more": lambda rec: {"weeks_back": str(_weeks_back(rec["params"]) * 2)},
    "less": lambda rec: {"weeks_back": str(max(1, _weeks_back(rec["params"]) // 2))},
    "hourly": lambda rec: {"step": "1", "step_unit": "h"},
    "daily": lambda rec: {"step": "1", "step_unit": "d"},
    "weekly": lambda rec: {"step": "1", "step_unit": "w"},
    "sqlmon-on": lambda rec: {"sqlmon": "Y"},
    "sqlmon-off": lambda rec: {"sqlmon": "N"},
}
for _design in config_mod.DESIGNS:
    CHANGES["design-" + _design] = lambda rec, d=_design: {"design": d}
# The other report takes its own look, unless [single] names one that fits.
for _report in config_mod.REPORTS:
    CHANGES["report-" + _report] = lambda rec, r=_report: {"report": r, "design": ""}


def is_explorer(rec):
    """An explorer report: the page compares, so the file has no findings
    block. A record from before the parameter existed is a classic one."""
    return (rec.get("params") or {}).get("report") == "explorer"


def changed_params(rec, action, db_now):
    """The parameters of `rec` with one of them changed. The window end is
    the resolved one, so a change to an AUTO report made hours ago still
    looks at the hour that report shows."""
    if action not in CHANGES:
        raise ChangeError("unknown action: %s" % action)
    params = dict(rec["params"])
    end = window_end(rec)
    if end is not None:
        params["target_end"] = format_time(end)
    params.update(CHANGES[action](rec))
    if action == "later" and shifted_end(rec, 1) > db_now:
        raise ChangeError("the next window has not ended yet")
    return params


# ---------------------------------------------------------------------------
# Clock and snapshot interval of a database
# ---------------------------------------------------------------------------


def db_clock(recs, alias, calendar, now):
    """(earliest, latest) the clock of the database can show at the server's
    epoch `now`.

    The offset to the server's clock comes from the newest report or calendar
    of `alias`. Each holds two database times, cut to the second: one read
    first and one read last. The first was read after the start of the job,
    which gives the latest clock; the last was read before its end, which
    gives the earliest. So the length of the job does not count. Without a
    report or calendar the two clocks are taken as equal."""
    seen = []  # (start, end, first database time, last database time)
    for rec in recs:
        made = _parse((rec.get("findings") or {}).get("made_at"), _SECOND)
        if rec.get("kind") == records.KIND_SINGLE and rec.get("alias") == alias and made:
            if rec.get("started_at") and rec.get("ended_at"):
                seen.append((rec["started_at"], rec["ended_at"], made, _parse(rec.get("db_last"), _SECOND) or made))
    if calendar:
        times = [_parse(calendar[k], _SECOND) for k in ("db_now", "db_end")]
        seen.append((calendar["started_at"], calendar["taken_at"], *times))
    here = datetime.datetime.fromtimestamp
    if not seen:
        return here(now), here(now)
    start, end, first, last = max(seen)
    second = datetime.timedelta(seconds=1)
    if last - first > here(end) - here(start) + second:
        last = first  # more than the job took: the clock was changed meanwhile
    return last + (here(now) - here(end)), first + second + (here(now) - here(start))


def snapshot_interval_s(calendar):
    """Seconds between two snapshots, from the newest hours of the calendar."""
    rows = [h for h in (calendar or {}).get("hours", []) if h[1]][-48:]
    if len(rows) < 3:
        return DEFAULT_INTERVAL_S
    per_hour = statistics.median(h[1] for h in rows)
    if per_hour > 1:
        return max(_MIN_INTERVAL_S, 3600 / per_hour)
    hours = [_parse(h[0], "%Y-%m-%d %H") for h in rows]
    return statistics.median((b - a).total_seconds() for a, b in zip(hours, hours[1:]))


# A pull leaves out a snapshot younger than this (SETTLE_MIN in
# repo/admin_pkg.sql).
REPO_SETTLE_S = 300
# The pull job runs at least hourly, also when it finds nothing. A shift of its
# slots can make that 80 minutes (awr_admin.next_run); the rest is its run time.
PULL_OVERDUE_S = 5400


def repo_state(calendar, now):
    """How far the repository copy behind this alias is, or None for a
    database that is read directly.

    A calendar read shows one moment. `fresh` says it is younger than one
    snapshot interval; an older one cannot tell what was pulled since. The
    lag is counted at the read, by the clock of the database."""
    repo = (calendar or {}).get("repo")
    if not repo:
        return None
    read_at = _parse(calendar["db_now"], _SECOND)
    pulled, snap_end = _parse(repo["last_pull"], _SECOND), _parse(repo["last_snap_end"], _SECOND)
    interval = snapshot_interval_s(calendar)
    lag = None if snap_end is None else max(0.0, (read_at - snap_end).total_seconds())
    return {
        "source": repo["source"],
        "error": repo["last_error"],
        "fresh": now - calendar["started_at"] <= interval,
        # server time of the last pull, None before the first one
        "pulled_at": None if pulled is None else calendar["started_at"] - (read_at - pulled).total_seconds(),
        "snap_end": snap_end,
        "interval_s": interval,
        "lag_s": lag,
        "behind": lag is not None and lag > 2 * interval,
        "pulled": pulled,
        # The last good pull ended when the next snapshot was due and settled,
        # and still brought none. Says nothing about the pulls after it.
        "nothing_newer": not repo["last_error"]
        and None not in (pulled, snap_end)
        and (pulled - snap_end).total_seconds() > interval + REPO_SETTLE_S,
        "overdue": pulled is not None and (read_at - pulled).total_seconds() > PULL_OVERDUE_S,
    }


# ---------------------------------------------------------------------------
# Reuse
# ---------------------------------------------------------------------------


def finished_reports(recs, reports_dir):
    """The records of `recs` whose single-run report still exists."""
    out = []
    for rec in recs:
        path = rec.get("report_path") or ""
        if (
            rec.get("kind") == records.KIND_SINGLE
            and rec.get("state") == records.STATE_SUCCESS
            and path.startswith("reports/")
        ):
            full = paths.safe_report_path(path[len("reports/") :], reports_dir=reports_dir)
            if full is not None and full.is_file():
                out.append(rec)
    return out


def report_key(alias, params, end):
    """Two runs with the same key give the same report. `end` replaces
    target_end; "1" and "1.0" hours are the same window."""
    key = [alias, end]
    for name, default in config_mod.SINGLE_DEFAULTS.items():
        value = params.get(name, default)
        if name in ("win_hours", "step"):
            value = Decimal(value).normalize()
        elif name in ("weeks_back", "top_n", "inst_num", "profile_days"):
            value = int(value)
        if name != "target_end":
            key.append(value)
    return tuple(key)


def find_report(recs, alias, params, reports_dir, root, calendar, now):
    """The newest finished report that answers this request, or None.

    `recs` is newest first, `params` is complete and validated. A report
    without a findings block has no known window end and is never reused; an
    explorer report has none.
    Where the database clock is uncertain the answer is None: AUTO takes the
    latest clock, so it never opens the hour before the last full one, and the
    age of a window is counted with the earliest.
    """
    earliest, latest = db_clock(recs, alias, calendar, now)
    interval = datetime.timedelta(seconds=snapshot_interval_s(calendar))
    if params["target_end"] == "AUTO":
        wanted = latest.replace(minute=0, second=0, microsecond=0)
    else:
        wanted = _parse(params["target_end"])
    key = report_key(alias, params, wanted)
    for rec in finished_reports(recs, reports_dir):
        findings, given = rec.get("findings") or {}, rec.get("params") or {}
        end = _parse((findings.get("target_end") or "")[:16])
        if end is None or report_key(rec.get("alias"), given, wanted) != key:
            continue
        if end != wanted and (calendar or {}).get("repo"):
            continue  # a repository copy: the missing snapshots may have been pulled since
        if end != wanted:
            # No snapshot at the time asked for: the report went back to the
            # one before. The same request ends there again, unless the
            # report was made before a later snapshot could exist.
            made = _parse(findings.get("made_at"), _SECOND)
            if _parse(given.get("target_end")) != wanted or made is None or made - wanted < interval:
                continue
        if earliest - end < interval:
            continue  # its last snapshot may have come after the report
        if given.get("marker_file"):
            try:
                if (Path(root) / given["marker_file"]).stat().st_mtime > (rec.get("started_at") or 0):
                    continue
            except OSError:
                continue
        return rec
    return None

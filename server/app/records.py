"""Run records: JSON-on-disk state for every fleet/detail/single job, plus the
tolerant parsers for run_awr_fleet.sh's stdout summary and for what a
single-DB run leaves behind (report line, findings block).

Every record transition is a full-file atomic write (tempfile + os.replace)
so a crash mid-write can never leave a half-written / corrupt record --
readers either see the old value or the new one, never a torn file.
"""

import datetime
import json
import os
import re
import tempfile
import time
import uuid
from pathlib import Path

# ---------------------------------------------------------------------------
# States
# ---------------------------------------------------------------------------
STATE_QUEUED = "queued"
STATE_RUNNING = "running"
STATE_SUCCESS = "success"
STATE_PARTIAL = "partial"
STATE_FAILED = "failed"
STATE_SKIPPED = "skipped"

TERMINAL_STATES = frozenset([STATE_SUCCESS, STATE_PARTIAL, STATE_FAILED, STATE_SKIPPED])

KIND_FLEET = "fleet"
KIND_DETAIL = "detail"
KIND_SINGLE = "single"
KIND_PROBE = "probe"  # snapshot calendar, see snapcal.py

_counter = 0


def new_run_id():
    """Sortable, unique-enough run id: <millis>-<8 hex>. Not a security
    token -- just needs to not collide within one process's lifetime and to
    sort chronologically for free."""
    global _counter
    _counter += 1
    return "%d-%s" % (int(time.time() * 1000), uuid.uuid4().hex[:8])


def record_path(data_dir, run_id):
    return Path(data_dir) / "runs" / ("%s.json" % run_id)


def log_path(data_dir, run_id):
    return Path(data_dir) / "runs" / ("%s.log" % run_id)


def new_record(run_id, kind, trigger, alias=None, params=None):
    now = time.time()
    return {
        "run_id": run_id,
        "kind": kind,  # 'fleet' | 'detail' | 'single' | 'probe'
        "trigger": trigger,  # 'schedule' | 'manual'
        "alias": alias,  # every kind but 'fleet'
        "state": STATE_QUEUED,
        "queued_at": now,
        "started_at": None,
        "ended_at": None,
        "duration_s": None,
        "exit_code": None,
        "params": params or {},
        "report_path": None,
        "wrapper_run_id": None,
        "workdir": None,
        "databases": [],
        "findings": None,  # only for kind='single', see read_findings()
        "db_last": None,  # kind='single': see last_db_time()
        "keep": False,  # kind='single': retention leaves the report alone
        "error": None,
        "warnings": [],
    }


def save_record(data_dir, record):
    """Atomic write: tmp file in the same dir, then os.replace."""
    rdir = Path(data_dir) / "runs"
    rdir.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = record_path(data_dir, record["run_id"])
    fd, tmp_name = tempfile.mkstemp(dir=str(rdir), prefix=".tmp-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(record, f, indent=2, sort_keys=True)
            f.write("\n")
        os.replace(tmp_name, str(target))
    finally:
        try:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
        except OSError:
            pass


def load_record(data_dir, run_id):
    p = record_path(data_dir, run_id)
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return None


def list_records(data_dir):
    """All records, newest (by queued_at) first. Corrupt files are skipped."""
    rdir = Path(data_dir) / "runs"
    if not rdir.is_dir():
        return []
    out = []
    for p in rdir.glob("*.json"):
        try:
            with open(p, "r", encoding="utf-8") as f:
                out.append(json.load(f))
        except (OSError, json.JSONDecodeError, ValueError):
            continue
    out.sort(key=lambda r: r.get("queued_at") or 0, reverse=True)
    return out


def recover_unfinished(data_dir):
    """Startup recovery: the queue is only in memory, so nothing will finish a
    record left in 'running' or 'queued' by the previous server. Both flip to
    'failed'. Returns the list of run_ids that were recovered."""
    recovered = []
    for rec in list_records(data_dir):
        if rec.get("state") in (STATE_RUNNING, STATE_QUEUED):
            queued = rec["state"] == STATE_QUEUED
            rec["state"] = STATE_FAILED
            rec["error"] = "not started: the server was restarted" if queued else "server restarted mid-run"
            rec["ended_at"] = rec.get("ended_at") or time.time()
            if rec.get("started_at"):
                rec["duration_s"] = rec["ended_at"] - rec["started_at"]
            save_record(data_dir, rec)
            recovered.append(rec["run_id"])
    return recovered


# ---------------------------------------------------------------------------
# Summary parsing -- the summary loop at the end of do_assemble in
# run_awr_fleet.sh prints one line per database, then the report path:
#
#   %-24s ERROR  rc=%-5s took=%-7s detail=%-7s %s
#   %-24s OK     score=%-4s crit=%s warn=%s suppressed=%s topsql_n=%s topsql_pts=%s took=%s detail=%s
#   Report: reports/awr_fleet_<YYYYMMDDHHMM>_run<RUN_ID>/index.html
#
# took= is the wrapper's fmt_dur output: "7s" under a minute, "1m 05s" from
# one minute up (it CONTAINS A SPACE, so it is matched lazily up to the
# following " detail="), or "?" for an old workdir. The field is optional:
# logs written before the wrapper added it still parse (took is then None).
#
# The report path is the per-run folder's index.html (current wrapper,
# v0.4.0+ folder-per-run layout); _REPORT_RE also still matches the OLD flat
# form, reports/awr_fleet_<ts>_run<id>.html, so a workdir/log predating the
# folder layout still parses -- there is no live code path that emits the
# flat form anymore, this is parser-side back-compat only.
#
# printf '%-Ns' left-pads with spaces to width N, so runs of whitespace
# between fields are variable-width -- match with \s+, never a fixed count.
# ---------------------------------------------------------------------------

_ERROR_RE = re.compile(
    r"^(?P<alias>\S+)\s+ERROR\s+rc=(?P<rc>\S+)"
    r"(?:\s+took=(?P<took>.*?))?"
    r"\s+detail=(?P<detail>\S+)\s+(?P<reason>.*)$"
)
_OK_RE = re.compile(
    r"^(?P<alias>\S+)\s+OK\s+score=(?P<score>\S+)\s+crit=(?P<crit>\S+)\s+warn=(?P<warn>\S+)"
    r"\s+suppressed=(?P<suppressed>\S+)\s+topsql_n=(?P<topsql_n>\S+)\s+topsql_pts=(?P<topsql_pts>\S+)"
    r"(?:\s+took=(?P<took>.*?))?"
    r"\s+detail=(?P<detail>\S+)$"
)
_REPORT_RE = re.compile(
    r"^Report:\s+(?P<path>reports/awr_fleet_(?P<ts>\d+)_run(?P<run_id>\d+)(?:/index\.html|\.html))\s*$"
)


def parse_fleet_summary(text):
    """Tolerant line-by-line parse of run_awr_fleet.sh stdout.

    Returns a dict: {databases: [...], report_path, wrapper_run_id}.
    Unknown lines are ignored. A missing 'Report:' line leaves report_path
    and wrapper_run_id as None -- the caller (runner.py) treats that as a
    failed run regardless of exit code.
    """
    databases = []
    report_path = None
    wrapper_run_id = None

    for line in text.splitlines():
        line = line.rstrip("\n")
        m = _ERROR_RE.match(line)
        if m:
            databases.append(
                {
                    "alias": m.group("alias"),
                    "status": "ERROR",
                    "rc": m.group("rc"),
                    "detail": m.group("detail"),
                    "reason": m.group("reason"),
                    "took": m.group("took"),
                }
            )
            continue
        m = _OK_RE.match(line)
        if m:
            databases.append(
                {
                    "alias": m.group("alias"),
                    "status": "OK",
                    "score": m.group("score"),
                    "crit": m.group("crit"),
                    "warn": m.group("warn"),
                    "suppressed": m.group("suppressed"),
                    "topsql_n": m.group("topsql_n"),
                    "topsql_pts": m.group("topsql_pts"),
                    "detail": m.group("detail"),
                    "took": m.group("took"),
                }
            )
            continue
        m = _REPORT_RE.match(line)
        if m:
            report_path = m.group("path")
            wrapper_run_id = m.group("run_id")
            continue
        # unknown line: ignored (tolerant parsing)

    return {
        "databases": databases,
        "report_path": report_path,
        "wrapper_run_id": wrapper_run_id,
    }


def detail_report_filename(alias, wrapper_run_id, report_path=None):
    """Path (relative to reports/) to alias's detail report for a wrapper run.

    Current (v0.4.0+) folder-per-run layout: the console report and every
    requested detail report share one folder,
    reports/awr_fleet_<ts>_run<id>/, with the detail file named
    detail_<alias>.html -- port of run_awr_fleet.sh's run_one_detail `dest`
    / detail_state `dpath` naming. This function has no independent way to
    learn report_ts, so when the caller has already parsed the console
    report_path (e.g. from parse_fleet_summary()'s "Report: ..." line,
    itself in the new folder form), pass it and the detail path is derived
    from its parent folder -- the only way to construct the new path
    without re-deriving report_ts by hand.

    Falls back to the OLD flat naming,
    awr_fleet_detail_<alias>_run<wrapper_run_id>.html, when report_path is
    absent or still in the pre-folder flat form -- back-compat for older
    callers/records that never learned a (new-form) report_path.
    """
    if report_path and report_path.endswith("/index.html"):
        folder = report_path.rsplit("/", 1)[0]
        if folder.startswith("reports/"):
            folder = folder[len("reports/") :]
        return "%s/detail_%s.html" % (folder, alias)
    return "awr_fleet_detail_%s_run%s.html" % (alias, wrapper_run_id)


def fleet_workdir_name(wrapper_run_id):
    """reports/fleet_work_<wrapper_run_id>/ -- port of run_awr_fleet.sh:1131."""
    return "fleet_work_%s" % (wrapper_run_id,)


# ---------------------------------------------------------------------------
# Single-DB runs (run_awr_trend.sh)
# ---------------------------------------------------------------------------

# awr_trend.sql and awr_explorer.sql, after SPOOL OFF:
# "PROMPT  Report written to: ~report_path".
_TREND_REPORT_RE = re.compile(r"\s*Report written to:\s+(reports/awr_(?:trend|explorer)_[A-Za-z0-9._-]+\.html)\s*")

# awr_trend.sql prints one before each section and one after the last.
_PROGRESS_RE = re.compile(r"^\[awr_trend ([01]\d|2[0-3]):([0-5]\d):([0-5]\d)\.\d{3}\] ", re.MULTILINE | re.ASCII)
_WRAPPER_RUN_ID_RE = re.compile(r"([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})[0-9]{3}")

# sql/07_summary.sql prints the block at the start of a line.
_FINDINGS_RE = re.compile(
    r'^<script type="application/json" id="awr-findings">(.*?)</script>', re.DOTALL | re.MULTILINE
)


def parse_trend_report_path(text):
    """The report path run_awr_trend.sh announced, or None."""
    path = None
    for line in text.splitlines():
        m = _TREND_REPORT_RE.fullmatch(line)
        if m:
            path = m.group(1)
    return path


def _reject_constant(name):
    raise ValueError("%s is not valid JSON" % name)


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _made_at(run_id):
    """The report's run_id is the clock of the database when the run began,
    'YYYYMMDDHH24MISSFF3'. None when it is anything else."""
    m = _WRAPPER_RUN_ID_RE.fullmatch(run_id) if isinstance(run_id, str) else None
    return "%s-%s-%s %s:%s:%s" % m.groups() if m else None


def last_db_time(log_text, made_at):
    """The database time of the last progress line in the log of a single run,
    cut to the second, or None. The lines have no date: it starts at `made_at`
    and goes on by a day whenever the time of day falls back."""
    try:
        last = datetime.datetime.strptime(made_at, "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return None
    found = False
    for h, m, s in _PROGRESS_RE.findall(log_text):
        when = last.replace(hour=int(h), minute=int(m), second=int(s))
        last = when if when >= last else when + datetime.timedelta(days=1)
        found = True
    return last.isoformat(" ") if found else None


def parse_findings(html_text):
    """What the run record keeps of a report's awr-findings block (schema 1).

    Returns None unless there is exactly one block, it is schema 1 and every
    field used here has the documented type: a half-read block is not shown.
    """
    blocks = _FINDINGS_RE.findall(html_text)
    if len(blocks) != 1:
        return None
    try:
        data = json.loads(blocks[0], parse_constant=_reject_constant)
        if not _is_int(data["schema"]) or data["schema"] != 1:
            return None
        report, counts = data["report"], data["counts"]
        out = {
            "db_name": report["db_name"],
            "dbid": report["dbid"],
            "target_end": report["target_end"],
            "made_at": _made_at(report.get("run_id")),
            "counts": {k: counts[k] for k in ("cards", "large", "moderate")},
            "cards": [
                {"label": c["label"], "severity": c["severity"], "impact_aas": c["impact_aas"]}
                for c in data["cards"]
            ],
        }
    except (ValueError, KeyError, TypeError, RecursionError):
        return None
    strings = [out["db_name"], out["target_end"]]
    ints = [out["dbid"]] + list(out["counts"].values())
    for c in out["cards"]:
        strings += [c["label"], c["severity"]]
        impact = c["impact_aas"]
        if impact is not None and not _is_int(impact) and not isinstance(impact, float):
            return None
    if not all(isinstance(s, str) for s in strings) or not all(_is_int(i) for i in ints):
        return None
    return out


def read_findings(report_file):
    try:
        text = Path(report_file).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    return parse_findings(text)

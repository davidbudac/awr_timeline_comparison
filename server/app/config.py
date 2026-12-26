"""server.conf (INI) loading + validation.

configparser, not tomllib (3.9 floor, tomllib is 3.11+). Validated with the
same grammars run_awr_fleet.sh itself enforces (see run_awr_fleet.sh:209-225
v_posint/v_posdec/v_step_unit/v_target_end) so a bad value is rejected here,
before it ever reaches argv. The parameters of a single-DB run
(norm_single_params) follow run_awr_trend.sh the same way.
"""

import configparser
import datetime
import re
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List

from . import paths, snapcal

# ---------------------------------------------------------------------------
# Validators -- ports of run_awr_fleet.sh:209-225
# (fullmatch, not match: '$' in Python also matches before a final newline)
# ---------------------------------------------------------------------------

_POSINT_RE = re.compile(r"^[1-9][0-9]*$")
_POSDEC_RE = re.compile(r"^([0-9]+|[0-9]*\.[0-9]+|[0-9]+\.[0-9]*)$")
_HHMM_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
_TARGET_END_DT_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$")


class ConfigError(Exception):
    pass


def v_posint(value):
    return bool(_POSINT_RE.fullmatch(value))


def v_posdec(value):
    if not _POSDEC_RE.fullmatch(value):
        return False
    return any(c in "123456789" for c in value)


def v_step_unit(value):
    return value in ("h", "d", "w")


def v_target_end(value):
    if value.upper() == "AUTO":
        return True
    if not _TARGET_END_DT_RE.fullmatch(value):
        return False
    try:
        datetime.datetime.strptime(value, "%Y-%m-%d %H:%M")
    except ValueError:
        return False
    return True


def v_hhmm(value):
    return bool(_HHMM_RE.fullmatch(value))


# ---------------------------------------------------------------------------
# Parameters of a single-DB run -- ports of run_awr_trend.sh's v_nonneg,
# norm_sqlmon, norm_dbids, norm_report, norm_design, norm_history_days and
# list_templates, plus run_awr_fleet.sh's
# marker grammar (_add_marker). Where the wrapper is looser than is safe for a
# value typed into a web form, the check here is stricter and says why.
# ---------------------------------------------------------------------------

_NONNEG_RE = re.compile(r"[0-9]+")
_DBIDS_RE = re.compile(r"[0-9]+(,[0-9]+)*")
_REL_FILE_RE = re.compile(r"[A-Za-z0-9_./-]+")
_ECHARTS_URL_RE = re.compile(r"(?:https?:)?//[A-Za-z0-9][A-Za-z0-9._:/@%+?=,-]*", re.IGNORECASE)
# The characters run_awr_fleet.sh strips from a label. In a single-DB run a
# quote or '&' would also break the wrapper's DEFINE line.
_MARKER_RESERVED = "<>&\"'~\\"
# The only statement a marker file may hold (see markers.example.sql).
_MARKER_LINE_RE = re.compile(
    r"\s*@@?sql/lib/marker(?:\.sql)?\s+'(?:[^']|'')*'\s+'(?:[^']|'')*'\s*;?\s*"
)
# SQL*Plus refuses a longer DEFINE and carries on with the default value, so
# the report would silently miss it.
DEFINE_MAX_BYTES = 240

_SQLMON_ON = frozenset(["", "y", "yes", "1", "on", "t", "true"])
_SQLMON_OFF = frozenset(["n", "no", "0", "off", "f", "false"])
_DESIGNS = {
    "tidy": "tidy",
    "classic": "classic",
    "quiet": "quiet",
    "a": "quiet",
    "dashboard": "dashboard",
    "dash": "dashboard",
    "c": "dashboard",
}
DESIGNS = ("tidy", "classic", "quiet", "dashboard")
_REPORTS = {"explorer": "explorer", "explore": "explorer", "classic": "classic", "trend": "classic"}
REPORTS = ("explorer", "classic")
_HISTORY_DAYS_RE = re.compile(r"[0-9]{1,4}")


class ParamError(ValueError):
    """A run parameter is invalid. The message names it.

    `errors` maps each bad parameter to its own message, so a form can show
    it next to the field. An error that belongs to no field (an unknown
    name) is under None.
    """

    def __init__(self, message, errors=None):
        super().__init__(message)
        self.errors = errors if errors is not None else {None: message}


def v_nonneg(value):
    return bool(_NONNEG_RE.fullmatch(value))


def norm_sqlmon(value):
    low = value.lower()
    if low in _SQLMON_ON:
        return "Y"
    if low in _SQLMON_OFF:
        return "N"
    raise ParamError("sqlmon must be Y or N, got %r" % (value,))


def norm_design(value):
    """Empty stays empty: norm_single_params then takes the look of the
    report (def_design), which it knows only after `report`."""
    if value == "":
        return ""
    try:
        return _DESIGNS[value.lower()]
    except KeyError:
        raise ParamError("design must be tidy, classic, quiet or dashboard, got %r" % (value,))


def def_design(report):
    """The look a report gets when none is asked for."""
    return "classic" if report == "classic" else "tidy"


def design_fits(design, report):
    """tidy is a page of the explorer report only."""
    return not (design == "tidy" and report == "classic")


def norm_report(value):
    try:
        return _REPORTS[value.lower()]
    except KeyError:
        raise ParamError("report must be explorer or classic, got %r" % (value,))


def norm_history_days(value):
    if _HISTORY_DAYS_RE.fullmatch(value) and 1 <= int(value) <= 3660:
        return str(int(value))
    raise ParamError("history_days must be a whole number of days from 1 to 3660, got %r" % (value,))


def norm_dbids(value):
    out = value.replace(" ", "")
    if out and not _DBIDS_RE.fullmatch(out):
        raise ParamError("dbids must be one DBID or a comma list of DBIDs, got %r" % (value,))
    return out


def norm_markers(value):
    """'WHEN|LABEL;;WHEN|LABEL' -> the same list, tidied. The fleet wrapper
    drops a bad marker with a warning; here it is an error, because nobody
    reads the warning before the report is done."""
    out = []
    for chunk in value.split(";;"):
        if not chunk.strip():
            continue
        if any(ord(c) < 32 or ord(c) == 127 for c in chunk):
            raise ParamError("markers must be on one line, without tabs or control characters")
        if "|" not in chunk:
            raise ParamError("marker %r has no WHEN|LABEL separator" % (chunk,))
        when, label = chunk.split("|", 1)
        when = " ".join(when.split())
        label = label.strip()
        if when.upper() == "AUTO" or not v_target_end(when):
            raise ParamError("marker time %r is not a real 'YYYY-MM-DD HH:MM'" % (when,))
        if any(c in _MARKER_RESERVED for c in label):
            raise ParamError("marker label %r must not contain any of %s" % (label, " ".join(_MARKER_RESERVED)))
        out.append("%s|%s" % (when, label))
    return ";;".join(out)


def list_templates(root=None):
    """Directories under sql/lib/templates/, minus the fleet report's own."""
    base = Path(root or paths.REPO_ROOT) / "sql" / "lib" / "templates"
    try:
        found = sorted(p.name for p in base.iterdir() if p.is_dir() and p.name != "fleet")
    except OSError:
        found = []
    return found or ["comprehensive", "dev", "simple"]


def _file_under_root(name, value, root):
    """`value` as a path relative to the repo root; it must be a readable
    file that really lives there (symlinks and '..' resolved)."""
    if not _REL_FILE_RE.fullmatch(value):
        raise ParamError("%s may only contain letters, digits and _ . / -, got %r" % (name, value))
    base = Path(root or paths.REPO_ROOT).resolve()
    full = (base / value).resolve()
    try:
        rel = full.relative_to(base)
    except ValueError:
        raise ParamError("%s must be a file inside the project directory, got %r" % (name, value))
    if not full.is_file():
        raise ParamError("%s %r does not exist" % (name, value))
    if not _REL_FILE_RE.fullmatch(str(rel)):
        raise ParamError("%s may only contain letters, digits and _ . / -, got %r" % (name, str(rel)))
    return str(rel), full


def norm_marker_file(value, root=None):
    """SQL*Plus executes the marker file, so besides existing under the repo
    root it may hold nothing but comments and @@sql/lib/marker lines: any
    other script would run against the database."""
    if value == "":
        return ""
    rel, full = _file_under_root("marker_file", value, root)
    if not full.suffix:
        raise ParamError("marker_file %r needs a file extension (SQL*Plus would open %s.sql)" % (value, rel))
    try:
        lines = full.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        raise ParamError("marker_file %r is not readable" % (value,))
    for lineno, line in enumerate(lines, start=1):
        s = line.strip()
        if s == "" or s.startswith("--") or _MARKER_LINE_RE.fullmatch(line):
            continue
        raise ParamError(
            "marker_file %r line %d is neither a comment nor an @@sql/lib/marker line" % (value, lineno)
        )
    return rel


def norm_echarts(value, root=None):
    """Empty (public CDN), an http(s) URL, or a .js file under the repo root.
    The wrapper copies the file into the report, which the server then
    serves, hence no other file."""
    if value == "":
        return ""
    if _ECHARTS_URL_RE.fullmatch(value):
        return value
    if not value.endswith(".js"):
        raise ParamError("echarts must be empty, an http(s) URL or a .js file, got %r" % (value,))
    return _file_under_root("echarts", value, root)[0]


# Every knob of run_awr_trend.sh except the connect string (looked up by
# alias), debug (always Y, it feeds the live log) and ARCHIVE (always off).
SINGLE_DEFAULTS = OrderedDict(
    [
        ("target_end", "AUTO"),
        ("win_hours", "1"),
        ("weeks_back", "4"),
        ("step", "1"),
        ("step_unit", "w"),
        ("top_n", "10"),
        ("inst_num", "0"),
        ("dbids", ""),
        ("template", "comprehensive"),
        ("profile_days", "0"),
        ("sqlmon", "Y"),
        ("markers", ""),
        ("marker_file", ""),
        ("report", "explorer"),
        ("history_days", "58"),
        ("design", ""),
        ("echarts", "vendor/echarts.min.js"),
    ]
)
# For these an empty value means "none"; for the others it means "the default".
_EMPTY_IS_A_VALUE = frozenset(["dbids", "markers", "marker_file", "echarts"])


def norm_single_params(given, defaults=None, root=None):
    """Validate the parameters of a single-DB run.

    `given` holds any subset of SINGLE_DEFAULTS' keys (strings, or JSON
    numbers / booleans); the rest comes from `defaults`. Returns a complete
    dict of canonical strings, so two equal requests compare equal. Raises
    one ParamError that names every unknown name and every bad value.
    """
    errors = OrderedDict()
    unknown = sorted(str(k) for k in given if k not in SINGLE_DEFAULTS)
    if unknown:
        errors[None] = "unknown parameter %s (allowed: %s)" % (", ".join(unknown), ", ".join(SINGLE_DEFAULTS))
    p = dict(SINGLE_DEFAULTS)
    p.update(defaults or {})

    def one_of(choices):
        return lambda v: v in choices

    templates = list_templates(root)
    rules = {
        "target_end": (v_target_end, "AUTO or a real 'YYYY-MM-DD HH:MM'"),
        "win_hours": (v_posdec, "a positive number"),
        "weeks_back": (v_posint, "a positive whole number"),
        "step": (v_posdec, "a positive number"),
        "step_unit": (v_step_unit, "one of h, d, w"),
        "top_n": (v_posint, "a positive whole number"),
        "inst_num": (v_nonneg, "0 or a positive whole number"),
        "profile_days": (v_nonneg, "0 or a positive whole number"),
        "template": (one_of(templates), "one of %s" % ", ".join(templates)),
    }
    normalizers = {
        "target_end": lambda v: "AUTO" if v.upper() == "AUTO" else v,
        "sqlmon": norm_sqlmon,
        "report": norm_report,
        "history_days": norm_history_days,
        "design": norm_design,
        "dbids": norm_dbids,
        "markers": norm_markers,
        "marker_file": lambda v: norm_marker_file(v, root),
        "echarts": lambda v: norm_echarts(v, root),
    }

    def check(key):
        value = given.get(key)
        if value is not None:
            if not isinstance(value, (str, int, float)):
                raise ParamError("%s must be a single value" % (key,))
            value = str(value).strip(" ")
            try:
                value.encode("utf-8")
            except UnicodeEncodeError:
                raise ParamError("%s is not valid text" % (key,))
        if value is None or (value == "" and key not in _EMPTY_IS_A_VALUE):
            value = p[key]
        if key in rules:
            ok, what = rules[key]
            if not ok(value):
                raise ParamError("%s must be %s, got %r" % (key, what, value))
        if key in normalizers:
            value = normalizers[key](value)
        if len(value.encode("utf-8")) > DEFINE_MAX_BYTES:
            raise ParamError("%s is longer than %d bytes, the SQL*Plus limit" % (key, DEFINE_MAX_BYTES))
        return value

    for key in SINGLE_DEFAULTS:
        try:
            p[key] = check(key)
        except ParamError as exc:
            errors[key] = str(exc)
    # The look depends on the report. A look that was asked for must fit it;
    # one that only comes from the defaults gives way to the report's own.
    if "design" not in errors and "report" not in errors:
        asked = str(given.get("design") or "").strip(" ") != ""
        if p["design"] == "" or not (asked or design_fits(p["design"], p["report"])):
            p["design"] = def_design(p["report"])
        elif not design_fits(p["design"], p["report"]):
            errors["design"] = (
                "design tidy is a look of the explorer report; pick classic, quiet or dashboard for the classic report"
            )
    if errors:
        raise ParamError("; ".join(errors.values()), errors)
    return p


def single_defaults(given, root=None):
    """The [single] section as defaults for norm_single_params: checked like
    a request, but a look that was not named stays empty, so that each
    request gets the look of its own report."""
    p = norm_single_params(given, root=root)
    if str(given.get("design") or "").strip(" ") == "":
        p["design"] = ""
    return p


# Ready-made windows of the /db/<alias> page: key -> (label, the values it
# sets). Everything it does not name comes from [single].
SINGLE_PRESETS = OrderedDict(
    [
        (
            "weeks",
            (
                "Last hour vs 4 prior weeks",
                {"target_end": "AUTO", "win_hours": "1", "weeks_back": "4", "step": "1", "step_unit": "w"},
            ),
        ),
        (
            "hours",
            (
                "Last hour vs the 24 hours before",
                {"target_end": "AUTO", "win_hours": "1", "weeks_back": "24", "step": "1", "step_unit": "h"},
            ),
        ),
        (
            "days",
            (
                "Same hour, 7 prior days",
                {"target_end": "AUTO", "win_hours": "1", "weeks_back": "7", "step": "1", "step_unit": "d"},
            ),
        ),
        ("fast", ("Fast (no SQL Monitor)", {"sqlmon": "N"})),
    ]
)


# Env vars the [env] section may whitelist through to the subprocess --
# anything else in that section is a config error. Mirrors run_awr_fleet.sh's
# documented FLEET_*/MARKERS*/MARKER_FILE knobs (see its usage() env table).
ENV_WHITELIST_KEYS = frozenset(
    [
        "FLEET_PAR",
        "FLEET_TIMEOUT",
        "FLEET_TEMPLATE",
        "FLEET_KEEP_WORK",
        "MARKERS",
        "MARKER_FILE",
        "FLEET_DETAIL",
        "FLEET_DETAIL_TIMEOUT",
        "FLEET_DETAIL_TEMPLATE",
        "FLEET_DETAIL_DESIGN",
        "FLEET_DETAIL_SQLMON",
        "SQLMON",
        "FLEET_DETAIL_ECHARTS",
        "FLEET_PROFILE_DAYS",
        "FLEET_ARCHIVE",
    ]
)


@dataclass
class FleetParams:
    conf_path: str
    target_end: str = "AUTO"
    win_hours: str = "1"
    weeks_back: str = "4"
    top_n: str = "10"
    step: str = "1"
    step_unit: str = "w"
    max_run_minutes: int = 60

    def argv_tail(self):
        """[target_end, win_hours, weeks_back, top_n, step, step_unit] --
        the positional tail run_awr_fleet.sh expects after fleet.conf."""
        return [
            self.target_end,
            self.win_hours,
            self.weeks_back,
            self.top_n,
            self.step,
            self.step_unit,
        ]


@dataclass
class SingleConfig:
    """[single]: defaults of an on-demand single-DB run."""

    params: Dict[str, str] = field(default_factory=lambda: dict(SINGLE_DEFAULTS))
    max_run_minutes: int = 60


@dataclass
class CalendarConfig:
    """[calendar]: the snapshot calendar of the /db/<alias> page."""

    days: int = 400
    max_run_minutes: int = 5


@dataclass
class ScheduleConfig:
    enabled: bool = False
    mode: str = "daily"  # 'daily' | 'every'
    daily_at: List[str] = field(default_factory=list)
    every_hours: float = 24.0
    catchup: bool = True


@dataclass
class RetentionConfig:
    keep_fleet_runs: int = 14
    keep_days: int = 30
    keep_run_records: int = 200
    keep_single_per_alias: int = 30


@dataclass
class Config:
    bind_host: str = "127.0.0.1"
    port: int = 8765
    fleet: FleetParams = None
    env: Dict[str, str] = field(default_factory=dict)
    single: SingleConfig = field(default_factory=SingleConfig)
    calendar: CalendarConfig = field(default_factory=CalendarConfig)
    schedule: ScheduleConfig = field(default_factory=ScheduleConfig)
    retention: RetentionConfig = field(default_factory=RetentionConfig)


def _get(cp, section, key, default=None, required=False):
    if cp.has_option(section, key):
        return cp.get(section, key).strip()
    if required:
        raise ConfigError("[%s] %s is required" % (section, key))
    return default


def _getbool(cp, section, key, default):
    if not cp.has_option(section, key):
        return default
    try:
        return cp.getboolean(section, key)
    except ValueError:
        raise ConfigError("[%s] %s must be a boolean (true/false/1/0/yes/no)" % (section, key))


def _getint(cp, section, key, default):
    raw = _get(cp, section, key)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError:
        raise ConfigError("[%s] %s must be an integer, got %r" % (section, key, raw))


def _getfloat(cp, section, key, default):
    raw = _get(cp, section, key)
    if raw is None:
        return default
    try:
        return float(raw)
    except ValueError:
        raise ConfigError("[%s] %s must be a number, got %r" % (section, key, raw))


def load_config(path):
    """Load and validate server.conf. Raises ConfigError on anything bad."""
    cp = configparser.ConfigParser()
    read_ok = cp.read(path, encoding="utf-8")
    if not read_ok:
        raise ConfigError("could not read config file: %s" % (path,))

    cfg = Config()

    # [server]
    cfg.bind_host = _get(cp, "server", "bind_host", default="127.0.0.1")
    cfg.port = _getint(cp, "server", "port", 8765)
    if not (1 <= cfg.port <= 65535):
        raise ConfigError("[server] port must be 1-65535, got %d" % (cfg.port,))

    # [fleet]
    conf_path = _get(cp, "fleet", "conf_path", required=True)
    conf_path_abs = conf_path
    if not Path(conf_path_abs).is_absolute():
        conf_path_abs = str((paths.REPO_ROOT / conf_path_abs).resolve())

    fleet = FleetParams(
        conf_path=conf_path_abs,
        target_end=_get(cp, "fleet", "target_end", "AUTO"),
        win_hours=_get(cp, "fleet", "win_hours", "1"),
        weeks_back=_get(cp, "fleet", "weeks_back", "4"),
        top_n=_get(cp, "fleet", "top_n", "10"),
        step=_get(cp, "fleet", "step", "1"),
        step_unit=_get(cp, "fleet", "step_unit", "w"),
        max_run_minutes=_getint(cp, "fleet", "max_run_minutes", 60),
    )
    if not v_target_end(fleet.target_end):
        raise ConfigError(
            "[fleet] target_end must be AUTO or 'YYYY-MM-DD HH:MM', got %r" % (fleet.target_end,)
        )
    if not v_posdec(fleet.win_hours):
        raise ConfigError("[fleet] win_hours must be a positive number, got %r" % (fleet.win_hours,))
    if not v_posint(fleet.weeks_back):
        raise ConfigError("[fleet] weeks_back must be a positive whole number, got %r" % (fleet.weeks_back,))
    if not v_posint(fleet.top_n):
        raise ConfigError("[fleet] top_n must be a positive whole number, got %r" % (fleet.top_n,))
    if not v_posdec(fleet.step):
        raise ConfigError("[fleet] step must be a positive number, got %r" % (fleet.step,))
    if not v_step_unit(fleet.step_unit):
        raise ConfigError("[fleet] step_unit must be one of h, d, w, got %r" % (fleet.step_unit,))
    if fleet.max_run_minutes <= 0:
        raise ConfigError("[fleet] max_run_minutes must be a positive integer")
    cfg.fleet = fleet

    # [env]
    env = {}
    if cp.has_section("env"):
        for key, value in cp.items("env"):
            upper_key = key.upper()
            if upper_key not in ENV_WHITELIST_KEYS:
                raise ConfigError(
                    "[env] %s is not a recognized whitelisted var (allowed: %s)"
                    % (key, ", ".join(sorted(ENV_WHITELIST_KEYS)))
                )
            if value != "":
                env[upper_key] = value
    cfg.env = env

    # [single]
    single = SingleConfig()
    if cp.has_section("single"):
        given = dict(cp.items("single", raw=True))
        given.pop("max_run_minutes", None)
        try:
            single.params = single_defaults(given)
        except ParamError as exc:
            raise ConfigError("[single] %s" % exc)
    single.max_run_minutes = _getint(cp, "single", "max_run_minutes", 60)
    if single.max_run_minutes <= 0:
        raise ConfigError("[single] max_run_minutes must be a positive integer")
    cfg.single = single

    # [calendar]
    cal = CalendarConfig()
    cal.days = _getint(cp, "calendar", "days", cal.days)
    if not 1 <= cal.days < snapcal.MAX_DAYS:
        raise ConfigError("[calendar] days must be 1-%d, got %d" % (snapcal.MAX_DAYS - 1, cal.days))
    cal.max_run_minutes = _getint(cp, "calendar", "max_run_minutes", cal.max_run_minutes)
    if cal.max_run_minutes <= 0:
        raise ConfigError("[calendar] max_run_minutes must be a positive integer")
    cfg.calendar = cal

    # [schedule]
    sched = ScheduleConfig()
    sched.enabled = _getbool(cp, "schedule", "enabled", False)
    sched.mode = _get(cp, "schedule", "mode", "daily")
    if sched.mode not in ("daily", "every"):
        raise ConfigError("[schedule] mode must be 'daily' or 'every', got %r" % (sched.mode,))
    daily_at_raw = _get(cp, "schedule", "daily_at", "")
    sched.daily_at = [t.strip() for t in daily_at_raw.split(",") if t.strip()]
    for t in sched.daily_at:
        if not v_hhmm(t):
            raise ConfigError("[schedule] daily_at entry %r is not HH:MM (24h)" % (t,))
    sched.every_hours = _getfloat(cp, "schedule", "every_hours", 24.0)
    if sched.every_hours <= 0:
        raise ConfigError("[schedule] every_hours must be positive")
    sched.catchup = _getbool(cp, "schedule", "catchup", True)
    if sched.enabled and sched.mode == "daily" and not sched.daily_at:
        raise ConfigError("[schedule] mode=daily requires at least one daily_at entry")
    cfg.schedule = sched

    # [retention]
    ret = RetentionConfig()
    ret.keep_fleet_runs = _getint(cp, "retention", "keep_fleet_runs", 14)
    ret.keep_days = _getint(cp, "retention", "keep_days", 30)
    ret.keep_run_records = _getint(cp, "retention", "keep_run_records", 200)
    ret.keep_single_per_alias = _getint(cp, "retention", "keep_single_per_alias", 30)
    if min(ret.keep_fleet_runs, ret.keep_days, ret.keep_run_records, ret.keep_single_per_alias) < 0:
        raise ConfigError("[retention] values must be >= 0")
    cfg.retention = ret

    return cfg

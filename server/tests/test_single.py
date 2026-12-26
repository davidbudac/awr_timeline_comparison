"""Single-DB runs: parameter validation, queue, argv / env, result parsing,
findings block, routes and pages."""

import sys as _sys
from pathlib import Path as _Path

_SERVER_DIR = str(_Path(__file__).resolve().parents[1])
if _SERVER_DIR not in _sys.path:
    _sys.path.insert(0, _SERVER_DIR)

import json
import os
import tempfile
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

from app import config as config_mod
from app import records, runner, webapp

FAKE_TREND = str(Path(__file__).resolve().parent / "fake_bin" / "run_awr_trend.sh")
SECRET = "scott/s3cret@db1"
MARKER_LINE = "@@sql/lib/marker '2026-04-20 14:00' 'Bob''s patch'\n"


def make_root():
    """A minimal project directory: templates, ECharts, marker files."""
    root = Path(tempfile.mkdtemp())
    for t in ("comprehensive", "simple", "dev", "fleet"):
        (root / "sql" / "lib" / "templates" / t).mkdir(parents=True)
    for d in ("reports", "vendor", "side"):
        (root / d).mkdir()
    (root / "vendor" / "echarts.min.js").write_text("/* lib */", encoding="utf-8")
    (root / "markers.sql").write_text("-- comment\n\n" + MARKER_LINE, encoding="utf-8")
    (root / "side" / "ddl.sql").write_text("DROP TABLE t;\n", encoding="utf-8")
    (root / "fleet.conf").write_text("db1|%s\ndb2|/@y\n" % SECRET, encoding="utf-8")
    return root


def findings_block(body):
    return '<p>x</p>\n<script type="application/json" id="awr-findings">%s</script>\n' % body


GOOD = {
    "schema": 1,
    "report": {"db_name": "ORCL", "dbid": 42, "target_end": "2026-01-01 00:00:00", "host": "h",
               "run_id": "20260101010203456"},
    "counts": {"cards": 1, "large": 1, "moderate": 0},
    "cards": [{"id": "f-io", "label": "Physical I/O", "severity": "large", "impact_aas": 6.3, "z": 4}],
}


class ParamValidationTest(unittest.TestCase):
    def setUp(self):
        self.root = make_root()

    def norm(self, **given):
        return config_mod.norm_single_params(given, root=self.root)

    def assertBad(self, key, *values):
        for v in values:
            with self.subTest(key=key, value=v):
                with self.assertRaises(config_mod.ParamError) as cm:
                    self.norm(**{key: v})
                self.assertIn(key.split("_")[0].rstrip("s"), str(cm.exception))

    def test_defaults(self):
        self.assertEqual(self.norm(), dict(config_mod.SINGLE_DEFAULTS, design="tidy"))

    def test_report_and_its_look(self):
        for given, want in (
            ({}, ("explorer", "tidy")),
            ({"report": "Explore"}, ("explorer", "tidy")),
            ({"report": "classic"}, ("classic", "classic")),
            ({"report": "TREND", "design": ""}, ("classic", "classic")),
            ({"report": "classic", "design": "quiet"}, ("classic", "quiet")),
            ({"design": "classic"}, ("explorer", "classic")),
            ({"design": "tidy"}, ("explorer", "tidy")),
        ):
            with self.subTest(given=given):
                p = self.norm(**given)
                self.assertEqual((p["report"], p["design"]), want)
        self.assertBad("report", "fleet", "tidy")
        with self.assertRaises(config_mod.ParamError) as cm:
            self.norm(report="classic", design="tidy")
        self.assertEqual(list(cm.exception.errors), ["design"])
        # [single]: a look that is not named is the report's own, for each request
        defaults = config_mod.single_defaults({"report": "classic"}, root=self.root)
        self.assertEqual((defaults["report"], defaults["design"]), ("classic", ""))
        for given, want in (({}, "classic"), ({"report": "explorer"}, "tidy"), ({"report": "explorer", "design": "quiet"}, "quiet")):
            p = config_mod.norm_single_params(given, defaults=defaults, root=self.root)
            self.assertEqual(p["design"], want, given)
        # one that is named stays, and gives way only where it does not fit
        defaults = config_mod.single_defaults({"design": "tidy"}, root=self.root)
        p = config_mod.norm_single_params({"report": "classic"}, defaults=defaults, root=self.root)
        self.assertEqual(p["design"], "classic")
        defaults = config_mod.single_defaults({"report": "classic", "design": "quiet"}, root=self.root)
        p = config_mod.norm_single_params({"report": "explorer"}, defaults=defaults, root=self.root)
        self.assertEqual(p["design"], "quiet")
        with self.assertRaises(config_mod.ParamError):
            config_mod.single_defaults({"report": "classic", "design": "tidy"}, root=self.root)

    def test_history_days(self):
        for v, want in (("1", "1"), ("058", "58"), (3660, "3660")):
            self.assertEqual(self.norm(history_days=v)["history_days"], want)
        self.assertBad("history_days", "0", "3661", "7.5", "-1", "a week", "12345")

    def test_target_end(self):
        self.assertEqual(self.norm(target_end="auto")["target_end"], "AUTO")
        self.assertEqual(self.norm(target_end="2026-04-15 09:00")["target_end"], "2026-04-15 09:00")
        self.assertBad("target_end", "2026-02-30 09:00", "2026-04-15", "x'; DROP", "2026-04-15 09:00\n")

    def test_numbers(self):
        for key in ("win_hours", "step"):
            self.assertEqual(self.norm(**{key: "0.25"})[key], "0.25")
            self.assertBad(key, "0", "-1", "1e3", "a", "1\n", "1;")
        for key in ("weeks_back", "top_n"):
            self.assertEqual(self.norm(**{key: 8})[key], "8")
            self.assertBad(key, "0", "1.5", "-1", "08", "4\n")
        for key in ("inst_num", "profile_days"):
            self.assertEqual(self.norm(**{key: "0"})[key], "0")
            self.assertBad(key, "-1", "1.5", "x", "2\n")

    def test_step_unit(self):
        self.assertEqual(self.norm(step_unit="h")["step_unit"], "h")
        self.assertBad("step_unit", "m", "H", "hours")

    def test_template(self):
        self.assertEqual(config_mod.list_templates(self.root), ["comprehensive", "dev", "simple"])
        self.assertEqual(self.norm(template="dev")["template"], "dev")
        self.assertBad("template", "fleet", "../dev", "nope")

    def test_sqlmon(self):
        for v, want in (("Y", "Y"), ("on", "Y"), (True, "Y"), (0, "N"), ("off", "N"), (False, "N")):
            self.assertEqual(self.norm(sqlmon=v)["sqlmon"], want)
        self.assertBad("sqlmon", "maybe", "Y'")

    def test_design(self):
        for v, want in (("Quiet", "quiet"), ("a", "quiet"), ("dash", "dashboard"), ("classic", "classic")):
            self.assertEqual(self.norm(design=v)["design"], want)
        self.assertBad("design", "dark")

    def test_dbids(self):
        self.assertEqual(self.norm(dbids="1, 22")["dbids"], "1,22")
        self.assertEqual(self.norm(dbids="")["dbids"], "")
        self.assertBad("dbids", "1,", ",1", "x", "1;2", "1\n")

    def test_markers(self):
        got = self.norm(markers=" 2026-06-10  09:00| Release 2.0 ;;;;2026-06-11 03:00|Patch")["markers"]
        self.assertEqual(got, "2026-06-10 09:00|Release 2.0;;2026-06-11 03:00|Patch")
        self.assertBad("markers", "no separator", "AUTO|x", "2026-06-31 09:00|x")
        for c in "<>&\"'~\\\n\t":
            self.assertBad("markers", "2026-06-10 09:00|a%sb" % c)

    def test_sqlplus_define_limit(self):
        head = "2026-06-10 09:00|"
        self.norm(markers=head + "x" * (240 - len(head)))
        self.assertBad("markers", head + "x" * (241 - len(head)))

    def test_marker_file(self):
        self.assertEqual(self.norm(marker_file="markers.sql")["marker_file"], "markers.sql")
        self.assertEqual(self.norm(marker_file="side/../markers.sql")["marker_file"], "markers.sql")
        (self.root / "noext").write_text(MARKER_LINE, encoding="utf-8")
        (self.root / "tail.sql").write_text(MARKER_LINE.rstrip() + " HOST id\n", encoding="utf-8")
        outside = Path(tempfile.mkdtemp()) / "m.sql"
        outside.write_text(MARKER_LINE, encoding="utf-8")
        (self.root / "link.sql").symlink_to(outside)
        self.assertBad(
            "marker_file", "missing.sql", "side", "noext", "tail.sql", "link.sql",
            "../%s/m.sql" % outside.parent.name, str(outside), "a b.sql", "x'.sql",
        )

    def test_marker_file_must_not_be_another_script(self):
        self.assertBad("marker_file", "side/ddl.sql", "fleet.conf")
        with self.assertRaises(config_mod.ParamError) as cm:
            self.norm(marker_file="fleet.conf")
        self.assertNotIn("s3cret", str(cm.exception))

    def test_echarts(self):
        for v in ("", "https://cdn.example/echarts@5/echarts.min.js", "//mirror/e.js", "vendor/echarts.min.js"):
            self.assertEqual(self.norm(echarts=v)["echarts"], v)
        self.assertBad("echarts", "fleet.conf", "/etc/passwd", "vendor/none.js", "../x.js", 'https://a/"x')

    def test_unknown_and_structured_values(self):
        for given in ({"debug": "N"}, {"connect": "/"}, {"top_n": [1]}, {"markers": {"a": 1}}, {"markers": "\ud800"}):
            with self.subTest(given=given), self.assertRaises(config_mod.ParamError):
                config_mod.norm_single_params(given, root=self.root)

    def test_every_error_is_reported_with_its_parameter(self):
        with self.assertRaises(config_mod.ParamError) as cm:
            self.norm(top_n="x", dbids="1,", debug="N", win_hours="2")
        self.assertEqual(sorted(cm.exception.errors, key=str), [None, "dbids", "top_n"])
        for text in ("top_n must be", "dbids must be", "unknown parameter debug"):
            self.assertIn(text, str(cm.exception))

    def test_presets_are_valid(self):
        for key, (label, values) in config_mod.SINGLE_PRESETS.items():
            with self.subTest(key=key):
                got = self.norm(**values)
                self.assertEqual({k: got[k] for k in values}, values)
                self.assertTrue(label)

    def test_blank_takes_the_default_only_where_blank_means_nothing(self):
        defaults = config_mod.norm_single_params({"top_n": "25", "dbids": "7"}, root=self.root)
        got = config_mod.norm_single_params({"top_n": "", "dbids": ""}, defaults=defaults, root=self.root)
        self.assertEqual((got["top_n"], got["dbids"]), ("25", ""))


class SingleSectionTest(unittest.TestCase):
    def load(self, text):
        p = Path(tempfile.mkdtemp()) / "server.conf"
        p.write_text("[fleet]\nconf_path = fleet.conf\n" + text, encoding="utf-8")
        return config_mod.load_config(str(p))

    def test_absent_section(self):
        cfg = self.load("")
        self.assertEqual(cfg.single.params, dict(config_mod.SINGLE_DEFAULTS))
        self.assertEqual(cfg.single.max_run_minutes, 60)

    def test_values(self):
        cfg = self.load("[single]\nsqlmon = no\nstep_unit = h\nmarkers = 2026-01-01 00:00|50% off\nmax_run_minutes = 5\n")
        self.assertEqual(cfg.single.params["sqlmon"], "N")
        self.assertEqual(cfg.single.params["step_unit"], "h")
        self.assertEqual(cfg.single.params["markers"], "2026-01-01 00:00|50% off")
        self.assertEqual(cfg.single.max_run_minutes, 5)

    def test_errors(self):
        for line in ("weekz_back = 4", "debug = N", "top_n = 0", "max_run_minutes = 0", "design = x"):
            with self.subTest(line=line), self.assertRaises(config_mod.ConfigError):
                self.load("[single]\n%s\n" % line)

    def test_example_file_lists_every_parameter(self):
        example = Path(_SERVER_DIR) / "server.conf.example"
        cfg = config_mod.load_config(str(example))
        self.assertEqual(cfg.single.params, dict(config_mod.SINGLE_DEFAULTS))
        section = example.read_text(encoding="utf-8").split("[single]")[1].split("[schedule]")[0]
        for key in config_mod.SINGLE_DEFAULTS:
            self.assertRegex(section, r"(?m)^%s =" % key)


class ReportLineTest(unittest.TestCase):
    def test_line(self):
        log = "[awr_trend] x\n\n  Report written to: reports/awr_trend_DB_1_202601010000_run5.html\n\nInlined ECharts\n"
        self.assertEqual(records.parse_trend_report_path(log), "reports/awr_trend_DB_1_202601010000_run5.html")

    def test_no_usable_line(self):
        for log in (
            "",
            "Report: reports/awr_trend_a.html",
            "Report written to: /tmp/awr_trend_a.html",
            "Report written to: reports/../awr_trend_a.html",
            "Report written to: reports/awr_fleet_1_run1/index.html",
        ):
            self.assertIsNone(records.parse_trend_report_path(log), log)


class FindingsBlockTest(unittest.TestCase):
    def parse(self, obj):
        return records.parse_findings(findings_block(obj if isinstance(obj, str) else json.dumps(obj)))

    def test_present(self):
        self.assertEqual(
            self.parse(GOOD),
            {
                "db_name": "ORCL",
                "dbid": 42,
                "target_end": "2026-01-01 00:00:00",
                "made_at": "2026-01-01 01:02:03",
                "counts": {"cards": 1, "large": 1, "moderate": 0},
                "cards": [{"label": "Physical I/O", "severity": "large", "impact_aas": 6.3}],
            },
        )

    def test_last_database_time(self):
        def line(clock):
            return "[awr_trend %s] section 07 summary\n" % clock

        made = "2025-12-31 23:10:05"
        last = records.last_db_time
        self.assertEqual(last(line("23:10:05.100") + "x\n" + line("23:38:59.999") + "Run id: 1\n", made), "2025-12-31 23:38:59")
        self.assertEqual(last(line("23:59:59.000") + line("00:20:00.000"), made), "2026-01-01 00:20:00")
        self.assertIsNone(last("ORA-01017\n [awr_trend 23:20:00.000] x\n[awr_trend 25:00:00.000] x\n", made))
        self.assertIsNone(last(line("23:20:00.000"), None))

    def test_no_cards(self):
        got = self.parse(dict(GOOD, cards=[], counts={"cards": 0, "large": 0, "moderate": 0}))
        self.assertEqual(got["cards"], [])

    def test_real_demo_report(self):
        demo = Path(_SERVER_DIR).parent / "docs" / "examples" / "demo_busy_db.html"
        got = records.read_findings(demo)
        self.assertEqual(got["db_name"], "ORCLPRD")
        self.assertEqual(got["counts"]["cards"], len(got["cards"]))

    def test_absent(self):
        self.assertIsNone(records.parse_findings("<html></html>"))
        self.assertIsNone(records.read_findings("/nonexistent/report.html"))

    def test_other_schema(self):
        for schema in (2, "1", True, None):
            self.assertIsNone(self.parse(dict(GOOD, schema=schema)), schema)

    def test_malformed(self):
        bad = [
            "{",
            "[]",
            "null",
            "",
            json.dumps(GOOD).replace("6.3", "NaN"),
            dict(GOOD, cards=None),
            dict(GOOD, cards=[{"label": "x"}]),
            dict(GOOD, cards=[{"label": 1, "severity": "large", "impact_aas": 1}]),
            dict(GOOD, cards=[{"label": "x", "severity": "large", "impact_aas": "1"}]),
            dict(GOOD, counts={"cards": 1}),
            dict(GOOD, counts={"cards": "1", "large": 1, "moderate": 0}),
            dict(GOOD, report={}),
        ]
        for obj in bad:
            with self.subTest(obj=obj):
                self.assertIsNone(self.parse(obj))

    def test_two_blocks_are_ambiguous(self):
        self.assertIsNone(records.parse_findings(findings_block(json.dumps(GOOD)) * 2))


class SingleRunTest(unittest.TestCase):
    def setUp(self):
        self.root = make_root()
        self.data_dir = Path(tempfile.mkdtemp())
        self.cfg = config_mod.Config()
        self.cfg.fleet = config_mod.FleetParams(conf_path=str(self.root / "fleet.conf"))
        # [single] report = classic: most of these tests are about the findings block
        self.cfg.single.params = config_mod.single_defaults({"report": "classic"}, root=self.root)
        self.args_out = self.data_dir / "args.txt"
        self.rm = runner.RunManager(
            self.cfg, data_dir=self.data_dir, cwd=self.root, trend_wrapper_path=FAKE_TREND
        )
        self.rm.start()
        self.addCleanup(self.rm.stop)

    def env(self, **kw):
        kw.setdefault("FAKE_ARGS_OUT", str(self.args_out))
        patcher = mock.patch.dict(os.environ, kw)
        patcher.start()
        self.addCleanup(patcher.stop)

    def finish(self, rec):
        deadline = time.time() + 10
        while time.time() < deadline:
            cur = records.load_record(self.data_dir, rec["run_id"])
            # The record is final a moment before the worker lets go of the
            # job; until then the same request again is a conflict.
            if cur["state"] in records.TERMINAL_STATES and self.rm._current_job is None:
                return cur
            time.sleep(0.02)
        self.fail("run did not finish")

    def test_success_stores_report_and_findings(self):
        done = self.finish(self.rm.enqueue_single("db1", {"step_unit": "h", "report": "classic"}, "manual"))
        self.assertEqual((done["kind"], done["state"], done["exit_code"]), ("single", "success", 0))
        self.assertTrue((self.root / done["report_path"]).is_file())
        self.assertEqual(done["findings"]["db_name"], "FAKE")
        self.assertEqual(done["findings"]["counts"]["cards"], 2)
        self.assertEqual(done["findings"]["cards"][1]["impact_aas"], None)
        self.assertEqual(done["params"]["step_unit"], "h")

    def test_explorer_report_has_no_findings(self):
        self.env()
        done = self.finish(self.rm.enqueue_single("db1", {"report": "explorer"}, "manual"))
        self.assertEqual((done["state"], done["exit_code"], done["findings"]), ("success", 0, None))
        self.assertRegex(done["report_path"], r"^reports/awr_explorer_FAKE_")
        self.assertTrue((self.root / done["report_path"]).is_file())
        self.assertEqual((done["params"]["report"], done["params"]["design"]), ("explorer", "tidy"))
        self.assertIn("REPORT=explorer", self.args_out.read_text(encoding="utf-8").splitlines())
        self.assertIn("HISTORY_DAYS=58", self.args_out.read_text(encoding="utf-8").splitlines())
        self.assertIn("DESIGN=tidy", self.args_out.read_text(encoding="utf-8").splitlines())

    def test_argv_and_env(self):
        self.env(ARCHIVE="zip", MARKERS="stale", DBIDS="99")
        self.cfg.env = {"MARKERS": "2026-01-01 00:00|fleet", "SQLMON": "N"}
        self.finish(
            self.rm.enqueue_single(
                "db1",
                {
                    "target_end": "2026-04-15 09:00", "win_hours": 2, "weeks_back": 5, "top_n": 11, "inst_num": 1,
                    "step": 3, "step_unit": "d", "template": "dev", "marker_file": "markers.sql",
                    "profile_days": 7, "design": "quiet", "report": "classic", "history_days": 30,
                },
                "manual",
            )
        )
        self.assertEqual(
            self.args_out.read_text(encoding="utf-8").splitlines(),
            ["arg=" + a for a in (
                SECRET, "2026-04-15 09:00", "2", "5", "11", "1", "3", "d", "dev", "Y", "markers.sql", "7",
            )]
            + ["MARKERS=", "ECHARTS=vendor/echarts.min.js", "SQLMON=Y", "DESIGN=quiet", "DBIDS=", "ARCHIVE=",
               "REPORT=classic", "HISTORY_DAYS=30"],
        )

    def test_config_defaults_apply(self):
        self.cfg.single.params = config_mod.norm_single_params({"top_n": "33", "sqlmon": "N"}, root=self.root)
        rec = self.rm.enqueue_single("db1", {"top_n": ""}, "manual")
        self.assertEqual((rec["params"]["top_n"], rec["params"]["sqlmon"]), ("33", "N"))

    def test_conflict_is_per_alias_and_parameters(self):
        self.env(FAKE_SLEEP="1")
        self.rm.enqueue_single("db1", {}, "manual")
        with self.assertRaises(runner.ConflictError):
            self.rm.enqueue_single("db1", {"target_end": "auto", "design": ""}, "manual")
        self.assertEqual(self.rm.enqueue_single("db1", {"top_n": "5"}, "manual")["state"], "queued")
        self.assertEqual(self.rm.enqueue_single("db2", {}, "manual")["state"], "queued")
        self.assertEqual(self.rm.enqueue_single("db1", {}, "schedule")["state"], "skipped")

    def test_refused_before_queueing(self):
        with self.assertRaises(runner.NotFoundError):
            self.rm.enqueue_single("nope", {}, "manual")
        with self.assertRaises(config_mod.ParamError):
            self.rm.enqueue_single("db1", {"top_n": "x"}, "manual")
        self.assertEqual(records.list_records(self.data_dir), [])

    def test_failed_wrapper(self):
        self.env(FAKE_RC="1")
        done = self.finish(self.rm.enqueue_single("db1", {}, "manual"))
        self.assertEqual((done["state"], done["exit_code"]), ("failed", 1))
        self.assertIn("ORA-01017", done["error"])
        self.assertIsNone(done["report_path"])
        self.assertIsNone(done["findings"])

    def test_no_report_line_is_a_failure_not_a_guess(self):
        self.env(FAKE_NO_LINE="1")
        done = self.finish(self.rm.enqueue_single("db1", {}, "manual"))
        self.assertEqual(done["state"], "failed")
        self.assertIsNone(done["report_path"])
        self.assertEqual(len(list((self.root / "reports").glob("*.html"))), 1)

    def test_unreadable_findings_still_succeed(self):
        f = self.data_dir / "block"
        f.write_text(findings_block(json.dumps(dict(GOOD, schema=2))), encoding="utf-8")
        self.env(FAKE_FINDINGS=str(f))
        done = self.finish(self.rm.enqueue_single("db1", {}, "manual"))
        self.assertEqual(done["state"], "success")
        self.assertIsNone(done["findings"])

    def test_database_time_at_the_end_is_recorded(self):
        f = self.data_dir / "block"
        f.write_text(findings_block(json.dumps(GOOD)), encoding="utf-8")
        self.env(FAKE_FINDINGS=str(f))
        done = self.finish(self.rm.enqueue_single("db1", {}, "manual"))
        self.assertEqual((done["findings"]["made_at"], done["db_last"]), ("2026-01-01 01:02:03", "2026-01-01 10:00:01"))

    def test_connect_string_is_never_written(self):
        self.finish(self.rm.enqueue_single("db1", {}, "manual"))
        # a Popen failure whose text quotes the argv must not leak it either
        self.rm._popen = mock.Mock(side_effect=lambda argv, **kw: (_ for _ in ()).throw(OSError(str(argv))))
        done = self.finish(self.rm.enqueue_single("db1", {}, "manual"))
        self.assertEqual(done["state"], "failed")
        self.assertIn("OSError", done["error"])
        for p in self.data_dir.rglob("*"):
            if p.is_file():
                self.assertNotIn("s3cret", p.read_text(encoding="utf-8"), p)

    def test_wrapper_path_from_environment(self):
        with mock.patch.dict(os.environ, {"AWRSERVE_TREND_WRAPPER": "/x/y.sh"}):
            self.assertEqual(runner.RunManager(self.cfg, data_dir=self.data_dir).trend_wrapper_path, "/x/y.sh")


class RouteTestBase(unittest.TestCase):
    def setUp(self):
        self.root = make_root()
        self.data_dir = Path(tempfile.mkdtemp())
        cfg = config_mod.Config()
        cfg.fleet = config_mod.FleetParams(conf_path=str(self.root / "fleet.conf"))
        # never started: jobs stay queued
        self.rm = runner.RunManager(cfg, data_dir=self.data_dir, cwd=self.root, trend_wrapper_path=FAKE_TREND)
        self.ctx = webapp.AppContext(cfg, self.rm, data_dir=self.data_dir, reports_dir=self.root / "reports")

    def get(self, path):
        return webapp.dispatch(self.ctx, "GET", path, {}, b"")


class SingleRouteTest(RouteTestBase):
    def post(self, body, ctype="application/json", **headers):
        raw = json.dumps(body) if ctype == "application/json" else urllib.parse.urlencode(body)
        headers["Content-Type"] = ctype
        return webapp.dispatch(self.ctx, "POST", "/api/single/run", headers, raw.encode("utf-8"))

    def test_json(self):
        r = self.post({"alias": "db1", "win_hours": 1, "step_unit": "h"})
        self.assertEqual(r.status, 202)
        rec = records.load_record(self.data_dir, json.loads(r.body)["run_id"])
        self.assertEqual((rec["kind"], rec["alias"], rec["params"]["step_unit"]), ("single", "db1", "h"))
        self.assertEqual(self.post({"alias": "db1", "win_hours": 1, "step_unit": "h"}).status, 409)

    def test_json_errors(self):
        self.assertEqual(self.post({}).status, 400)
        self.assertEqual(self.post({"alias": "../x"}).status, 400)
        self.assertEqual(self.post({"alias": "zzz"}).status, 404)
        r = self.post({"alias": "db1", "top_n": "0"})
        self.assertEqual(r.status, 400)
        self.assertIn("top_n", json.loads(r.body)["error"])
        self.assertEqual(self.post({"alias": "db1", "typo": "0"}).status, 400)
        self.assertEqual(records.list_records(self.data_dir), [])

    def test_form(self):
        form = "application/x-www-form-urlencoded"
        r = self.post({"alias": "db1"}, form)
        self.assertEqual(r.status, 303)
        self.assertTrue(r.headers["Location"].startswith("/view/"))
        for body in ({"alias": "db1"}, {"alias": "db1", "design": "x"}, {"alias": "zzz"}):
            r = self.post(body, form)
            self.assertEqual(r.status, 303)
            self.assertTrue(r.headers["Location"].startswith("/?error="))

    def test_cross_origin_refused(self):
        r = self.post({"alias": "db1"}, Host="h:1", Origin="https://evil.example")
        self.assertEqual(r.status, 403)
        self.assertEqual(records.list_records(self.data_dir), [])

    def test_get_is_not_allowed(self):
        self.assertEqual(self.get("/api/single/run").status, 405)

    def test_run_page_form_has_every_parameter(self):
        run_id = json.loads(self.post({"alias": "db1", "sqlmon": "N"}).body)["run_id"]
        page = self.get("/runs/" + run_id).body.decode("utf-8")
        for name in config_mod.SINGLE_DEFAULTS:
            self.assertEqual(page.count(' name="%s"' % name), 1, name)
        self.assertIn('<option value="N" selected>', page)
        self.assertNotIn("s3cret", page)
        self.assertNotIn("<h2>Databases</h2>", page)

    def test_findings_are_shown_and_escaped(self):
        rec = records.new_record("r1", records.KIND_SINGLE, "manual", alias="db1", params={"markers": '"><b>m'})
        rec.update(
            state="success",
            report_path="reports/awr_trend_A_1_2_run3.html",
            findings={
                "db_name": "<b>db",
                "dbid": 7,
                "target_end": "<b>end",
                "counts": {"cards": 2, "large": 1, "moderate": 1},
                "cards": [
                    {"label": "<b>card", "severity": "large", "impact_aas": 1.5},
                    {"label": "Other", "severity": "<b>sev", "impact_aas": None},
                ],
            },
        )
        records.save_record(self.data_dir, rec)
        page = self.get("/runs/r1").body.decode("utf-8")
        self.assertNotIn("<b>", page)
        self.assertIn("&lt;b&gt;card", page)
        self.assertIn("1.500", page)
        self.assertIn('href="/reports/awr_trend_A_1_2_run3.html"', page)
        for path in ("/", "/runs"):
            page = self.get(path).body.decode("utf-8")
            self.assertIn("2 findings, 1 large", page)
            self.assertIn("single (db1)", page)

    def test_home_has_a_run_button_per_database(self):
        self.assertEqual(self.get("/").body.count(b'action="/api/single/run"'), 2)


class DbPageTest(RouteTestBase):
    """/db/<alias>: form, presets, report list; and the home page's column."""

    def post(self, body, alias="db1", **headers):
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        return webapp.dispatch(
            self.ctx, "POST", "/db/" + alias, headers, urllib.parse.urlencode(body).encode("utf-8")
        )

    def page(self, path="/db/db1"):
        r = self.get(path)
        self.assertEqual(r.status, 200)
        return r.body.decode("utf-8")

    def recs(self):
        return records.list_records(self.data_dir)

    def add(self, run_id, alias="db1", report=True, age=0, findings="default", state="success", explorer=False, **params):
        # the classic report unless a test asks for the explorer: it has the findings block
        params = config_mod.norm_single_params(dict({"report": "explorer" if explorer else "classic"}, **params), root=self.root)
        rec = records.new_record(run_id, records.KIND_SINGLE, "manual", alias=alias, params=params)
        name = "awr_trend_X_1_2_run%s.html" % run_id
        if report:
            (self.root / "reports" / name).write_text("x", encoding="utf-8")
        if findings == "default":
            findings = {
                "db_name": "X",
                "dbid": 1,
                "target_end": "2026-01-02 10:00:00",
                "counts": {"cards": 3, "large": 2, "moderate": 1},
                "cards": [
                    {"label": "Physical I/O", "severity": "large", "impact_aas": 1.0},
                    {"label": "Second", "severity": "large", "impact_aas": 0.5},
                    {"label": "Third", "severity": "moderate", "impact_aas": None},
                ],
            }
        rec.update(state=state, findings=findings, ended_at=time.time() - age, queued_at=time.time() - age)
        if state == "success":
            rec["report_path"] = "reports/" + name
        records.save_record(self.data_dir, rec)
        return rec

    def test_form_has_every_parameter_once(self):
        page = self.page()
        for name in config_mod.SINGLE_DEFAULTS:
            self.assertEqual(page.count(' name="%s"' % name), 1, name)
        groups = [page.index("<legend>%s<" % g) for g in ("Window", "Cadence", "Content", "Look", "Advanced")]
        self.assertEqual(groups, sorted(groups))
        self.assertNotIn("s3cret", page)
        self.assertIn("No report yet", page)

    def test_form_shows_the_configured_defaults(self):
        self.ctx.config.single.params = config_mod.norm_single_params({"top_n": "33", "sqlmon": "N"}, root=self.root)
        page = self.page()
        self.assertIn('name="top_n" value="33"', page)
        self.assertIn('<option value="N" selected>', page)

    def test_unknown_alias(self):
        for path in ("/db/zzz", "/db/db1%0A", "/db/%3Cb%3E", "/db/db1/x"):
            r = self.get(path)
            self.assertEqual(r.status, 404, path)
            self.assertNotIn(b"<b>", r.body)
        self.assertEqual(self.post({}, alias="zzz").status, 404)
        self.assertEqual(self.recs(), [])

    def test_unreadable_fleet_conf(self):
        (self.root / "fleet.conf").write_text("db1 %s\n" % SECRET, encoding="utf-8")
        r = self.get("/db/db1")
        self.assertEqual(r.status, 500)
        self.assertNotIn(b"s3cret", r.body)

    def test_hand_filled_run_takes_every_value(self):
        given = {
            "target_end": "2026-04-15 09:00", "win_hours": "2", "weeks_back": "5", "step": "3", "step_unit": "d",
            "top_n": "11", "inst_num": "1", "dbids": "1,2", "template": "dev", "profile_days": "7", "sqlmon": "N",
            "markers": "2026-04-15 08:00|Patch", "marker_file": "markers.sql", "design": "quiet", "echarts": "",
            "report": "classic", "history_days": "30",
        }
        self.assertEqual(set(given), set(config_mod.SINGLE_DEFAULTS))
        r = self.post(given)
        self.assertEqual(r.status, 303)
        (rec,) = self.recs()
        self.assertEqual(r.headers["Location"], "/view/" + rec["run_id"])
        self.assertEqual((rec["alias"], rec["params"]), ("db1", given))

    def test_errors_are_next_to_the_field_and_values_are_kept(self):
        r = self.post(
            {"target_end": "2026-02-30 09:00", "top_n": '"><b>x', "design": "<b>neon", "weeks_back": "9"}
        )
        self.assertEqual(r.status, 400)
        page = r.body.decode("utf-8")
        self.assertIn("3 values to correct", page)
        self.assertEqual(page.count('aria-invalid="true"'), 3)
        self.assertIn('id="err-target_end">must be AUTO or a real', page)
        self.assertIn('value="2026-02-30 09:00"', page)
        self.assertIn('name="weeks_back" value="9"', page)
        self.assertIn('value="&quot;&gt;&lt;b&gt;x"', page)
        self.assertIn('<option value="&lt;b&gt;neon" selected>', page)
        self.assertNotIn("<b>", page)
        self.assertEqual(self.recs(), [])

    def test_unknown_parameter(self):
        r = self.post({"debug": "N"})
        self.assertEqual(r.status, 400)
        self.assertIn(b"unknown parameter debug", r.body)

    def test_same_run_twice(self):
        self.assertEqual(self.post({"top_n": "7"}).status, 303)
        r = self.post({"top_n": "7"})
        self.assertEqual(r.status, 409)
        self.assertIn(b"already queued or running", r.body)
        self.assertIn(b'name="top_n" value="7"', r.body)
        self.assertIn(b"In progress", r.body)
        self.assertEqual(len(self.recs()), 1)

    def test_cross_origin_refused(self):
        self.assertEqual(self.post({}, Host="h:1", Origin="https://evil.example").status, 403)
        self.assertEqual(self.recs(), [])

    def test_preset_fills_the_form(self):
        self.ctx.config.single.params = config_mod.norm_single_params({"top_n": "33"}, root=self.root)
        page = self.page("/db/db1?preset=hours")
        self.assertIn('name="weeks_back" value="24"', page)
        self.assertIn('<option value="h" selected>', page)
        self.assertIn('name="top_n" value="33"', page)
        self.assertEqual(self.recs(), [])
        self.assertEqual(self.get("/db/db1?preset=%3Cb%3E").status, 400)

    def test_preset_runs_now(self):
        self.ctx.config.single.params = config_mod.norm_single_params(
            {"top_n": "33", "target_end": "2026-04-15 09:00"}, root=self.root
        )
        for key, (label, values) in config_mod.SINGLE_PRESETS.items():
            with self.subTest(key=key):
                self.assertIn(label, self.page())
                run_id = self.post({"preset": key}).headers["Location"].split("/")[-1]
                got = records.load_record(self.data_dir, run_id)["params"]
                self.assertEqual(got, dict(self.ctx.config.single.params, **values))
        self.assertEqual(self.post({"preset": "nope"}).status, 400)

    def test_run_again_uses_the_parameters_of_that_run(self):
        old = self.add("1-a", top_n="17", design="quiet")
        self.add("2-b", alias="db2")
        self.assertIn('name="from" value="1-a"', self.page())
        run_id = self.post({"from": "1-a"}).headers["Location"].split("/")[-1]
        self.assertEqual(records.load_record(self.data_dir, run_id)["params"], old["params"])
        n = len(self.recs())
        for bad in ("2-b", "9-z", "../runs/1-a", ""):
            self.assertEqual(self.post({"from": bad}).status, 404, bad)
        self.assertEqual(len(self.recs()), n)

    def test_report_list(self):
        self.add("1-a", step_unit="h", weeks_back="24", age=7200)
        self.add("2-b", target_end="2026-01-05 01:00", win_hours="2", step="2", sqlmon="N", findings=None, age=300)
        self.add("3-c", findings={"db_name": "X", "dbid": 1, "target_end": "2026-01-02 10:00:00",
                                  "counts": {"cards": 0, "large": 0, "moderate": 0}, "cards": []})
        self.add("4-d", report=False)
        self.add("5-e", state="failed")
        self.add("6-f", alias="db2")
        page = self.page()
        self.assertIn("Reports (3)", page)
        rows = [r for r in page.split('id="reports"')[1].split("<tr>") if ">open<" in r]
        self.assertEqual(len(rows), 3)
        self.assertIn("no findings", rows[0])
        self.assertIn("just now", rows[0])
        self.assertIn("2026-01-04 23:00 to 2026-01-05 01:00", rows[1])
        self.assertIn("4 prior windows, every 2 weeks", rows[1])
        self.assertIn("no SQL Monitor", rows[1])
        self.assertIn("no summary", rows[1])
        self.add("7-g", explorer=True, findings=None)
        self.assertIn("explorer: scored in the page", self.page().split('id="reports"')[1].split("<tr>")[2])
        self.assertIn("5 min ago", rows[1])
        for text in (
            "2026-01-02 09:00 to 10:00", "24 prior hours", "2 large", "1 moderate", "Physical I/O", "2 h ago",
            'href="/view/1-a">open<', ">run again<",
        ):
            self.assertIn(text, rows[2])
        self.assertNotIn("Second", rows[2])

    def test_report_text_is_escaped(self):
        self.add("1-a", findings={"db_name": "X", "dbid": 1, "target_end": "<b>t",
                                  "counts": {"cards": 1, "large": 1, "moderate": 0},
                                  "cards": [{"label": "<b>card", "severity": "large", "impact_aas": 1.0}]})
        for path in ("/db/db1", "/"):
            page = self.page(path)
            self.assertIn("&lt;b&gt;card", page)
            self.assertNotIn("<b>", page)

    def test_home_shows_the_latest_report_per_alias(self):
        self.add("1-old", age=9000)
        self.add("2-new", age=60)
        page = self.page("/").split("<h2>Databases</h2>")[1].split("<h2>Recent runs</h2>")[0]
        self.assertIn('<a href="/db/db1">db1</a>', page)
        self.assertIn('<a href="/db/db2">db2</a>', page)
        self.assertIn("/view/2-new", page)
        self.assertNotIn("1-old", page)
        self.assertIn("2026-01-02 09:00 to 10:00", page)
        self.assertIn("Physical I/O", page)

    def test_run_page_form_goes_to_the_database_page(self):
        self.add("1-a", top_n="17")
        page = self.page("/runs/1-a")
        self.assertIn('action="/db/db1"', page)
        self.assertIn('name="top_n" value="17"', page)


if __name__ == "__main__":
    unittest.main()

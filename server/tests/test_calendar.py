"""Snapshot calendar: probe output, cache, job, grid and routes."""

import sys as _sys
from pathlib import Path as _Path

_SERVER_DIR = str(_Path(__file__).resolve().parents[1])
if _SERVER_DIR not in _sys.path:
    _sys.path.insert(0, _SERVER_DIR)

import json
import os
import re
import tempfile
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

from app import config as config_mod
from app import records, retention, runner, snapcal, webapp

FAKE_BIN = Path(__file__).resolve().parent / "fake_bin"
SECRET = "scott/s3cret&x@db1"
HEAD = '{"schema":1,"db_now":"2026-01-02 11:07:09","dbid":"42","dbid_list":"42","dbid_skipped":"","hours":['
ROWS = ['["2026-01-01 23",1,0,1,400]', '["2026-01-02 09",4,1,1,0]', '["2026-01-02 10",1,0,0,25]']
TAIL = '],"db_end":"2026-01-02 11:07:12"}'
PARAMS = snapcal.resolver_params(config_mod.SINGLE_DEFAULTS)


def output(rows=ROWS, head=HEAD, tail=TAIL):
    return "\n".join([head] + [(" " if i == 0 else ",") + r for i, r in enumerate(rows)] + [tail]) + "\n"


class ParseTest(unittest.TestCase):
    def test_good(self):
        cal = snapcal.parse_probe_output("ORA-28002: password will expire\n\n" + output() + "\nbye\n")
        self.assertEqual((cal["dbid"], cal["dbid_list"], cal["dbid_skipped"]), ("42", "42", ""))
        self.assertEqual(cal["hours"][1], ["2026-01-02 09", 4, 1, 1, 0])
        self.assertEqual(len(cal["hours"]), 3)

    def test_no_snapshot_at_all(self):
        self.assertEqual(snapcal.parse_probe_output(output([]))["hours"], [])

    def test_malformed(self):
        bad = {
            "empty": "",
            "error": "ORA-01017: invalid username/password\n",
            "cut off": output(tail="ORA-03113: end-of-file on communication channel"),
            "not json": output(["[,]"]),
            "nan": output(['["2026-01-01 23",1,0,1,NaN]']),
            "schema": output(head=HEAD.replace('"schema":1', '"schema":2')),
            "schema type": output(head=HEAD.replace('"schema":1', '"schema":true')),
            "dbid": output(head=HEAD.replace('"dbid":"42"', '"dbid":"<b>"')),
            "dbid list": output(head=HEAD.replace('"dbid_list":"42"', '"dbid_list":""')),
            "clock": output(head=HEAD.replace("11:07:09", "<b>")),
            "clock without seconds": output(head=HEAD.replace("11:07:09", "11:07")),
            "impossible clock": output(head=HEAD.replace("11:07:09", "11:07:61")),
            "impossible last clock": output(tail=TAIL.replace("11:07:12", "11:07:61")),
            "no last clock": output(tail="]}"),
            "cut off in the last line": output(tail=TAIL[:-2]),
            "hour text": output(['["<b>",1,0,1,4]']),
            "impossible hour": output(['["2026-02-30 09",1,0,1,4]']),
            "count type": output(['["2026-01-01 23","1",0,1,4]']),
            "negative": output(['["2026-01-01 23",-1,0,1,4]']),
            "flag": output(['["2026-01-01 23",1,2,1,4]']),
            "short row": output(['["2026-01-01 23",1]']),
            "order": output(list(reversed(ROWS))),
            "twice": output([ROWS[0], ROWS[0]]),
            "span": output(['["0001-01-01 00",1,0,1,4]', ROWS[0]]),
        }
        for name, text in bad.items():
            with self.subTest(name), self.assertRaises(snapcal.CalendarError):
                snapcal.parse_probe_output(text)


class InputTest(unittest.TestCase):
    def test_commands(self):
        text = snapcal.sqlplus_input(SECRET, dict(PARAMS, dbids="1,2"), 30)
        lines = text.splitlines()
        self.assertLess(lines.index("SET DEFINE OFF"), lines.index("CONNECT " + SECRET))
        for line in ("DEFINE target_end = 'AUTO'", "DEFINE weeks_back = 4", "DEFINE dbids = '1,2'", "DEFINE probe_days = 30"):
            self.assertIn(line, lines)
        self.assertLess(lines.index("@sql/defaults.sql"), lines.index("DEFINE weeks_back = 4"))
        self.assertEqual(lines[-2:], ["@server/sql/probe.sql", "EXIT"])


class ProbeSqlTest(unittest.TestCase):
    """What can be checked without a database."""

    def setUp(self):
        self.path = Path(_SERVER_DIR) / "sql" / "probe.sql"
        self.text = self.path.read_text(encoding="ascii")  # pure ASCII or it fails
        self.code = "\n".join(l.split("--")[0] for l in self.text.splitlines())

    def test_reads_only(self):
        self.assertIsNone(
            re.search(r"(?i)\b(insert|update|delete|merge|create|drop|truncate|grant|commit|execute|begin|host)\b", self.code)
        )
        self.assertEqual(
            set(re.findall(r"(?i)\b(?:from|join)\s+((?:dba|v\$|gv\$|cdb|all)[\w$]*)", self.code)),
            {"dba_hist_snapshot", "dba_hist_active_sess_history"},
        )

    def test_uses_the_shared_resolver(self):
        self.assertIn("\n@sql/lib/dbid_resolve.sql\n", self.code)
        self.assertNotIn("con_dbid", self.code.lower())
        self.assertEqual(self.code.count("dbid IN (~probe_dbid_list)"), 2)

    def test_the_clock_is_read_before_and_after_the_long_queries(self):
        """rerun.db_clock pairs them with the start and the end of the probe."""
        clock = "SYSDATE, 'YYYY-MM-DD HH24:MI:SS'"
        self.assertEqual(self.code.count(clock), 2)
        self.assertLess(self.code.index("AS probe_now"), self.code.index("@sql/lib/dbid_resolve.sql"))
        self.assertGreater(self.code.rindex(clock), self.code.index("ORDER BY hr;"))

    def test_every_variable_is_defined(self):
        used = set(re.findall(r"~(\w+)", self.code))
        resolver = (Path(_SERVER_DIR).parent / "sql" / "lib" / "dbid_resolve.sql").read_text(encoding="utf-8")
        used |= set(re.findall(r"~(\w+)", "\n".join(l.split("--")[0] for l in resolver.splitlines())))
        own = set(re.findall(r"NEW_VALUE (\w+)", self.code))
        self.assertEqual(used - own, set(snapcal.RESOLVER_PARAMS) | {"probe_days"})

    def test_no_tilde_or_semicolon_trap_in_comments(self):
        for line in self.text.splitlines():
            if "--" in line:
                comment = line.split("--", 1)[1]
                self.assertNotIn("~", comment)
                self.assertFalse(comment.rstrip().endswith(";"), line)


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.cal = snapcal.parse_probe_output(output())

    def test_round_trip_and_age(self):
        self.assertIsNone(snapcal.load(self.dir, "db1"))
        snapcal.save(self.dir, "db1", self.cal, PARAMS, 940, now=1000)
        got = snapcal.load(self.dir, "db1")
        self.assertEqual((got["hours"], got["params"]), (self.cal["hours"], PARAMS))
        self.assertEqual((got["started_at"], got["taken_at"]), (940, 1000))
        self.assertIsNone(snapcal.load(self.dir, "db2"))
        self.assertEqual(snapcal.age_s(got, now=1060), 60)
        self.assertEqual(snapcal.age_s(got, now=900), 0)
        self.assertFalse(snapcal.is_stale(got, now=1000 + 24 * 3600))
        self.assertTrue(snapcal.is_stale(got, now=1001 + 24 * 3600))
        self.assertEqual([p.name for p in (self.dir / "calendar").iterdir()], ["db1.json"])
        self.assertEqual(os.stat(self.dir / "calendar" / "db1.json").st_mode & 0o077, 0)

    def test_damaged_file(self):
        snapcal.save(self.dir, "db1", self.cal, PARAMS, 940)
        path = snapcal.cache_path(self.dir, "db1")
        good = json.loads(path.read_text(encoding="utf-8"))
        for text in ("", "{", "[]", json.dumps(dict(good, taken_at="x")), json.dumps(dict(good, dbid="<b>"))):
            path.write_text(text, encoding="utf-8")
            self.assertIsNone(snapcal.load(self.dir, "db1"), text)


class ConfigTest(unittest.TestCase):
    def load(self, text):
        p = Path(tempfile.mkdtemp()) / "server.conf"
        p.write_text("[fleet]\nconf_path = fleet.conf\n" + text, encoding="utf-8")
        return config_mod.load_config(str(p)).calendar

    def test_section(self):
        self.assertEqual(self.load(""), config_mod.CalendarConfig())
        self.assertEqual(self.load("[calendar]\ndays = 30\nmax_run_minutes = 2\n"), config_mod.CalendarConfig(30, 2))
        for line in ("days = 0", "days = 4000", "days = x", "max_run_minutes = 0"):
            with self.subTest(line), self.assertRaises(config_mod.ConfigError):
                self.load("[calendar]\n%s\n" % line)


class Base(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        (self.root / "reports").mkdir()
        for t in ("comprehensive", "simple", "dev"):
            (self.root / "sql" / "lib" / "templates" / t).mkdir(parents=True)
        (self.root / "vendor").mkdir()
        (self.root / "vendor" / "echarts.min.js").write_text("", encoding="utf-8")
        (self.root / "fleet.conf").write_text("db1|%s\ndb2|/@y\n" % SECRET, encoding="utf-8")
        self.data_dir = Path(tempfile.mkdtemp())
        self.cfg = config_mod.Config()
        self.cfg.fleet = config_mod.FleetParams(conf_path=str(self.root / "fleet.conf"))
        self.rm = runner.RunManager(
            self.cfg,
            data_dir=self.data_dir,
            cwd=self.root,
            trend_wrapper_path=str(FAKE_BIN / "run_awr_trend.sh"),
            sqlplus_path=str(FAKE_BIN / "sqlplus"),
        )

    def env(self, **kw):
        patcher = mock.patch.dict(os.environ, kw)
        patcher.start()
        self.addCleanup(patcher.stop)

    def wait(self, check, what="condition"):
        deadline = time.time() + 10
        while time.time() < deadline:
            got = check()
            if got:
                return got
            time.sleep(0.02)
        self.fail("timed out waiting for " + what)

    def state(self, rec):
        return records.load_record(self.data_dir, rec["run_id"])["state"]

    def finish(self, rec):
        self.wait(lambda: self.state(rec) in records.TERMINAL_STATES, "the run")
        return records.load_record(self.data_dir, rec["run_id"])


class ProbeJobTest(Base):
    def setUp(self):
        super().setUp()
        self.rm.start()
        self.addCleanup(self.rm.stop)

    def test_success(self):
        seen = self.data_dir / "seen"
        self.env(FAKE_SQLPLUS_SEEN=str(seen))
        self.cfg.single.params = config_mod.norm_single_params({"step_unit": "h", "dbids": "42"}, root=self.root)
        rec = self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.assertEqual((rec["kind"], rec["state"], rec["exit_code"]), ("probe", "success", 0))
        cal = snapcal.load(self.data_dir, "db1")
        self.assertEqual((cal["dbid"], cal["dbid_skipped"], len(cal["hours"])), ("42", "7", 3))
        self.assertEqual(cal["params"], rec["params"])
        self.assertEqual(cal["started_at"], rec["started_at"])
        log = records.log_path(self.data_dir, rec["run_id"]).read_text(encoding="utf-8")
        self.assertEqual(log, "Session altered.\n3 hours with a snapshot, AWR DBID 42\n")
        text = seen.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("argv=-S /nolog\n"))  # no connect string in ps
        for line in ("CONNECT " + SECRET, "DEFINE step_unit = 'h'", "DEFINE dbids = '42'", "DEFINE probe_days = 400"):
            self.assertIn(line + "\n", text)

    def test_connect_string_is_never_written(self):
        self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.env(FAKE_SQLPLUS_RC="1")
        self.finish(self.rm.enqueue_probe("db1", "manual"))
        for p in self.data_dir.rglob("*"):
            if p.is_file():
                self.assertNotIn("s3cret", p.read_text(encoding="utf-8"), p)

    def test_failure_keeps_the_old_calendar(self):
        self.finish(self.rm.enqueue_probe("db1", "manual"))
        before = snapcal.load(self.data_dir, "db1")
        self.env(FAKE_SQLPLUS_RC="1")
        rec = self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.assertEqual((rec["state"], rec["exit_code"]), ("failed", 1))
        self.assertIn("ORA-01017", rec["error"])
        self.assertEqual(snapcal.load(self.data_dir, "db1"), before)

    def test_malformed_output_is_a_failure(self):
        out = self.data_dir / "out"
        out.write_text(output(tail=""), encoding="utf-8")
        self.env(FAKE_SQLPLUS_OUT=str(out))
        rec = self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.assertEqual((rec["state"], rec["exit_code"]), ("failed", 0))
        self.assertIn("no complete calendar", rec["error"])
        self.assertIsNone(snapcal.load(self.data_dir, "db1"))

    def test_no_sqlplus(self):
        self.rm.sqlplus_path = "/nonexistent/sqlplus"
        rec = self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.assertIn("sqlplus was not found", rec["error"])

    def test_timeout(self):
        block = self.data_dir / "block"
        block.touch()
        self.env(FAKE_SQLPLUS_BLOCK=str(block))
        self.cfg.calendar.max_run_minutes = 0.005
        rec = self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.assertEqual(rec["state"], "failed")
        self.assertIn("exceeded", rec["warnings"][0])

    def test_conflict_and_unknown_alias(self):
        block = self.data_dir / "block"
        block.touch()
        self.env(FAKE_SQLPLUS_BLOCK=str(block))
        first = self.rm.enqueue_probe("db1", "manual")
        with self.assertRaises(runner.ConflictError):
            self.rm.enqueue_probe("db1", "manual")
        self.rm.enqueue_probe("db2", "manual")
        with self.assertRaises(runner.NotFoundError):
            self.rm.enqueue_probe("nope", "manual")
        self.assertTrue(self.rm.probe_pending("db1"))
        block.unlink()
        self.finish(first)
        self.wait(lambda: not self.rm.probe_pending("db1"), "the end of the probe")

    def test_a_report_does_not_wait_for_a_probe(self):
        block = self.data_dir / "block"
        block.touch()
        self.env(FAKE_SQLPLUS_BLOCK=str(block))
        running = self.rm.enqueue_probe("db1", "manual")
        waiting = self.rm.enqueue_probe("db2", "manual")
        self.wait(lambda: self.state(running) == "running" and self.rm._current_proc, "the probe")
        # the probe never answers, still the report runs
        self.assertEqual(self.finish(self.rm.enqueue_single("db1", {}, "manual"))["state"], "success")
        self.assertNotIn(self.state(running), records.TERMINAL_STATES)
        self.assertNotIn(self.state(waiting), records.TERMINAL_STATES)
        block.unlink()
        for rec in (running, waiting):
            self.assertEqual(self.finish(rec)["state"], "success")

    def test_a_report_does_not_need_a_calendar(self):
        self.env(FAKE_SQLPLUS_RC="1")
        self.finish(self.rm.enqueue_probe("db1", "manual"))
        self.assertEqual(self.finish(self.rm.enqueue_single("db1", {}, "manual"))["state"], "success")


class RetentionTest(unittest.TestCase):
    def test_probes_do_not_push_out_reports(self):
        data_dir = Path(tempfile.mkdtemp())

        def add(run_id, kind, alias, at, state="success"):
            rec = records.new_record(run_id, kind, "manual", alias=alias)
            rec.update(state=state, started_at=at, queued_at=at)
            records.save_record(data_dir, rec)
            records.log_path(data_dir, run_id).write_text("x", encoding="utf-8")

        add("1-report", "single", "db1", 1)
        for n in range(2, 8):
            add("%d-p" % n, "probe", "db1", n)
        add("8-q", "probe", "db2", 8, state="failed")
        add("9-r", "probe", "db1", 9, state="running")
        retention.prune_runs(data_dir, reports_dir=data_dir, keep_run_records=1, now=100)
        left = sorted(r["run_id"] for r in records.list_records(data_dir))
        self.assertEqual(left, ["1-report", "7-p", "8-q", "9-r"])
        self.assertEqual(len(list((data_dir / "runs").glob("*.log"))), 4)


class PageTest(Base):
    """The manager is not started: jobs stay queued."""

    def setUp(self):
        super().setUp()
        self.ctx = webapp.AppContext(self.cfg, self.rm, data_dir=self.data_dir, reports_dir=self.root / "reports")

    def get(self, path, status=200):
        r = webapp.dispatch(self.ctx, "GET", path, {}, b"")
        self.assertEqual(r.status, status)
        return r.body.decode("utf-8")

    def post(self, body, ctype="application/json", **headers):
        raw = json.dumps(body) if ctype == "application/json" else urllib.parse.urlencode(body)
        headers["Content-Type"] = ctype
        return webapp.dispatch(self.ctx, "POST", "/api/probe/run", headers, raw.encode("utf-8"))

    def cache(self, age=60, params=None, rows=ROWS, head=HEAD):
        cal = snapcal.parse_probe_output(output(rows, head))
        taken = time.time() - age
        snapcal.save(self.data_dir, "db1", cal, params or PARAMS, taken - 1, now=taken)

    def test_grid(self):
        self.cache()
        page = self.get("/db/db1/calendar")
        cells = dict(re.findall(r'<button type="button"[^>]*class="([^"]*)" data-end="([^"]*)"', page))
        cells = {end: cls.split() for cls, end in cells.items()}
        self.assertEqual(sorted(cells), ["2026-01-02 00:00", "2026-01-02 10:00", "2026-01-02 11:00"])
        self.assertEqual(cells["2026-01-02 00:00"], ["c", "l5", "g"])  # nothing at its start
        self.assertEqual(cells["2026-01-02 10:00"], ["c", "l0", "r", "g"])  # restart
        self.assertEqual(cells["2026-01-02 11:00"], ["c", "l2", "g"])  # nothing at its end
        # two days of 24 hours, three of them can be picked
        self.assertEqual(page.count(": no snapshot\"></span>"), 45)
        self.assertLess(page.index("Fri 2026-01-02"), page.index("Thu 2026-01-01"))
        self.assertIn('title="Fri 2026-01-02 09:00 to 10:00: 4 snapshots, 0 ASH samples, restart', page)
        self.assertIn("read 1 min ago", page)
        self.assertNotIn("cal-old", page)

    def test_consecutive_hours_have_no_gap_mark(self):
        self.cache(rows=['["2026-01-02 09",1,0,1,4]', '["2026-01-02 10",1,0,1,4]'])
        page = self.get("/db/db1/calendar")
        self.assertIn('class="c l5 g" data-end="2026-01-02 10:00"', page)
        self.assertIn('class="c l5" data-end="2026-01-02 11:00"', page)

    def test_an_hour_with_ash_only_cannot_be_picked(self):
        self.cache(rows=['["2026-01-02 09",0,0,0,99]', '["2026-01-02 10",1,0,1,4]'])
        self.assertNotIn('data-end="2026-01-02 10:00"', self.get("/db/db1/calendar"))

    def test_a_missing_day_is_shown(self):
        self.cache(rows=['["2026-01-01 09",1,0,1,4]', '["2026-01-03 10",1,0,1,4]'])
        self.assertIn("<span>Fri 2026-01-02</span>", self.get("/db/db1/calendar"))

    def test_history_is_named(self):
        self.cache(head=HEAD.replace('"dbid_skipped":""', '"dbid_skipped":"7,8"'))
        self.assertIn("AWR DBID 42; not used: 7, 8", self.get("/db/db1/calendar"))

    def test_no_snapshot_at_all(self):
        self.cache(rows=[])
        self.assertIn("has no AWR snapshot", self.get("/db/db1"))

    def test_form_works_without_a_calendar(self):
        page = self.get("/db/db1")
        self.assertIn("No snapshot calendar yet", page)
        self.assertIn('name="target_end" value="AUTO"', page)
        self.assertNotIn("data-end=\"2", page)
        self.assertNotIn("s3cret", page)

    def test_old_calendar_says_so(self):
        self.cache(age=3 * 86400)
        page = self.get("/db/db1")
        self.assertIn("read 3 days ago", page)
        self.assertIn("Newer hours are missing", page)
        self.assertIn('data-end="2026-01-02 10:00"', page)
        self.assertIn('name="target_end"', page)

    def test_changed_defaults(self):
        self.cache(params=dict(PARAMS, dbids="9"))
        self.assertIn("defaults have changed", self.get("/db/db1"))

    def test_failed_read_is_explained(self):
        rec = records.new_record("5-a", records.KIND_PROBE, "manual", alias="db1", params=PARAMS)
        rec.update(state="failed", ended_at=time.time(), error="no calendar: sqlplus exited 1\nERROR:\nORA-1<b>")
        records.save_record(self.data_dir, rec)
        page = self.get("/db/db1")
        self.assertIn("The last read failed: ORA-1&lt;b&gt;", page)
        self.assertIn('href="/runs/5-a"', page)
        self.assertNotIn("<b>", page)
        self.cache(age=-5)  # a newer good read
        self.assertNotIn("last read failed", self.get("/db/db1"))
        page = self.get("/runs/5-a")
        self.assertIn('<a href="/db/db1">db1</a>', page)
        self.assertNotIn("<h2>Databases</h2>", page)

    def test_json_route(self):
        r = self.post({"alias": "db1"})
        self.assertEqual(r.status, 202)
        rec = records.load_record(self.data_dir, json.loads(r.body)["run_id"])
        self.assertEqual((rec["kind"], rec["alias"], rec["params"]), ("probe", "db1", PARAMS))
        self.assertEqual(self.post({"alias": "db1"}).status, 409)
        self.assertEqual(self.post({"alias": "zzz"}).status, 404)
        self.assertEqual(self.post({"alias": "../x"}).status, 400)
        page = self.get("/db/db1/calendar")
        self.assertIn("data-pending", page)
        self.assertNotIn("data-pending", self.get("/db/db2/calendar"))
        # a read in progress does not stand in the way of a report
        self.rm.enqueue_single("db1", {}, "manual")

    def test_form_route(self):
        form = "application/x-www-form-urlencoded"
        for _ in range(2):  # the second one is already queued
            r = self.post({"alias": "db1"}, form)
            self.assertEqual((r.status, r.headers["Location"]), (303, "/db/db1#calendar"))
        self.assertTrue(self.post({"alias": "zzz"}, form).headers["Location"].startswith("/?error="))
        self.assertEqual(len(records.list_records(self.data_dir)), 1)

    def test_refused_requests(self):
        self.assertEqual(self.post({"alias": "db1"}, Host="h:1", Origin="https://evil.example").status, 403)
        self.get("/api/probe/run", status=405)
        self.get("/db/zzz/calendar", status=404)
        self.assertEqual(records.list_records(self.data_dir), [])


if __name__ == "__main__":
    unittest.main()

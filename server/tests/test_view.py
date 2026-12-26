"""/view/<run_id>: toolbar arithmetic, reuse of finished reports, the keep
flag, routes and page; and the start of the server on an address that is not
up."""

import sys as _sys
from pathlib import Path as _Path

_SERVER_DIR = str(_Path(__file__).resolve().parents[1])
if _SERVER_DIR not in _sys.path:
    _sys.path.insert(0, _SERVER_DIR)

import contextlib
import datetime
import io
import json
import os
import tempfile
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

import awrserve
from app import config as config_mod
from app import records, rerun, runner, snapcal, webapp

NOW = datetime.datetime(2026, 1, 10, 12, 30)


def findings(end, made_at=None):
    return {
        "db_name": "X", "dbid": 1, "target_end": end + ":00", "made_at": made_at,
        "counts": {"cards": 0, "large": 0, "moderate": 0}, "cards": [],
    }


def record(end="2026-01-02 10:00", made_at=None, **params):
    # the classic report unless a test asks for the explorer: it has the findings block
    params = dict({"report": "classic", "design": "classic"}, **params)
    rec = records.new_record("1-a", records.KIND_SINGLE, "manual", alias="db1", params=dict(config_mod.SINGLE_DEFAULTS, **params))
    if end:
        rec["findings"] = findings(end, made_at)
    return rec


class ChangeTest(unittest.TestCase):
    def change(self, action, end="2026-01-02 10:00", now=NOW, **params):
        """Only what differs from the parameters with the resolved end."""
        rec = record(end, **params)
        got = rerun.changed_params(rec, action, now)
        self.assertEqual(set(got), set(config_mod.SINGLE_DEFAULTS))
        base = dict(rec["params"])
        if end:
            base["target_end"] = end
        return {k: v for k, v in got.items() if v != base[k]}

    def end(self, action, end, hours):
        got = self.change(action, end, win_hours=hours, now=datetime.datetime(9999, 1, 1))
        self.assertEqual(list(got), ["target_end"])
        return got["target_end"]

    def test_window_shift(self):
        for end, hours, before, after in (
            ("2026-01-02 10:00", "1", "2026-01-02 09:00", "2026-01-02 11:00"),
            ("2026-01-02 10:00", "0.25", "2026-01-02 09:45", "2026-01-02 10:15"),
            ("2026-01-02 10:00", "1.5", "2026-01-02 08:30", "2026-01-02 11:30"),
            ("2026-01-02 10:00", ".5", "2026-01-02 09:30", "2026-01-02 10:30"),
            ("2026-01-02 00:15", "0.5", "2026-01-01 23:45", "2026-01-02 00:45"),
            ("2026-01-01 00:00", "1", "2025-12-31 23:00", "2026-01-01 01:00"),
            ("2026-03-01 01:00", "2", "2026-02-28 23:00", "2026-03-01 03:00"),
            ("2028-02-29 12:00", "24", "2028-02-28 12:00", "2028-03-01 12:00"),
            # no seconds in target_end: whole minutes, at least one
            ("2026-01-02 10:00", "0.333", "2026-01-02 09:40", "2026-01-02 10:20"),
            ("2026-01-02 10:00", "0.001", "2026-01-02 09:59", "2026-01-02 10:01"),
        ):
            with self.subTest(end=end, hours=hours):
                self.assertEqual(self.end("earlier", end, hours), before)
                self.assertEqual(self.end("later", end, hours), after)

    def test_every_change_starts_from_the_resolved_end(self):
        rec = record("2026-01-02 10:00", target_end="AUTO")
        for action in rerun.CHANGES:
            got = rerun.changed_params(rec, action, NOW)["target_end"]
            want = {"earlier": "2026-01-02 09:00", "later": "2026-01-02 11:00"}.get(action, "2026-01-02 10:00")
            self.assertEqual(got, want, action)

    def test_history(self):
        self.assertEqual(self.change("more", weeks_back="4"), {"weeks_back": "8"})
        self.assertEqual(self.change("less", weeks_back="5"), {"weeks_back": "2"})
        self.assertEqual(self.change("less", weeks_back="1"), {})

    def test_the_other_changes(self):
        self.assertEqual(self.change("again"), {})
        self.assertEqual(self.change("hourly"), {"step_unit": "h"})
        self.assertEqual(self.change("daily", step="2", step_unit="d"), {"step": "1"})
        self.assertEqual(self.change("weekly", step_unit="d"), {"step_unit": "w"})
        self.assertEqual(self.change("sqlmon-off"), {"sqlmon": "N"})
        self.assertEqual(self.change("sqlmon-on", sqlmon="N"), {"sqlmon": "Y"})
        for design in config_mod.DESIGNS:
            self.assertEqual(self.change("design-" + design, design="x"), {"design": design})

    def test_the_other_report_takes_its_own_look(self):
        norm = lambda rec, action: config_mod.norm_single_params(rerun.changed_params(rec, action, NOW))
        got = norm(record(None, report="explorer", design="tidy"), "report-classic")
        self.assertEqual((got["report"], got["design"]), ("classic", "classic"))
        got = norm(record(), "report-explorer")
        self.assertEqual((got["report"], got["design"]), ("explorer", "tidy"))
        self.assertTrue(rerun.is_explorer(record(None, report="explorer")))
        self.assertFalse(rerun.is_explorer(record()))
        self.assertFalse(rerun.is_explorer({"params": {"design": "classic"}}), "a record from before the parameter")

    def test_later_stops_at_the_present(self):
        self.assertEqual(self.change("later", "2026-01-10 11:00"), {"target_end": "2026-01-10 12:00"})
        with self.assertRaises(rerun.ChangeError):
            self.change("later", "2026-01-10 12:00")

    def test_impossible_changes(self):
        with self.assertRaises(rerun.ChangeError):
            self.change("earlier", None)  # AUTO, no findings block
        self.assertEqual(self.change("more", None), {"weeks_back": "8"})
        self.assertEqual(
            self.change("earlier", None, target_end="2026-01-02 10:00"), {"target_end": "2026-01-02 09:00"}
        )
        for hours in ("9" * 9, "9" * 200):
            with self.assertRaises(rerun.ChangeError):
                self.change("earlier", win_hours=hours)
        with self.assertRaises(rerun.ChangeError):
            self.change("nope")


def calendar(snaps=1, hours=20, taken_at=0.0, db_now="2026-01-10 12:30:00", step=1, probe_s=0, db_end=None):
    start = datetime.datetime(2026, 1, 9)
    rows = [[(start + datetime.timedelta(hours=i * step)).strftime("%Y-%m-%d %H"), snaps, 0, 1, 5] for i in range(hours)]
    return {"hours": rows, "started_at": taken_at - probe_s, "taken_at": taken_at, "db_now": db_now, "db_end": db_end or db_now}


class ClockTest(unittest.TestCase):
    def test_interval(self):
        self.assertEqual(rerun.snapshot_interval_s(None), 3600)
        self.assertEqual(rerun.snapshot_interval_s(calendar(1)), 3600)
        self.assertEqual(rerun.snapshot_interval_s(calendar(4)), 900)
        self.assertEqual(rerun.snapshot_interval_s(calendar(60)), 600)
        self.assertEqual(rerun.snapshot_interval_s(calendar(1, step=2)), 7200)
        self.assertEqual(rerun.snapshot_interval_s(calendar(4, hours=2)), 3600)

    def test_database_clock(self):
        now = time.mktime(NOW.timetuple())
        self.assertEqual(rerun.db_clock([], "db1", None, now), (NOW, NOW))
        rec = record(made_at="2026-01-10 08:30:00")  # 2 h ahead of the server
        rec.update(started_at=now - 6 * 3600, ended_at=now - 6 * 3600 + 40)
        ahead, delta = NOW + datetime.timedelta(hours=2), datetime.timedelta
        # read some time in the 40 s of the run, and cut to the second
        self.assertEqual(rerun.db_clock([rec], "db1", None, now), (ahead - delta(seconds=40), ahead + delta(seconds=1)))
        self.assertEqual(rerun.db_clock([rec], "db2", None, now), (NOW, NOW))
        newer = calendar(taken_at=now, db_now="2026-01-10 11:26:03", probe_s=240)
        there = NOW - delta(hours=1)
        self.assertEqual(
            rerun.db_clock([rec], "db1", newer, now), (there - delta(seconds=237), there + delta(seconds=4))
        )
        self.assertEqual(rerun.db_clock([dict(rec, ended_at=None)], "db1", None, now), (NOW, NOW))

    def test_the_length_of_the_job_does_not_count(self):
        """Its last database time gives the earliest clock."""
        now, delta = time.mktime(NOW.timetuple()), datetime.timedelta
        rec = record(made_at="2026-01-10 11:30:02")
        rec.update(started_at=now - 3600, ended_at=now - 600, db_last="2026-01-10 12:19:59")
        close = (NOW - delta(seconds=1), NOW + delta(seconds=3))
        self.assertEqual(rerun.db_clock([rec], "db1", None, now), close)
        cal = calendar(taken_at=now - 600, probe_s=3000, db_now="2026-01-10 11:30:02", db_end="2026-01-10 12:19:59")
        self.assertEqual(rerun.db_clock([], "db1", cal, now), close)
        # 50 minutes later by the server, 1 h 50 min by the database
        rec["db_last"] = "2026-01-10 13:19:59"
        self.assertEqual(rerun.db_clock([rec], "db1", None, now)[0], NOW - delta(seconds=2998))


class ViewTestBase(unittest.TestCase):
    """The clock of the database and of the server is NOW."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        for d in ("sql/lib/templates/comprehensive", "reports", "vendor"):
            (self.root / d).mkdir(parents=True)
        (self.root / "vendor" / "echarts.min.js").write_text("//", encoding="utf-8")
        (self.root / "m.sql").write_text("-- none\n", encoding="utf-8")
        (self.root / "fleet.conf").write_text("db1|scott/s3cret@db1\ndb2|/@y\n", encoding="utf-8")
        self.data_dir = Path(tempfile.mkdtemp())
        cfg = config_mod.Config()
        cfg.fleet = config_mod.FleetParams(conf_path=str(self.root / "fleet.conf"))
        # [single] report = classic: these tests are about the report with a findings block
        cfg.single.params = config_mod.single_defaults({"report": "classic"}, root=self.root)
        self.rm = runner.RunManager(cfg, data_dir=self.data_dir, cwd=self.root)  # never started
        self.ctx = webapp.AppContext(cfg, self.rm, data_dir=self.data_dir, reports_dir=self.root / "reports")
        self.now = time.mktime(NOW.timetuple())
        patcher = mock.patch("time.time", lambda: self.now)
        patcher.start()
        self.addCleanup(patcher.stop)

    def add(self, run_id, end="2026-01-02 10:00", alias="db1", made="2026-01-10 12:00:00", state="success", kind="single", run_s=0, **params):
        params = config_mod.norm_single_params(dict({"report": "classic"}, **params), root=self.root)
        rec = records.new_record(run_id, kind, "manual", alias=alias, params=params)
        when = time.mktime(time.strptime(made, "%Y-%m-%d %H:%M:%S"))
        rec.update(state=state, started_at=when, queued_at=when, ended_at=when + run_s)
        if run_s:
            rec["db_last"] = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(when + run_s))
        if state == "success":
            name = "awr_trend_X_1_2_run%s.html" % run_id
            (self.root / "reports" / name).write_text("raw <b>report</b>", encoding="utf-8")
            rec["report_path"] = "reports/" + name
            rec["findings"] = findings(end, made) if end else None
        records.save_record(self.data_dir, rec)
        return rec

    def post(self, path, body, ctype="application/x-www-form-urlencoded", **headers):
        raw = json.dumps(body) if ctype == "application/json" else urllib.parse.urlencode(body)
        return webapp.dispatch(self.ctx, "POST", path, dict(headers, **{"Content-Type": ctype}), raw.encode("utf-8"))

    def get(self, path):
        return webapp.dispatch(self.ctx, "GET", path, {}, b"")

    def page(self, path, status=200):
        r = self.get(path)
        self.assertEqual(r.status, status)
        return r.body.decode("utf-8")


class ReuseTest(ViewTestBase):
    def ask(self, force=False, alias="db1", **params):
        """The run_id of the report that is opened, or None."""
        rec, reused = self.rm.request_single(alias, params, force=force)
        if not reused:
            # forget it, so the next question does not conflict
            self.rm._queued_jobs.clear()
            records.record_path(self.data_dir, rec["run_id"]).unlink()
        return rec["run_id"] if reused else None

    def test_same_window_and_parameters(self):
        self.add("1-a", target_end="AUTO")
        end = "2026-01-02 10:00"
        self.assertEqual(self.ask(target_end=end), "1-a")
        self.assertEqual(self.ask(target_end=end, win_hours="1.0", step="01"), "1-a")
        self.assertIsNone(self.ask(target_end=end, force=True))
        self.assertIsNone(self.ask(target_end="2026-01-02 09:00"))
        self.assertIsNone(self.ask(target_end=end, alias="db2"))
        for name, value in (
            ("win_hours", "2"), ("weeks_back", "5"), ("step", "2"), ("step_unit", "d"), ("top_n", "11"),
            ("inst_num", "1"), ("dbids", "5"), ("profile_days", "3"), ("sqlmon", "N"),
            ("markers", "2026-01-01 00:00|x"), ("marker_file", "m.sql"), ("design", "quiet"), ("echarts", ""),
        ):
            self.assertIsNone(self.ask(target_end=end, **{name: value}), name)

    def test_only_a_finished_report_with_a_file_and_findings(self):
        end = "2026-01-02 10:00"
        self.add("1-a", state="failed", target_end=end)
        self.add("2-b", state="running", target_end=end)
        self.add("3-c", end=None, target_end=end)
        gone = self.add("4-d", target_end=end)
        (self.root / gone["report_path"]).unlink()
        self.assertIsNone(self.ask(target_end=end))

    def test_an_explorer_report_is_made_again(self):
        self.add("1-a", end=None, report="explorer")
        self.assertIsNone(self.ask(report="explorer", target_end="AUTO"))
        self.add("2-b", end="2026-01-02 10:00", report="explorer")
        self.assertIsNone(self.ask(target_end="2026-01-02 10:00"), "the classic report of that hour is another one")

    def test_the_newest_one_is_opened(self):
        self.add("1-a", made="2026-01-09 12:00:00")
        self.add("2-b", made="2026-01-10 12:00:00")
        self.assertEqual(self.ask(target_end="2026-01-02 10:00"), "2-b")

    def test_too_fresh(self):
        self.add("1-a", end="2026-01-10 11:31")
        self.add("2-b", end="2026-01-10 11:30")
        self.assertIsNone(self.ask(target_end="2026-01-10 11:31"))
        self.assertEqual(self.ask(target_end="2026-01-10 11:30"), "2-b")

    def test_after_a_long_run(self):
        """The window ended at 11:00, the report was made 11:35 to 12:03."""
        self.add("1-a", end="2026-01-10 11:00", made="2026-01-10 11:35:00", run_s=28 * 60)
        self.now -= 25 * 60  # 12:05
        self.assertEqual(self.ask(target_end="2026-01-10 11:00"), "1-a")
        self.add("2-b", end="2026-01-10 11:06", made="2026-01-10 11:36:00", run_s=28 * 60)
        self.assertIsNone(self.ask(target_end="2026-01-10 11:06"), "59 minutes old")

    def test_auto_is_the_last_full_hour_and_follows_the_same_rule(self):
        self.add("1-a", end="2026-01-10 12:00", made="2026-01-10 12:05:00", target_end="AUTO")
        self.assertIsNone(self.ask(target_end="AUTO"), "30 minutes old, hourly snapshots")
        # with a snapshot every 15 minutes it is old enough
        cal = calendar(4, taken_at=self.now)
        with mock.patch.object(snapcal, "load", return_value=cal):
            self.assertEqual(self.ask(target_end="AUTO"), "1-a")
            self.now += 3600  # 13:30: AUTO is another hour now
            self.assertIsNone(self.ask(target_end="AUTO"))

    def test_just_after_a_full_hour(self):
        """The calendar was read in the hour before, by a probe that took up
        to its limit: AUTO is the new hour from its first second on, and the
        age of a window is never counted too high."""
        self.add("1-a", end="2026-01-10 12:00", made="2026-01-10 12:20:00", target_end="AUTO")
        at_13 = self.now + 1800
        for probe_s in (1, 49, 90, 240, 300):
            started = at_13 - 1200  # 12:40:00, the clock was read 1 s later
            cal = calendar(4, taken_at=started + probe_s, db_now="2026-01-10 12:40:01", probe_s=probe_s)
            with mock.patch.object(snapcal, "load", return_value=cal):
                for second in (0, 10, 60, 270):
                    self.now = at_13 + second
                    with self.subTest(probe_s=probe_s, second=second):
                        self.assertIsNone(self.ask(target_end="AUTO"))
                        rec = records.load_record(self.data_dir, "1-a")
                        got = rerun.changed_params(rec, "later", self.rm.db_now("db1"))
                        self.assertEqual(got["target_end"], "2026-01-10 13:00")
                self.now = at_13 - 60
                self.assertEqual(self.ask(target_end="AUTO"), "1-a")
                with self.assertRaises(rerun.ChangeError):
                    rerun.changed_params(rec, "later", self.rm.db_now("db1"))
                self.now = at_13 - 45 * 60 - 1  # 14 min 59 s old, snapshots every 15 min
                self.assertIsNone(self.ask(target_end="AUTO"))

    def test_end_without_a_snapshot(self):
        asked, snapped = "2026-01-09 10:00", "2026-01-09 07:12"
        self.add("1-a", end=snapped, target_end=asked, made="2026-01-09 11:00:00")
        self.assertEqual(self.ask(target_end=asked), "1-a")
        self.assertEqual(self.ask(target_end=snapped), "1-a")
        self.assertIsNone(self.ask(target_end="2026-01-09 09:00"))

    def test_end_before_its_snapshot_was_taken(self):
        self.add("1-a", end="2026-01-09 09:00", target_end="2026-01-09 10:00", made="2026-01-09 10:59:00")
        self.assertIsNone(self.ask(target_end="2026-01-09 10:00"))

    def test_changed_marker_file(self):
        self.add("1-a", marker_file="m.sql")
        os.utime(str(self.root / "m.sql"), (self.now - 7200, self.now - 7200))
        self.assertEqual(self.ask(target_end="2026-01-02 10:00", marker_file="m.sql"), "1-a")
        os.utime(str(self.root / "m.sql"), (self.now, self.now))
        self.assertIsNone(self.ask(target_end="2026-01-02 10:00", marker_file="m.sql"))

    def test_api(self):
        self.add("1-a")
        body = {"alias": "db1", "target_end": "2026-01-02 10:00"}
        r = self.post("/api/single/run", body, "application/json")
        self.assertEqual((r.status, json.loads(r.body)), (200, {"run_id": "1-a", "state": "success", "reused": True}))
        self.assertEqual(self.post("/api/single/run", dict(body, force="maybe"), "application/json").status, 400)
        r = self.post("/api/single/run", dict(body, force=True), "application/json")
        self.assertEqual(r.status, 202)
        self.assertNotEqual(json.loads(r.body)["run_id"], "1-a")

    def test_forms(self):
        self.add("1-a", target_end="2026-01-02 10:00")
        r = self.post("/db/db1", {"target_end": "2026-01-02 10:00"})
        self.assertEqual(r.headers["Location"], "/view/1-a?reused=1")
        self.assertIn("Run anyway", self.page("/view/1-a?reused=1"))
        self.assertNotIn("Run anyway", self.page("/view/1-a"))
        self.assertNotIn("1-a", self.post("/db/db1", {"from": "1-a"}).headers["Location"], '"run again" runs')


class ViewTest(ViewTestBase):
    def act(self, run_id, action):
        r = self.post("/view/" + run_id, {"action": action})
        self.assertEqual(r.status, 303, r.body)
        return r.headers["Location"]

    def test_earlier_queues_the_previous_window(self):
        self.add("1-a", target_end="AUTO", top_n="17")
        new = self.act("1-a", "earlier")
        rec = records.load_record(self.data_dir, new.split("/")[-1])
        self.assertEqual(rec["state"], "queued")
        want = dict(records.load_record(self.data_dir, "1-a")["params"], target_end="2026-01-02 09:00")
        self.assertEqual(rec["params"], want)
        self.assertEqual(self.act("1-a", "earlier"), new, "a second click goes to the same run")
        self.assertEqual(len(records.list_records(self.data_dir)), 2)

    def test_action_opens_an_existing_report(self):
        self.add("1-a")
        self.add("2-b", end="2026-01-02 09:00")
        self.assertEqual(self.act("1-a", "earlier"), "/view/2-b?reused=1")
        self.assertEqual(self.act("2-b", "later"), "/view/1-a?reused=1")
        self.assertNotIn(self.act("1-a", "again"), ("/view/1-a", "/view/1-a?reused=1"))

    def test_refused_actions(self):
        self.add("1-a")
        self.add("2-b", end="2026-01-10 12:00")
        self.add("3-c", alias="gone")
        self.add("4-d", kind="detail")
        for run_id, action, status, text in (
            ("1-a", "<b>x", 400, "unknown action: &lt;b&gt;x"),
            ("1-a", "", 400, "unknown action"),
            ("2-b", "later", 400, "has not ended yet"),
            ("3-c", "earlier", 404, "unknown alias"),
            ("4-d", "earlier", 400, "Not a single"),
            ("9-z", "earlier", 404, "No such run"),
        ):
            r = self.post("/view/" + run_id, {"action": action})
            self.assertEqual(r.status, status, (run_id, action))
            self.assertIn(text, r.body.decode("utf-8"))
        r = self.post("/view/1-a", {"action": "earlier"}, Host="h:1", Origin="https://evil.example")
        self.assertEqual(r.status, 403)
        self.assertEqual(len(records.list_records(self.data_dir)), 4)

    def test_page_with_a_report(self):
        self.add("1-a", weeks_back="6", step_unit="h", sqlmon="N")
        page = self.page("/view/1-a")
        self.assertIn('<iframe src="/reports/awr_trend_X_1_2_run1-a.html"', page)
        self.assertIn("2026-01-02 09:00 to 10:00", page)
        for action in rerun.CHANGES:
            self.assertEqual(page.count('value="%s"' % action), 1, action)
        for current in ("hourly", "sqlmon-off", "design-classic"):
            self.assertRegex(page, 'value="%s"[^>]* aria-pressed="true" disabled' % current)
        self.assertIn("Window ending 2026-01-02 11:00", page)
        self.assertIn('href="/runs/1-a#parameters"', page)
        self.assertIn('id="parameters"', self.page("/runs/1-a"))
        self.assertNotIn("s3cret", page)
        self.assertNotIn("logbox", page)

    def test_page_with_an_explorer_report(self):
        self.add("1-a", end=None, report="explorer", history_days="30")
        page = self.page("/view/1-a")
        for action in ("earlier", "later", "less", "more", "hourly", "daily", "weekly"):
            self.assertNotIn('value="%s"' % action, page)
        for current in ("report-explorer", "design-tidy", "sqlmon-on"):
            self.assertRegex(page, 'value="%s"[^>]* aria-pressed="true" disabled' % current)
        self.assertRegex(page, 'value="report-classic"[^>]* aria-pressed="false">')
        self.assertIn("Load 30 days of AWR", page)
        self.assertIn("without a new run", page)
        self.assertIn('value="again"', page)

    def test_tidy_is_not_offered_for_the_classic_report(self):
        self.add("1-a")
        self.assertIn('value="design-tidy" title="Tidy is a look of the explorer report" aria-pressed="false" disabled', self.page("/view/1-a"))

    def test_the_report_file_is_served_untouched(self):
        rec = self.add("1-a")
        self.get("/view/1-a")
        self.assertEqual(self.get("/" + rec["report_path"]).body, b"raw <b>report</b>")

    def test_disabled_buttons_say_why(self):
        self.add("1-a", end="2026-01-10 12:00", weeks_back="1")
        page = self.page("/view/1-a")
        self.assertIn('value="later" title="The next window has not ended yet" disabled', page)
        self.assertIn('value="less" title="One prior window is the least" disabled', page)
        self.add("2-b", end=None, target_end="AUTO")
        self.assertEqual(self.page("/view/2-b").count('title="The end of this window is not known" disabled'), 2)

    def test_snapped_end_is_explained(self):
        self.add("1-a", end="2026-01-02 07:12", target_end="2026-01-02 10:00")
        self.assertIn("Asked for a window ending 2026-01-02 10:00", self.page("/view/1-a"))

    def test_page_without_a_report(self):
        self.add("1-a", state="running")
        page = self.page("/view/1-a")
        self.assertIn('id="logbox"', page)
        self.assertIn("location.reload()", page)
        self.assertNotIn("<iframe", page)
        rec = self.add("2-b", state="failed")
        rec["error"] = "ORA-01017 <b>x"
        records.save_record(self.data_dir, rec)
        page = self.page("/view/2-b")
        self.assertIn("ORA-01017 &lt;b&gt;x", page)
        self.assertNotIn("logbox", page)
        rec = self.add("3-c")
        (self.root / rec["report_path"]).unlink()
        self.assertIn("The report file was deleted", self.page("/view/3-c"))

    def test_other_ids_and_kinds(self):
        self.page("/view/9-z", 404)
        self.assertEqual(self.get("/view/..%2Fruns").status, 404)
        self.add("1-a")
        self.assertEqual(self.get("/view/1-a%0a").status, 404)
        self.add("4-d", kind="detail")
        self.assertEqual(self.get("/view/4-d").headers["Location"], "/runs/4-d")

    def test_keep(self):
        self.add("1-a")
        self.assertEqual(self.post("/view/1-a/keep", {"keep": "1"}).headers["Location"], "/view/1-a")
        self.assertTrue(records.load_record(self.data_dir, "1-a")["keep"])
        self.assertIn(">Kept</button>", self.page("/view/1-a"))
        self.assertIn(">kept</button>", self.page("/db/db1"))
        r = self.post("/view/1-a/keep", {"keep": "0", "back": "db"})
        self.assertEqual(r.headers["Location"], "/db/db1#reports")
        self.assertFalse(records.load_record(self.data_dir, "1-a")["keep"])
        self.assertIn(">keep</button>", self.page("/db/db1"))
        r = self.post("/view/1-a/keep", {"keep": True}, "application/json")
        self.assertEqual(json.loads(r.body), {"run_id": "1-a", "keep": True})
        self.add("2-b", state="failed")
        self.assertEqual(self.post("/view/2-b/keep", {"keep": "1"}).status, 404)
        self.assertEqual(self.post("/view/1-a/keep", {}).status, 400)
        self.assertEqual(self.post("/view/1-a/keep", {"keep": "0"}, Host="h", Origin="http://evil").status, 403)
        self.assertEqual(self.get("/view/1-a/keep").status, 405)

    def test_keep_can_be_cleared_when_the_file_is_gone(self):
        rec = self.add("1-a")
        self.rm.set_keep("1-a", True)
        (self.root / rec["report_path"]).unlink()
        self.assertIn(">Kept</button>", self.page("/view/1-a"))
        self.assertEqual(self.post("/view/1-a/keep", {"keep": "0"}).status, 303)
        self.assertFalse(records.load_record(self.data_dir, "1-a")["keep"])
        self.assertNotIn('action="/view/1-a/keep"', self.page("/view/1-a"))
        self.assertEqual(self.post("/view/1-a/keep", {"keep": "1"}).status, 404)
        self.add("2-b", state="running")  # its record belongs to the worker
        self.assertEqual(self.post("/view/2-b/keep", {"keep": "0"}).status, 404)

    def test_retention_of_the_server_respects_the_flag(self):
        old = self.add("1-a", made="2025-01-01 00:00:00")
        kept = self.add("2-b", made="2025-01-02 00:00:00")
        self.add("3-c")
        self.rm.set_keep("2-b", True)
        self.ctx.config.retention = config_mod.RetentionConfig(1, 0, 1, 0)
        self.assertIsNotNone(self.rm._prune())
        self.assertFalse((self.root / old["report_path"]).exists())
        self.assertTrue((self.root / kept["report_path"]).exists())
        self.assertIsNotNone(records.load_record(self.data_dir, "3-c"), "the newest stays, whatever the numbers")


class StartTest(unittest.TestCase):
    def test_address_not_up(self):
        """Exit code 1 before any run or recovery starts: systemd tries again."""
        conf = Path(tempfile.mkdtemp()) / "server.conf"
        # TEST-NET-1 is on no machine
        conf.write_text("[server]\nbind_host = 192.0.2.1\n[fleet]\nconf_path = x\n", encoding="utf-8")
        err = io.StringIO()
        with mock.patch.object(awrserve, "acquire_single_instance_lock", lambda: os.open(os.devnull, os.O_RDONLY)):
            with mock.patch.object(runner.RunManager, "start") as start, contextlib.redirect_stderr(err):
                self.assertEqual(awrserve.main(["-c", str(conf)]), 1)
        start.assert_not_called()
        self.assertIn("cannot listen on 192.0.2.1:8765", err.getvalue())


if __name__ == "__main__":
    unittest.main()

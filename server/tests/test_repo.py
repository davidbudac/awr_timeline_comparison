"""A reader of the AWR repository: what the calendar read says about its
pulls, and where the pages show it."""

import sys as _sys
from pathlib import Path as _Path

_SERVER_DIR = str(_Path(__file__).resolve().parents[1])
if _SERVER_DIR not in _sys.path:
    _sys.path.insert(0, _SERVER_DIR)

import json
import re
import tempfile
import time
import unittest
from pathlib import Path

from app import config as config_mod
from app import records, rerun, runner, snapcal, webapp

FAKE_BIN = Path(__file__).resolve().parent / "fake_bin"
PARAMS = snapcal.resolver_params(config_mod.SINGLE_DEFAULTS)
GOOD = {
    "source": "PROD1",
    "last_snap_end": "2026-01-02 11:00:12",
    "last_pull": "2026-01-02 11:06:30",
    "last_error": "",
}
# four snapshots an hour, so the interval is 15 minutes
ROWS = [["2026-01-02 %02d" % h, 4, 0, 1, 10] for h in range(7, 11)]


def answer(repo="absent", rows=ROWS):
    """What probe.sql prints, read at 11:10:30 by the clock of the database."""
    head = '{"schema":1,"db_now":"2026-01-02 11:10:30","dbid":"42","dbid_list":"42","dbid_skipped":"",'
    if repo != "absent":
        head += '\n"repo":%s,' % json.dumps(repo)
    body = "\n".join((" " if i == 0 else ",") + json.dumps(r) for i, r in enumerate(rows))
    return head + '"hours":[\n' + body + '\n],"db_end":"2026-01-02 11:10:31"}\n'


def calendar(repo, started_at=1000.0):
    return dict(snapcal.parse_probe_output(answer(repo)), started_at=started_at, taken_at=started_at + 1)


class ParseTest(unittest.TestCase):
    def test_reader_direct_and_older_cache(self):
        self.assertEqual(snapcal.parse_probe_output(answer(GOOD))["repo"], GOOD)
        self.assertIsNone(snapcal.parse_probe_output(answer(None))["repo"])
        self.assertIsNone(snapcal.parse_probe_output(answer())["repo"])

    def test_before_the_first_pull(self):
        repo = dict(GOOD, last_snap_end="", last_pull="")
        self.assertEqual(snapcal.parse_probe_output(answer(repo))["repo"], repo)

    def test_malformed(self):
        bad = [
            [],
            "PROD1",
            dict(GOOD, source="<b>"),
            dict(GOOD, source=None),
            dict(GOOD, last_pull="<b>"),
            dict(GOOD, last_pull=None),
            dict(GOOD, last_snap_end="2026-02-30 00:00:00"),
            dict(GOOD, last_error=None),
            {"source": "PROD1"},
        ]
        for repo in bad:
            with self.subTest(repo), self.assertRaises(snapcal.CalendarError):
                snapcal.parse_probe_output(answer(repo))


class StateTest(unittest.TestCase):
    def test_direct(self):
        self.assertIsNone(rerun.repo_state(None, 1000))
        self.assertIsNone(rerun.repo_state(calendar(None), 1000))

    def test_good(self):
        state = rerun.repo_state(calendar(GOOD), 1100)
        self.assertEqual((state["source"], state["error"], state["interval_s"]), ("PROD1", "", 900))
        self.assertEqual(state["pulled_at"], 1000 - 240)
        self.assertEqual(state["lag_s"], 618)
        self.assertTrue(state["fresh"])
        self.assertFalse(state["behind"])

    def test_two_intervals_are_the_limit(self):
        for end, behind in (("2026-01-02 10:40:30", False), ("2026-01-02 10:40:29", True)):
            self.assertEqual(rerun.repo_state(calendar(dict(GOOD, last_snap_end=end)), 1000)["behind"], behind, end)

    def test_nothing_newer_needs_a_pull_after_the_next_snapshot(self):
        """Due 15 minutes after the last one, and left alone for 5 more."""
        for pull, error, known in (
            ("10:20:00", "", False),
            ("10:20:01", "", True),
            ("10:20:01", "ORA-1", False),
        ):
            repo = dict(GOOD, last_snap_end="2026-01-02 10:00:00", last_pull="2026-01-02 " + pull, last_error=error)
            self.assertEqual(rerun.repo_state(calendar(repo), 1000)["nothing_newer"], known, (pull, error))

    def test_overdue(self):
        for pull, overdue in (("09:40:30", False), ("09:40:29", True)):
            repo = dict(GOOD, last_pull="2026-01-02 " + pull)
            self.assertEqual(rerun.repo_state(calendar(repo), 1000)["overdue"], overdue, pull)

    def test_an_old_read_is_not_fresh(self):
        self.assertTrue(rerun.repo_state(calendar(GOOD), 1000 + 900)["fresh"])
        self.assertFalse(rerun.repo_state(calendar(GOOD), 1000 + 901)["fresh"])

    def test_before_the_first_pull(self):
        state = rerun.repo_state(calendar(dict(GOOD, last_snap_end="", last_pull="")), 1000)
        self.assertEqual((state["pulled_at"], state["lag_s"], state["behind"]), (None, None, False))


class PageTest(unittest.TestCase):
    def setUp(self):
        self.root, self.data_dir = Path(tempfile.mkdtemp()), Path(tempfile.mkdtemp())
        (self.root / "reports").mkdir()
        (self.root / "sql" / "lib" / "templates" / "comprehensive").mkdir(parents=True)
        (self.root / "fleet.conf").write_text("prod1_repo|awr_prod1/s3cret@repo\nprod1|/@x\n", encoding="utf-8")
        cfg = config_mod.Config()
        cfg.fleet = config_mod.FleetParams(conf_path=str(self.root / "fleet.conf"))
        rm = runner.RunManager(
            cfg,
            data_dir=self.data_dir,
            cwd=self.root,
            trend_wrapper_path=str(FAKE_BIN / "run_awr_trend.sh"),
            sqlplus_path=str(FAKE_BIN / "sqlplus"),
        )
        self.ctx = webapp.AppContext(cfg, rm, data_dir=self.data_dir, reports_dir=self.root / "reports")

    def get(self, path):
        r = webapp.dispatch(self.ctx, "GET", path, {}, b"")
        self.assertEqual(r.status, 200)
        return r.body.decode("utf-8")

    def cache(self, repo, alias="prod1_repo", age=60):
        started = time.time() - age
        snapcal.save(self.data_dir, alias, snapcal.parse_probe_output(answer(repo)), PARAMS, started, now=started + 1)

    def report(self, alias="prod1_repo", asked="2026-01-02 10:00", end="2026-01-02 10:00"):
        """A finished report made at 11:10:30, with its file."""
        now = time.time() - 60
        rec = records.new_record("5-a", records.KIND_SINGLE, "manual", alias=alias)
        rec["params"] = config_mod.norm_single_params({"target_end": asked, "echarts": ""}, root=self.root)
        rec.update(state="success", started_at=now, ended_at=now, report_path="reports/r.html")
        rec["findings"] = {
            "target_end": end,
            "made_at": "2026-01-02 11:10:30",
            "cards": [],
            "counts": {"cards": 0, "large": 0, "moderate": 0},
        }
        records.save_record(self.data_dir, rec)
        (self.root / "reports" / "r.html").write_text("x", encoding="utf-8")
        return rec

    def pages(self, alias="prod1_repo"):
        self.report(alias)
        return [self.get(p) for p in ("/", "/db/" + alias, "/db/" + alias + "/calendar", "/view/5-a")]

    def test_every_page_names_the_copy(self):
        self.cache(GOOD)
        for page in self.pages():
            self.assertEqual(page.count("repository copy of PROD1, last pull 5 min ago"), 1)
            self.assertNotIn('<span class="repo-warn"', page)
            self.assertNotIn("s3cret", page)

    def test_a_direct_database_shows_nothing(self):
        self.cache(None, alias="prod1")
        for page in self.pages("prod1"):
            self.assertNotIn("repository copy", page)

    def test_unknown_until_the_calendar_is_read(self):
        for page in self.pages():
            self.assertNotIn("repository copy", page)

    def test_old_read_does_not_claim_to_know(self):
        self.cache(GOOD, age=3 * 3600)
        for page in self.pages():
            self.assertIn("last known pull 3 h ago", page)
            self.assertNotIn('<span class="repo-warn"', page)
        self.assertIn('<a href="/db/prod1_repo#calendar">refresh the calendar</a>', self.get("/view/5-a"))

    def test_behind(self):
        self.cache(dict(GOOD, last_snap_end="2026-01-02 08:10:30"))
        home, *others = self.pages()
        self.assertIn(">newest snapshot 3 h old</span>", home)
        for page in others:
            self.assertIn("The newest snapshot ended 2026-01-02 08:10, 3 h before", page)
            self.assertIn(
                "intervals (15 min each). The last pull that worked ended 2026-01-02 11:06 and brought nothing newer. ",
                page,
            )
        self.cache(dict(GOOD, last_snap_end="2026-01-02 08:10:30", last_pull="2026-01-02 08:16:30"))
        self.assertIn("each). By then no pull had finished without an error since 2026-01-02 08:16.", self.pages()[1])

    def test_behind_while_pulls_fail(self):
        error = "2026-01-02 11:06 ORA-12541: TNS:no listener"
        # the second one: a good pull found nothing newer before the failures began
        for end, pull in (("10:00:12", "10:06:30"), ("09:00:12", "10:06:30")):
            self.cache(
                dict(GOOD, last_snap_end="2026-01-02 " + end, last_pull="2026-01-02 " + pull, last_error=error)
            )
            for page in self.pages():
                self.assertIn("The last pull failed: " + error, page)
                self.assertIn("By then no pull had finished without an error since 2026-01-02 10:06.", page)
                self.assertNotIn("nothing newer", page)

    def test_behind_while_a_pull_hangs_or_the_job_is_off(self):
        """No error is stored then."""
        self.cache(dict(GOOD, last_snap_end="2026-01-02 09:30:12", last_pull="2026-01-02 09:36:30"))
        for page in self.pages():
            self.assertIn("By then no pull had finished without an error since 2026-01-02 09:36.", page)
            self.assertNotIn("nothing newer", page)
        # the same after a pull that did find nothing
        self.cache(dict(GOOD, last_snap_end="2026-01-02 09:00:12", last_pull="2026-01-02 09:36:30"))
        for page in self.pages():
            self.assertIn("ended 2026-01-02 09:36 and brought nothing newer; by then none had finished since", page)

    def test_behind_during_the_first_pull(self):
        self.cache(dict(GOOD, last_snap_end="2026-01-01 23:45:12", last_pull=""))
        for page in self.pages():
            self.assertIn("By then no pull had finished without an error. ", page)

    def test_failed_pull_is_escaped(self):
        self.cache(dict(GOOD, last_error='2026-01-02 11:06 ORA-28000: "<b>" is locked'))
        home, *others = self.pages()
        self.assertIn(">the last pull failed</span>", home)
        for page in others:
            self.assertIn("The last pull failed: 2026-01-02 11:06 ORA-28000: &quot;&lt;b&gt;&quot; is locked", page)
        for page in [home] + others:
            self.assertIn("last good pull 5 min ago", page)
            self.assertNotIn("<b>", re.sub(r"(?s)<script.*?</script>", "", page))

    def test_nothing_pulled_yet(self):
        self.cache(dict(GOOD, last_snap_end="", last_pull=""))
        for page in self.pages():
            self.assertIn("repository copy of PROD1, nothing pulled yet", page)

    def test_a_report_that_ended_early_is_made_again(self):
        """The snapshots it lacked may have been pulled since."""
        params = self.report(asked="2026-01-02 10:00", end="2026-01-02 09:45")["params"]
        find = lambda repo: rerun.find_report(
            records.list_records(self.data_dir), "prod1_repo", params, self.root / "reports", self.root,
            calendar(repo, time.time() - 60), time.time(),
        )
        self.assertIsNone(find(GOOD))
        self.assertIsNotNone(find(None))
        self.report(asked="2026-01-02 10:00", end="2026-01-02 10:00")
        self.assertIsNotNone(find(GOOD))


if __name__ == "__main__":
    unittest.main()

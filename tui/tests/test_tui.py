"""Tests of tui/awr_tui.sh: its functions, sourced, and the program itself in
a pseudo terminal, with the server's fake report scripts instead of a database.

    python3 -m tui.tests
    TUI_TEST_BASH=/path/to/bash-4.3 python3 -m tui.tests

Python is for the tests only; the program is bash.
"""

import base64
import fcntl
import os
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
FAKES = REPO / "server" / "tests" / "fake_bin"
BASH = os.environ.get("TUI_TEST_BASH") or shutil.which("bash")
SECRET = "s3cret-pw"

FLEET_CONF = """# a comment
prod1|scott/%s@prod1_svc|detail
prod2|scott/%s@prod2_svc
prod3|/@prod3_svc
""" % (SECRET, SECRET)

# Notes the arguments and the environment, then behaves like the server's fake.
RECORDER = """#!/usr/bin/env bash
{ for a in "$@"; do printf 'arg=%%s\\n' "$a"; done
  env | grep -E '^(FLEET_|MARKER|ECHARTS|SQLMON|DESIGN|DBIDS|ARCHIVE|REPORT=|HISTORY_DAYS)' | sort; } > "%(out)s"
[ "$(basename "$0")" = run_awr_fleet.sh ] && cp "$1" "%(out)s.conf"
# The fake cannot take these empty on bash 4.3 (an empty array under set -u).
export FAKE_FORCE_ERROR_ALIASES="${FAKE_FORCE_ERROR_ALIASES:--}" FAKE_DETAIL_FAIL_ALIASES="${FAKE_DETAIL_FAIL_ALIASES:--}"
if [ "${1:-}" = --check ]; then
    printf 'Connecting as %%s\\n\\n' "$2"
    case "${FAKE_CHECK:-ready}" in
        ready) printf 'AWR history\\n  ok     768 snapshots over 8 days\\n\\nStart with the daily comparison.\\n#args 1 7 10 0 1 d\\n#status ready\\n'; exit 0 ;;
        nohistory) printf 'AWR history\\n  note   2 snapshots\\n#status nohistory\\n' ;;
        blocked) printf 'Grants\\n  MISSING DBA_HIST_SNAPSHOT\\n#status blocked\\n' ;;
        dead) printf 'ERROR:\\nORA-12541: TNS:no listener\\n\\n  No listener answers at that host and port.\\n' ;;
        hang) echo $$ > "%(out)s.pid"; sleep 300 & echo $! >> "%(out)s.pid"; wait ;;
    esac
    exit 1
fi
exec "$BASH" "%(fake)s" "$@"
"""


def make_root(tmp):
    root = Path(tmp) / "awr tree"  # a space: every path has to be quoted
    (root / "tui").mkdir(parents=True)
    (root / "reports").mkdir()
    (root / "vendor").mkdir()
    (root / "vendor" / "echarts.min.js").write_text("//\n")
    for name in ("comprehensive", "dev", "fleet", "simple"):
        (root / "sql" / "lib" / "templates" / name).mkdir(parents=True)
    shutil.copy(str(REPO / "tui" / "awr_tui.sh"), str(root / "tui"))
    for name in ("run_awr_fleet.sh", "run_awr_trend.sh"):
        (root / name).write_text(RECORDER % {"out": root / (name + ".seen"), "fake": FAKES / name})
        (root / name).chmod(0o755)
    (root / "fleet.conf").write_text(FLEET_CONF)
    return root


class Screen:
    """The few terminal sequences awr_tui.sh uses."""

    def __init__(self, rows, cols):
        self.rows, self.cols = rows, cols
        self.cells = [[" "] * cols for _ in range(rows)]
        self.r = self.c = 0
        self.clipboard = None
        self.unknown = []
        self.pending = ""

    def feed(self, text):
        text = self.pending + text
        self.pending = ""
        i = 0
        while i < len(text):
            ch = text[i]
            if ch == "\033":
                m = re.compile(r"\033\[(\??[0-9;]*)([A-Za-z])|\033\]52;c;([^\007]*)\007").match(text, i)
                if not m:
                    if len(text) - i < 4000:
                        self.pending = text[i:]
                        return
                    raise AssertionError("unknown sequence %r" % text[i : i + 20])
                i = m.end()
                if m.group(3) is not None:
                    self.clipboard = base64.b64decode(m.group(3)).decode()
                else:
                    self.csi(m.group(1), m.group(2))
                continue
            i += 1
            if ch == "\r":
                self.c = 0
            elif ch == "\n":
                if self.r == self.rows - 1:
                    raise AssertionError("the screen scrolled")
                self.r += 1
            else:
                if self.c == self.cols:
                    self.c = 0
                    self.r += 1
                self.cells[self.r][self.c] = ch
                self.c += 1

    def csi(self, args, final):
        if final == "H":
            n = [int(x) for x in args.split(";")] if args else [1, 1]
            self.r, self.c = n[0] - 1, n[1] - 1
        elif final == "K":
            for c in range(self.c, self.cols):
                self.cells[self.r][c] = " "
        elif final == "J" or args + final == "?1049l":  # that one: back to the shell's screen
            self.r = self.c = 0
            self.cells = [[" "] * self.cols for _ in range(self.rows)]
        elif final not in "mhl":
            raise AssertionError("unknown sequence %s%s" % (args, final))

    def text(self):
        return "\n".join("".join(row).rstrip() for row in self.cells)


class Tui:
    def __init__(self, root, rows=30, cols=130, env=None):
        self.screen = Screen(rows, cols)
        full = {k: v for k, v in os.environ.items() if not k.startswith(("FAKE_", "FLEET_", "SSH_"))}
        full.update(TERM="unknown-to-aix", SSH_CONNECTION="10.0.0.9 5555 10.1.2.3 22")
        full.update(env or {})
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir("/")
            os.execve(BASH, [BASH, str(root / "tui" / "awr_tui.sh")], full)
        self.size(rows, cols)

    def size(self, rows, cols):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def pump(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            if select.select([self.fd], [], [], 0.05)[0]:
                try:
                    self.screen.feed(os.read(self.fd, 65536).decode("utf-8", "replace"))
                except OSError:
                    return False
        return True

    def wait(self, pattern, seconds=20):
        end = time.time() + seconds
        while time.time() < end:
            if re.search(pattern, self.screen.text()):
                return self.screen.text()
            self.pump(0.05)
        raise AssertionError("no %r on the screen:\n%s" % (pattern, self.screen.text()))

    def send(self, *keys):
        for key in keys:
            os.write(self.fd, key.encode())
            self.pump(0.15)

    def close(self):
        if self.pid is None:
            return
        pid, self.pid = self.pid, None
        try:
            os.close(self.fd)
        except OSError:
            pass
        end = time.time() + 5
        while time.time() < end:
            if os.waitpid(pid, os.WNOHANG)[0]:
                return
            time.sleep(0.05)
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        raise AssertionError("awr_tui.sh outlived its terminal")


UP, DOWN, RIGHT, LEFT, ENTER, ESC = "\033[A", "\033[B", "\033[C", "\033[D", "\r", "\033"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.root = make_root(self.tmp)
        self.addCleanup(self.stop_workers)

    def stop_workers(self):
        for pid in self.root.glob("tui/data/runs/*/pid"):
            try:
                if int(pid.read_text()) != os.getpid():
                    os.kill(int(pid.read_text()), signal.SIGTERM)
            except (OSError, ValueError):
                pass

    def tui(self, **kw):
        t = Tui(self.root, **kw)
        self.addCleanup(t.close)
        t.wait("AWR control center")
        return t

    def states(self):
        out = []
        for f in sorted(self.root.glob("tui/data/runs/*/state")):
            out.append(dict(l.split("=", 1) for l in f.read_text().splitlines()))
        return out

    def wait_states(self, want, seconds=30):
        end = time.time() + seconds
        while time.time() < end:
            got = [s.get("state") for s in self.states()]
            if got == want:
                return
            time.sleep(0.1)
        raise AssertionError("states are %r, not %r" % (got, want))

    def seen(self, name):
        lines = (self.root / (name + ".seen")).read_text().splitlines()
        args = [l[4:] for l in lines if l.startswith("arg=")]
        return args, dict(l.split("=", 1) for l in lines if not l.startswith("arg="))

    def assert_no_secret(self):
        for f in (self.root / "tui").rglob("*"):
            if f.is_file():
                self.assertNotIn(SECRET, f.read_text(errors="replace"), f)


class FunctionTests(Base):
    def sh(self, script, *args, env=None):
        full = dict(os.environ, **(env or {}))
        p = subprocess.run(
            [BASH, "-c", 'source "$1"; shift; ' + script, "test", str(self.root / "tui" / "awr_tui.sh")] + list(args),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=full, timeout=30,
        )
        self.assertEqual(p.stderr.decode(), "")
        return p.stdout.decode()

    def check(self, name, value):
        """The normalized value, or None when it is refused."""
        out = self.sh('load_dbs; if check_$1 "$2"; then echo "ok:$NORM"; else echo "bad:$ERR"; fi', name, value)
        return out.rstrip("\n")[3:] if out.startswith("ok:") else None

    def test_checks(self):
        good = [
            ("target_end", "auto", "AUTO"), ("target_end", "2024-02-29 23:59", "2024-02-29 23:59"),
            ("posint", "08", None), ("posint", "8", "8"), ("posint", "0", None), ("posint", "-1", None),
            ("nonneg", "0", "0"), ("nonneg", "x", None),
            ("posdec", "0.25", "0.25"), ("posdec", ".5", ".5"), ("posdec", "0.0", None), ("posdec", "1e3", None),
            ("target_end", "2026-02-29 10:00", None), ("target_end", "2026-04-31 10:00", None),
            ("target_end", "2026-04-15 24:00", None), ("target_end", "2026-04-15", None),
            ("target_end", "2026-04-15 09:00'", None),
            ("history_days", "058", "58"), ("history_days", "0", None), ("history_days", "3661", None),
            ("dbids", "1, 2", "1,2"), ("dbids", "", ""), ("dbids", "1,,2", None), ("dbids", "1;2", None),
            ("markers", "2026-06-10 09:00 | Rel 2.0 ;; ;;2026-06-11 03:00|x", "2026-06-10 09:00|Rel 2.0;;2026-06-11 03:00|x"),
            ("markers", "2026-06-10 09:00", None), ("markers", "AUTO|x", None),
            ("file", "fleet.conf", "fleet.conf"), ("file", "nope.txt", None), ("file", "a b", None), ("file", "", ""),
            ("sql_file", "fleet.conf", "fleet.conf"), ("sql_file", "run", None),
            ("echarts", "https://cdn.example.com/e.js?v=1", "https://cdn.example.com/e.js?v=1"),
            ("echarts", "vendor/echarts.min.js", "vendor/echarts.min.js"), ("echarts", 'http://x/"', None),
            ("echarts", "vendor/nope.js", None), ("detail_echarts", "CDN", "cdn"),
            ("databases", "prod2, prod1,prod2", "prod2,prod1"), ("databases", "nope", None), ("databases", "", ""),
        ]
        for c in "<>&\"'~\\":
            good.append(("markers", "2026-06-10 09:00|a%sb" % c, None))
        for name, value, want in good:
            with self.subTest(name=name, value=value):
                self.assertEqual(self.check(name, value), want)

    def test_b64(self):
        for text in ("", "a", "ab", "abc", "scp a@b:/c d/\u00e9 ~/x && open 'y'"):
            got = self.sh('b64 v "$1"; printf %s "$v"', text)
            self.assertEqual(got, base64.b64encode(text.encode()).decode())

    def test_civil_minutes(self):
        for a, b, want in (("202402282359", "202403010000", 1441), ("202512312330", "202601010030", 60),
                           ("202502280000", "202503010000", 1440)):
            self.assertEqual(self.sh('civil_minutes a "$1"; civil_minutes b "$2"; echo $((b - a))', a, b).strip(), str(want))

    def scp(self, path, ssh="10.0.0.9 5555 10.1.2.3 22", **cfg):
        sets = "".join('CFG[%s]="%s"; ' % kv for kv in cfg.items())
        user = subprocess.check_output(["id", "-un"]).decode().strip()
        out = self.sh('ROOT=/r; %sscp_line v "$1"; printf %%s "$v"' % sets, path, env={"SSH_CONNECTION": ssh})
        return out.replace(user + "@", "ME@")

    def test_scp_line(self):
        self.assertEqual(self.scp("reports/a.html"), "scp ME@10.1.2.3:/r/reports/a.html ~/Downloads/ && open ~/Downloads/a.html")
        self.assertEqual(
            self.scp("reports/f/index.html", ssh="::1 5 fd00::7 2200"),
            "scp -P 2200 -r 'ME@[fd00::7]:/r/reports/f' ~/Downloads/ && open ~/Downloads/f/index.html",
        )
        self.assertEqual(self.scp("reports/a.zip"), "scp ME@10.1.2.3:/r/reports/a.zip ~/Downloads/")
        self.assertEqual(
            self.scp("reports/a.html", ssh="::1 5 ::1 2200", scp_host="jump", local_dir="~/My Files", open_cmd="xdg-open"),
            "scp jump:/r/reports/a.html ~/'My Files/' && xdg-open ~/'My Files/'a.html",
        )

    def test_conf_errors_do_not_show_the_line(self):
        for text in ("just-%s\n", "a|x/%s\na|x\n", "bad alias|x/%s\n", "a|x/%s\nb|\n"):
            (self.root / "fleet.conf").write_text(text.replace("%s", SECRET))
            out = self.sh('load_dbs || echo "$CONF_ERR"')
            self.assertRegex(out, r"line \d")
            self.assertNotIn(SECRET, out)

    def test_settings(self):
        (self.root / "tui" / "tui.conf").write_text("# x\nscp_host = me@jump\nfleet_conf = other.conf\n")
        out = self.sh('load_settings; echo "${CFG[scp_host]} ${CFG[fleet_conf]}"')
        self.assertEqual(out, "me@jump %s/other.conf\n" % self.root)

    def test_every_parameter_of_the_scripts_is_in_a_form(self):
        """A new environment variable of a report script must get a field."""
        source = (REPO / "tui" / "awr_tui.sh").read_text()
        fleet = set(re.findall(r'^((?:FLEET|MARKER)\w*)="\$\{\1:-', (REPO / "run_awr_fleet.sh").read_text(), re.M))
        trend = set(re.findall(r'^: "\$\{(\w+):=', (REPO / "run_awr_trend.sh").read_text(), re.M))
        self.assertGreater(len(fleet), 12)
        self.assertGreater(len(trend), 6)
        for name in fleet | trend:
            self.assertRegex(source, r'\b%s="?[$0-9]' % name)
        keys = {k: set(self.sh('load_dbs; form_open %s prod1; printf "%%s\\n" "${!F_LABEL[@]}"' % k).split()) for k in ("single", "fleet")}
        worker = source[source.index("\nworker() {"):]
        cut = worker.index("run_awr_fleet.sh")
        cut = worker.rindex("else", 0, cut)
        self.assertEqual(set(re.findall(r"\(p (\w+)\)", worker[:cut])) - {"databases"}, keys["single"] - {"preset"})
        self.assertEqual(set(re.findall(r"\(p (\w+)\)", worker[cut:])) | {"databases"}, keys["fleet"])

    def test_no_gnu_only_tools(self):
        """AIX 7.2: see the header of awr_tui.sh. Options: lint.sh, check 10."""
        bad = r"\b(tput|mktemp|readlink|setsid|base64|realpath|seq|stat|tac)\b|sleep [0-9]*\.|\b(head|tail) +-[0-9]"
        for n, l in enumerate((REPO / "tui" / "awr_tui.sh").read_text().splitlines(), 1):
            if not l.lstrip().startswith("#"):
                self.assertNotRegex(l, bad, "line %d" % n)


    def test_the_comparison_as_a_sentence(self):
        for args, want in (
            ("AUTO 1 4 1 w", "The last full hour, compared with the same time in each of the 4 weeks before."),
            ("AUTO 1 7 1 d", "The last full hour, compared with the same time on each of the 7 days before."),
            ("AUTO 1 24 1 h", "The last full hour, compared with the 24 hours before it."),
            ("AUTO 2 24 1 h", "The 2 h ending with the last full hour, compared with 24 earlier windows, one every hour."),
            ("AUTO 1 1 1 w", "The last full hour, compared with the same time one week earlier."),
            ("AUTO 1 3 2 w", "The last full hour, compared with 3 earlier windows, one every 2 weeks."),
        ):
            self.assertEqual(self.sh("say_window v $1; echo \"$v\"", args).strip(), want)

    def test_day_time(self):
        now = time.time()
        for back, want in ((0, "today"), (86400, "yesterday")):
            stamp = time.strftime("%Y%m%d%H%M", time.localtime(now - back))
            self.assertEqual(self.sh('day_time v "$1"; echo "$v"', stamp).strip(), "%s %s:%s" % (want, stamp[8:10], stamp[10:]))
        self.assertEqual(self.sh("day_time v 200108090807; echo $v").strip(), "2001-08-09 08:07")

    def test_fold_text(self):
        def fold(text):
            return self.sh('fold_text a "$1" "  " 20; printf "%s\\n" "${a[@]}"', text).splitlines()

        self.assertEqual(fold("short"), ["short"])
        self.assertEqual(fold("one two three four five six"), ["one two three four", "  five six"])
        long = "x" * 50
        self.assertEqual("".join(r.strip() for r in fold(long)), long)
        self.assertEqual("".join(fold("a " + long)).replace(" ", ""), "a" + long)

    def test_a_log_line_starts_with_its_time(self):
        for raw, want in (("[awr_trend 17:31:29.467] connected", "17:31:29  connected"), ("[17:31:29] [1/2] a: x", "17:31:29  [1/2] a: x"),
                          ("ORA-1 [x]", "ORA-1 [x]")):
            self.assertEqual(self.sh('tidy_line v "$1"; echo "$v"', raw).rstrip("\n"), want)

    def test_check_lines_of_the_wrapper_hold_no_connect_string(self):
        home = Path(self.tmp) / "home"
        (home / "bin").mkdir(parents=True)
        fake = home / "bin" / "sqlplus"
        env = dict(os.environ, ORACLE_HOME=str(home), CHECK_LINES="1")
        env["PATH"] = "%s:%s" % (home / "bin", env["PATH"])
        for out, rc, want in (
            ("  ok     fine\\n#args 1 7 10 0 1 d\\n#status ready", 0, ["#args 1 7 10 0 1 d", "#status ready"]),
            ("  MISSING x\\n#status blocked", 1, ["#status blocked"]),
            ("ORA-12541: TNS:no listener", 1, []),
        ):
            fake.write_text("#!/bin/sh\ncat > /dev/null\nprintf '%s\\n'\n" % out)
            fake.chmod(0o755)
            p = subprocess.run(
                [BASH, str(REPO / "run_awr_trend.sh"), "--check", "scott/%s@x" % SECRET],
                env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            )
            text = p.stdout.decode()
            self.assertEqual(p.returncode, rc, text)
            self.assertEqual([l for l in text.splitlines() if l.startswith("#")], want)
            self.assertNotIn(SECRET, text)


class ScreenTests(Base):
    def test_help_and_every_screen_on_80_columns(self):
        """The way out and "? Help" are never cut, and Help returns to where it was opened."""
        t = self.tui(rows=24, cols=80)
        t.wait("Start here")

        def look(here, way_out):
            self.assertRegex(t.wait(here).splitlines()[-1], way_out + r"   \? Help$")
            t.send("?")
            text = t.wait("Everywhere")
            self.assertEqual(text.splitlines()[-1], "Esc Back", text)
            t.send(ESC)
            t.wait(here)

        look("Last fleet check", "q Quit")
        t.send(" ")
        t.wait("f Fleet, 1 marked   d . details   Space Mark")
        t.send(UP, " ")
        t.send("f")
        look("New fleet check", "Esc Back")
        t.send("r")
        t.wait("Done in")
        look("fleet check, all\n", "Esc Back")
        t.send("p")
        t.wait("Time limit, sec: 900")
        t.send("p", ENTER)
        look("Paste this", "Esc Back")
        t.send(ESC, ESC)
        look("Started +State", "q Quit")
        t.send("\t")
        look("Made +Database", "q Quit")
        t.send("\t")
        t.wait("Last fleet check, just now")

    def test_a_running_run_is_seen_everywhere_and_after_quitting(self):
        script = self.root / "run_awr_fleet.sh"
        script.write_text(
            "#!/usr/bin/env bash\n"
            "for i in 1 2 3; do echo \"[10:00:0$i] [$i/3] prod$i: extract started (x)\"; done\n"
            "echo '[10:00:05] [2/3] prod2: extract OK in 1s'; sleep 20\n")
        t = self.tui()
        t.send("f", "\t", "\t", "\t", ENTER, "\025", "7", ENTER)
        t.wait("Rows per ranking +7   default: 10")
        t.send("r")
        text = t.wait(r"Running for \d+s: 1 of 3 databases read")
        self.assertIn("Not the default: Rows per ranking: 7", text)
        self.assertIn("10:00:05  [2/3] prod2: extract OK", text)
        t.send(ESC)
        t.wait(r"running +\d+s +fleet check, all +1 of 3 databases read")
        t.send("1")
        t.wait(r"prod3 +not checked yet +fleet run, \d+s")
        self.assertIn("Running: fleet check, all", t.screen.text())
        t.send("q")
        t.wait("1 run still going in the background")

    def test_check(self):
        t = self.tui()
        t.wait("Databases")
        t.send("c")
        screen = t.wait("Ready. Press Enter")
        self.assertIn("768 snapshots", screen)
        self.assertIn("Connecting as <connect>", screen)
        self.assertNotIn(SECRET, screen)
        t.send(ENTER)
        screen = t.wait("New report of prod1")
        self.assertIn("Same hour, 7 prior days", screen)
        self.assertEqual(list((self.root / "tui" / "data").glob("check.*")), [])

    def test_check_that_fails_says_why_and_offers_no_form(self):
        for fake, verdict, detail in (
            ("nohistory", "Not enough AWR history", "2 snapshots"),
            ("blocked", "Something is missing", "MISSING DBA_HIST_SNAPSHOT"),
            ("dead", "The check did not finish", "No listener answers"),
        ):
            with self.subTest(fake):
                t = self.tui(env={"FAKE_CHECK": fake})
                t.send("c")
                screen = t.wait(verdict)
                self.assertIn(detail, screen)
                self.assertNotIn("Report form", screen)
                self.assertNotIn(SECRET, screen)
                t.send(ENTER)
                self.assertIn("Check of prod1", t.screen.text())
                t.send(ESC)
                t.wait("Last fleet check")
                t.close()

    def test_a_hanging_check_ends_with_esc_and_with_the_program(self):
        pids = self.root / "run_awr_trend.sh.seen.pid"

        def alive(pid):
            try:
                os.kill(pid, 0)
                return True
            except ProcessLookupError:
                return False

        def started():
            end = time.time() + 20
            while time.time() < end:
                if pids.exists() and len(pids.read_text().split()) == 2:
                    return [int(p) for p in pids.read_text().split()]
                t.pump(0.05)
            raise AssertionError("the check did not start")

        def all_gone(procs):
            end = time.time() + 10
            while time.time() < end and any(alive(p) for p in procs):
                time.sleep(0.05)
            self.assertEqual([p for p in procs if alive(p)], [])
            self.assertEqual(list((self.root / "tui" / "data").glob("check.*")), [])

        t = self.tui(env={"FAKE_CHECK": "hang"})
        t.send("c")
        t.wait("Checking the connection")
        procs = started()
        t.send(ESC)
        t.wait("Last fleet check")
        all_gone(procs)

        pids.unlink()
        t.send("c")
        procs = started()
        t.close()
        all_gone(procs)

    def test_single_run(self):
        t = self.tui()
        text = t.wait("prod3")
        self.assertIn("[1 Databases]", text)
        t.send(DOWN, ENTER)
        text = t.wait("New report of prod2")
        self.assertIn("< Last hour vs 4 prior weeks >", text)
        t.send(RIGHT)  # the next preset
        t.wait("< Last hour vs the 24 hours before >")
        t.send(DOWN, ENTER, "\025", "2026-04-15 09:0", LEFT, LEFT, "\033[3~", "9", ENTER)
        t.wait(r"needs: AUTO or a real time")
        t.send("r")
        t.wait("Not started: 1 value to correct")
        t.send(ENTER, "\025", "2026-04-15 09:00", ENTER)
        text = t.wait(r"Preset +< \(your own values\) >")
        self.assertIn("The 1 h before 2026-04-15 09:00, compared with the 24 hours before it.", text)
        self.assertRegex(text, r"Earlier windows +24   default: 4")
        t.send("r")
        t.wait(r"prod2 explorer\nDone in \d+s. Press Enter to get the report")
        t.wait("Report written to")
        self.wait_states(["ok"])
        args, env = self.seen("run_awr_trend.sh")
        self.assertEqual(
            args,
            ["scott/%s@prod2_svc" % SECRET, "2026-04-15 09:00", "1", "24", "10", "0", "1", "h", "comprehensive", "Y", "", "0"],
        )
        self.assertEqual(
            env,
            {"MARKERS": "", "ECHARTS": "vendor/echarts.min.js", "SQLMON": "Y", "DESIGN": "", "DBIDS": "", "ARCHIVE": "",
             "REPORT": "explorer", "HISTORY_DAYS": "58"},
        )
        t.send(ENTER)
        t.wait("Paste this in a terminal")
        self.assertRegex(
            t.screen.clipboard,
            r"^scp '\w+@10\.1\.2\.3:.*/awr tree/reports/awr_explorer_FAKE_1_202601010000_run\d+\.html' ~/Downloads/ && open ~/Downloads/awr_explorer",
        )
        self.assertIn(t.screen.clipboard, t.screen.text().replace("\n", ""))
        t.send(ESC, ESC, "3")
        t.wait(r"(today|yesterday) \d\d:\d\d +prod2 +explorer report")  # not the 2026-01-01 of the file name
        t.send("q")
        self.assertFalse(t.pump(1), "still running after q")
        self.assert_no_secret()

    def test_wrong_look_for_the_classic_report(self):
        t = self.tui(rows=40)
        t.send(ENTER)
        t.wait("New report of prod1")
        t.send("\t", "\t", "\t", RIGHT)  # by group
        t.wait("Report +< classic >")
        t.send(*[DOWN] * 10)
        t.send(RIGHT)
        t.wait("Look +< tidy >")
        t.send("r")
        t.wait("needs: tidy is a look of the explorer")
        t.send("u", "r")
        t.wait(r"prod1 classic\nDone in")

    def test_fleet_run_of_marked_databases(self):
        t = self.tui(env={"FAKE_FORCE_ERROR_ALIASES": "prod3", "FLEET_PAR": "99", "SQLMON": "N"})
        t.send(DOWN, " ", " ", "f")
        text = t.wait("New fleet check")
        self.assertRegex(text, r"Databases +prod2,prod3")
        t.send("r")
        t.wait(r"fleet check: prod2, prod3\nPartly done in \d+s: 1 ok, 1 failed")
        args, env = self.seen("run_awr_fleet.sh")
        self.assertEqual(args[1:], ["AUTO", "1", "4", "10", "1", "w"])
        self.assertEqual(
            env,
            {"FLEET_PAR": "4", "FLEET_TIMEOUT": "900", "FLEET_TEMPLATE": "fleet", "FLEET_KEEP_WORK": "0", "FLEET_QUIET": "0",
             "FLEET_DETAIL": "", "FLEET_DETAIL_TIMEOUT": "3600", "FLEET_DETAIL_TEMPLATE": "comprehensive",
             "FLEET_DETAIL_DESIGN": "classic", "FLEET_DETAIL_SQLMON": "Y", "FLEET_DETAIL_ECHARTS": "",
             "FLEET_PROFILE_DAYS": "0", "FLEET_ARCHIVE": "", "MARKERS": "", "MARKER_FILE": ""},
        )
        conf = (self.root / "run_awr_fleet.sh.seen.conf").read_text().splitlines()
        self.assertEqual([l.split("|")[0] for l in conf], ["prod2", "prod3"])
        self.assertFalse(Path(args[0]).exists(), "the copy with the connect strings is still there")
        self.assert_no_secret()
        t.send(ESC, "1")
        text = t.wait("failed: simulated failure")
        self.assertRegex(text, r"prod2 +1 warning \(score 3\)")
        self.assertRegex(text, r"prod1 +not checked yet")

    def test_detail_run_and_its_reports(self):
        t = self.tui()
        t.send(DOWN, " ", UP, "d")
        text = t.wait("New fleet check")
        self.assertRegex(text, r"Databases +prod2\b")
        self.assertRegex(text, r"Detailed reports +< all databases >")
        t.send("r")
        t.wait(r"fleet check with details: prod2\nDone in")
        t.send(ENTER)
        t.wait("Paste this")
        self.assertRegex(t.screen.clipboard, r"^scp -r '.*/reports/awr_fleet_\d+_run\d+' .*/index\.html$")
        t.send(ESC, ESC, "1", "o")
        text = t.wait(r"prod2 +detailed, from a fleet run")
        self.assertIn("Only: prod2", text)
        self.assertNotIn("fleet check", text)
        t.send("a")
        t.wait("several +fleet check")
        t.send("/", "index", ENTER)
        t.pump(0.3)
        self.assertNotIn("detailed, from", t.screen.text())

    def test_all_databases_use_the_file_itself(self):
        t = self.tui()
        t.send("f")
        t.wait(r"Databases +\(all in fleet.conf\)")
        t.send("r")
        t.wait(r"fleet check, all\nDone in \d+s, 3 databases")
        self.assertEqual(self.seen("run_awr_fleet.sh")[0][0], str(self.root / "fleet.conf"))

    def test_queue_survives_the_terminal_and_can_be_stopped(self):
        nap = "4.0%d" % (time.time_ns() % 10**9)  # to find this sleep again, and no other
        t = self.tui(env={"FAKE_SLEEP": nap})
        t.send(ENTER)
        t.wait("New report of prod1")
        t.send("r")
        t.wait(r"prod1 explorer\n(Waiting|Running)")
        t.send(ESC, "1", ENTER)
        t.wait("New report of prod1")
        t.send("r")
        t.wait("Not started: the same run is already")
        t.send(ESC, DOWN, "f")
        t.wait("New fleet check")
        t.send("r")
        t.wait("Waiting. It starts when the run before it has ended")
        self.wait_states(["running", "queued"], 5)
        t.close()  # the ssh session drops
        self.wait_states(["ok", "running"])
        t2 = self.tui()
        t2.send("2")
        t2.wait(r"running +\S+ +fleet check")
        t2.send("x")
        t2.wait("Stop fleet check, all.*\n.*y Yes +n No")
        t2.send("n")
        t2.pump(0.3)
        self.assertEqual(self.states()[1]["state"], "running")
        t2.send("x", "y")
        self.wait_states(["ok", "stopped"], 10)
        t2.wait("stopped by hand")
        left = subprocess.run(["pgrep", "-f", "sleep " + nap], stdout=subprocess.PIPE).stdout
        self.assertEqual(left, b"")

    def test_failed_run_says_why(self):
        t = self.tui(env={"FAKE_RC": "1"})
        t.send(ENTER)
        t.wait("New report of prod1")
        t.send("r")
        t.wait(r"prod1 explorer\nFailed after \d+s: ORA-01017")
        t.send(ENTER)
        t.wait("This run has no report")

    def test_an_unfinished_report_is_not_handed_out(self):
        f = self.root / "reports" / "awr_explorer_X_1_202601010000_run1.html"
        f.write_text("<html><body>half")
        t = self.tui()
        t.send("3", ENTER)
        t.wait("Not complete: still being written")
        self.assertIsNone(t.screen.clipboard)
        f.write_text("<html><body>half</body></html>\n\n")
        t.send(ENTER)
        t.wait("Paste this")

    def test_a_dead_worker_is_noticed(self):
        run = self.root / "tui" / "data" / "runs" / "20260101000000_0000100"
        run.mkdir(parents=True)
        (run / "req").write_text("kind=single\nalias=prod1\np.report=classic\n")
        (run / "state").write_text("state=running\nqueued=1\nstarted=1\n")
        (run / "log").write_text("")
        (run / "conf").write_text("x|y/%s\n" % SECRET)
        (run / "pid").write_text("%d\n" % os.getpid())  # alive, but another program
        t = self.tui()
        t.send("2")
        t.wait("failed .*the process is gone")
        self.assertFalse((run / "conf").exists())

    def test_a_starting_worker_is_not_taken_for_dead(self):
        """Between fork and exec its process shows another command line."""
        run = self.root / "tui" / "data" / "runs" / "20260101000000_0000100"
        run.mkdir(parents=True)
        (run / "req").write_text("kind=single\nalias=prod1\np.report=classic\n")
        (run / "state").write_text("state=queued\nqueued=%d\n" % time.time())
        (run / "log").write_text("")
        (run / "pid").write_text("%d\n" % os.getpid())
        t = self.tui()
        t.send("2")
        t.wait(r"waiting +- +prod1")
        t.pump(2.5)
        self.assertRegex(t.screen.text(), r"waiting +- +prod1")

    def test_a_worker_is_found_when_ps_cuts_its_command_line(self):
        """AIX ps may do so; here at 80 characters, with bash at a long path."""
        tools = Path(self.tmp) / "tools"
        long_dir = Path(self.tmp) / ("long" * 25)
        tools.mkdir()
        long_dir.mkdir()
        (tools / "ps").write_text('#!/bin/sh\n%s "$@" | cut -c1-80\n' % shutil.which("ps"))
        (tools / "ps").chmod(0o755)
        bash = long_dir / "bash"
        bash.symlink_to(BASH)
        (self.root / "run_awr_trend.sh").write_text('echo "with $BASH" > used_bash; sleep 20\n')
        with mock.patch(__name__ + ".BASH", str(bash)):
            t = self.tui(env={"PATH": "%s:%s" % (tools, os.environ["PATH"])})
        t.send(ENTER)
        t.wait("New report of prod1")
        t.send("r")
        t.wait(r"Running for \d+s")
        # Past the 15 s in which a missing process counts as "being started".
        state = next(self.root.glob("tui/data/runs/*/state"))
        state.write_text(re.sub(r"queued=\d+", "queued=1", state.read_text()))
        t.pump(5)
        self.assertRegex(t.screen.text(), r"Running for \d+s")
        self.assertEqual((self.root / "used_bash").read_text(), "with %s\n" % bash)

    def test_small_and_changing_terminal(self):
        t = self.tui(rows=24, cols=80)
        t.send(ENTER)
        t.wait("New report of prod1")
        t.send(*[DOWN] * 20)
        t.wait("Pack it, too")
        t.screen = Screen(12, 60)
        t.size(12, 60)
        t.wait("New report of prod1")
        t.send(*[UP] * 20)
        t.wait("Preset")

    def test_without_fleet_conf(self):
        (self.root / "fleet.conf").unlink()
        t = self.tui()
        t.wait("fleet.conf does not exist")
        t.send(ENTER, "f")
        (self.root / "fleet.conf").write_text(FLEET_CONF)
        t.send("R")
        t.wait("prod3")

    def test_data_directory_is_private(self):
        self.tui()
        self.assertEqual((self.root / "tui" / "data").stat().st_mode & 0o777, 0o700)


if __name__ == "__main__":
    unittest.main()

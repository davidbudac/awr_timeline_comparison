"""python3 -m tui.tests -- every test in a process of its own, several at once.

The tests spend their time waiting for a screen, so this takes about a quarter
of the time of `unittest discover`, also on two cores. Each has its own copy of
the program in a temporary directory; nothing is shared.
"""

import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKERS = 8


def ids(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite):
            yield from ids(t)
        else:
            yield t.id()


def run(test):
    p = subprocess.run(
        [sys.executable, "-m", "unittest", test], cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT
    )
    return test, p.returncode, p.stdout.decode("utf-8", "replace")


def main():
    tests = list(ids(unittest.defaultTestLoader.loadTestsFromName("tui.tests.test_tui")))
    failed = 0
    with ThreadPoolExecutor(WORKERS) as pool:
        for test, rc, out in pool.map(run, tests):
            if rc:
                failed += 1
                print("FAILED %s\n%s" % (test, out))
    print("%d of %d tests passed" % (len(tests) - failed, len(tests)))
    return 1 if failed or not tests else 0


if __name__ == "__main__":
    sys.exit(main())

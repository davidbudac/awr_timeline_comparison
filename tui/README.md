# AWR control center for the terminal

`awr_tui.sh` starts fleet, detailed and single-database reports over ssh,
follows their logs and helps you get the finished files. One bash script: no
Python, no web server, nothing to install.

## Quickstart

**1. Set up once**, on the database host:

```bash
cd /path/to/awr_timeline_comparison
bash --version                        # 4.3 or newer; on AIX from the AIX Toolbox
cp fleet.conf.example fleet.conf      # skip this if you have one
chmod 600 fleet.conf
vi fleet.conf                         # one line per database: alias|connect
```

A line is `prod1|/@prod1_svc` with a wallet or `prod1|user/pw@prod1_svc` without.
With `|detail` at its end, a fleet run always makes the detailed report, too.

**2. Start:**

```bash
. oraenv                              # sqlplus must be on PATH
tui/awr_tui.sh                        # another list: -f other_fleet.conf
```

**3. Check a database** the first time: select it, press `c`. It tests the
connection, the grants and the AWR history (`run_awr_trend.sh --check`) and says
which comparison to start with. `Enter` opens the report form with it filled in,
`r` runs it.

**4. Run something**, on screen 1 (Databases):

| I want | Keys |
|---|---|
| A report on one database | select it, `Enter`, then `r` |
| A fleet check: one page that ranks all databases | `f`, then `r` |
| The same with detailed reports | `d`, then `r` |
| Only some of the databases | mark them with `Space`, then `f` or `d` |

The form opens with the defaults: change what you need, or nothing. The green
sentence at its top says what will be compared. `?` explains the keys of any screen.

**5. Watch it.** The log opens by itself. You can quit or lose the ssh session, the
run goes on: start the program again and press `2`.

**6. Get the report.** `Enter` in the log of a finished run, or `3` and `Enter` on a
report. Paste the line it shows in a terminal **on your own computer**.

| Problem | What to do |
|---|---|
| "sqlplus is not on PATH" | Quit, run `. oraenv`, start again |
| A run failed | `2`, select it, `Enter`: the reason is in the top line and the log |
| Wrong host in the `scp` line | `cp tui/tui.conf.example tui/tui.conf`, set `scp_host` |
| The line was not copied | Select it with the mouse |
| A word or key is unclear | `?` on that screen |
| The weekly comparison finds too little | AWR keeps 8 days by default: take the preset "Last hour vs the 24 hours before" |

## Screens

| Screen | Content | Keys |
|---|---|---|
| 1 Databases | `fleet.conf`: what the last fleet check found in each, its newest report, what runs for it now | `Enter` report, `c` check, `f` fleet check, `d` fleet check with detailed reports, `Space` mark, `o` its reports, `R` read `fleet.conf` and `reports/` again |
| 2 Runs | What was started here, and how far it is | `Enter` log, `g` get the report, `x` stop |
| 3 Reports | Every report in `reports/`, whoever made it | `Enter` get it, `/` find, `a` all |

`1` `2` `3` or `Tab` change the screen, `Esc` goes back, `q` quits, `?` is help. Arrow
keys, Page Up / Down, Home and End move; so do `j` and `k`. The bottom row shows the
keys that work now; the row above it shows in full what a column has cut.

- Red is critical or failed, yellow is a warning, running or not the default, green
  is fine. Each also says so in words (`NO_COLOR=1` turns the colors off).
- "4 critical, 2 warnings (score 56)": the findings of the last fleet check against
  the earlier windows. The score is 10 per critical and 3 per warning finding plus
  points for new top SQL; "nothing unusual" has neither.

- `f` and `d` run for the marked databases, or for all when none is marked.
- A form has every parameter of `run_awr_trend.sh` or `run_awr_fleet.sh`.
  `Enter` edits a text, `Left` / `Right` change a choice, `Tab` / `Shift-Tab` go to
  the next or previous group, `u` puts the default back, `r` runs. A changed value is
  yellow with its default beside it. The first line of the single-database form
  holds the presets.
- The top of a log says how far the run is, how long the last one like it took, what
  is compared and which values are not the default; `p` shows every parameter.
- Two things are fixed, because the live log needs them: `debug` is `Y` and
  `FLEET_QUIET` is `0`. The forms ignore `FLEET_*`, `ECHARTS` and the like from
  your shell: what the form shows is what runs.
- A report made from the shell shows the name of its database and the time of
  the database's clock, both from the file name; one made here shows the alias
  and the time of this host.
- A report that is still being written, or that a failed run left half done,
  is not handed out.

## Runs

- A run goes on when you quit or the ssh session drops. Start the program
  again to see it.
- One run at a time, the oldest first. The web server (`server/`) and runs from
  the shell are not part of this queue: do not start them at the same time in
  the same directory, `run_awr_trend.sh` takes the newest file in `reports/` for
  its own.
- The same run is refused while it waits or runs.
- "Stop" ends the script and its `sqlplus`. The database notices a lost client
  late, so a query can go on there for a while. A stopped fleet run leaves its
  `reports/fleet_work_<id>/`.
- "partial": the report is there, but a database, a detailed report or the
  archive failed.

## Getting a report

`Enter` on a report shows one command for a terminal on your own computer and
puts it on the clipboard:

```
scp oracle@10.1.2.3:/path/reports/awr_explorer_X.html ~/Downloads/ && open ~/Downloads/awr_explorer_X.html
```

- A fleet report is copied as its folder, with the detailed reports.
- The address and port are those of your ssh session. Through a jump host or a
  forwarded port, or after `su`, set `scp_host` in `tui/tui.conf` (see
  `tui.conf.example`).
- The clipboard needs a terminal that knows OSC 52. In iTerm2 allow it under
  Settings, General, Selection; macOS Terminal does not have it, and tmux needs
  `set -g set-clipboard on`. Otherwise select the line with the mouse.

## Data and security

- `tui/data/` (gitignored, mode 0700) holds parameters, state and log of each
  run. Nothing cleans it up, and nothing here deletes a report.
- Connect strings are read from `fleet.conf` when a run starts and never stored,
  logged or shown. A fleet run on marked databases uses a copy of their lines,
  mode 0600, which is deleted when the run ends.
- The report scripts pass the connect string to `sqlplus` as an argument, so a
  password shows in `ps` during a run. A wallet alias avoids it
  (`prod1|/@prod1_svc`).

## Tests

```bash
python3 -m tui.tests                                  # all, several at once
TUI_TEST_BASH=/path/to/bash-4.3 python3 -m tui.tests
python3 -m unittest tui.tests.test_tui.ScreenTests.test_single_run    # one
```

They drive the program in a pseudo terminal with the fake report scripts of
`server/tests/fake_bin`; no database, about 10 s, part of `tools/check.sh`. Tested
with bash 4.3 and 5.2 on Linux. **Not tested on AIX yet**: written for AIX 7.2
with POSIX tools only, which `lint.sh` (check 10) and a test look for.

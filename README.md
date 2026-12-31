# AWR Timeline Comparison

**Is this hour normal? Ask the same hour on the last four weeks.**

A busy Monday morning is only a problem if it is busier than the last four
Monday mornings. This toolkit compares one window of an Oracle 19c database
with the same window on earlier weeks, days or hours, scores what moved, and
writes one HTML page: what changed, by how much, since when, and which
statement, wait or setting is behind it. The page carries eight weeks of history,
so you can pick another hour in it without going back to the database.

It is a set of `SELECT` statements run by SQL\*Plus. Nothing is installed in
the database and nothing is written to it.

<a href="https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer.html">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_page_dark.jpg">
<img src="docs/assets/shot_page.jpg" alt="The top of a report. DB time is up 56%, and all of the rise is wait; the likely source is a statement that ran with a new plan after Release 4.2. Beside it, what changed. Below, eight weeks of active sessions by wait class with a mark under every hour that is not normal, the five compared windows, and each wait class before and now.">
</picture>
</a>

[Open the demo report](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer.html), or
the same run in the [classic look](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer_classic.html)
(generated data, every feature on), or visit the
[project site](https://davidbudac.github.io/awr_timeline_comparison/), where you
can pick any hour of the demo database and see why the same-hour comparison
gets it right.

## Try it on your database

You need Oracle 19c, the Diagnostic and Tuning Pack licences, SQL\*Plus, and a
user that can read the AWR views (any DBA account can).

```bash
git clone https://github.com/davidbudac/awr_timeline_comparison.git
cd awr_timeline_comparison
./run_awr_trend.sh --check user/pw@svc     # on the database host: --check '/ as sysdba'
```

The check takes a few seconds. It tests the connection and every grant, looks at
how much AWR history you have, and names the comparison to start with:

```text
Grants
  ok     All 18 required views are readable.
  ok     All 9 optional views too.

AWR history
  ok     768 snapshots over 8 days, one every 15 min, the last at Thu 24 Dec 2026 23:00

What you can compare with Thu 24 Dec 22:00 to 23:00
  -      weekly   the same hour, 4 prior weeks    1 of 4 usable, 3 needed: no snapshot at/before window start
  ok     daily    the same hour, 7 prior days     7 of 7 usable
  ok     hourly   the 8 hours just before         8 of 8 usable

Start with the daily comparison.

    ./run_awr_trend.sh '/ as sysdba' AUTO 1 7 10 0 1 d

[r]un it, [e]dit every option, or [q]uit [r]:
```

Press Enter, and copy the HTML file from `reports/` to your desktop. A new
19c database keeps only 8 days of AWR, so your first comparison will often be
the daily one; the check prints the command that extends the retention.

Later, run `./run_awr_trend.sh` with no arguments. It asks what you want to know
and builds the command.

## What a report tells you

The demo database got slower two days after a release. Its report compares
Thursday 09:00 with the same hour on the four Thursdays before. From the top:

**1. The first sentence says what happened.** DB time is up 56%, and all of the
rise is wait. The load is as usual, and the likely source is a statement that
got a new plan with Release 4.2. The curve under it is the whole history in the
file, with a mark under every hour that is not normal. Drag along it, and the
page answers for that hour. The compared windows stand below the curve, and
every wait class with its value before and now.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_answer_dark.jpg">
<img src="docs/assets/shot_answer.jpg" alt="The top of the page: DB time is up 56%, and all of the rise is wait. Likely source: 7k2m9dx4qp1zb ran with a new plan after Release 4.2. Beside it the new plan and the parameter that changed. Below, the curve of active sessions with the five compared windows pulled out of it, 13.7, 14.0, 13.5, 13.8 and now 22.4, and the wait classes before and now.">
</picture>

**2. Everything that moved is a row, and all rows share one scale.** A row has
its usual value, its value now, and a line from one to the other: the longer
the line, the bigger the change. The bars show how many active sessions each
one added. The panel beside the list shows the row you point at: every window,
its last 7 days, and why it counts as moved. A row opens to its evidence: the statement, the segment, the file and
the waits behind it, what the pattern usually means, and a read-only query for
the next step.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_moved_dark.jpg">
<img src="docs/assets/shot_moved.jpg" alt="The list of what moved. Physical I/O is open: 16.0 k requests per second against the usual 3,528, with the statement, segment, file, wait events and metrics behind it, each with its change on the shared scale. The panel beside it shows the same figure in all five windows and over the last 7 days.">
</picture>

**3. The cause is on the same page.** The statement behind the reads switched
plans after Release 4.2. A run takes 9 ms instead of 2, and needs 700
buffer gets where it used to need 38.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_changed_dark.jpg">
<img src="docs/assets/shot_changed.jpg" alt="Statement 7k2m9dx4qp1zb opened, marked new plan: elapsed time per run 2.06 to 9.00 ms, buffer gets per run 38 to 700, physical reads per run 0.9 to 14, executions and rows as before. Under it, where the time of a run went, and the SQL text.">
</picture>

**4. The Timeline lines every window up.** Load, waits, statements, segments and
parameters, one column per week, with the release drawn where it happened.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_windows_dark.jpg">
<img src="docs/assets/shot_windows.jpg" alt="Timeline view: five weekly windows as columns, active sessions by wait class on top, then plan and parameter changes, then load and metrics, each row with its value in every window.">
</picture>

Below that the page lists every wait, statement, segment, file, metric and
parameter it compared, and answers the usual next questions, each with its own
chart. The search box finds any of them by name.

## Pick another comparison in the page

The report you just ran holds the last 8 weeks of AWR, or as much as your
database keeps. **Change** at the top of the page opens this panel:

<a href="https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer.html">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_compare_dark.jpg">
<img src="docs/assets/shot_compare.jpg" alt="The Compare panel: presets such as current hour vs last 4 weeks and entire day vs last 8 weeks, the current window, the baseline, eight weeks of active sessions, and a strip of days to leave out.">
</picture>
</a>

Take a whole day against the last 8 weeks, or click any point on the chart.
Leave out a public holiday, an incident or all Mondays, and the baseline is
scored without them. The browser recomputes every number on the page in a
second or two. *Copy link* keeps the comparison, so a colleague
with the same file sees what you see.

## Questions it answers

| You ask | The report has |
|---|---|
| Is the database slower than usual, or does it only feel slow? | A one-sentence answer, and DB time in every compared window |
| Where did the extra time go? | The extra DB time split by CPU and wait class |
| Who added the load? | Active sessions by service, module, machine, program and user |
| Which statement got worse? | Top SQL by *biggest change*, and time per execution split into CPU, I/O and waits |
| Did a plan change? | The old and new plan hash, the window it changed in, and the query that compares them |
| When did it start? | Trend breaks: the time each headline metric left its normal level |
| Did the release do this? | Your release marked on the charts, and every metric before and after it |
| Is storage slower, or are we reading more? | Wait latency histograms next to segment and file I/O |
| Is it the database, or the host? | CPU, paging, SGA, PGA and undo for the same windows |
| Did someone change a parameter? | Every parameter that differs between the windows |
| Can I trust this baseline? | A check for prior windows that look unlike the rest, and what happens without them |

## How it decides what matters

For each earlier window the tool takes the AWR snapshots around the same hour and
computes rates from their differences. The current value is scored against the
mean and standard deviation of those windows: beyond 2 sigma is *moderate*,
beyond 3 is *large*. Two rules keep the noise down. A move must also be big
enough to matter, and a move in the good direction is listed as *improved* and
raises no finding. The limits for each metric are
[published](https://davidbudac.github.io/awr_timeline_comparison/metric_policy.html)
and live in [one file](sql/lib/metric_policy.plsql) you can edit.

Windows with a restart or missing snapshots are left out, and the report says so.
With only 3 to 5 earlier windows it also warns how often an unchanged metric
would be flagged by chance.

## Point it at your problem

The arguments choose what the page opens on.

```bash
# Is the last full hour normal for this time of the week?
./run_awr_trend.sh user/pw@svc

# Was last night's batch normal? 04:00-06:00 against the 7 nights before
./run_awr_trend.sh user/pw@svc '2026-04-15 06:00' 2 7 10 0 1 d

# What did the release change? Mark it on every chart
MARKERS='2026-04-14 22:00|Release 4.2' ./run_awr_trend.sh user/pw@svc AUTO 1 8 10 0 1 d

# Something just went wrong: the last hour against the 8 before it
./run_awr_trend.sh user/pw@svc AUTO 1 8 10 0 1 h

# Which hour of the day changed? All 24 against the 7 days before
./run_awr_trend.sh user/pw@svc AUTO 1 7 10 0 1 d comprehensive Y '' 7

# One fixed comparison, scored in the database: a smaller file, findings as JSON
REPORT=classic ./run_awr_trend.sh user/pw@svc

# Zip the page for the ticket
ARCHIVE=zip ./run_awr_trend.sh user/pw@svc

# The classic look: finding cards, a rail and three views
DESIGN=classic ./run_awr_trend.sh user/pw@svc
```

There is a `dev` template that shows application teams what their code drives,
and a `simple` one for quick triage. No shell on your side? The same report runs
from plain [SQL\*Plus](REFERENCE.md#run).

## All your databases on one page

```bash
cp fleet.conf.example fleet.conf      # one line per database: alias | connect
./run_awr_fleet.sh fleet.conf
```

The fleet console runs the comparison on every database in parallel and lists
the worst first. A database it could not reach is a red row at the top, never a
missing one. When several databases go wrong in the same hour it says so,
which usually means shared storage, a network or a host. Add
`FLEET_DETAIL=all` and every row links to its full report.

The optional [web server](server/README.md) runs the fleet on a schedule,
runs a report on one database from a form, and keeps the history. The
[terminal UI](tui/README.md) (`tui/awr_tui.sh`, bash only) starts the same
reports over ssh on the database host. The optional
[repository](repo/README.md) keeps the AWR history of several databases in one
database, for longer than they do. For other schedulers, a `REPORT=classic` report carries its
[findings as JSON](REFERENCE.md#machine-readable-result).

## What it does to your database

It reads. The report issues `SELECT` statements against `DBA_HIST_*` views and a
few instance views: no DDL, no DML, no scratch schema. That also makes it safe on
an open physical standby. One script can write, and only if you call it yourself:
[`side/create_weekly_baselines.sql`](side/create_weekly_baselines.sql) creates
AWR baselines. The optional repository in `repo/` also writes, but only in the
database you install it in; the databases it copies from are only read.

The tool does not send your data anywhere, and the page loads nothing from the
network. Only the [other looks](REFERENCE.md#report-designs-design) and
`REPORT=classic` fetch a chart library from a public CDN when you open them; the
[offline option](REFERENCE.md#offline--self-contained-report) puts it in the file.

## Documentation

- [Your first report](https://davidbudac.github.io/awr_timeline_comparison/start.html): download, check, run, read
- [Cheat sheet](https://davidbudac.github.io/awr_timeline_comparison/cheatsheet.html): commands to copy ([Markdown](CHEATSHEET.md))
- [Configurator](https://davidbudac.github.io/awr_timeline_comparison/configurator.html): build a command in the browser
- [Reference](REFERENCE.md): grants, every option, every view, fleet, file layout, caveats
- [Introduction for managers](INTRODUCTION.md) and the [changelog](CHANGELOG.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks to run and the
SQL\*Plus and AWR traps this code base works around. Security issues: see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Bundled third-party files keep their own licenses: Apache
ECharts (Apache-2.0, `vendor/echarts-LICENSE.txt`) and the Geist fonts
(SIL OFL 1.1, `vendor/fonts/`). Running the toolkit needs an Oracle Database
with the Diagnostic and Tuning Pack licences, which this project does not
provide.

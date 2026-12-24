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
<img src="docs/assets/shot_page.jpg" alt="The top of a report. The verdict reads: Physical reads 5.4 times normal, most of it on ORDERS_APP.ORDER_LINES; DB time up 79.7%, mostly wait. Likely source: a statement that ran with a new plan after Release 4.2.">
</picture>
</a>

[Open the demo report](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer.html)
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

The demo database got slower two days after a release. Reading its report from
the top:

**1. The verdict says what happened.** Physical reads are 5.4 times normal, most
of them on one table, and DB time is up 79.7%. The bar shows where the 9
extra active sessions went: 70% to user I/O, 15% to CPU, 10% to the network.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_verdict_dark.jpg">
<img src="docs/assets/shot_verdict.jpg" alt="Verdict sentence, likely source, a bar splitting the extra DB time by wait class, and counts: 5 findings, 1 plan change, 4 parameters differ, 30 metrics normal.">
</picture>

**2. Each finding brings its evidence.** One card per problem, with twelve weeks
of the same hour as bars and the segment, file, statement and wait events
behind the change. It also says what the pattern usually means and gives you a
read-only query for the next step.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_io_dark.jpg">
<img src="docs/assets/shot_io.jpg" alt="Finding card: Physical reads 5.4 times normal, 22.24 k per second against a normal range of 3,003 to 5,284, with the segment, file, SQL and two wait events behind it.">
</picture>

**3. What changed around it is on the same page.** The statement behind the reads
switched plans after Release 4.2 and went from 38 to 700 buffer gets per
execution while returning the same number of rows.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_plan_dark.jpg">
<img src="docs/assets/shot_plan.jpg" alt="Plan change card: statement 7k2m9dx4qp1zb, new plan after Release 4.2, elapsed 7 h 45 m against a normal 1 h 36 m to 2 h 6 m, with the old and new plan hash on a step line.">
</picture>

**4. The Timeline lines every window up.** Load, waits, segments, SQL and
parameters, one column per week, release flags on top. Click a date to compare
against that week instead.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot_timeline_dark.jpg">
<img src="docs/assets/shot_timeline.jpg" alt="Timeline view: thirteen weekly windows as columns, release flags on the ruler, rows for active sessions, DB time, CPU, reads.">
</picture>

Behind these views, *All sections* holds the full tables: load profile, time
model, system metrics, foreground and background waits, Top SQL, SQL Monitor,
segments, files, host and memory, and parameters.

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
scored without them. The browser recomputes the verdict, the cards and every
table in a second or two. *Copy link* keeps the comparison, so a colleague
with the same file sees what you see.

## Questions it answers

| You ask | The report has |
|---|---|
| Is the database slower than usual, or does it only feel slow? | A verdict, and a DB time bar for every compared window |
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

# A file that needs no network at all, zipped for the ticket
ECHARTS=vendor/echarts.min.js ARCHIVE=zip ./run_awr_trend.sh user/pw@svc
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

The optional [web server](server/README.md) runs the fleet on a schedule and
keeps the history. For other schedulers, a `REPORT=classic` report carries its
[findings as JSON](REFERENCE.md#machine-readable-result).

## What it does to your database

It reads. The report issues `SELECT` statements against `DBA_HIST_*` views and a
few instance views: no DDL, no DML, no scratch schema. That also makes it safe on
an open physical standby. One script can write, and only if you call it yourself:
[`side/create_weekly_baselines.sql`](side/create_weekly_baselines.sql) creates
AWR baselines.

The tool does not send your data anywhere. By default some detail charts load
their library from a public CDN when you open the page; the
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

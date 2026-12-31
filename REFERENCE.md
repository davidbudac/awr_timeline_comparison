# Reference

Every option, grant, view and file of AWR Timeline Comparison. New here? The
[README](README.md) shows what the tool does, and the
[first-report guide](https://davidbudac.github.io/awr_timeline_comparison/start.html)
takes you from the download to reading a report. Ready-to-paste commands are in
the [cheat sheet](CHEATSHEET.md).

- [Grants](#grants)
- [Run](#run)
  - [Pick the comparison in the page](#pick-the-comparison-in-the-page)
  - [Timeline markers (milestones)](#timeline-markers-milestones)
  - [Day profile (which hour of the day changed?)](#day-profile-which-hour-of-the-day-changed)
  - [Offline / self-contained report](#offline--self-contained-report)
  - [Archive the output (zip)](#archive-the-output-zip)
  - [Which AWR history is read](#which-awr-history-is-read)
- [Read the report](#read-the-report)
  - [The classic page](#the-classic-page)
  - [Summary](#summary)
  - [Machine-readable result](#machine-readable-result)
  - [Timeline](#timeline)
  - [All sections](#all-sections)
  - [Diagnostic views](#diagnostic-views)
  - [The navigation rail & dark mode](#the-navigation-rail--dark-mode)
  - [Report designs (DESIGN)](#report-designs-design)
  - [Per-metric policy: direction and floors](#per-metric-policy-direction-and-floors)
- [Fleet report (many databases)](#fleet-report-many-databases)
- [AWR Fleet Server (hosted scheduler + web UI)](#awr-fleet-server-hosted-scheduler--web-ui)
- [Does it write to the database?](#does-it-write-to-the-database)
- [Side script: weekly AWR baselines (optional)](#side-script-weekly-awr-baselines-optional)
- [File layout](#file-layout)
- [Caveats](#caveats)

## Grants

Nothing to install in the database. Connect as a user (typically DBA)
that can read the AWR views listed below. `./run_awr_trend.sh --check
<connect>` tests them all and prints a `GRANT` line for each one missing.

Required grants (already covered by the `DBA` role, or for a dedicated
analyst user, granted `AS SYSDBA`; the `DBA` role can read these views but not
grant them):

```sql
GRANT SELECT ON DBA_HIST_SNAPSHOT            TO <user>;
GRANT SELECT ON DBA_HIST_SYSSTAT             TO <user>;
GRANT SELECT ON DBA_HIST_SYS_TIME_MODEL      TO <user>;
GRANT SELECT ON DBA_HIST_SYSTEM_EVENT        TO <user>;
GRANT SELECT ON DBA_HIST_BG_EVENT_SUMMARY    TO <user>;
GRANT SELECT ON DBA_HIST_SYSMETRIC_SUMMARY   TO <user>;
GRANT SELECT ON DBA_HIST_SQLSTAT             TO <user>;
GRANT SELECT ON DBA_HIST_SQLTEXT             TO <user>;
GRANT SELECT ON DBA_HIST_SEG_STAT            TO <user>;
GRANT SELECT ON DBA_HIST_SEG_STAT_OBJ        TO <user>;
GRANT SELECT ON DBA_HIST_FILESTATXS          TO <user>;
GRANT SELECT ON DBA_HIST_TEMPSTATXS          TO <user>;
GRANT SELECT ON DBA_HIST_IOSTAT_FILETYPE     TO <user>;
GRANT SELECT ON DBA_HIST_ACTIVE_SESS_HISTORY TO <user>;
GRANT SELECT ON DBA_HIST_PARAMETER           TO <user>;
-- SQL Monitor section, verdict pills and fleet band. Still needed with
-- SQLMON=N: the verdict's PL/SQL names the view at compile time.
GRANT SELECT ON DBA_HIST_REPORTS             TO <user>;
GRANT SELECT ON V_$DATABASE                  TO <user>;
GRANT SELECT ON V_$INSTANCE                  TO <user>;
-- Optional: without them the report still runs, and the section shows a
-- one-line "needs SELECT on ..." note instead of its numbers.
GRANT SELECT ON DBA_HIST_EVENT_HISTOGRAM     TO <user>;  -- Wait latency histograms
GRANT SELECT ON DBA_HIST_SERVICE_NAME        TO <user>;  -- Who added the load: service names
GRANT SELECT ON DBA_HIST_PDB_INSTANCE        TO <user>;  -- Who added the load: PDB names
GRANT SELECT ON DBA_HIST_OSSTAT              TO <user>;  -- Host and memory: host CPU, load, paging
GRANT SELECT ON DBA_HIST_PGASTAT             TO <user>;  -- Host and memory: PGA allocated, over-allocations
GRANT SELECT ON DBA_HIST_MEM_DYNAMIC_COMP    TO <user>;  -- Host and memory: buffer cache, shared / large pool
GRANT SELECT ON DBA_HIST_MEMORY_RESIZE_OPS   TO <user>;  -- Host and memory: SGA resize operations
GRANT SELECT ON DBA_HIST_UNDOSTAT            TO <user>;  -- Host and memory: undo, ORA-01555
-- Not read by the report: only for running the plan-change card's copyable
-- "Next step" query (DBMS_XPLAN.DISPLAY_AWR of the old and the new plan).
GRANT SELECT ON DBA_HIST_SQL_PLAN            TO <user>;
-- Only if you use side/create_weekly_baselines.sql (optional, writes baselines):
GRANT EXECUTE ON DBMS_WORKLOAD_REPOSITORY    TO <user>;
```

**A dedicated user in a CDB root also needs `CONTAINER_DATA`.** Without it the
views return only the root's own rows, and no error says so: PDB activity is
missing from ASH, Top SQL and segment I/O. Run this in the root, for a common
user:

```sql
ALTER USER <user> SET CONTAINER_DATA = ALL CONTAINER = CURRENT;
```

A user in a PDB or a non-CDB does not need it, nor does `SYS`.

## Run

`./run_awr_trend.sh user/pw@svc` covers the usual case. Three ways in need no
argument list:

```bash
./run_awr_trend.sh                      # guided start: pick a question
./run_awr_trend.sh --check user/pw@svc  # test the connection, grants and AWR history
./run_awr_trend.sh --configure          # every option, one prompt each (-c, -i)
```

**Guided start** (no arguments, at a terminal) turns a question ("What did a
release change?") into a command, shows it, and offers to run or edit it.

**`--check [target_end]`** runs `SELECT`s only and takes a few seconds. It
reports the version, `control_management_pack_access`, every required and
optional view (with the `GRANT` lines for the missing ones), how much AWR
history there is, and how many prior windows a weekly, daily and hourly
comparison would have, counted with the report's own rules. It ends with the
command to start with. Exit status 0 = ready, 1 = something to fix first,
2 = bad usage. In pure SQL\*Plus: `@sql/defaults.sql`, then
`@sql/check/main.sql`.

**`--configure`** walks through every option with a default and a check for
each, then prints *both* the `./run_awr_trend.sh` command and the equivalent
pure-SQL\*Plus block, and offers to run the report.

After a run the wrapper prints the report's verdict, its finding count and how
many prior windows were usable.

Or pass positional arguments to the shell wrapper (it sets all substitution vars for you):

```bash
./run_awr_trend.sh user/pw@svc '2026-04-15 09:00' 1 4 10 0      # explicit weekly
./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 h                # last 4 hours straight back
./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w simple         # lean triage report
./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w simple Y       # simple + progress markers on stdout
./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w comprehensive N my_markers.sql  # annotate timelines with milestones
./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w comprehensive Y '' 7  # + Day profile: each hour of the last 24 h vs the 7 prior days
MARKERS='2026-06-10 09:00|Release 2.0' ./run_awr_trend.sh user/pw@svc  # file-free inline markers
ECHARTS=vendor/echarts.min.js REPORT=classic ./run_awr_trend.sh user/pw@svc  # chart library in the file (tidy needs none)
ARCHIVE=zip ./run_awr_trend.sh user/pw@svc                             # also zip the finished report
SQLMON=N ./run_awr_trend.sh user/pw@svc                                # skip SQL Monitor (slow DBA_HIST_REPORTS reads)
DESIGN=dashboard ./run_awr_trend.sh user/pw@svc                        # another look: tidy (default) / classic / quiet / dashboard
REPORT=classic ./run_awr_trend.sh user/pw@svc                          # one fixed comparison, scored in the database
```

Arguments: `connect_string [target_end [win_hours [weeks_back [top_n [inst_num [step [step_unit [template [debug [marker_file [profile_days]]]]]]]]]]]`

Plus two environment variables: `MARKERS` for file-free inline timeline
markers (see "Timeline markers" below), and `ECHARTS` to control where the
chart library loads from / make the report self-contained (see "Offline /
self-contained report" below).

| Arg          | Default          | Meaning                                             |
|--------------|------------------|-----------------------------------------------------|
| `target_end` | `AUTO`           | Window end — `AUTO` = prior full hour, or `'YYYY-MM-DD HH24:MI'` |
| `win_hours`  | `1`              | Length of each compared window, in hours            |
| `weeks_back` | `4`              | Number of prior windows to compare against (the name is historical; it's just the count) |
| `top_n`      | `10`             | Top-N rows per ranking in Top SQL / waits           |
| `inst_num`   | `0`              | RAC: `0` = aggregate across all instances; `>0` = filter to that instance |
| `step`       | `1`              | Cadence count between adjacent windows              |
| `step_unit`  | `w`              | Cadence unit: `h` (hours), `d` (days), `w` (weeks)  |
| `template`   | `comprehensive`  | Metric + wait-event set: `comprehensive` (full curated lists), `simple` (triage-friendly subset), or `dev` (application-developer view) |
| `debug`      | `Y`              | `Y` (or `YES/1/ON/TRUE/T`, case-insensitive; the default) prints one-line, millisecond-timestamped progress markers to stdout as each section begins — useful when a slow section makes the run look hung. Pass any other value (e.g. `N`) to silence them. Markers go to stdout only; the HTML report is byte-identical to a `debug=N` run |
| `marker_file`| *(empty)*        | Optional path to a timeline-marker config file (milestones drawn as vertical dashed lines on the dated charts). Empty = no markers. See "Timeline markers" below |
| `profile_days`| `0`             | Optional **Day profile** section: `N > 0` scores **each hour of the 24 h ending at `target_end`** against the same hour-of-day on the N prior days (1-day cadence, independent of `step`/`step_unit`) — an hour-of-day × metric heatmap, a per-metric line vs its prior-day band, and a 24-row table — so you can see *which hour of the day* changed. `0` = off (report byte-identical). z-scores need `N ≥ 3`. See "Day profile" below |
| `MARKERS` *(env var)* | *(empty)* | File-free alternative to `marker_file`: inline `WHEN\|LABEL` milestones joined by `;;`. `marker_file` wins when both are set. See "Timeline markers" below |
| `ECHARTS` *(env var)* | *(empty)* | Where the ECharts chart library loads from; the default look, tidy, does not use it. Empty = public CDN (`cdn.jsdelivr.net`). An `http(s)` URL = used as-is (internal mirror). A local file path = inlined into the report for a single self-contained, offline-capable HTML file. See "Offline / self-contained report" below |
| `ARCHIVE` *(env var)* | *(empty)* | Also zip/tar the finished report. Empty/`0`/`N`/`no`/`off` = disabled. `1`/`Y`/`yes`/`on`/`auto` = auto-pick zip, else tar+gzip, else plain tar. `zip`/`tgz`/`tar` force that format. See "Archive the output (zip)" below |
| `SQLMON` *(env var)* / `sqlmon` *(DEFINE)* | `Y` | `N`/`no`/`0`/`off` skips the SQL Monitor section (18) and the verdict's SQL Monitor pills, so `DBA_HIST_REPORTS` is never read (its XML parsing can take minutes on a busy DB). The About line notes the skip |
| `DBIDS` *(env var)* / `dbids` *(DEFINE)* | *(empty)* | Which AWR DBID(s) to read, one or a comma list. Empty = chosen from the data. See "Which AWR history is read" below |
| `REPORT`, `HISTORY_DAYS` *(env vars)* | `explorer`, `58` | `explorer` loads that many days of AWR and compares in the page; the arguments above only set what it opens on. `REPORT=classic` writes one fixed comparison. See "Pick the comparison in the page" below |
| `DESIGN` *(env var)* / `design` *(DEFINE)* | `tidy`; `classic` with `REPORT=classic` | The report's look; presentation only, every number is in all of them. `tidy` (`REPORT=explorer` only) = one quiet page of rows: what moved, with every change on one shared scale; the rest is a name and a value; each row opens to its evidence. `classic` = a rail, finding cards and three views. `quiet` = the same layout in a neutral, shadcn-like skin (zinc greys, the Geist typeface embedded, hairline borders, release flags without boxes, severity as a dot). `dashboard` = that skin plus a scan-first Summary: the verdict and KPI cards on top, the Activity charts one at a time (or both), every moved metric as a row you open in place with "What changed around it" beside the table, and a Ctrl+K "Jump to" palette instead of the left rail. An unknown name aborts the run. See "Report designs" below |

`step` × `step_unit` defines the gap between adjacent comparison
windows. `step=1, step_unit=w` (the default) reproduces the original
"same hour-of-week, N prior weeks" behaviour. `step=1, step_unit=h`
gives the last `weeks_back+1` consecutive 1-hour windows. `step=2,
step_unit=d` runs every-other-day.

`template` picks which set of metrics and wait events the report renders.
`comprehensive` is the full pre-template content (27 SYSSTAT load stats,
23 SYSMETRIC metrics, all wait events ranked by time). `simple` is a
triage-friendly subset (9 load stats, 8 metrics, ~10 wait events) for a
quick glance. `dev` is an application-developer's view (17 load stats,
13 metrics, 14 wait events) that focuses on what the application drives —
transaction throughput, query work, cursor/parse behaviour, sorts,
SQL*Net chattiness, response time, and app-caused contention waits — and
omits host/OS and storage-engine internals. To add your own template, drop a directory under
`sql/lib/templates/<name>/` with three files
(`sysstat_load_targets.sql`, `sysmetric_targets.sql`,
`wait_event_targets.sql`) and extend the whitelist in `awr_trend.sql`
(and in `awr_explorer.sql`).
See [CHEATSHEET.md](CHEATSHEET.md) for ready-to-paste recipes.

### Pick the comparison in the page

```bash
./run_awr_trend.sh user/pw@svc                    # the default, REPORT=explorer
REPORT=classic ./run_awr_trend.sh user/pw@svc     # one comparison, fixed by the arguments
```

The default run writes `reports/awr_explorer_….html`: the report with a
**Compare** panel on top. The script compares nothing. It loads the last 58
days of AWR into the page, one row per snapshot interval, and the page does the
comparing and the scoring. You choose the Current window and its baseline
there, as often as you like, without going back to the database.
[Live example](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer.html).

- **Change**, in the pill with the Current window, opens the panel; **Done**
  closes it. Its presets: the current hour against the last 4 weeks (how the
  page opens) or 8 weeks, the entire last day against the last 8 weeks, the
  current hour against each of the last 28 days, the last day against each of
  the last 14, and the current hour against the 24 before it. A shorter
  history gets presets that fit it. Any other end, length, cadence and number
  of windows can be typed in, or click the history chart to move Current.
- **Leave out** a day, a week, a weekday or a single window, and the baseline
  is scored without it. A window with an instance restart, a DBID change or
  no snapshot at its edges is skipped by itself, and says why.
- **Copy link** opens the file on the same comparison, exclusions included.
- Rows per table and the day profile can be changed there too.

A change recomputes the whole report in a second or two.

`REPORT=classic` writes `reports/awr_trend_….html` instead: the same report for
one comparison, scored in the database. Same sections, policy table, floors and
findings, in the [classic look](#the-classic-page). Take it for a smaller file, or when a script reads the findings
from the HTML (see "Machine-readable result" below).

| Setting | Default | Meaning |
|---------|---------|---------|
| `REPORT` *(env var)* | `explorer` | `explorer` or `classic` |
| `HISTORY_DAYS` *(env var)* / `history_days` *(DEFINE)* | `58` | Days of AWR to load, 8 weeks and 2 days. Stretched when the arguments ask for more; AWR retention decides what is there |
| `explorer_sql` *(DEFINE)* | `0` | `0` loads every statement AWR holds. `30` keeps only those among the 30 biggest of some snapshot (by elapsed, CPU, gets, reads or executions, in total or per execution), for a smaller file |

Every positional argument is optional and only sets what the page opens on:
`./run_awr_trend.sh user/pw@svc '2026-04-15 09:00' 2 8` opens
on 07:00 to 09:00 against the 8 weeks before. All other settings (`DESIGN`,
`ECHARTS`, `profile_days`, `template`, `DBIDS`, `SQLMON`, `ARCHIVE`, markers)
work in both reports. In SQL\*Plus, `@awr_explorer.sql` is this report and
`@awr_trend.sql` the classic one.

Good to know:

- The file is bigger than the classic one, about 2 to 7 MB for 8 weeks. Both
  need a browser from 2023 or newer with JavaScript on.
- The plan history chart of a statement covers the loaded days. Its table and
  "first seen" cover the whole AWR retention.
- ASH samples are loaded per minute, so a window that starts between two
  minutes can count a sample in the neighbouring window.

### Timeline markers (milestones)

`marker_file` lets you annotate the dated charts with your own milestones
— a patch, an index rebuild, a stats gather, an incident, a release — so a
spike or dip lines up visually with a known change. It's **optional**: no
`marker_file` means no markers and no change to the report.

The config file lists one milestone per line — a datetime (`YYYY-MM-DD
HH24:MI`, 24-hour clock) and a label. Copy
[`markers.example.sql`](markers.example.sql) and edit:

```sql
-- my_markers.sql
@@sql/lib/marker '2026-04-20 14:00' 'Applied patch 19.22'
@@sql/lib/marker '2026-05-01 02:00' 'Index rebuild on SALES'
@@sql/lib/marker '2026-05-10 09:30' 'Optimizer stats gather'
```

Then pass its path as the `marker_file` argument (wrapper) or
`DEFINE marker_file = 'my_markers.sql'` (pure SQL\*Plus). Markers appear on
every dated chart: the Activity charts (in every view), the
Timeline's window grid ruler (drawn inline, offline too), the finding cards' window bars and
the per-SQL ASH cards.

**File-free markers** — if you'd rather not keep a file on disk, pass the
same milestones inline. Each is `WHEN|LABEL`, joined by `;;`:

```sh
MARKERS='2026-04-20 14:00|Applied patch 19.22;;2026-05-01 02:00|Index rebuild' \
    ./run_awr_trend.sh user/pw@svc
```

or on the pure-SQL\*Plus path, `DEFINE markers = '2026-04-20 14:00|Applied
patch 19.22;;…'`. The inline form renders identical markers, but a label
there must avoid a straight single quote, `|`, `;;` and `~` — use a
`marker_file` for labels that need those. `marker_file` wins when both are
set. The [configurator](docs/configurator.html) builds either form for you.

Notes:

- Keep the path exactly `@@sql/lib/marker` even if your config lives
  elsewhere — SQL\*Plus resolves nested `@@` paths from the project root.
- A marker outside a given chart's time span is silently dropped for that
  chart; markers snap to the nearest data point on the chart's axis.
- A malformed datetime is skipped (it becomes an HTML comment) rather than
  failing the run. Labels containing a single quote must double it
  (`'Bob''s change'`).
- In the classic looks with the ECharts CDN blocked, markers still draw on the Timeline view and
  the window bars (inline SVG) but not on the ECharts charts; the tables'
  micro strips never carry them.

Pure SQL\*Plus (no bash) — you must pre-DEFINE the variables or load the
canonical defaults first:

```sql
SQL> @sql/defaults.sql
SQL> @awr_explorer.sql                       -- or @awr_trend.sql, one fixed comparison
-- or, to customize one-off:
SQL> DEFINE target_end = '2026-04-15 09:00'
SQL> DEFINE win_hours  = 2
SQL> DEFINE weeks_back = 6
SQL> DEFINE top_n      = 20
SQL> DEFINE inst_num   = 1
SQL> DEFINE step       = 1
SQL> DEFINE step_unit  = 'w'
SQL> DEFINE template   = 'comprehensive'
SQL> DEFINE debug      = 'N'
SQL> DEFINE marker_file = 'my_markers.sql'   -- optional; '' for none
SQL> DEFINE profile_days = 7                 -- optional Day profile; 0 = off
SQL> DEFINE markers     = ''                 -- optional file-free markers; '' for none
SQL> @awr_trend.sql
```

Output: `reports/awr_explorer_<DB>_<DBID>_<YYYYMMDDHH24MI>_run<run_id>.html`,
or `awr_trend_…` for the classic report. Open it in a browser. The report is
self-contained: one HTML file with its styles, scripts and data. The default
look needs no network. The classic looks load the library for their larger
charts from `cdn.jsdelivr.net` and still show every table without it; see
"Offline / self-contained report" below.

### Day profile (which hour of the day changed?)

The compared windows above answer "is *this* hour unusual?". Pass a
`profile_days` (12th positional, or `DEFINE profile_days = N`) and the report
grows a **Day profile** section that scores **every hour of the 24 h ending
at `target_end`** against the same hour-of-day on the N prior days — a
1-day cadence that is independent of `step`/`step_unit`, so it combines
freely with a weekly or hourly main comparison:

```sh
./run_awr_trend.sh user/pw@svc AUTO 1 4 10 0 1 w comprehensive Y '' 7
```

You get a signed-z heatmap (hour × metric; red = above the prior days, blue
= below, hover for current / mean / σ / n / %Δ), a per-metric line chart
(current day against the prior-day mean with a μ ± 2σ band and the
individual prior days as faint lines), picked from a row of buttons, one per
metric, each with a severity dot, its large / moderate hour counts and its
largest z (so the unusual ones stand out); the arrow keys cycle them, and a
heatmap row label or cell switches too (a cell also jumps to that hour's
row), and a 24-row table that also serves as the
offline fallback. Nine per-second rates come from `DBA_HIST_SYSSTAT`
snapshot deltas (DB time and DB CPU as average active sessions / CPUs busy,
user calls, executions, logical and physical reads, physical writes, redo
bytes, commits) — restart-guarded, summed across RAC instances, and blank
(not 0) for any hour covered by less than 30 minutes of snapshots (2-hour
snapshot intervals, gaps). Scoring is the Findings summary's rule set:
`|z| > 3` large, `|z| > 2` moderate, at least 3 prior values required, so
`profile_days ≥ 3` is the useful minimum (7 or 14 are good defaults).
`profile_days = 0` (the default) leaves the report byte-identical. The fleet
console has the same feature as a per-DB heatmap band via
`FLEET_PROFILE_DAYS` (see below).

### Offline / self-contained report

The default look, tidy, draws every chart itself and never reaches the
network; `ECHARTS` changes nothing in it. In the other looks and in
`REPORT=classic` one thing does: the Apache
ECharts library that draws the larger All-sections charts (wait stacked
bars, top-SQL bump chart, per-SQL ASH cards, I/O trends, SQL Monitor
scatter). The Summary and Timeline views — finding
cards, window bars, band glyphs, micro strips, the Activity charts
— are inline SVG/CSS and never need it. When the CDN is blocked the report
still opens and every table renders; an amber "Charts hidden" banner
explains why. To make such a report render its charts with **no network at
all**, set the `ECHARTS` environment variable (wrapper) or the `echarts`
substitution variable (pure SQL\*Plus):

```bash
# 1. Self-contained single file — inline a local ECharts into the report:
ECHARTS=vendor/echarts.min.js REPORT=classic ./run_awr_trend.sh user/pw@svc
#    The wrapper splices the file's bytes into the finished HTML, so the
#    one .html opens and charts offline with nothing else alongside it.

# 2. Internal mirror — point the <script src> at your own host (no inlining):
ECHARTS=https://artifacts.corp.example/echarts@5/echarts.min.js \
    REPORT=classic ./run_awr_trend.sh user/pw@svc
```

| `echarts` value | What happens |
|-----------------|--------------|
| *(empty, default)* | Loads ECharts from the public CDN. Unchanged behaviour |
| an `http(s)` URL | Used verbatim as the `<script src>` — an internal mirror on an air-gapped network. Works on the pure-SQL\*Plus path too |
| a local file path | The wrapper **inlines** the file into the report → a single self-contained, offline-capable HTML file |

A copy of `echarts.min.js` (Apache-2.0, v5.6.0) **ships in this repo** under
`vendor/`, so `ECHARTS=vendor/echarts.min.js` works out of a fresh clone with
no internet — ideal for air-gapped hosts. You can also point `ECHARTS` at any
other copy you keep elsewhere. See `vendor/README.md` for provenance and how to
bump the pinned version.

Notes:
- The inlining step lives in the `run_awr_trend.sh` wrapper. On the pure
  SQL\*Plus path a local file path is emitted as a `<script src>` (not
  inlined), so for a truly single self-contained file use the wrapper, or
  set `echarts` to an `http(s)` mirror URL. The configurator's printed
  SQL\*Plus block flags this with an `# NB:` note.
- The inlined file is read as-is; pin a version you trust. This toolkit is
  tested against ECharts 5.
- This adds about 0.4 MB to each generated report (the library is compressed in
  the file; without `gzip` on the machine it goes in as it is, 1 MB).

### Archive the output (zip)

Both wrappers can package the finished output into a single archive
alongside it, via `ARCHIVE` (single-DB) / `FLEET_ARCHIVE` (fleet) — off by
default, so behaviour is unchanged unless you opt in:

```bash
ARCHIVE=zip ./run_awr_trend.sh user/pw@svc                 # reports/awr_trend_..._run<id>.zip
FLEET_ARCHIVE=auto ./run_awr_fleet.sh fleet.conf            # reports/awr_fleet_<ts>_run<id>.zip
```

| Value | Meaning |
|-------|---------|
| *(empty)*, `0`, `N`, `no`, `off` | Disabled (default) |
| `1`, `Y`, `yes`, `on`, `auto` | Auto-pick: `zip` if it's on `PATH`, else `tar`+`gzip` (`.tar.gz`), else plain `tar` (`.tar`) — a one-line note on stderr explains any fallback |
| `zip` | Force zip; errors out if `zip` isn't on `PATH` |
| `tgz` | Force `tar` piped through `gzip` (`.tar.gz`); errors out if `gzip` isn't on `PATH` |
| `tar` | Force a plain, uncompressed `tar` |

What goes in the archive differs by wrapper, since the two reports are
shaped differently:
- **Single-DB (`ARCHIVE`)** — the archive holds just the one finished
  `.html` report (after any `ECHARTS` inlining), as the archive's only,
  bare-filename entry: `reports/<report-basename>.<zip|tar.gz|tar>`.
- **Fleet (`FLEET_ARCHIVE`)** — the archive holds the **entire per-run
  output folder** (`reports/awr_fleet_<ts>_run<id>/`, i.e. `index.html`
  plus every `detail_<alias>.html`), with that folder itself as the
  archive's single top-level entry, so unzipping reproduces the folder
  intact: `reports/awr_fleet_<ts>_run<id>.<zip|tar.gz|tar>`. It's applied
  both after a live run and after `./run_awr_fleet.sh --assemble
  <workdir>`. The `fleet_work_<id>/` extract workdir is never included.

A pre-existing archive of the same name is overwritten. Archiving is applied
last — after the report is already written successfully — so a failure to
archive never destroys the report itself; it prints a `warning:` on stderr
and the wrapper exits `4` instead of `0` (documented in each script's
`--help`/usage text) so automation can tell the difference.

**AIX note:** AIX's bundled `tar` has no compression flag at all (no `-z`),
so this toolkit never shells out to it — `tgz` always pipes plain `tar`
through a separate `gzip` process instead. `zip` on AIX comes from the AIX
Toolbox for Linux Applications; when it isn't installed, `ARCHIVE=auto` /
`FLEET_ARCHIVE=auto` quietly falls back to `tgz`, then to plain `tar` if
even `gzip` is missing.

### Which AWR history is read

AWR rows are filed by DBID, and one container can see more than one:

- **One after the other.** A non-CDB plugged in as a PDB keeps its older
  snapshots under the old DBID. The report reads all of them, so the history
  is continuous.
- **At the same time.** A PDB with snapshots of its own also sees the CDB
  root's for the same period. The report never mixes the two. It uses the
  PDB's own when it is up to date, covers the Current window and has at least
  3 prior windows (or as many as the root's); otherwise the one that covers
  the most windows. A note under the verdict says which one was read.

The PDB's own history is preferred because the root's is partial inside a PDB:
it has snapshots, SQL and ASH, but no `DBA_HIST_SYSSTAT`, `_SYSTEM_EVENT` or
`_SYS_TIME_MODEL` rows, so the load profile and foreground waits stay empty. A
PDB collects its own when `awr_pdb_autoflush_enabled` is `TRUE` and it has a
snapshot interval.

See what your container has:

```sql
SELECT dbid, COUNT(*) snaps, MIN(end_interval_time), MAX(end_interval_time)
FROM   dba_hist_snapshot GROUP BY dbid;
```

To choose yourself: `DBIDS=3730626044 ./run_awr_trend.sh user/pw@pdb`, or
`DEFINE dbids = '3730626044'` in SQL\*Plus. The fleet report always chooses by
itself.

## Read the report

The page that opens by default (the **tidy** look) reads from the top:

- **The answer.** One sentence with the biggest change, then whether the load
  itself changed and the likely source. A note follows when the baseline is thin
  or some windows were skipped.
- **What changed**, beside it. Plans and parameters that differ between the
  windows, with the release before the change.
- **The curve**: the active sessions of the whole history in the file, by wait
  class or by event, with the releases. A mark under an hour says that its DB
  time is not normal under the comparison you picked (orange moderate, red
  large). Drag along the curve to check another hour; the page follows when you
  let go. The compared windows stand below it: click one to compare every row
  with it, click it again to go back, or leave it out of the baseline. Beside
  them each wait class before and now. The buttons above jump to places worth a
  look (the first hour that was off after a release, the busiest hour, the
  whole day before), change the cadence (weeks, days or hours), and *Play* goes
  through a release hour by hour. `[` and `]` step one window back and forward,
  as do the arrows at the top of the page.
- **Active sessions** over the compared weeks: the Activity charts of the
  classic report, with the same colours and the same handling. Drag to zoom,
  double-click to go back; point at a name to see its class alone, click it to
  hide it; click a window to pin it. *Windows side by side* and *Show by wait
  event* are above the chart. Beside it two bars, before (the mean of the
  earlier windows, or the pinned window) and now, name every wait class with
  its value.
- **The panel beside the lists** shows the row you point at: its value in every
  window, its last 7 days, and the three questions of the scoring rule (far
  from usual, big enough to matter, enough windows to judge).
- **What moved.** One row per finding, ordered by the active sessions it added.
  It opens to its evidence (the statement, segment, file and waits behind it),
  what the pattern usually means, a read-only query for the next step, its last
  7 days and its value in every window.
- **Waits, Statements, Segments and files, Load and metrics.** Everything the
  report compared. What moved or is new has a row, at most 8 to a list; what
  moved beyond that, and what improved, is a name, a value and its change; the
  others are a name and a value, four to a line, the long tail behind a *Show*
  button. On the right of a wait or a statement stands why: more waits or longer
  ones, more runs or slower ones. The lists above each block choose what is
  ranked and by what: statements by elapsed time, CPU, gets, reads or
  executions, in total or per run, also grouped by schema, module or action.
- **Diagnosis.** A question that has something to say shows its answer and a
  chart, the others one line. A click opens the tables behind it: see
  [Diagnostic views](#diagnostic-views).
- **How this is compared.** How to read the page, the snapshots behind each
  window and the AWR view behind each figure.

**One row, one scale.** *Usual* is the mean of the earlier windows, *Now* the
current window. The line marked *usual* is that mean; each doubling is the same
distance from it, on every row, so a longer line is a bigger change. The pale
block is the normal range, the mean plus and minus 2 standard deviations. Red
means moved (moderate or large, see [the policy](#per-metric-policy-direction-and-floors)),
green moved in the good direction, grey inside the range or too small to matter.
The bars on the right of *What moved* share one scale too: active sessions
added, the full width is the rise in DB time.

**Last 7 days**, in an opened row: what the figure did hour by hour up to the
end of the current window (the compared hours when the windows are less than a
day apart). The coloured edge on the right is the current window, a line is a
release. Each trace starts at zero and has its own scale; a rare spike is cut
off at the top.

**Timeline**, the second view, shows the same rows with one column per window
and the releases between them.

**Search** (press `/`) finds any event, statement, segment, file, metric or
parameter. **Copy summary** copies the findings as Markdown for a ticket.
**Change** picks [another comparison](#pick-the-comparison-in-the-page). The page
stays where it is and its rows move to their new places; with *reduce motion*
set in the system nothing moves. An address can open one row: `report.html#s-<sql_id>`, `#c-<sql_id>` for its plan,
`#d-who`, `#view=timeline`. The page needs JavaScript and a screen about
1280 px wide or more.

### The classic page

`DESIGN=classic`, `quiet` or `dashboard`, and every `REPORT=classic` file, show
the same numbers as finding cards, sections and three views. The rest of this
chapter, up to [Report designs](#report-designs-design), describes that page.

A sticky **top bar** names the database and the **Current** window ("vs N
prior windows, every 1w") and carries the view switch, **Copy summary**
(the verdict, the findings and what changed around them as Markdown, for
a ticket or a chat) and the dark-mode toggle. The report has three views
of the same numbers:

- **Summary** (the default) — the answer first.
- **Timeline** — every compared window side by side, oldest first.
- **All sections** — every table and chart of the report, in full.

The top-bar switch remembers your choice in `localStorage`; a link can
force a view with `#view=summary|timeline|all`. Any link to a row in
another view switches to that view, opens whatever folds it and flashes
the row. The page needs JavaScript.

**Activity, whole span** opens the Timeline and All sections views and
follows the verdict in Summary: two stacked charts of ASH active sessions across the whole compared span on one time
axis, **by wait class** and **by wait event** (the 14 busiest events, on
CPU as `CPU`, the rest summed as *Other events*), stacked areas, hourly
(or the sub-hour cadence), the compared windows striped (Current indigo,
pinned amber, skipped grey), release markers on top. Zoom to 6 hours or
less over a compared window and both charts switch to **1-minute detail**
inside the windows (the range label says so; at most 40000 minutes of
windows, the most recent first). Hover for each series' value (the
crosshair shows on both charts), click a legend entry to hide a series,
drag across either chart to zoom both, double-click or **Reset zoom** to
go back, click a window stripe to pin it. **Hover a wait class or event**
(its legend entry, or keyboard focus) to highlight it: it is redrawn from
zero with the y axis fitted to it, the other series faded above, so its
shape over time reads directly; a class also lights its events in the event
chart (and an event its class). Hovering a band in the plot highlights it in
place; click the band, or Shift+click the legend entry, to keep the
highlight; the same again or **Esc** clears it (the next Esc unpins the
window). In Summary the charts open compact: the by-class chart only, a
shorter plot; **Show by wait event** brings back the second chart, and
the choice is remembered in this browser (the dashboard design keeps its
own chart tabs instead). **Windows side by side** (a switch above the
charts; *Full span* is the default) draws the compared windows as
adjacent panels on one y axis, the Current one last. A band carries its
name where it is thick enough over the name's width (up to six a chart).

### Summary

1. **Verdict** — one sentence built from the findings ("DB time up 80%,
   mostly wait: physical I/O", or "Nothing moved beyond its normal range"),
   a **Likely source** line (the plan change, new SQL, or the segment the
   reads landed on) and count pills (findings, with their large /
   moderate split; plan change, parameters that differ, skipped windows,
   metrics normal). A finding is a card: the pill, the Findings header and
   the rail count the same cards. Under it, a bar shows **where the extra
   DB time went**: DB CPU and each wait class above its prior mean, solid
   when a finding is behind it, hatched when it grew but stayed normal.
2. **DB time per window** — one bar per compared window, the Current one
   last and in the accent colour, with its normal range, Δ vs the prior
   mean and the band glyph (below).
3. **Findings** — one **card per family** of metrics that moved (physical
   I/O, DB time, network, commit, parsing, writes and redo, any other wait
   class): the lead metric's value and normal range, its per-window bars,
   up to four evidence rows (the event, segment, file or statement behind
   it, each a link to its table row), the related metrics that moved with
   it, and a "Timeline →" link. The cards are ranked by the DB time they
   added (a chip shows it in AAS and as a share of the DB-time rise). A
   **triage list** above them puts every finding on one line; every card
   but the most important one starts folded (a click, a link or the list
   opens it). A card may carry up to two **pattern tags** (spike, step,
   trend, jump after a release) and a hedged *What this usually means*
   line with a copyable read-only next query.
4. **What changed around it** — a card per **plan change** (elapsed per
   window, the plan-hash step line, per-execution / SQL Monitor / CPU
   evidence) and a **configuration** card (parameters that step between
   windows), placed under the release markers they follow. The plan
   change of the statement behind the Physical I/O card moves right under
   that card.
5. **Checked and normal** — the metrics that stayed in range, the ones
   that moved too little to matter, and the ones that improved, folded to
   one line of counts (open when there is no finding).
6. **Evidence library** — every other section as one line with its
   status ("4 of 14 events moved", "none differ"); click a line to open the
   section in place. Four rows start open only when their status names
   something no finding, plan-change card or verdict note already names:
   Top SQL (the top statement), Foreground waits (the wait classes that
   moved), Who added the load (the value on the DB time card) and Window
   similarity (the Baseline check note); they also start open when the
   report has no finding card, otherwise shut.

**The band glyph** is how every scored row reads: *Normal range* (prior
mean ± 2σ) · a dot on a −4σ … +8σ axis over the shaded ±1σ / ±2σ zones
(filled red = large, amber = moderate, green = improved, hollow = typical)
· the z-score · the change vs the prior mean (`▲ ×4.2` from twice the
mean, else a percentage). The **Trend** cells of the tables are 13-bar
micro strips: one bar per window from zero, the normal zone shaded, Current
last. **About this report** at the end of every view holds the method
notes.

### Machine-readable result

The finding cards are also in the page as data: one
`<script type="application/json" id="awr-findings">` block (schema 1; it is
never executed and nothing in the page reads it), so a scheduler or ticket
system need not scrape the HTML. The rest of the page is compressed in the file;
`python3 tools/unpack_report.py report.html` prints it as plain HTML. Run it with `REPORT=classic`: the default
report computes its findings in the browser, so they are not in the file. It holds `report` (version, run_id,
db_name, dbid, host, target_end, win_hours, step_hours, weeks_back,
valid_prior_windows, template, inst_num), `counts` (cards, large, moderate)
and `cards`, one object per finding card in card order: `id` (the card's
element id), `group`, `label`, `severity` (large / moderate), `domain`,
`metric` (the lead metric), `unit`, `current`, `mean`, `sd` (the lead
metric in its base unit: AAS, B/s, /s, ms, %), `n` (prior windows scored),
`z`, `impact_aas` and `share_pct` (the card's time added above normal and
its share of the DB-time rise; `null` when the card shows none). No finding
card, or too little history, gives `"cards":[]`. Plan-change and
configuration cards are not in schema 1.

```sh
sed -n '/id="awr-findings"/,/<\/script>/p' reports/awr_trend_X.html \
  | sed -e 's/^<script[^>]*>//' -e 's/<\/script>$//' \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["counts"]); [print(c["id"], c["severity"], c["impact_aas"]) for c in d["cards"]]'
```

### Timeline

Under the Activity charts, the **window grid**: one
column per compared window with lanes for activity, the headline and
flagged metrics, waits, the segments / files the reads land on, Top SQL
(◆ plan change, ✚ first seen) and SQL Monitor, and parameter step lines.
Click a date in the ruler (or a window stripe in either Activity chart) to
**pin** that window: every Δ in the grid is re-based against it; `Esc` or
the Current column clears the pin (switching views keeps it). Wait-event
rows are in AAS, like the wait classes. A row whose Current value is far
above its prior windows is drawn cut, so the prior windows stay readable;
a toolbar above the grid shows only the flagged rows or orders the
headline and wait lanes by the size of their change. The Day profile
(with `profile_days > 0`) follows.

### All sections

Every section, full size: Findings (one table per domain with the band
columns), Load profile, System metrics (its last rows show usage the
template does not list elsewhere: transactions, logons, open cursors, block
changes, I/O MB/s, ...; they are not scored), Foreground / Background waits, Top
SQL (seven rankings as tabs, *Biggest change* first, + bump chart + the
per-SQL pool), Top SQL ASH cards, SQL Monitor, Segment I/O, File I/O,
Parameter changes, Windows (begin / end snap ids, skipped windows and why)
and the Day profile.

- **Windows** — restart, a DBID change, a missing snapshot or one more
  than 15 min off the window edge SKIPS a window; it is excluded from the
  baseline and struck through in the Timeline ruler.
- **Findings** — `|z| > 3` large, `|z| > 2` moderate, only when the move
  is material (see the policy below); fewer than 3 valid prior windows =
  "too little history".
- **Top SQL, Segment I/O, File I/O** are **ranked, not scored**: they
  show where the time and I/O went, not whether it is abnormal.
- **SQL Monitor** — persisted SQL Monitor executions per statement, with a
  Plan hash column, errors and DOP downgrades.

### Diagnostic views

Seven views answer the questions the tables leave open. In tidy they are the
questions of *Diagnosis*. In the classic page each is a row of the
Summary's evidence library (one-line answer; open it in place) and a full
section in All sections, next to the table it extends. All are inline SVG /
HTML, so they work offline; each carries a computed **Reads as:** sentence
and a table of its numbers. They explain; none of them adds a finding.

| View | The question it answers |
|---|---|
| **Load vs response time** | More load, or something broken? Every snapshot interval as load against response time, with the normal curve for that load. |
| **Before and after a release** | What moved across a release marker (or any window boundary you pick), against each metric's usual variation. |
| **Wait latency histograms** | Did every wait get a little slower, or did a slow tail appear? The shape behind each top wait's average. Optional grant: `DBA_HIST_EVENT_HISTOGRAM`. |
| **Trend breaks** | *When* did it start? The whole span against its seasonal normal, with a change-point scan that dates the shift and names the nearest release. Also in the Timeline view. |
| **Window similarity** | Are the prior windows a fair picture of normal? A window-by-window similarity matrix, and a what-if that re-scores the report without a window you drop. |
| **Who added the load** | Which service, module, machine, program or user (or PDB) is behind the extra active sessions? Foreground ASH per compared window, the values whose time rose first. Optional grants for names: `DBA_HIST_SERVICE_NAME`, `DBA_HIST_PDB_INSTANCE` (without them: hashes / ids). |
| **Host and memory** | Was the host out of CPU or swapping, and was it this database? Did the buffer cache or the PGA change, any ORA-01555, which statement held the temp space? Host CPU and paging, SGA / PGA sizes and resize operations, undo, and temp / PGA per statement from ASH, per compared window. Optional grants: `DBA_HIST_OSSTAT`, `DBA_HIST_PGASTAT`, `DBA_HIST_MEM_DYNAMIC_COMP`, `DBA_HIST_MEMORY_RESIZE_OPS`, `DBA_HIST_UNDOSTAT` (each block says which it lacks). |

### The navigation rail & dark mode

In **classic** and **quiet**, click a sidebar heading to expand or collapse
its links. The number beside it counts the links in that group. As you
scroll, the sidebar highlights the current section and keeps it in view.
An ↗ marks a link that switches views. On phones, open the ☰ menu to see
the sidebar controls.

- **Find section** searches across groups, including collapsed ones. Press
  `Enter` to open the first match or `Esc` to clear the search.
- **Filter rows** (`⌘K` / `Ctrl+K`, `Esc` to clear) narrows the rows in
  report tables independently of the section search.
- **Back to …** returns to the previous view and reading position after
  following an internal link or using **↑ Top**. This history lasts until
  the page is reloaded.

The Findings link counts large and moderate finding cards. Each card's
link shows its share of the DB-time rise. Use `J` / `K` to jump between
large findings.

The sun/moon button in the top bar toggles **dark mode**. The first load
follows your OS `prefers-color-scheme`; after that your choice is
remembered in `localStorage` and applied before first paint.

Every table supports **click-to-sort** on its column headers; any table
with 4+ rows gets a toolbar for **copying as CSV or Markdown**; hovering a
section heading reveals a `#` permalink; long detail tables collapse their
tail behind a "Show N more rows" link. Click a per-window column header to
highlight that window across every table and chart. None of this needs the
network or a re-run.

### Report designs (`DESIGN`)

The same report comes in four looks, picked when you create it
(`DESIGN=quiet ./run_awr_trend.sh …`, `DEFINE design = 'quiet'` in
SQL\*Plus, or the configurator's Output step). Only the presentation
changes: every number is in all of them, and the Oracle wait-class /
wait-event colours never change.

- **tidy** (default, `REPORT=explorer` only; the wrapper refuses it for the
  classic report): the page described at the start of
  [Read the report](#read-the-report). Light and dark, set in IBM Plex
  (embedded, about 100 KB, SIL OFL, `vendor/fonts/`). It draws every chart
  itself, so `ECHARTS` changes nothing.
- **classic** (default of `REPORT=classic`): the left rail, the finding cards
  and the Summary, Timeline and All sections views described above.
- **quiet**: the classic layout, rail and views in a neutral, shadcn-like
  skin: zinc greys, the Geist / Geist Mono typefaces (embedded, about
  70 KB, SIL OFL, `vendor/fonts/`), one border weight and no shadows,
  sentence-case labels, release flags without boxes, the verdict counts as
  one line, severity as a leading dot in the tables and a single dot +
  count on the rail. The Activity help text sits behind a "How to read"
  button and each table's CSV / Markdown copy behind one `···` menu.
- **dashboard**: the quiet skin plus a scan-first Summary. The verdict and
  one KPI card per finding (plus DB time: value, Δ, per-window bars) come
  first, then the Activity card (by wait class, by wait event, or both),
  then every moved metric as a table row that opens in place (its
  per-window bars, and the finding's evidence on the lead row), with
  Normal / Improved as tabs and "What changed around it" (plan change,
  parameters, releases) beside the table. There is no left rail: `Ctrl+K`
  (or the "Jump to…" button) opens a palette that finds any section,
  finding, metric, event, SQL id, segment, file or parameter row, and can
  filter every table. Timeline and All sections are the same as classic.

Live examples:
[tidy](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer.html),
[classic](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_explorer_classic.html),
[quiet](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_quiet.html),
[dashboard](https://davidbudac.github.io/awr_timeline_comparison/examples/demo_busy_db_dashboard.html).

### Per-metric policy: direction and floors

Every scored name -- each load statistic, each system metric, each wait
class and event -- has its own line in `sql/lib/metric_policy.plsql`
saying which **direction** is bad news (`UP`, `DOWN`, `ANY` or `INFO`)
and how big a move must be to matter (a minimum |%-delta| and a value
floor in the metric's own unit; for waits, a minimum share of the Current
window's wait time). A move in the good direction -- fewer physical reads,
a lower read latency, fewer hard parses -- is tagged **improved** and is
never highlighted, never leads a finding card and never counted in the verdict; a
purely informational counter that moved is **noted**. The file is a plain
one-line-per-metric table meant to be edited: change a floor or a
direction there and every section (verdict, finding cards, findings
tables, DB time strip, wait tables, day profile, likely-source line)
follows. The generated reference
[docs/metric_policy.html](docs/metric_policy.html) lists every metric,
class and event with its direction, floors, when it fires and when it
does not (`python3 docs/gen_policy_doc.py` regenerates it).

## Fleet report (many databases)

`run_awr_fleet.sh` runs the same aligned-window comparison across a whole
list of databases and stitches the results into **one** self-contained,
worst-database-first HTML page — a triage sweep, not a deep dive. It is a
companion to `run_awr_trend.sh` (the single-DB, full-detail tool), not a
replacement. The report is an **ops console**: one dense table with a
collapsed summary row per database (status dot, severity score, crit/warn
pills, current AAS, worst finding, DB-time sparkline, and a 24-hour
ASH-by-wait-class ribbon) that you click to expand into a detail panel — a
tall 24h ASH timeline with labeled marker lines, headline metric cards, the
findings table, the Top-SQL table, and the exact `./run_awr_trend.sh …`
command to drill into that database. A toolbar above the table lets you
filter by name, sort by score/name/AAS/errors-first, show only crit/warn+
rows, and expand or collapse every row at once — all client-side, no
re-run.

Above the table, **Abnormal at the same time** lines the databases up on
one time axis: one row per database, one column per time bucket, each cell
that database's ASH activity against its own normal. The bars on top count
how many databases were far out at once, and one line names the biggest
shared episode ("01:00-05:00: 6 of 11 databases abnormal at once") — the
sign of a cause they share (storage, network, a host, a batch window)
rather than several separate problems. Click a cell to open that database's
row, a bar to pick out the databases involved. Computed in the page from
the ASH payloads; it changes no score and no row order.

```bash
./run_awr_fleet.sh fleet.conf                          # defaults (AUTO, 1h, 4 back)
./run_awr_fleet.sh fleet.conf '2026-04-15 09:00' 1 4 10 1 h   # explicit window, hourly
FLEET_PAR=8 FLEET_TIMEOUT=300 ./run_awr_fleet.sh fleet.conf   # 8 at a time, 5-min cap/DB
MARKERS='2026-04-15 09:30|deploy' ./run_awr_fleet.sh fleet.conf   # mark an event on every ASH chart
FLEET_ARCHIVE=auto ./run_awr_fleet.sh fleet.conf       # also zip/tar the whole run folder
./run_awr_fleet.sh --assemble reports/fleet_work_<id>  # re-stitch a kept workdir, no DB
```

To follow a long run (many DBs, detailed reports), run `./fleet_status.sh`
in a second terminal: a table refreshed every 30 s showing, per DB, the
extract and detail-report state (running / rc / skipped) and the detail
report's current section. `--once` prints one table; optional args
`[workdir] [interval]`. It only reads `reports/fleet_work_<id>/`.

Arguments (all but `fleet.conf` optional, left to right):
`fleet.conf target_end win_hours weeks_back top_n step step_unit` — the same
meanings as the single-DB wrapper. There is **no `inst_num` argument**: a
fleet pass always queries with `inst_num=0` (aggregate across RAC); drilling
into one instance is a job for the single-DB report.

**`fleet.conf` format** — one `alias|connect` per line; blank lines and
`#` comments ignored. The alias is a short label (`[A-Za-z0-9_.-]`, ≤30
chars) shown on the row; the connect string is anything `sqlplus` accepts.
Wallet / OS-auth connects (`/@tns_alias`, `/ as sysdba`) keep passwords out
of the file entirely and are recommended:

```
# alias        | connect
prod-emea      | /@PRODEMEA
prod-amer      | /@PRODAMER
reporting      | reporting_ro/@RPT
```

See [`fleet.conf.example`](fleet.conf.example). A `user/pw@svc` password is
masked to `user/***@svc` everywhere it is displayed (table rows, drill-down
lines) and is never written to the workdir or the report — but a wallet or
`/@tns` connect keeps it out of the config file in the first place.

**How a database is scored and sorted.** Each reachable database gets a
score `10×critical + 3×warning + min(25, top-SQL points)`; rows sort by
score descending (ties keep config order), so the database that most needs
attention is first. "Critical"/"warning" are the count of curated metrics
whose current window moved past 2σ / a moderate threshold of its own prior
baseline (the same z-model as the single-DB findings section, over a lean
`fleet` template of load stats, metrics and wait events). Top-SQL points
come from SQL that crossed the regression floors (≥5 s elapsed **and** 2σ
or ≥25 % above its prior mean; or ≥0.1 s/exec slower with ≥3 executions).

**Silence never reads as healthy.** A database that is unreachable, times
out, or spools a truncated fragment surfaces as a red **error row** (with
the masked connect and the last 15 log lines) sorted to the very top — it is
never quietly dropped. Exit code: `0` = report written and at least one
database was OK; `3` = report written but every database failed; `2` = a
usage / bad-config error before anything ran.

**Environment variables:**

| Var               | Default | Meaning                                                        |
|-------------------|---------|----------------------------------------------------------------|
| `FLEET_PAR`       | `4`     | Max concurrent per-DB `sqlplus` runs                           |
| `FLEET_TIMEOUT`   | `900`   | Per-DB wall-clock limit (seconds); needs `timeout`/`gtimeout` on PATH, else unbounded with a one-time warning |
| `FLEET_TEMPLATE`  | `fleet` | `sql/lib/templates/<name>` to score against                    |
| `FLEET_KEEP_WORK` | `0`     | `1` = keep the per-run `reports/fleet_work_<id>/` workdir even when every DB succeeded (it is always kept if any DB errored, so `--assemble` can re-run) |
| `MARKERS`         | (none)  | Inline fleet-wide timeline markers, one string of `WHEN\|LABEL` entries joined by `;;` (WHEN = `YYYY-MM-DD HH:MM`), drawn on every DB's 24h ASH chart within its span and in the masthead legend; malformed entries are warned and skipped |
| `MARKER_FILE`     | (none)  | A file of `WHEN\|LABEL` lines, same format; **wins over `MARKERS`** when both are set |
| `FLEET_PROFILE_DAYS` | `0`  | `N > 0` adds a **Day profile** band to every DB's detail row — each hour of the 24 h ending at `target_end` vs the same hour on the N prior days, as an inline-SVG heatmap (hour × metric, signed z) — and passes `profile_days=N` into the per-DB detailed reports. Informational only: never changes a row's score or sort order |
| `FLEET_ARCHIVE`   | (empty) | Also zip/tar the **entire per-run output folder** (`index.html` + every `detail_<alias>.html`) as a sibling archive, applied after both a live run and `--assemble`. Same value semantics as the single-DB `ARCHIVE` var. See "Archive the output (zip)" above |

**By design (not limitations).** The fleet report is deliberately lean: it
ships **inline-SVG only — no ECharts**, so it is offline-complete by
construction (the 24h ASH ribbons, timelines, sparklines and marker lines
all render from inline SVG). Every database is queried in RAC-aggregate mode
(`inst_num=0`), against a lean curated `fleet` template. For per-instance
detail or the full section set, open the single-DB report via the drill-down
command on the row.

## AWR Fleet Server (hosted scheduler + web UI)

`server/` is an optional, separate add-on: a small pure-stdlib Python web
app that runs `run_awr_fleet.sh` on a schedule and on demand, runs a
single-database report (`run_awr_trend.sh`, any parameter) from a form per
database (with presets and the list of earlier reports) or `curl`, serves the
generated reports, and keeps a run history with live log tails. A toolbar
above a single-database report opens the window before or after it, or the same
window with more history, another cadence or another design; a report that
already exists is opened instead of made again. Reports come only from the
exact same wrappers described above; the server edits no generator file. It
owns one read-only SQL file, `server/sql/probe.sql`, for the calendar of hours
with AWR snapshots that the form offers to pick a window end from.

```bash
cp server/server.conf.example server/server.conf   # edit conf_path + window params
python3 server/awrserve.py -c server/server.conf
```

Then open `http://127.0.0.1:8765/`. There is no login: keep it on localhost,
or bind it to the machine's tailscale address when you are the only user of the
tailnet — see `server/README.md` for the full security notes, deployment examples
(systemd / Docker / nohup for AIX), and the test suite
(`python3 -m unittest discover server/tests`).

## Terminal UI (over ssh, bash only)

`tui/awr_tui.sh` starts fleet, detailed and single-database reports from a
terminal: forms with every parameter of both wrappers, a queue that goes on when
the ssh session drops, live logs, the list of all reports, and an `scp` line
that brings a report to your own computer. It needs neither Python nor the
server, only bash 4.3+ and POSIX tools (written for AIX 7.2). See `tui/README.md`.

## AWR repository (longer history, several databases)

`repo/` is an optional, separate add-on: one Oracle 19c database (Enterprise
Edition with Partitioning) that keeps the AWR history of several databases for
longer than they do, copied over database links. Each source gets a reader
account, and the unchanged report runs against that account. It installs and
writes only in the repository database; a source is only read.

```sh
sqlplus dba@repo @repo/install.sql AWRREPO_TS
sqlplus "sys@prod1 as sysdba" @repo/source_user.sql C##AWRREPO_SRC       # on the source, once
sqlplus dba@repo @repo/add_source.sql PROD1 "//prodhost:1521/prod1" C##AWRREPO_SRC
./run_awr_trend.sh awr_prod1/password@repo AUTO                          # after the first pull
```

A scheduler job per source then copies each new snapshot a few minutes after it
ended. Readers work in `fleet.conf` and in the server, which shows how old the copy is.
The first pull writes a lot of redo in the repository database: read "Before the
first pull" in `repo/README.md` first. It also has the grants, the
limits and what differs from a run on the source.

## Does it write to the database?

No. Every fact in the report is computed in-flight from the `DBA_HIST_*`
views; the driver and every numbered section only issue `SELECT` — this is
equally true of the fleet extract (`awr_fleet_extract.sql`), which spools
HTML fragments and touches no database objects. The report is the only
output — re-run `awr_trend.sql` (or `run_awr_fleet.sh`) whenever you want a
fresh view. You can run it safely against production or read-only
standbys (assuming the standby exposes AWR). The optional `repo/` add-on
writes, but only in the database you install it in.

## Side script: weekly AWR baselines (optional)

This is the **only** script that writes to the database, and it is
entirely separate from the main report. It creates one
`DBA_HIST_BASELINE` entry per ISO week so you can later compare weeks
with `awrddrpt.sql` / OEM directly.

```bash
sqlplus user/pw@svc @side/baselines_defaults.sql @side/create_weekly_baselines.sql
```

Defaults (from `side/baselines_defaults.sql`): creates a baseline for the
last completed ISO week, name `WK_<IYYY>_<IW>` (e.g. `WK_2026_16`).
Idempotent.

Override (set DEFINEs before `@`-loading the script — they are NOT
clobbered by defaults, so don't `@` `baselines_defaults.sql` here):

```sql
SQL> DEFINE weeks_back  = 4
SQL> DEFINE prefix      = 'WK_'
SQL> DEFINE expire_days = 365
SQL> @side/create_weekly_baselines.sql
```

## File layout

```
.
├── awr_trend.sql                    -- driver (pure SELECT, one spooled HTML)
├── awr_explorer.sql                 -- driver of the explorer report (compared in the page)
├── run_awr_trend.sh                 -- single-DB wrapper: guided start, --check, configurator
├── run_awr_fleet.sh                 -- fleet wrapper: run+assemble across many DBs
├── awr_fleet_extract.sql            -- lean per-DB fleet extractor (spools fragments)
├── fleet.conf.example               -- fleet config template (alias|connect per line)
├── markers.example.sql              -- example timeline-marker config (optional)
├── sql/
│   ├── defaults.sql                 -- canonical default DEFINEs
│   ├── check/                       -- the preflight behind --check (main, history, cadence)
│   ├── _style.sql                   -- shared CSS (emitted once)
│   ├── 00_params.sql                -- top bar, rail, views, verdict, Timeline skeleton
│   ├── 01_windows.sql               -- snapshot window matching
│   ├── 02_load_profile.sql          -- SYSSTAT deltas (per template)
│   ├── 03_sysmetric.sql             -- SYSMETRIC averages (per template) + usage rows (not scored)
│   ├── 04_waits_fg.sql              -- foreground waits (per template)
│   ├── 05_waits_bg.sql              -- background waits (per template)
│   ├── 06_top_sql.sql               -- Top-N SQL
│   ├── 07_summary.sql               -- z-score findings: Summary cards + per-domain tables
│   ├── 08_overview.sql              -- Summary strip: DB time per window
│   ├── 09_ash_timeline.sql          -- the Activity charts' data (+ 1-min detail) and the Timeline's activity row
│   ├── 11_top_sql_ash_breakdown.sql -- per-Top-N-SQL ASH cards
│   ├── 12_param_changes.sql         -- parameters that differ across windows (+ config card)
│   ├── 14_segment_io.sql            -- top segments by I/O per window
│   ├── 15_file_io.sql               -- per-file / file-type I/O deltas
│   ├── 16_day_profile.sql           -- Day profile: hour-of-day vs N prior days (profile_days > 0)
│   ├── 17_narrative.sql             -- verdict pieces: likely source, pills, notes (runs last)
│   ├── 18_sqlmon.sql                -- SQL Monitor summaries (+ plan-change card)
│   ├── 19_reference.sql             -- About this report (method notes)
│   ├── 20_load_response.sql .. 30_host_memory.sql
│   │                                -- the diagnostic views: load vs response time (20), wait latency
│   │                                --   histograms (22), trend breaks (25), window similarity (26),
│   │                                --   before / after a release (28), who added the load (29), host
│   │                                --   and memory (30)
│   ├── explorer/                    -- explorer report: one data part per script, app.plsql = the page script
│   ├── fleet/                       -- fleet-report sections (spooled by awr_fleet_extract.sql)
│   │   ├── 00_fleet_chrome.sql      -- shared page head/CSS/JS + inline-SVG renderers
│   │   ├── 01_row.sql               -- summary row + detail scaffold + ASH bands
│   │   ├── 02_ash.sql               -- ASH payloads (by wait class / by event)
│   │   ├── 03_headline.sql          -- headline metric mini-cards
│   │   ├── 04_findings.sql          -- z-score findings table (|z|>2 rows only)
│   │   ├── 05_topsql.sql            -- gated top-SQL regressions
│   │   ├── 06_day_profile.sql       -- Day profile heatmap band (FLEET_PROFILE_DAYS > 0)
│   │   ├── 06b_sqlmon.sql           -- always-on SQL Monitor summary band (informational)
│   │   ├── 07_close.sql             -- drill-down command + OK sentinel
│   │   ├── js_fleet_coanom.plsql    -- co-anomaly grid (generated from sql/fleet/src/)
│   │   └── defaults.sql             -- fleet-only default DEFINEs
│   └── lib/                         -- shared @@-included fragments (CTEs, JS, helpers)
│       ├── day_profile_cte.sql      -- hour-of-day x N-day matrix (shared by 16 + fleet 06)
│       ├── fmt_num.plsql            -- consistent value-cell number formatting (fmt_num/fmt_int)
│       ├── band_glyph.plsql         -- band glyph + Δ cells (Normal range | band | z | Δ)
│       ├── anchor_id.plsql          -- stable row ids for entity links
│       ├── finding_cards.plsql      -- finding-card vocabulary (families, labels, units, ent())
│       ├── wingrid.plsql            -- per-window bar grid (strip, cards, Timeline)
│       ├── timeline.plsql           -- Timeline lane rows
│       ├── js_wingrid.plsql / js_timeline.plsql / js_microstrip.plsql
│       │                            -- client scripts, generated from src/*.js by tools/js2plsql.sh
│       ├── page_head.sql / page_open.sql / pack_page.sql
│       │                            -- the report file around the packed page
│       ├── page_echarts.sql         -- the tag that loads ECharts (not in the tidy page)
│       ├── pack.plsql               -- packs text and columns of numbers into one element
│       ├── ix_put.plsql             -- explorer: snapshots, deltas, packed output of a data part
│       ├── css_ix.plsql             -- explorer: the Compare panel's styles (generated too)
│       ├── js_markers.plsql         -- inits window.AWR_MARKERS + AWR_markLine()
│       ├── marker.sql               -- emit one timeline marker (used by marker_file)
│       ├── markers_inline.sql       -- file-free markers parser (used by the MARKERS var)
│       ├── no_markers.sql           -- no-op stub when no markers are set
│       └── templates/               -- per-template metric + wait-event lists
│           ├── comprehensive/       -- default; full curated lists
│           │   ├── sysstat_load_targets.sql
│           │   ├── sysmetric_targets.sql
│           │   └── wait_event_targets.sql   -- '*' sentinel = no filter
│           ├── simple/              -- triage-friendly subset
│           │   ├── sysstat_load_targets.sql
│           │   ├── sysmetric_targets.sql
│           │   └── wait_event_targets.sql
│           └── fleet/               -- lean set the fleet report scores against
│               ├── sysstat_load_targets.sql
│               ├── sysmetric_targets.sql
│               └── wait_event_targets.sql
├── side/
│   ├── baselines_defaults.sql      -- canonical defaults for the baselines script
│   └── create_weekly_baselines.sql -- optional, AWR baselines (writes)
├── server/                          -- optional fleet scheduler web app (Python stdlib)
├── tui/                             -- optional terminal UI for the wrappers (bash only)
├── vendor/                          -- pinned ECharts, Geist and IBM Plex fonts (offline use), their licenses
├── repo/                            -- optional AWR repository: history of several databases, fed over links
├── tools/                           -- check.sh (CI), script generators, JS unit tests, unpack_report.py
├── demo/                            -- synthetic demo report generator + browser smoke test (docs only)
├── docs/                            -- project website (GitHub Pages), example reports
└── reports/                         -- generated HTML files
```

## Caveats

- Designed for the default hourly AWR snapshot interval. Shorter intervals
  work; longer intervals may reduce to a 2-snap window per hour.
- For an hourly cadence (`step_unit=h`), each compared window must contain
  at least one full AWR snapshot interval — if `win_hours = 1` and your
  AWR snap interval is also 1 hour, a single window covers exactly one
  snap pair, so all of section 02 / 04 / 05 / 06's deltas come from that
  one pair. Cut the snap interval to 30 minutes (`DBMS_WORKLOAD_REPOSITORY.MODIFY_SNAPSHOT_SETTINGS`)
  or set `win_hours` ≥ 2 if you want intra-window resolution.
- Instance restarts inside a window invalidate that window for the
  baseline; the window is still shown but flagged and excluded.
- Results assume RAC nodes were all up for the window (per-instance mode
  filters by `instance_number`; aggregate mode sums across instances).
- Pluggable databases: run as a user in the container you want to analyse.
  The DBIDs to read are chosen from the AWR data, see "Which AWR history
  is read".
- Because every number is recomputed on each run, comparing the HTML of
  two runs (`tools/unpack_report.py` prints it) is the only way to look at
  historical output — there is no
  scratch schema to query. If you need persisted facts, pipe the
  generated HTML through a parser or spool the relevant
  `DBA_HIST_*` queries yourself.

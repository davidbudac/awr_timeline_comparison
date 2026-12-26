# Interactive server + AWR repository

Status (2026-12-25): Part A built, reviewed and committed (A-1 `08911d2`,
A-2 `df20571`, A-3 `14f72d0`, A-4 `64c67f2` + fixes `d45be6b`, `e078db8`).
B-0 spike done (`409a2ad`, `ac37a9d`): the design holds, with the changes
in "B-0 result" below, which override the older text of Part B where they
differ. B-1 built (`repo/README.md`): install, sources, manual pull, status,
verify; tested on dbmint with 8 days of history, the CDB root and `PDB1` as
two sources; the fixes of its two reviews are in. B-2 built: a pull job per
source, gaps, lag and comparison in `status`, daily purge by batched deletes
(replaced by partition drops in B-3); both dbmint
jobs ran unattended for 95 minutes, 12 pulls, no difference to the source.
B-3 done, without the measurement on 13 months of history: the owner dropped the
synthetic history on 2026-12-25. New index layout, purge by partition drop run and
tested on dbmint with small data, sizing measured on a quiet database
(`repo/README.md`, "Sizing" and "Not tested"). Rewriting a finished month
(`awr_purge.compact`) is by hand only. B-4 done: fleet report from the
readers compared with the sources, pull lag in the server, documentation, spike
files removed.
2026-12-26: `main` merged in (explorer report, packed page, preflight check,
REFERENCE.md). The server now takes `report` (explorer, the default, or
classic), `history_days` and the tidy design; where this plan says "the
report", it means the classic one. An explorer report has no findings block,
so it is not reused and its toolbar is short. PR #40.
Branch `feature/interactive-server` (worktree). Written 2026-12-24.

## Decisions taken (owner, 2026-12-24)

| Question | Choice |
|---|---|
| First step | On-demand single-DB runs in the existing `server/` |
| Repository feed | Custom dblink pull into own tables |
| Audience | One user, on the tailnet (no login) |
| Deferred | Interactive explorer (snapshot-grain cache, rescoring in the browser) |
| Server-owned SQL | Yes: a read-only snapshot calendar probe (A7) |
| Plan file | Committed on the branch |
| Repository database | 19c Enterprise Edition with Partitioning |
| Retention | 13 months, every source |
| Sources | All 19c; some reached as a PDB; no RAC named |
| Time zone | Sources and repository share one |
| Top bar "SOURCE / repository PDB" | Accepted, no driver change |
| Password in `ps` during a run | Accepted on the owner's host |

## Goals

1. Start a single-DB report from a browser, see it when done, change one
   parameter and run again, without sqlplus or the 12 positionals.
2. Keep AWR history longer than each source keeps it, in one place, and
   run the unchanged report against it.

Not goals: a new calculation engine, a second renderer, multi-user access,
any change to the report's output.

## Rules that stay

- `server/` edits no generator file. It runs reports only through the
  wrappers. The one SQL it owns is the read-only calendar probe (A7).
- The report stays SELECT-only and byte-identical for the same inputs.
- Sources are only ever read. All DDL / DML lives in the repository
  database, in a new top-level `repo/` directory.
- Every value that reaches an argv or an env var is validated first.

---

## Part A: on-demand single-DB runs (`server/`)

### A1. Job kind `single`

- `records.KIND_SINGLE`, `RunManager.enqueue_single(alias, params, trigger)`.
  Same queue, one job at a time. A manual duplicate (same alias and same
  parameters queued or running) is refused with 409, like the other kinds.
- argv: `bash run_awr_trend.sh <connect> <target_end> <win_hours>
  <weeks_back> <top_n> <inst_num> <step> <step_unit> <template> Y
  <marker_file> <profile_days>`; env: `MARKERS`, `ECHARTS`, `SQLMON`,
  `DESIGN`, `DBIDS`. `debug` is always `Y`: the existing live log tail
  then shows per-section progress.
- Connect string: looked up by alias in `fleet.conf` (as the detail job
  does). The server still stores, logs and displays no connect string.
- Result: the wrapper prints `Report written to: reports/awr_trend_...html`
  on stdout (`awr_trend.sql`, after `SPOOL OFF`, `TERMOUT ON`). Parse that
  line; no "newest file" guess.
- Timeout: `max_run_minutes`, existing kill path.
- `ECHARTS` default `vendor/echarts.min.js`, so reports are offline-complete.

Validation (new, in `config.py` next to the existing `v_*`): `template`
against the directories under `sql/lib/templates/` minus `fleet`;
`design` classic / quiet / dashboard; `sqlmon` Y / N; `dbids`
`^[0-9]+(,[0-9]+)*$`; `inst_num`, `profile_days` non-negative integers;
`markers` with the fleet wrapper's grammar; `marker_file` must exist
under the repo root.

Known limit, accepted by the owner: the wrapper passes the connect string
to `sqlplus` as an argument, so a password is visible in `ps` on the
server host while a run is active. Same as a CLI run today. A wallet
alias (`/@svc`) avoids it.

### A2. Report metadata

After a successful run the server reads the report's
`<script type="application/json" id="awr-findings">` block (schema 1) and
stores in the run record: database name, DBID, resolved `target_end`,
number of cards, large / moderate counts, and each card's label, severity
and impact. `schema != 1` or no block: store nothing, show the report
without a summary. This makes the server the first reader of that block;
the note in CLAUDE.md ("the server does not read it") changes.

### A3. Pages

- `/db/<alias>`: the run form and that database's report list.
  - Form: every parameter of the wrapper, grouped (Window, Cadence,
    Content, Look, Advanced). No parameter is left out.
  - Presets fill the form: "Last hour vs 4 prior weeks", "Last hour vs
    the 24 hours before", "Same hour, 7 prior days", "Fast (no SQL
    Monitor)".
  - List: one line per report with window, cadence, cards (n large, n
    moderate, top card), age, links "open" and "run again".
- `/view/<run_id>`: a server toolbar above the report in an iframe. The
  report file itself is untouched. Toolbar actions, each a POST that
  queues a run with one parameter changed:
  - earlier / later: `target_end` minus / plus one `win_hours`
  - more history / less: `weeks_back` doubled / halved
  - cadence: hourly / daily / weekly
  - SQL Monitor on / off; design
  - open the raw file; run the same again
- While a run is queued or running the page shows the log tail and
  switches to the report when it ends.
- Home: per alias the latest single report next to the fleet row.

### A4. Reuse of finished reports

Key = alias + all parameters, with `target_end` replaced by the resolved
value from the findings block (so `AUTO` at 10:05 and at 10:40 give the
same key). A finished, successful report with the same key is opened
instead of run again; a "run anyway" link forces it. A report whose
window ended less than one snapshot interval ago is never reused.

### A5. Configuration and deployment

- `[single]` in `server.conf`: default parameters, `echarts`,
  `max_run_minutes`.
- `bind_host`: the tailscale address (`tailscale ip -4`). README: this is
  the accepted setup for one user on a tailnet; the cross-site POST check
  stays. systemd unit: start after `tailscaled`, retry while the address
  is not up.
- Retention: `keep_single_per_alias` (default 30) and `keep_days`; a
  "keep" flag on a report exempts it.

### A6. Tests

`server/tests/fake_bin/run_awr_trend.sh` (prints the report line, writes a
small HTML with a findings block). Unit tests: validation of every
parameter, enqueue / conflict, argv and env built, result parsing, reuse
key, routes, retention with the keep flag. No database needed, part of
`tools/check.sh` as today.

### A7. Snapshot calendar (approved)

A small read-only probe (`server/sql/probe.sql`, SELECT only, the first
SQL the server owns): snapshots per hour, restarts, ASH samples per hour
for the retention period, written as JSON.

- Job kind `probe`, same queue, short timeout; result cached per alias in
  `server/data/` with its age shown and a "refresh" button. A report run
  never waits for a probe: a stale or missing calendar only means the
  form falls back to a typed time.
- The form shows a day by hour grid: no snapshot = not selectable, a
  restart marked, shade = ASH samples. A click fills `target_end`.
- Reads `DBA_HIST_SNAPSHOT` and `DBA_HIST_ACTIVE_SESS_HISTORY` only,
  bounded by DBID and time; same grants as the report.
- The probe must pick the history the report would pick. It includes
  `sql/lib/dbid_resolve.sql` read-only (a `@@` from the repo root, as the
  fleet extract does) and never copies the rule.

### Phases

| Phase | Content | Done when |
|---|---|---|
| A-1 | Job kind, validation, API `POST /api/single/run`, run page | A report for a dbmint alias starts from `curl` and from the run page; tests pass |
| A-2 | `/db/<alias>` form, presets, report list with findings summary | Every wrapper parameter reachable from the form |
| A-3 | Snapshot calendar (A7): probe job, cache, hour grid in the form | Hours without snapshots are not selectable; a click fills `target_end` |
| A-4 | `/view/<run_id>` toolbar, reuse of finished reports, retention | "earlier" on a report gives the previous window in two clicks |

---

## Part B: repository database, fed over database links

### B1. Principle: the report does not know it reads a repository

The report reads unqualified names (`dba_hist_snapshot`, `v$database`).
Oracle resolves an unqualified name to an object in the session's own
schema before a public synonym. So, per source database, one reader
schema holds views with exactly those names:

```
AWRREPO                      tables, same names and columns as the views
  DBA_HIST_SNAPSHOT, DBA_HIST_SYSSTAT, ...   (all sources, keyed by dbid)
  SRC_DB, SRC_USERS, PULL_LOG                (registry, user names, log)

AWR_<ALIAS>                  one per source, CREATE SESSION only
  DBA_HIST_*   = SELECT * FROM awrrepo.dba_hist_* WHERE dbid = <source>
  V$DATABASE   = name, dbid of the source
  V$INSTANCE   = host_name, version of the source
  ALL_USERS    = the source's user ids and names
```

`fleet.conf` gets a line `prod1_repo|awr_prod1/...@repo`. Single runs,
fleet runs and the server then work as they do today, with no `DBIDS`
value: the resolver finds no snapshots under the repository's own DBID
and takes the only history it sees.

The report's non-AWR reads are exactly `v$database`, `v$instance`
(driver, fleet extract, `dbid_resolve.sql`) and `all_users` (section 29),
all three covered above.

### B2. Tables

The views the report reads today (grep of `awr_trend.sql`, `sql/`):
snapshot, sysstat, sys_time_model, sysmetric_summary, system_event,
bg_event_summary, event_histogram, active_sess_history, sqlstat, sqltext,
parameter, seg_stat, seg_stat_obj, filestatxs, tempstatxs,
iostat_filetype, osstat, pgastat, mem_dynamic_comp, memory_resize_ops,
undostat, service_name, pdb_instance, reports; plus database_instance
for the `V$` views. `reports_details` is never read and not pulled.

- Column lists are shipped as generated DDL under `repo/ddl/` (19c
  shape), so installing the repository reads none of its own AWR.
- `tools/list_awr_views.sh` prints the views the report reads; a lint
  check fails when the report reads one the repository lacks.
- Every source is 19c, so one column list serves all. `add_source`
  compares the source's columns with the repository's and stops on a
  difference (a release update that added a column) with the list of
  them, instead of pulling a partial row.

### B3. Pull

- Registry `SRC_DB(alias, dbid, report_dbid, db_link, enabled,
  last_snap_id, last_pull, last_error)`.
- A PL/SQL package in `AWRREPO`, one scheduler job per source, hourly.
- Snapshot-keyed views: `INSERT ... SELECT <cols> FROM view@link WHERE
  dbid = :d AND snap_id > :last AND snap_id <= :hi`. `:hi` = the newest
  snapshot that ended at least 5 minutes ago.
- Lookup views (sqltext, seg_stat_obj, service_name, pdb_instance,
  database_instance): only rows missing in the repository; SQL text only
  for `sql_id`s the new `sqlstat` rows name.
- `reports` by `report_id` above the last one pulled, for `report_dbid`
  (a PDB's reports are filed under the CDB DBID).
- One transaction per source and batch of snapshots, `last_snap_id`
  updated in it: a failed pull leaves no half snapshot and resumes where
  it stopped. First backfill runs day by day.
- Purge: one retention for the whole repository, 13 months (`keep_days`
  400). See B4.
- A source that is a PDB shows two histories over one link (its own and
  the root's). `add_source` lists them with their coverage and the DBID
  is fixed in the registry: the two are never mixed.

### B4. Size and cost

- ASH dominates: about one row per active session per 10 s. A database
  at 20 average active sessions gives about 170,000 rows a day, 60
  million a year.
- Partitioning is licensed: `DBA_HIST_ACTIVE_SESS_HISTORY` is interval
  partitioned by month on `SAMPLE_TIME`, with local indexes, and purged
  by dropping partitions older than 13 months. The snapshot-keyed tables
  carry no time column; they are far smaller and are purged by a batched
  delete of the snapshots older than 13 months, per source. Whether the
  next largest (`sqlstat`, `sysstat`, `seg_stat`) also need partitions
  is measured in B-3.
- Load on a source: one read of the new snapshots per hour.

### B5. Things the repository changes for a reader

- `AUTO` means "the prior full hour" on the repository's clock. Sources
  and repository share one time zone, so this matches a run on the
  source; `add_source` compares the two clocks and warns on a difference
  of more than a few minutes.
- If the repository sits in a PDB, the top bar reads "PROD1 / <repo PDB
  name>": the driver appends the container name from `SYS_CONTEXT`, which
  a view cannot shadow. Accepted: it says where the data was read.
- The freshest data is up to one pull interval old.
- `side/create_weekly_baselines.sql` does not apply.

### B6. Files (all new)

```
repo/README.md          install, add a source, grants, sizing, purge
repo/install.sql        schema objects, registry, package
repo/ddl/*.sql          GENERATED table DDL (tools/gen_repo_ddl.sh)
repo/pull_pkg.sql       the pull package
repo/add_source.sql     database link, registry row, reader schema + views
repo/drop_source.sql
repo/status.sql         last pull, lag, rows and size per source
tools/list_awr_views.sh, tools/gen_repo_ddl.sh
```

Privileges: the installer runs as a DBA on the repository (creates
`AWRREPO` and the reader users). On each source: the existing read-only
user with the README's grant list, nothing new.

### Phases

| Phase | Content | Done when |
|---|---|---|
| B-0 | Spike on dbmint: repository schema in `pdb1`, source = `cdb1` root over a loopback link, a handful of views by hand | The report run as the reader user equals the report run on the source for the same window, after masking run id, DB name line and timestamps |
| B-1 | Generated DDL, `install`, `add_source`, one manual pull of everything | All sections filled against the repository; no "needs SELECT on" note that the source run lacks |
| B-2 | Incremental job, registry, `status`, purge | A day of hourly pulls with no gap and no duplicate snapshot |
| B-3 | Backfill and timing on a busy database, ASH sizing | Measured rows, GB and pull seconds per day of history (done on a quiet database only) |
| B-4 | Fleet run against repository aliases; server shows pull lag | Fleet report from the repository only |

B-0 is the gate: it proves or kills the same-name trick, the pull of
CLOB columns over a link, and SQL Monitor against a pulled history.

---

## B-0 result: what binds B-1 to B-4

Record and measurements: `repo/spike/RESULT.md`. The unchanged report, run
as a reader that owns only same-named views, equals the report on the
source while both hold the same history (hourly, daily, weekly, SQL
Monitor, day profile, fleet). These points replace the older text above:

1. **Source grants.** A common user on a CDB root needs `CONTAINER_DATA =
   ALL` or it sees only the root's rows (38% of ASH on dbmint). `add_source`
   checks it and stops; the README's grant list says so (it also holds for
   a normal report run with a dedicated user).
2. **Pull bounds.** One upper bound for all tables per pull = the newest
   CLOSED snapshot; the lower bound comes from the registry, never from
   the rows already stored. ASH rows are flushed under the number of the
   snapshot that is still open.
3. **Reader views are generated with explicit column lists**, not
   `SELECT *`:
   - `DBA_HIST_ACTIVE_SESS_HISTORY`, `DBA_HIST_PDB_INSTANCE`: the source's
     own `CON_ID` swapped with the session's (section 29 user names).
   - `DBA_HIST_SEG_STAT`, `DBA_HIST_SEG_STAT_OBJ`: the container folded
     into `TS#`, so a segment key shared by two containers keeps two
     names. (The report itself adds such segments up under one name on any
     CDB root; `repo/spike/con_dbid_report.patch` would fix the report and
     is NOT applied: the owner decides, the repository does not depend on
     it.)
   - `DBA_HIST_REPORTS` for a source reached as a PDB: rows shown under
     the registered DBID. To be proven with a real PDB source in B-1.
4. **No `DBA_HIST_DATABASE_INSTANCE`.** The `V$DATABASE` / `V$INSTANCE`
   views are filled from the source's own `V$` views over the link at
   `add_source` and at each pull.
5. **Keys carry `CON_DBID`.** 349 `sql_id`s exist in two containers on
   dbmint. `DBA_HIST_SEG_STAT_OBJ` is merged: a real name replaces
   `** MISSING`, never the reverse.
6. **Size is driven by snapshots, not by load** on a quiet database:
   `SYSSTAT` and `EVENT_HISTOGRAM` were 68% of the space, ASH 1.5%; about
   0.86 MB per snapshot without LOBs, so about 8 GB per source for 13
   months of hourly snapshots and 32 GB at 15 minutes. The large
   snapshot-keyed tables are partitioned by month too (a repository-only
   date column filled at pull time, hidden by the reader views), old
   partitions compressed, purge by dropping partitions. B4's "ASH
   dominates" holds only for a busy source.
7. **After the source purges**, the repository holds more history than the
   source, so section 06 ("first seen", plans, counts), 14 and 16 rightly
   differ from a run on the source. The acceptance test "same as on the
   source" compares a trial reader cut to the source's current history.
8. **`status` compares with the source** between the source's oldest
   snapshot and the last pull bound; lookup tables by missing keys.
9. **Schedule** the pull a few minutes after each snapshot, and more often
   than the source's purge.
10. **Reader limits to document:** `AUTO` ends at the last pulled
    snapshot; the report's copyable commands (`AWR_REPORT_HTML`,
    `DISPLAY_AWR`) must be run on the source; the file name of a
    repository report equals the source's pattern, so the server shows
    the pull lag.
11. **Database link name:** it gets the `db_domain` suffix, and with
    `global_names = TRUE` must equal the source's global name.

## Risks

| Risk | Check |
|---|---|
| A same-named view in the reader schema is not picked up somewhere (dynamic SQL, a qualified name) | B-0, byte comparison of every section |
| CLOB columns over a database link (`sql_text`) | B-0 |
| A release update changes a view's columns on one source | `add_source` stops and lists them |
| ASH volume on a busy source | B-3 before promising a retention |
| Licensing of AWR data copied out of a source | Owner to confirm; Diagnostic Pack is needed on every source in any case |
| The calendar probe and the report pick different histories in a PDB | The probe includes `dbid_resolve.sql`; A-3 compares both on dbmint's `pdb1` |

## Still open

1. Licensing of AWR data copied out of a source into the repository:
   owner to confirm.
2. Number of sources and the busiest one's average active sessions:
   needed for the storage estimate, measured in B-3 otherwise.

## Order

Part A first (A-1 to A-4). B-0 is independent of Part A and small, so it
can run before or between the A phases. Part B continues only after B-0
passes.

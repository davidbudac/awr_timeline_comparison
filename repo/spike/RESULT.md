# B-0 spike: result

Run on dbmint, 2026-12-24, Oracle 19.27, source = `cdb1` root (DBID
1214129087), repository = `PDB1` of the same instance, loopback link.

## Verdict: yes, with changes

The same-name design holds. The unchanged report, run as a user that owns
only same-named views, works in every part: static SQL, dynamic SQL, SQL
Monitor, day profile and fleet, without `DBIDS`.

It equals the run on the source only while both hold the same history. The
source purged for the first time after the first comparison. Since then
sections 06, 14 and 16 can differ, and that is the repository's normal state.
"After the source has purged" explains each of them.

Five things in the plan must change, because each one loses or falsifies
data without an error:

1. The source user needs `CONTAINER_DATA`. The README grant list alone
   returned 38% of the ASH rows.
2. Pull ASH only up to a closed snapshot, and take the lower bound from the
   registry, not from the rows already stored.
3. The reader views must translate `CON_ID`. As planned, section 29 lost
   user names and showed one wrong name.
4. A source that is a PDB needs its `DBA_HIST_REPORTS` rows shown under the
   registered DBID (read from the code, not run).
5. The segment views need a key that is unique per container, and the pull must
   keep segment names the source has lost. Without this, sections 14 and 17 add
   up two segments under one name picked at random.

## What the report reads

Grep of `awr_trend.sql`, `awr_fleet_extract.sql`, `sql/` (static and dynamic).
The 24 AWR views are the plan's list. The pull has one line for each in
`03_pull.sql`.

| | Plan B2 | Found |
|---|---|---|
| AWR views read | 24 | the same 24 |
| `DBA_HIST_DATABASE_INSTANCE` | pulled for the `V$` views | not needed, and not in the README grants. `V$DATABASE` and `V$INSTANCE` over the link give name, dbid, host, version |
| `DBA_HIST_SQL_PLAN` | not mentioned | only in the text of a copyable command, never read |
| `DBA_HIST_REPORTS_DETAILS` | never read | confirmed (comments only) |
| Non-AWR reads | `V$DATABASE`, `V$INSTANCE`, `ALL_USERS` | the same, plus `SYS_CONTEXT('USERENV', ...)` for `CON_ID`, `CON_NAME`, `CON_DBID`, which no view can shadow |

`SYS_CONTEXT` is used in four places: name suffix in the top bar (both
drivers, accepted), the resolver's "own history" (harmless for a root source)
and section 29's user names (change 3).

## Comparison before the source's purge

`run_pair.sh` ran each window on the source and as the reader; `compare.py`
compared the 25 `AWR-SECTION` sections plus everything outside them, 26 parts.
Masked: run id, generation time, file name, caller user, `CDB1 / PDB1`, and
the connect string in the fleet drill command.

"Ties" = proven to be the order of rows with equal sort keys: same rows, same
sequence of sort values (rules in `compare.py`).

| Run | Window | Same | Ties | Different |
|---|---|---|---|---|
| h1 | 12-17 10:00, 8 prior, hourly, `SQLMON=N` | 26 | - | - |
| h2b | 12-24 20:00, 6 prior, hourly, `SQLMON=N` | 26 | - | - |
| h2m | same, `SQLMON=Y` | 25 | 06 | - |
| h3b | 11-21 11:00, 4 prior, hourly | 25 | 29 | - |
| d1 | 12-23 23:00, 5 prior, daily, `SQLMON=N` | 26 | - | - |
| d1n | same, `SQLMON=Y` | 25 | 18 | - |
| p7b | 12-24 20:00, `profile_days` 7 | 25 | 06 | - |
| x1 | 12-24 20:00, 2 h, daily, `dev`, dashboard, `inst_num` 1 | 25 | 06 | - |
| a2 | `AUTO`, hourly, just after a pull | 25 | 06 | - |
| fleet | one-line `fleet.conf`, `FLEET_PROFILE_DAYS=7` | 9 of 9 | - | - |
| fdet | the detail report of that fleet run | 25 | 06 | - |

h1 and d1 used the plain views of plan B1 (`04_reader.sql`); all others the
views with the `CON_ID` change (`04b_reader_con_id.sql`). In h1 and d1 section
29 matches either way, because only SYS was active.

### Every difference seen before the purge, and its cause

| Where | Cause | Evidence |
|---|---|---|
| Top bar, `awr-findings` JSON, log line: `CDB1 / PDB1` instead of `CDB1` | The driver appends the session's container name | Raw diff of d1: only this, run id, time and caller differ |
| 06, counts, "first seen" and "last seen" | It reads the whole retention, not only the windows, so one snapshot more on either side changes it | h2 and d1 differed while the repository was one snapshot behind and matched after a top-up |
| 06, order of rows in a plan table | `ORDER BY MIN(begin_interval_time)` has no tiebreaker | The source differs from itself: h2b against h2m, same data |
| 18, order of points | `ORDER BY exec_start` (one-second grain) has no tiebreaker | The source differs from itself: d1n run 1 against run 2 |
| 29, user names (plain views only) | See change 3 | h2, h3 differed; h2b equal and h3b ties after the view change |
| 29, order of two rows (h3b) | Equal values are ordered by a key that contains `CON_ID` | Both rows carry the same numbers |
| Everything, `AUTO` between a snapshot and the next pull (a1) | The reader's window ends at the last pulled snapshot | Source ended 21:00, reader 20:45, and the report says "snapped to last snapshot 2026-12-24 20:45" |

Section 11 never differed.

### After the source has purged

AWR retention is 35 days. The purge removed snapshots 4325 to 4388 from the
source, so it now starts at 2026-11-19 22:53 and the repository at 2026-11-18
22:05. From then on the same windows gave:

| Where | Cause | Which side is right |
|---|---|---|
| 14, numbers of single segments and of the types, Current included; possible in 17 too (same lookup, not seen) | Two containers share a key, see change 5a | The reader with `04c`. The run on the source is wrong, with or without a repository |
| 14, `** MISSING: 88695/88695` / UNDEFINED on the source, `WRH$_CON_SYSTEM_EVENT_PK` / INDEX PARTITION in the reader; type totals move with it | The source has lost the name, see change 5b | The reader |
| 06, "first seen", counts, plan rows, in every run | The repository keeps the older snapshots. Starts with the first purge, not after months | Both, for their own history |
| 16, only when the profile days reach back before the source's oldest snapshot (h3: 7 days before 11-21) | The reader has more baseline days | The reader |

Proof: `07_reader_as_purged.sql` makes a trial reader that is cut to the
source's oldest snapshot and shows the 2 lost names as `** MISSING`. The source
and the trial reader both ran the report with `con_dbid_report.patch` (change
5a). All 26 parts compared, no new snapshot in between:

| Window | Same | Ties | Different |
|---|---|---|---|
| h1 | 26 | - | - |
| h2 | 25 | 06 | - |
| h2 with `SQLMON=Y` | 26 | - | - |
| h3 | 25 | 29 | - |
| d1 | 26 | - | - |

So shared keys, lost names and the older snapshots explain every difference in
these windows. The fleet run and the `dev` template were not repeated with the
trial reader.

### The specific checks

- **Resolver:** picks 1214129087 without `DBIDS`, although the session's
  `CON_DBID` is 3985962602.
- **Name:** top bar `CDB1 / PDB1`, host and version of the source. File name
  `awr_trend_CDB1_1214129087_<time>_run<id>.html`, same pattern as on the
  source, so the two cannot be told apart by file name.
- **Dynamic SQL:** the reader gets ORA-00942 on `SYS.DBA_HIST_SYSSTAT` and
  `SYS.V_$DATABASE`, so sections 22, 29 and 30 can only have used its views.
  They are equal to the source, with no missing-grant note.
- **SQL Monitor:** arrives. d1n has the same 3,000 executions on both sides.
- **Section 29:** service, PDB and user names equal with `04b`.

## Changes in detail

**1. CONTAINER_DATA.** A common user in the root sees only the root's rows
until `ALTER USER ... SET CONTAINER_DATA = ALL CONTAINER = CURRENT`:

| View | Rows without | Rows with |
|---|---|---|
| ACTIVE_SESS_HISTORY | 23,088 | 60,780 |
| SQLTEXT | 2,714 | 5,449 |
| SEG_STAT_OBJ | 2,324 | 5,072 |
| FILESTATXS | 8,493 | 36,803 |
| SQLSTAT | 188,817 | 227,293 |
| SEG_STAT | 164,754 | 228,960 |

The same holds for a normal report run on a CDB root with a dedicated user;
the README does not say so.

**2. Upper and lower bound.** ASH rows are flushed under the number of the
snapshot that is still open. The first pull had no upper bound and stored 92
of the 221 ASH rows of snapshot 7156; the next pull asked for
`snap_id > MAX(snap_id)` and never fetched the other 129. A count check found
it. With the bound from the last complete pull, all 24 tables have the
source's row count.

**3. CON_ID.** Section 29 looks a user id up in `ALL_USERS` when the row's
`CON_ID` equals the session's. In the repository that is the repository's PDB
(3), not the source's root (1):

- root users became "user id 160 (CDB$ROOT)" instead of `C##AWRCC`
- user 150 of `PDB1` (`ORDS_PUBLIC_USER`) was shown as `C##DBM`, which is user
  150 of the root. The source shows "user id 150 (PDB1)".

`04b_reader_con_id.sql` swaps the source's own `CON_ID` with the session's in
two views, `DBA_HIST_ACTIVE_SESS_HISTORY` and `DBA_HIST_PDB_INSTANCE`. No
report change. The source's `CON_ID` must come from `V$DATABASE.CON_DBID` over
the link, looked up in `DBA_HIST_PDB_INSTANCE`: `SYS_CONTEXT ... FROM
dual@link` returns the local container.

**4. PDB source (not run).** Inside `PDB1`, `DBA_HIST_REPORTS` rows carry the
CDB's DBID (1,510 rows under 1214129087, none under 3985962602). The resolver
adds that DBID only when the chosen history is the session's own `CON_DBID`,
which is never true in the repository. SQL Monitor would be empty. The reader's
`DBA_HIST_REPORTS` view should return the registered DBID.

**5a. Segment names, shared keys.** Sections 14 (two places) and 17 look a name
up by `(dbid, ts#, obj#, dataobj#)` and take any row (`ORDER BY NULL`). They
also add up `DBA_HIST_SEG_STAT` by that key, without `CON_DBID`.

- 97 such keys exist in two containers in the repository, 37 with different
  object types. For 79 of the 97, more than one container has I/O rows, so the
  I/O of several segments is shown as one. After the purge the source had 79
  shared keys.
- Which name wins changes with the rows present. Example: obj# 11241 is
  `WRH$_PROCESS_MEMORY_SUMMARY` (TABLE) in the root and `WRH$_PGASTAT_PK`
  (INDEX) in `PDB1`. The repository has both names, the source only the first.
- Fix in the repository, no report change: `04c_reader_seg_names.sql` lets both
  segment views return `ts# + con_dbid * 100000` as `TS#`. The report never
  prints `TS#` and uses it only to join these two views.
- The same error is in the report itself, on any CDB root.
  `con_dbid_report.patch` adds `CON_DBID` in the three places. In h1, h2, h3 and
  d1, section 14 through the `04c` views is identical with and without the
  patch, and the patched run on the source equals the reader except for lost
  names. The patch is not applied: the plan excludes a change of the report's
  output, so the owner decides.

**5b. Segment names, `** MISSING`.** The source can replace a stored name by
`** MISSING: <obj#>/<dataobj#>` (2 names since the first pull). "Only missing
rows" is safe in that direction, but would keep a row that was first pulled as
`** MISSING` even if the source later has its name. `05_top_up.sql` now merges
by `(dbid, ts#, obj#, dataobj#, con_dbid)`: new rows are added, a real name from
the source updates the stored row, a `** MISSING` never overwrites a name. A
missing name that comes back did not occur by itself; it was tested by setting
the stored row of obj# 11241 to `** MISSING`. The next top-up repaired it, and
the 2 lost names stayed.

`06_seg_names.sql` checks both. It failed on the views of `04` (97 keys) and on
the planted row, and passes with `04c` after a top-up.

## Measurements

First pull, 2,831 snapshots (15 minutes, about 36 days), one DBID:

| Table | Rows | Pull s | Index s | Table MB | LOB MB | Index MB |
|---|---|---|---|---|---|---|
| EVENT_HISTOGRAM | 5,868,476 | 81.8 | 87.2 | 520 | | 320 |
| SYSSTAT | 5,820,536 | 40.2 | 72.4 | 448 | | 368 |
| PARAMETER | 1,416,000 | 17.3 | 16.3 | 120 | | 80 |
| REPORTS | 31,906 | 6.7 | 0.4 | 80 | | 0.9 |
| SQLSTAT | 227,293 | 12.1 | 3.8 | 80 | | 10 |
| SYSMETRIC_SUMMARY | 454,503 | 9.7 | 4.6 | 72 | | 26 |
| SYSTEM_EVENT | 524,768 | 6.2 | 5.4 | 56 | | 29 |
| SEG_STAT | 229,046 | 8.1 | 7.2 | 44 | | 8 |
| BG_EVENT_SUMMARY | 423,685 | 5.0 | 5.8 | 40 | | 23 |
| ACTIVE_SESS_HISTORY | 60,837 | 6.3 | 0.4 | 34 | | 3 |
| SYS_TIME_MODEL | 87,761 | 0.3 | 0.8 | 7 | | 6 |
| MEM_DYNAMIC_COMP | 62,304 | 0.4 | 0.8 | 6 | | 2 |
| FILESTATXS | 36,817 | 0.4 | 0.3 | 6 | | 2 |
| SQLTEXT | 5,449 | 81.5 | 0.1 | 5 | 264 | 0.3 |
| OSSTAT | 70,800 | 0.4 | 0.7 | 5 | | 4 |
| IOSTAT_FILETYPE | 48,144 | 0.4 | 0.3 | 5 | | 2 |
| PGASTAT | 49,377 | 0.3 | 0.4 | 4 | | 3 |
| TEMPSTATXS | 8,496 | 0.2 | 0.1 | 2 | | 0.3 |
| SEG_STAT_OBJ | 5,096 | 1.0 | 0.0 | 0.6 | | 0.3 |
| UNDOSTAT | 4,214 | 0.1 | 0.0 | 0.6 | | 0.2 |
| SNAPSHOT | 2,831 | 0.2 | 0.0 | 0.4 | | 0.1 |
| PDB_INSTANCE | 39 | 0.0 | 0.0 | 0.1 | | 0.1 |
| MEMORY_RESIZE_OPS | 22 | 0.1 | 0.0 | 0.1 | | 0.1 |
| SERVICE_NAME | 6 | 0.0 | 0.0 | 0.1 | | 0.1 |
| **Total** | **15,438,406** | **278** | **207** | **1,536** | **264** | **888** |

- **Pull of one new snapshot:** 1.05 s, about 6,500 rows. Checking the row
  counts of all tables against the source: 5 to 13 s.
- **CLOBs over the link** work, also in one `INSERT ... SELECT` that compares
  the remote rows with a local table. The first pull is slow, 15 ms per text.
  Texts average 21,000 characters, the longest has 580,347.
- **Basic compression**, sorted by statistic and snapshot: SYSSTAT 448 to 72
  MB, EVENT_HISTOGRAM 520 to 72, PARAMETER 120 to 17. Unsorted: SQLSTAT 80 to
  41, ASH 34 to 11.
- **Report run time** is about the same or shorter as the reader: 14 to 34 s
  against 17 to 38 s in most runs, 88 to 103 s against 90 to 105 s for daily
  windows with SQL Monitor.

## Privileges used

| Account | Has |
|---|---|
| `C##AWRSPK_SRC` (source, root) | CREATE SESSION, the README's required and optional SELECT grants (not `DBA_HIST_SQL_PLAN`, not `DBMS_WORKLOAD_REPOSITORY`), `CONTAINER_DATA = ALL` |
| `AWRREPO_SPK` (PDB1) | CREATE SESSION, CREATE TABLE, CREATE DATABASE LINK, quota on its tablespace |
| `AWR_SPK_CDB1` (PDB1) | CREATE SESSION, SELECT on the 27 repository tables. A DBA creates its views |

## What the plan needs, by phase

**B-1**
- B2: drop `DBA_HIST_DATABASE_INSTANCE`; fill the `V$` views over the link.
- B6: `add_source` on a CDB root must check `CONTAINER_DATA`. A check that
  works with the source user's own rights: `DBA_HIST_PDB_INSTANCE` returns only
  `CON_ID` 1 when it is missing. Add the `ALTER USER` to the grants.
- B1: generate the ASH and PDB_INSTANCE views with the `CON_ID` swap; store the
  source's own `CON_ID` in the registry. For a PDB source, map the DBID in the
  `DBA_HIST_REPORTS` view and test it with a real PDB source.
- B1: generate the `DBA_HIST_SEG_STAT` and `DBA_HIST_SEG_STAT_OBJ` views with
  the container in `TS#` (`04c`), and add a check that the reader's view has one
  name per `(dbid, ts#, obj#, dataobj#)`. If the owner takes
  `con_dbid_report.patch`, the plain views are enough.
- The acceptance test "same as on the source" needs a source that has not
  purged since the first pull, or a trial reader as in `07`.
- Unique keys need `CON_DBID`: 349 `sql_id`s exist in two containers, and
  "missing by `sql_id`" skipped two texts.
- A link gets the `db_domain` as suffix, and with `global_names = TRUE` its
  name must equal the source's global name. This database has FALSE.

**B-2**
- One `:hi` for all tables, `last_snap_id` from the registry.
- Check against the source in `status`: row counts only between the source's
  oldest snapshot and `:hi`. With an upper bound alone, 21 of 24 tables reported
  a false difference after the purge. For the lookup tables and
  `DBA_HIST_REPORTS`, counts say nothing: look for source keys the repository
  lacks. `05_top_up.sql` does both.
- `DBA_HIST_SEG_STAT_OBJ` is merged, not "only rows missing" (change 5b): a
  real name replaces `** MISSING`, never the reverse.
- Run the job a few minutes after the hour, or `AUTO` ends one snapshot early
  until the next pull.
- Pull more often than the source's retention purge, or section 06 history has
  holes.

**B-3**
- B4 is wrong for a quiet database: ASH was 1.5% of the space here, SYSSTAT
  and EVENT_HISTOGRAM together 68% (tables and indexes, without LOBs). They
  grow with the number of snapshots, not with load: 0.86 MB per snapshot for
  everything but LOBs. Projected linearly to 400 days: about 8 GB per source
  with hourly snapshots, 32 GB with 15-minute ones.
- So partition these two as well, by snapshot range, and compress old
  partitions. A batched delete of them is the expensive purge.
- Section 06 reads the whole history of each statement. Its "first seen", plans
  and counts rightly differ from the source from the first purge on. With 13
  months its run time grows. Measure it.

**B-4**
- The fleet works as is. The server should show pull lag, since the reader's
  file name and most of the page look like the source's.
- The report's copyable commands (`AWR_REPORT_HTML`, `DISPLAY_AWR`) do not work
  in the repository. They must be run on the source, while it still has the
  snapshots.

## Not tested

A source reached as a PDB; more than one source in the repository; a busy
database; RAC; a real network link; a repository that is not in a PDB; the
`simple` template and the `quiet` design; the pages in a browser (only the
HTML text was compared).

## Files

| File | |
|---|---|
| `01_source_user.sql`, `01b_container_data.sql` | source user |
| `02_repo_schema.sql` | repository schema |
| `04c_reader_seg_names.sql` | segment views with one key per container |
| `06_seg_names.sql` | check of the segment names, fails when they are unsafe |
| `07_reader_as_purged.sql` | trial reader, cut to what the source still has |
| `con_dbid_report.patch` | proposed fix of sections 14 and 17, not applied |
| `03_pull.sql` | link, tables, first pull. Has no upper bound: see change 2 |
| `04_reader.sql`, `04b_reader_con_id.sql` | reader as planned, then the `CON_ID` change |
| `05_top_up.sql` | incremental pull and check against the source |
| `run_pair.sh`, `compare.py` | the comparison |
| `cleanup.sql` | not run |

Passwords are arguments. The ones used are in `~/.awrspk.env` (0600) on the VM;
the reports and logs are in `~/awrspk_out`. `~/awr_isrv_b0_con` is a copy of the
tree with `con_dbid_report.patch` applied.

## Database objects left in place

`cleanup.sql` removes all of them.

- Root: common user `C##AWRSPK_SRC` (it also exists in `PDB1`, without
  privileges there).
- `PDB1`: tablespace `AWR_SPK_TS` (6 GB limit). Its datafile and redo also reach
  the standby through Data Guard; the standby was not looked at.
- `PDB1`, `AWRREPO_SPK` (2.9 GB): database link `AWR_SPK_SRC`; 24 `DBA_HIST_*`
  tables, each with one index named after it (`SYSSTAT_IX`); `SRC_DB`,
  `SRC_INSTANCE`, `SRC_USERS`; `AWR_SPK_LOG`, `AWR_SPK_STATE`; the compression
  test tables `AWR_SPK_CMP_SYSSTAT`, `_EVHIST`, `_PARAM`, `_SQLSTAT`, `_ASH`.
- `PDB1`, `AWR_SPK_CDB1`: 24 `DBA_HIST_*` views, `V$DATABASE`, `V$INSTANCE`,
  `ALL_USERS`.
- `PDB1`, `AWR_SPK_CDB1T` (trial reader): the same 27 views, table
  `AWR_SPK_LOST`.

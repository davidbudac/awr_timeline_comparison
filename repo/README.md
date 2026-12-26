# AWR repository

Keeps the AWR history of several databases in one place, for longer than each
of them keeps it. The report runs against it unchanged: every source gets a
reader account whose views have the names the report reads.

```
 source PROD1                          repository (a PDB, 19c EE + Partitioning)
 user C##AWRREPO_SRC   <-- db link --  AWRREPO      tables of all sources, packages
 (SELECT only)                         AWR_PROD1    views of PROD1 only  <-- the report
 source PROD2          <-- db link --  AWR_PROD2    views of PROD2 only  <-- the report
```

A source is only read. All tables, code and jobs live in the repository.
Diagnostic Pack is needed on every source, as for the report itself.

A scheduler job per source copies each new snapshot a few minutes after it
ended; another one removes what is older than 13 months.

## Install

All commands run from the project root, as a DBA of the database that will
hold the repository. That must be a PDB or a non-CDB, not a CDB root. (Tested
in a PDB only.)

```sql
CREATE TABLESPACE awrrepo_ts DATAFILE SIZE 1G AUTOEXTEND ON NEXT 256M MAXSIZE 30G;
```
```sh
sqlplus dba@repo @repo/install.sql AWRREPO_TS        # [quota], default UNLIMITED
```

It creates the account `AWRREPO` (without a password: nobody logs in as it),
the registry, the tables, three packages and the daily purge job. `AWRREPO` gets
two system privileges, `CREATE DATABASE LINK` and `CREATE JOB`. It reads no AWR
of this database. Running it again replaces the packages, leaves tables and data
alone, and makes the pull jobs of sources that have none yet.

**Update.** After an update of `repo/`, run `install.sql` again, then make the
views of the existing readers again:

```sh
sqlplus dba@repo @repo/reader_views.sql              # [alias], default all sources
```

It creates or replaces the views and repeats the grants; no history is touched
and no source is read.

## Add a source

**1. On the source**, once, **as SYSDBA**: make the account the link uses.
Nothing else in `repo/` runs on a source.

```sh
sqlplus "sys@prod1 as sysdba" @repo/source_user.sql C##AWRREPO_SRC   # in a CDB root
sqlplus "sys@pdb1 as sysdba"  @repo/source_user.sql AWRREPO_SRC      # in a PDB or a non-CDB
```

The role `DBA` is not enough: it can read the views of `SYS`, but not grant
them. The script says so before it changes anything. Every other script in
`repo/` works with a DBA account.

It grants `CREATE SESSION` and `SELECT` on the views of the grant list in the
REFERENCE.md ("Grants"), the optional ones included. **In a CDB root it also sets
`CONTAINER_DATA = ALL`.** Without it the account sees only the rows of the
root itself, without any error: on the test database 38% of the ASH rows.

**2. In the repository:**

```sh
sqlplus dba@repo @repo/add_source.sql PROD1 "//prodhost:1521/prod1" C##AWRREPO_SRC
```

The script asks for the source user's password and for one for the new reader
`AWR_PROD1`. Optional arguments follow the user, `""` skips one:

| Argument | Meaning |
|---|---|
| `dbid` | which AWR history, when the source shows more than one (below) |
| `days` | how far back the first pull goes; default: all the source has |
| `NOPDB` | the source is a CDB root that has no PDB at all |

It stops, with the reason, and stores nothing when

- the link does not work, or a view is not readable (all of them are listed),
- the columns of a view differ from the repository's (listed),
- the account lacks `CONTAINER_DATA` in a CDB root,
- the source shows several histories and no `dbid` was given,
- the history, the alias or the account `AWR_<ALIAS>` exists already.

The check for `CONTAINER_DATA` only sees whether the account can read rows of
any PDB. An account that was limited to some PDBs passes it, and the others are
then missing without a warning: use `ALL`, as `source_user.sql` does.

A clock that is more than 3 minutes off only warns.

**A source that is a PDB** can show two histories: its own, if the PDB takes
snapshots of its own, and the root's. The script lists both with their period
and stops; run it again with the DBID to keep. The root's history is partial
inside a PDB: snapshots, SQL and ASH, but no system statistics. One history
can be registered only once.

**Link name.** The link is `AWR_SRC_<ALIAS>` plus this database's `DB_DOMAIN`.
With `GLOBAL_NAMES = TRUE` Oracle wants the source's global name there, so it
becomes `PROD1.EXAMPLE.COM@AWR_SRC_PROD1`. The script does that by itself.

**Before the first pull: room for redo.** A first backfill writes much more redo
and flashback logs, in the repository database, than the data it stores. On the
test database it was **about 120 to 138 MB of redo per day of 15-minute
history** of one quiet source (96 snapshots a day). 35 days are then 4 to 5 GB,
plus flashback logs where flashback is on. If the
recovery area fills up, the **whole database** stops (ORA-19809, "archiver
error"), not only the pull. This has happened: while history was loaded into the test
repository, its 10 GB recovery area filled and the database hung for 50 minutes.
Oracle did not give up the flashback logs inside their retention to make room.
So:

- look at `V$RECOVERY_FILE_DEST` and `V$RECOVERY_AREA_USAGE` first;
- pull in steps, `pull('PROD1', 3)`, and look again after each one;
- see that archived logs are backed up and removed in between, and that a
  standby database keeps up;
- the same holds for every other large load or removal in the repository.
  `drop_source.sql` deletes row by row: about 0.7 KB of redo per row was
  measured ("Sizing"), so a source with 5 million rows would write 3 to 4 GB. The nightly
  purge drops partitions and writes next to nothing.

**3. Pull once by hand:**

```sql
EXEC awrrepo.awr_pull.pull('PROD1')        -- all closed snapshots since the last pull
```

This first pull is the large one, so you choose when. `add_source` has already
made the job `AWR_PULL_PROD1`; it does nothing until the first pull has been
started and does all later ones. If the first pull fails or is stopped
(`pull('PROD1', 3)` stops after 3 days of history), the job goes on with the rest.

The pull goes day by day from the oldest snapshot, or from the oldest one inside
the retention. Each day is one transaction, so a pull that fails or is killed
leaves whole days only, and the next one goes on after the last.

When the source purges snapshots while a pull is reading them, the pull stops
with "changed on the source during the pull" and stores nothing of that day.
Start it again: it goes on with the snapshots that are left.

**A gap.** When the source purges snapshots before they were pulled (the job was
off for weeks, or the source keeps very little), they are lost. `status.sql`
shows this as `GAP` as soon as it has happened. The next pull goes on with the
oldest snapshot that is left, ends with status `GAP` instead of `OK`, and lists the
numbers in `PULL_LOG`; from then on `status.sql` shows them as `HOLE`. A snapshot
that was dropped on the source by hand looks the same.

**4. Run the report** as the reader, as on any database:

```sh
./run_awr_trend.sh awr_prod1/password@repo AUTO
```

In `fleet.conf`: `prod1_repo|awr_prod1/password@repo`. `DBIDS` is not needed.
`run_awr_fleet.sh` and the server (`server/`) take the reader like any other
database, detailed reports and day profile included. See "In the server" below.

## The jobs

| Job of `AWRREPO` | Runs | Does |
|---|---|---|
| `AWR_PULL_<ALIAS>` | 6 minutes after each expected snapshot, at least hourly | pulls every closed snapshot since the last pull |
| `AWR_PURGE_JOB` | daily, 02:50 | removes history older than the retention, refreshes stale optimizer statistics |

**When a snapshot is closed.** 5 minutes after it ended, for every table and
source (`SETTLE_MIN` in `admin_pkg.sql`). `DBA_HIST_SNAPSHOT` shows a snapshot
only once it is written completely, so the margin covers what is written around
it, such as the persisted reports of its last minute. The job adds one minute.
It takes the interval from the last snapshots pulled and follows them when they
move, for example after a restart of the source.

**When a pull fails**, the message is in `PULL_LOG` and in `SRC_DB.LAST_ERROR`, and
the job counts as failed in the scheduler. Its next run tries again from the
same snapshot. Nothing sends a mail: watch `LAST_ERROR` and `LAST_PULL`, or the
scheduler's failures. A pull has no time limit. While one waits for a link that
hangs, its source is neither pulled nor purged; `status.sql` shows `running` and,
after 3 hours, a `WARNING`. Ending that session (`MODULE` is `AWR_PULL <ALIAS>`)
frees the source.

```sql
EXEC awrrepo.awr_admin.set_enabled('PROD1', 'N')     -- no pull at all, 'Y' allows it again
EXEC DBMS_SCHEDULER.DISABLE('AWRREPO.AWR_PULL_PROD1')   -- only by hand
```

`set_enabled` leaves the job in the scheduler: it starts as before and ends at
once. A pull that is running stops before its next day and is logged as `FAILED`,
"source PROD1 is disabled"; what it has stored stays.

### The purge

**Retention** is one number for all sources, 400 days (13 months):

```sql
UPDATE awrrepo.repo_setting SET keep_days = 760;  COMMIT;     -- 31 at least
SELECT awrrepo.awr_admin.cut_date FROM dual;                  -- what that means today
```

**The cut date** is the first day of the month in which the retention ends. On
2026-12-25, 400 days back is 2025-11-20, so the cut is 2025-11-01. A snapshot
that began before it goes (but see "Wrong dates"). History therefore lives 400 to about 430 days, and
is removed once a month; on the other nights the purge finds nothing. A first pull uses the
same date: it takes nothing that the next purge would remove.

**Wrong dates.** The clock of a source can have been wrong for a while. The purge
goes by the order of the snapshots, and rather keeps too much than removes good history:

- Dated more than a day in the future: the snapshot keeps nothing. It goes
  together with the older ones around it.
- Dated before the cut, but taken after a snapshot that is inside the retention: it
  stays until that one goes. Snapshots with right dates also stay too long, when
  one before them was taken while the clock was some months ahead.

In the second case the month of the oldest such date and all later months stay, **for
every source**, so the repository grows. The purge ends `OK`, but with a `WARNING`
that names both snapshots, in `PURGE_LOG` and in `status.sql`.

When you see that warning and do not want to wait, remove the snapshot with the wrong date
by hand and purge again:

```sql
DELETE FROM awrrepo.dba_hist_snapshot
WHERE  dbid = (SELECT dbid FROM awrrepo.src_db WHERE alias = 'PROD1') AND snap_id = 4711;
COMMIT;
EXEC awrrepo.awr_purge.purge
```

`status.sql` then shows a `HOLE` there. While the source still has the snapshot, the
number of snapshots differs from the source as well, in `verify.sql` too.

**What a purge does**, in this order:

1. The old snapshots of every source leave `DBA_HIST_SNAPSHOT`. From then on no
   report sees them.
2. The monthly partitions before the cut are **dropped**, in all 19 tables with
   history. A partition stays while any source still has a snapshot in it, and no
   partition is dropped while a pull runs that has not got beyond the cut yet.
3. The rows of the one snapshot that crossed the cut are **deleted** from the
   month that stays, and so are reports generated before the first snapshot that
   is left, and SQL texts that no remaining row names. These deletes are small, unless
   many rows without a snapshot lie in months that stay: left behind by hand, or because
   a purge was killed before it dropped its months and the retention was made longer
   before the next one. So let a purge that was cut off finish before you
   raise `KEEP_DAYS`.

Names of segments, services and users stay. Rows of `PULL_LOG` and `PURGE_LOG`
live as long as the history, those of `PULL_LOG_TABLE` 35 days.

**The job** calls `awr_purge.daily`: the purge, then optimizer statistics for
the tables that have changed by more than 10%. By hand:

```sql
EXEC awrrepo.awr_purge.purge                  -- every source, now
EXEC awrrepo.awr_purge.purge('PROD1')         -- one source; drops a month only when no other source needs it
```

Before you shorten the retention, look at the cut date: there is no way back,
the source has long purged that history itself.

**While it runs**, reports go on. A source is purged while no pull of it runs, and the
other way round: the purge waits up to 10 minutes for a pull, another purge or
`drop_source`, then leaves that source out
and ends as failed; the pull job skips that run.

**When a purge is killed or fails**, run it again or wait for the next night: it
finishes what is left. Until then `status.sql` says

```
last purge 2026-12-25 14:45, CUT OFF: its session ended first, the next purge removes the rest, ...
```

and the next purge sets that `PURGE_LOG` row from `RUNNING` to `KILLED`. No report
sees anything of a half purged month. The line `(partitions)` of `PURGE_LOG` and
`status.sql` counts what was dropped; its number of rows comes from the optimizer
statistics.

**Rewriting a month** gives space back that deleted rows or many small pulls
left behind. No job does it, because it writes the whole month as redo again:

```sql
EXEC awrrepo.awr_purge.compact(DATE '2026-11-15')   -- the partitions of November 2026
EXEC awrrepo.awr_purge.compact                      -- every finished month not done yet
```

It was tried on one month with 3 snapshots only. Take one small month first,
and look at the recovery area. Pulls wait meanwhile. A report that is reading that month
can fail with ORA-08103, as when a purge drops it: run it again.

## Look after it

| | |
|---|---|
| `@repo/status.sql [alias] [QUICK]` | jobs, last pull, last error, lag, holes; rows and MB per table and the comparison with the source. Counts all rows; `QUICK` leaves the tables out |
| `@repo/reader_views.sql [alias]` | makes the reader views again, after an update |
| `@repo/verify.sql <alias>` | only the comparison, for scripts; exit code 1 when a count differs in either direction or keys are missing |
| `@repo/drop_source.sql <alias>` | asks for the alias again, then removes the reader, link and **all history** of that source. `<alias> <alias>` or `<alias> FORCE` does not ask. Refused while a pull of it runs or its reader is connected |
| `AWRREPO.PULL_LOG`, `PULL_LOG_TABLE` | one row per pull; rows and seconds per table |
| `AWRREPO.PURGE_LOG` | one row per purge and source, and one for the partitions it dropped |

**How the comparison works.** Tables with snapshots: the rows of the snapshots the
source still has, between the first and the last pulled one, counted on both
sides. What the source has purged since is no difference. Names, SQL texts and
reports: the keys the source has and the repository lacks. `new` is a name that
came up after the last pull, not an error.

**When a source took no snapshot** (it was down, or hung), nothing is missing in
the repository, and `status.sql` shows neither `GAP` nor `HOLE`: the snapshot
numbers go on without a break. The report leaves out the windows that have no
snapshot at an edge, as it does on the source. The test database hung from about 09:37
to 10:27; it has snapshot 7208 of 09:30 and 7209 of 10:24, and so has the
repository.

Only one pull of a source runs at a time; a second one by hand stops with
"another pull of PROD1 is running", the job just ends. The lock is a row of
`AWRREPO.SRC_LOCK` and goes with the session. After a pull was killed `status.sql`
says `CUT OFF`, and the next pull sets its `PULL_LOG` row from `RUNNING` to `KILLED`.
That blocks nothing.

**Columns differ.** A release update can add a column to a `DBA_HIST_*` view.
`add_source` then names it and stops. A source that is already registered keeps
working: the pull asks for the repository's columns by name. To take the new
column over, every source must have it first, because the next pull of a source
without it fails:

1. `ALTER TABLE awrrepo.<view> ADD (...)`, and the same for `awrrepo.STG_<view
   without DBA_HIST_>` if there is one.
2. `tools/gen_repo_ddl.sh --columns <connect to a database of that release>`,
   and commit the two files it writes.

The reader views can stay as they are, they list the columns they had.

## In the server

Each reader has one view more than the report reads, `AWRREPO_SOURCE`: the alias
of the source, the end of the last snapshot pulled, the last pull and the last
error. The server reads it together with the snapshot calendar. The home page, `/db/<alias>` and the bar
above a report then say

> repository copy of PROD1, last pull 4 min ago

and warn when the last pull failed, or when the newest snapshot is older than
two snapshot intervals. For a database that is read directly they say nothing.
Nothing is known until the calendar of the alias was read once, and an old
calendar says "last known pull"; see `server/README.md`, "A copy in the AWR
repository".

A long pause between snapshots on the source gives the warning too. The text says when the
last pull that worked ended, and that it brought nothing newer if one was due by
then. It cannot say why: the reader's view does not know what the source has. Run
`repo/status.sql`, which asks the source. A pull that hangs or was killed, a disabled job
and a source switched off with `set_enabled` leave no error, so "The last pull failed"
does not appear for them; only the snapshot gets older.

## What a reader sees differently

- **`AUTO`** is the last full hour of the repository's clock, and ends at the
  last pulled snapshot. The report says so when it moved the end. Sources and
  repository must share a time zone.
- **Top bar:** `PROD1 / REPOPDB`. The report adds the container it runs in.
- **`./run_awr_trend.sh --check`** works for a reader and counts the snapshots
  the repository holds. It shows no host and only "Oracle 19.0", and asks for a
  grant on `DBA_HIST_SQL_PLAN`, which the repository does not carry: the query
  of the plan-change card runs on the source.
- **A PDB source with two histories.** The reader has only the registered one. On
  the source the report chooses for each run, and takes the root's when the
  PDB's own snapshots do not cover the windows. Such a run shows other windows
  and fewer numbers than the reader's.
- **The state of the last pull.** The report looks past the end of its window
  in a few places. AWR stores a 10-minute undo row with the first snapshot
  after it: the row that crosses the end of the newest window arrives with the
  next pull, and until then undo and transactions in "Host and memory" can be a
  little off from the source's. And the schema that ran a statement last
  decides whether it is marked as a system statement.
- **Another length of history.** Once the source purges, or when the first pull
  did not take everything (`days`), Top SQL (section 06: "first seen",
  execution counts, plan lists) differs from a run on the source, and so does the
  day profile (section 16) when its days reach back before one of the two. Both
  are right for the history they have.
- **Segment I/O (section 14) can differ from a run on a CDB root, and is right here.** Two
  containers can use the same object number. The report on the source adds
  such segments up under one of the names; the reader keeps them apart. The
  repository also keeps names the source has replaced by `** MISSING` or `** TRANSIENT`.
- **Users** that were dropped on the source keep their name.
- **Order of equal rows.** Lists without a tiebreaker (section 06 plans, 18, 29)
  can show rows with equal values in another order, and where a list is cut, another
  one of them. Two runs on the source can do that too.
- **Copyable commands** in the report (`AWR_REPORT_HTML`, `DISPLAY_AWR`) must be
  run on the source, while it still has those snapshots. In the repository they
  do not work.
- **File name** of the report: `awr_trend_<database>_<dbid>_...`, exactly as for a run
  on the source, so the name does not tell the two apart. The top bar does.
- `side/create_weekly_baselines.sql` does not apply.

A reader has `CREATE SESSION` and `SELECT` on the tables of `AWRREPO`. Its views
show one source, but a person who logs in as a reader can select from
`awrrepo.*` directly and see all of them.

### Checked: the fleet report, readers against sources

2026-12-25, `run_awr_fleet.sh` with `FLEET_DETAIL=all` and `FLEET_PROFILE_DAYS=7`; four
aliases, the readers `AWR_CDB1` and `AWR_PDB1` and the two sources direct.
Fleet rows were compared line by line, after masking the alias, the connect
string, the run id and "CDB1 / PDB1". The repository had 8 days of the CDB root, the source
35. Both windows and all their prior windows and profile days are inside the 8 days.

| Window | Source | Score reader / direct | Fleet row |
|---|---|---|---|
| 1 h to 08:00, 6 prior hours | CDB root | 11 / 11 | identical, 253 lines |
| | PDB | 0 / 3 | different, see below |
| 15 min to 02:00, 3 prior | CDB root | 12 / 12 | identical, 237 lines |
| | PDB | 3 / 3 | identical but for one note |

- **The PDB, first window.** Its own snapshots do not cover these hours. The direct run
  took the root's history: all 7 windows valid, but no system statistics, so only
  Top SQL scored. The reader has only the PDB's own history, ended at its
  snapshot of 07:19, and had one valid window.
- **The note, second window.** The direct run says which of the two histories it
  reads. The reader sees one, so there is nothing to say.
- **Detailed reports, CDB root.** All sections equal except 06 (35 days of history
  against 8), 14 (segment names the source has lost, and object numbers shared by two
  containers), the caller's name in 19, and the order of equal rows in 18 and 29.
- **Detailed report, PDB, second window.** The same: 06 (the source has purged the
  snapshot of 11-27, the reader has it), the note, and the order in 18.

**A report run writes redo in some databases.** It changes no data. But with
`DB_LOST_WRITE_PROTECT` on (`AUTO` on the test database, which has a standby), Oracle
logs each block it reads into the buffer cache. These two fleet runs and two
single reports fell between two snapshots with 541 MB of redo, 519 MB of it "redo size
for lost write detection" (`DBA_HIST_SYSSTAT`). That holds for the report on any such
database, not only for a repository. Plan the archived logs of a fleet schedule
accordingly.

## How it is stored

- One table per view, with the view's name and columns: `repo/ddl/tables.sql`,
  generated by `tools/gen_repo_ddl.sh` from `repo/ddl/views.conf` (keys,
  partitioning) and `repo/ddl/columns_19c.txt`. `lint.sh` fails when the report
  reads a view that is missing there.
- **Partitions:** all tables with history are partitioned by month, small ones
  too, so that one rule can purge all of them. The snapshot-keyed views carry no
  usable time column; the repository adds `REPO_DATE`, the day the snapshot
  ended, which the reader views leave out. ASH goes by its own `SAMPLE_TIME`,
  persisted reports by `GENERATION_TIME`. All indexes are local.
- **Compression:** basic table compression, part of Enterprise Edition. It
  works only for direct-path inserts, and such a transaction may not use a
  link. So a pull first copies a day into temporary tables (`STG_*`), then
  writes all tables in one local transaction. That transaction locks the
  tables against other writers: pulls of two sources take turns there. Reports
  are not blocked.
- **Row order.** A pull writes the rows of a table sorted by statistic (or event,
  parameter, ...), then by snapshot. For a first backfill, which writes a whole day at once,
  that is what makes compression work:

  | 8 days, 15-minute snapshots | by statistic | by snapshot |
  |---|---|---|
  | `SYSSTAT` | 22 MB | 80 MB |
  | `EVENT_HISTOGRAM` | 26 MB | 33 MB |
  | `PARAMETER` | 6 MB | 16 MB |
  | `SQLSTAT` | 9 MB | 13 MB |

  The price: one snapshot of `SYSSTAT` is then spread over about 325 blocks, not 12, so
  reading a few snapshots through the index costs more. A report does not
  suffer: with 8 days of history the reader took 4.8 to 8.5 s and the source 16.7
  to 21.2 s for the same window. So the order stays. A job that pulls one
  snapshot at a time writes 12 blocks either way: its history has the size of the
  right column, and `compact` does not change the order of rows.
- **SQL texts** are fetched for the statements that the pulled SQL statistics,
  ASH rows and reports name.

## Sizing

Everything here was measured on one quiet test database: a CDB root with one PDB,
about 5,900 rows per snapshot, in a UTF-8 repository on a small VM. The number of snapshots drives the
size there, not the load.

**Space of one source**, 819 snapshots (8.5 days at 15 minutes), indexes
included. Nearly all of it came from first backfills, which compress best:

| Table | Rows per snapshot | Rows | MB |
|---|---|---|---|
| `EVENT_HISTOGRAM` | 2,900 | 2,055,188 | 98 |
| `SYSSTAT` | 2,056 | 1,683,864 | 74 |
| `REPORTS` | 32 | 10,688 | 47 |
| `PARAMETER` | 500 | 409,500 | 21 |
| `SQLSTAT` | 97 | 69,828 | 18 |
| `SYSMETRIC_SUMMARY` | 161 | 131,859 | 10 |
| `SYSTEM_EVENT` | 230 | 169,421 | 10 |
| `ACTIVE_SESS_HISTORY` | 77 | 21,189 | 7 |
| `SEG_STAT` | 88 | 69,518 | 7 |
| `BG_EVENT_SUMMARY` | 171 | 132,571 | 7 |
| the other tables, names included | | 112,946 | 19 |
| **without SQL texts** | | | **319** |
| `SQLTEXT` | 11 new ones | 3,316 | 155 |

Rows per snapshot are those of recent pulls; the older ones had fewer events. The MB are
the source's share, by rows, of tables that three sources fill. `REPORTS` is too large:
it holds space that earlier tests freed.

That is 0.39 MB per snapshot, 37 MB a day at 15 minutes. History pulled one
snapshot at a time takes more (see "Row order"), by calculation 0.5 MB. **Projected**, not
measured, for 400 to 430 days of such a database, plus the SQL texts:

| Snapshots | A day | 13 months |
|---|---|---|
| hourly | 12 MB | 5 GB |
| every 15 minutes | 48 MB | 21 GB |

**The SQL texts can double that.** Their 3,316 rows take 155 MB (47 KB each), and a
snapshot brought 11 new ones: about 0.5 MB per snapshot, if that rate held, so 5 GB more
for hourly snapshots and 21 GB for 15 minutes. It should fall, because a text is stored
once and old ones are purged when nothing names them; and part of the 155 MB is not text (the
texts of the CDB root alone are 55 MB). How far was not measured: plan
with a range of 5 to 10 GB and 21 to 42 GB.

A busy source adds ASH: one row per active session and 10 seconds, so 20 average active
sessions are 170,000 rows a day. How many MB that is was not measured.

**Indexes** were built anew in this version (snapshot columns first, prefix
compression): `EVENT_HISTOGRAM` 80 to 47 MB, `SYSSTAT` 59 to 32 MB, `PARAMETER` 15 to
8 MB, for the same rows.

**Time and redo:**

| | Time | Redo |
|---|---|---|
| First pull, 36 days of hourly snapshots (714) | 371 s | not measured |
| First pull, per day of 15-minute snapshots | | 120 to 138 MB |
| One pull of one snapshot by the job | 1.7 s on average, 9 s at most (46 pulls) | 2.2 MB (one pull) |
| The same per day: hourly / every 15 minutes, by calculation | | 53 / 210 MB |
| Purge: 3 empty partitions dropped, 3 sources | 1.2 s | 0.15 MB |
| Purge: 36 partitions with 19,120 rows dropped | 2 s | not measured alone |
| Purge that finds nothing, 3 sources | 0.06 s | 0.01 MB |
| **780,442 rows removed with `DELETE`** | 88 s | **535 MB** |
| One partition of `SYSSTAT` rewritten, 380,000 rows kept | 4.6 s | 13 MB |

The `DELETE` was an accident of the tests: rows without a snapshot, left behind by an
interrupted test load, lay in months the purge does not drop. The
recovery area grew by 732 MB, archived logs and flashback logs together. It shows
why whole partitions are dropped, and what `drop_source` costs.

Every first pull of a source ends with optimizer statistics for all tables of the
repository. Six of the 24 tables took 12 MB of redo and 3 s for that, however small the new
source is.

## Not tested

All tests ran on one quiet test database: a CDB root and its PDB as sources, the
repository in the same PDB, snapshots every 15 minutes in the root. Not tried:

- a RAC source;
- a busy source: how long a pull takes there, and how much space ASH and SQL texts need;
- a source on another host over a real network, or a link that hangs in the
  middle of a pull;
- a real source with hourly snapshots (only views that show every fourth one of a
  15-minute source), or one with AWR baselines (they keep single old
  snapshots, which `status.sql` should then show between holes);
- 13 months of history. The longest a source had was 35 days; that a report stays as fast,
  and the projected size, are assumptions;
- a weekly report over 52 windows on such a history;
- the purge of a large month. Dropped partitions with rows were small ones, of a
  source with five snapshots. The search for unused SQL texts
  reads all ASH and SQL statistics of the source in one statement;
- a report that reads the very month a purge is dropping. Readers that read other
  months at that moment were not disturbed; one that began before the purge and
  still needs the old month could fail with ORA-08103;
- `compact` on a large month;
- a repository in a non-CDB;
- the explorer report (the default of `run_awr_trend.sh`) row by row. Through a
  reader it runs without an error and gives a file of the same size as on the
  source, with the same list of snapshots. The comparison section by section
  was made with `REPORT=classic`, which reads the same views.

## Tests

`tools/test_repo_tools.sh` tests the two scripts under `tools/` without a
database and is part of `tools/check.sh`.

`repo/test/run_tests.sh` needs a database, so it is not part of
`tools/check.sh`. Its header lists the stages and settings. It works on one
test database: the CDB root as the first source, the PDB with the repository
itself as the second. **The stage `small` removes the second source and adds it again**:
snapshots the PDB itself has purged since are then gone for good, and the
run counts of its job start again at 0. `jobs` takes
two snapshots in the PDB. `gone` and `old` add and remove a third source made of views;
`clock` makes one of seven snapshots written by hand, for the purge after a wrong clock;
`old` tests the purge with five snapshots dated 13 and 14 months back, and
changes the retention meanwhile. Do not run any of this against a repository in use.

The stages `verify` and `isolation` only read. `sqltext` deletes one SQL text that no
row of its container names. The others load history: look at the recovery area
first (see "Before the first pull"). On the test database `gone` wrote 102 MB of redo and
`old` 241 MB in 4 minutes, with at most 65 MB in one step; `clock` 0.3 MB; `verify`, `sqltext` and `isolation` together 13 MB, one pair of hourly
reports 4 to 11 MB.

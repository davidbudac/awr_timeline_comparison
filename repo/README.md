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
main README, the optional ones included. **In a CDB root it also sets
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

## The jobs

| Job of `AWRREPO` | Runs | Does |
|---|---|---|
| `AWR_PULL_<ALIAS>` | 6 minutes after each expected snapshot, at least hourly | pulls every closed snapshot since the last pull |
| `AWR_PURGE_JOB` | daily, 02:50 | removes history older than the retention |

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

**Retention** is one number for all sources, 400 days (13 months):

```sql
UPDATE awrrepo.repo_setting SET keep_days = 760;  COMMIT;     -- 31 at least
EXEC awrrepo.awr_purge.purge                                  -- now, not tonight
```

A purge first takes the old snapshots away from the readers, then deletes their
rows from each table in batches of 50,000. SQL texts that no remaining row names
go last, in one transaction; names of segments, services and users stay. If a
purge fails or is killed at any point, the next one that ends `OK` in `PURGE_LOG`
has removed the rest. A source is purged while no pull of it runs,
and the other way round: the purge waits up to 10 minutes, the pull job skips
that run. Rows of `PULL_LOG` live as long as the history, those of
`PULL_LOG_TABLE` 35 days. In this version the space stays allocated to the
emptied monthly partitions.

## Look after it

| | |
|---|---|
| `@repo/status.sql [alias] [QUICK]` | jobs, last pull, last error, lag, holes; rows and MB per table and the comparison with the source. Counts all rows; `QUICK` leaves the tables out |
| `@repo/verify.sql <alias>` | only the comparison, for scripts; exit code 1 when a count differs in either direction or keys are missing |
| `@repo/drop_source.sql <alias>` | asks for the alias again, then removes the reader, link and **all history** of that source. `<alias> <alias>` or `<alias> FORCE` does not ask. Refused while a pull of it runs or its reader is connected |
| `AWRREPO.PULL_LOG`, `PULL_LOG_TABLE` | one row per pull; rows and seconds per table |
| `AWRREPO.PURGE_LOG` | one row per purge and source |

**How the comparison works.** Tables with snapshots: the rows of the snapshots the
source still has, between the first and the last pulled one, counted on both
sides. What the source has purged since is no difference. Names, SQL texts and
reports: the keys the source has and the repository lacks. `new` is a name that
came up after the last pull, not an error.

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

## What a reader sees differently

- **`AUTO`** is the last full hour of the repository's clock, and ends at the
  last pulled snapshot. The report says so when it moved the end. Sources and
  repository must share a time zone.
- **Top bar:** `PROD1 / REPOPDB`. The report adds the container it runs in.
- **The state of the last pull.** The report looks past the end of its window
  in a few places. AWR stores a 10-minute undo row with the first snapshot
  after it: the row that crosses the end of the newest window arrives with the
  next pull, and until then undo and transactions in "Host and memory" can be a
  little off from the source's. And the schema that ran a statement last
  decides whether it is marked as a system statement.
- **More history than the source.** Once the source purges, Top SQL's "first
  seen", execution counts and plan lists, and the day profile can differ from
  a run on the source. Both are right for the history they have.
- **Segment I/O can differ from a run on a CDB root, and is right here.** Two
  containers can use the same object number. The report on the source adds
  such segments up under one of the names; the reader keeps them apart. The
  repository also keeps names the source has replaced by `** MISSING` or `** TRANSIENT`.
- **Users** that were dropped on the source keep their name.
- **Copyable commands** in the report (`AWR_REPORT_HTML`, `DISPLAY_AWR`) must be
  run on the source, while it still has those snapshots.
- **File name** of the report: the same pattern as on the source.
- `side/create_weekly_baselines.sql` does not apply.

A reader has `CREATE SESSION` and `SELECT` on the tables of `AWRREPO`. Its views
show one source, but a person who logs in as a reader can select from
`awrrepo.*` directly and see all of them.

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
- **Size** on a quiet test database: 0.35 MB per snapshot for a CDB with one
  PDB, half of the 0.86 MB measured without compression, plus the SQL texts
  (109 MB for 2,800 statements, in a UTF-8 database two bytes per character).
- **SQL texts** are fetched for the statements that the pulled SQL statistics,
  ASH rows and reports name.

## Not tested

All tests ran on one quiet test database: a CDB root and its PDB as sources, the
repository in the same PDB, snapshots every 15 minutes in the root. Not tried:

- a source on another host, or a link that hangs in the middle of a pull;
- a source with hourly snapshots, or with AWR baselines (they keep single old
  snapshots, which `status.sql` should then show between holes);
- the time a purge takes in a large repository. The search for unused SQL texts
  reads all ASH and SQL statistics of the source in one statement;
- a repository in a non-CDB.

## Tests

`tools/test_repo_tools.sh` tests the two scripts under `tools/` without a
database and is part of `tools/check.sh`.

`repo/test/run_tests.sh` needs a database, so it is not part of
`tools/check.sh`. Its header lists the stages and settings. It works on one
test database: the CDB root as the first source, the PDB with the repository
itself as the second. It removes and adds the second source on every run (the
run counts of its job start again at 0), takes
two snapshots in the PDB, and adds and removes a third source made of views.
Do not run it against a repository in use.

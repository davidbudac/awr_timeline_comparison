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

This version pulls by hand. The hourly job and the purge follow.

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
the registry, the tables and two packages. It reads no AWR of this database.
Running it again replaces the packages and leaves tables and data alone.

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

**3. Pull:**

```sql
EXEC awrrepo.awr_pull.pull('PROD1')        -- all closed snapshots since the last pull
EXEC awrrepo.awr_pull.pull('PROD1', 3)     -- at most 3 more days of history
```

The first pull goes day by day from the oldest snapshot. Each day is one
transaction, so a pull that fails or is killed leaves whole days only, and the
next one goes on after the last. A snapshot is taken 5 minutes after it ended
at the earliest.

When the source purges snapshots while a pull is reading them, the pull stops
with "changed on the source during the pull" and stores nothing of that day.
Start it again: it goes on with the snapshots that are left.

Pull more often than the source purges, otherwise the history has a hole. The
next pull then prints a warning and writes it to `PULL_LOG`, and `status.sql`
lists the missing snapshot numbers as `HOLE`. (A snapshot that was dropped on
the source by hand looks the same.)

**4. Run the report** as the reader, as on any database:

```sh
./run_awr_trend.sh awr_prod1/password@repo AUTO
```

In `fleet.conf`: `prod1_repo|awr_prod1/password@repo`. `DBIDS` is not needed.

## Look after it

| | |
|---|---|
| `@repo/status.sql [alias]` | last pull, last error, period, holes, rows and MB per table. Counts all rows |
| `@repo/verify.sql <alias>` | compares row counts and keys with the source; exit code 1 when a count differs in either direction or keys are missing |
| `@repo/drop_source.sql <alias>` | asks for the alias again, then removes the reader, link and **all history** of that source. `<alias> <alias>` or `<alias> FORCE` does not ask. Refused while a pull of it runs or its reader is connected |
| `AWRREPO.PULL_LOG`, `PULL_LOG_TABLE` | one row per pull; rows and seconds per table |

Only one pull of a source runs at a time; a second one stops with "another pull
of PROD1 is running". The lock is a row of `AWRREPO.SRC_LOCK` and goes with the
session. A pull that was killed leaves its `PULL_LOG` row at `RUNNING`. That
blocks nothing.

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

## Tests

`tools/test_repo_tools.sh` tests the two scripts under `tools/` without a
database and is part of `tools/check.sh`.

`repo/test/run_tests.sh` needs a database, so it is not part of
`tools/check.sh`. Its header lists the stages and settings. It works on one
test database: the CDB root as the first source, the PDB with the repository
itself as the second. It removes and adds the second source on every run.
Do not run it against a repository in use.

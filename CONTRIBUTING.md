# Contributing

Thanks for taking a look. This is a pure SQL\*Plus toolkit: the report is
built by anonymous PL/SQL blocks that print HTML through `DBMS_OUTPUT`, so a
few rules here are unusual. Read this before changing anything under `sql/`.

## Before you open a pull request

```sh
./tools/check.sh      # what CI runs: lint.sh, bash -n, Python parse,
                      # server unit tests, client JS unit tests,
                      # repository tools (no DB needed)
```

If you changed a section's markup or client script, also regenerate the
synthetic demo and commit it with the change (CI fails on a stale page):

```sh
python3 demo/gen_demo_report.py           # writes docs/examples/demo_busy_db*.html
python3 docs/gen_policy_doc.py            # only when sql/lib/metric_policy.plsql changed
```

Every SQL change should also be run against a real Oracle 19c database
(Diagnostic + Tuning Pack). `demo/verify_report.js` is a headless browser
smoke test that works on any generated report (see `demo/README.md`).

## Ground rules

- **Read-only.** The driver and every numbered section issue `SELECT` only:
  no DDL, DML, `COMMIT` or scratch schema. Shared SQL lives in `@@`-included
  files under `sql/lib/`, or in a `BULK COLLECT`-ed collection inside one
  section. Only two directories write to a database, both optional and never
  part of a report run: `side/` (AWR baselines) and `repo/` (the repository
  database, never a source).
- **No new required grants.** A view not in the README's grant list
  (`DBA_HIST_EVENT_HISTOGRAM`, `DBA_HIST_SQL_PLAN`, ...) is read only
  through dynamic SQL inside a handler for ORA-00942 / ORA-01031 that shows a
  "needs SELECT on" note (lint check 35).
- **No new external dependencies.** ECharts (from a CDN, or inlined from
  `vendor/`) is the only one, and everything degrades when it is missing.
  New visual components are inline SVG / CSS.
- **The fleet report never edits single-DB files.** Fleet code lives only in
  `run_awr_fleet.sh`, `awr_fleet_extract.sql`, `sql/fleet/` and
  `sql/lib/templates/fleet/`.
  Each per-DB fleet fragment ends with an `<!-- AWR-DB: <alias> OK -->`
  sentinel and carries byte-exact `<!-- FLEET-COUNTS ... -->` comments that
  `run_awr_fleet.sh` parses for scoring: change both sides together.
- **The server edits no generator file.** `server/` makes reports only by
  running the wrappers. It owns exactly one SQL file, `server/sql/probe.sql`
  (the snapshot calendar, and the pull state of a repository reader): SELECT
  only, no grant beyond the report's, and it includes
  `sql/lib/dbid_resolve.sql` instead of copying its rule.
- **The repository changes no report and never writes to a source.** `repo/`
  holds all its DDL and DML and runs only in the repository database; sources
  are read over a link. `repo/source_user.sql`, which makes the account for that
  link, is the one script a DBA runs on a source. When a
  section starts to read another `DBA_HIST_*` view, add it to
  `repo/ddl/views.conf`, run `tools/gen_repo_ddl.sh --columns <connect>` against
  a 19c database and add the grant to `repo/source_user.sql` (lint check 36).
  Test with `repo/test/run_tests.sh` (needs a database).
- **Portable shell.** The wrappers run on AIX / Solaris DB hosts: no
  GNU-only flags (`grep -o`, `sed -E`, `find -maxdepth`, `tar -z`,
  unguarded `date -d`). `lint.sh` checks for them.

## SQL\*Plus traps

- **Tilde.** Every section runs `SET DEFINE '~'`, so any `~word` (even in a
  comment or string) prompts "Enter value for" and silently truncates the
  section. Write tildes out in prose. In CSS, the general-sibling combinator
  is a tilde too: avoid it.
- **Include paths resolve from the project root.** Write
  `@@sql/lib/<file>`, never `@@lib/...`; per-template lists are
  `@@~template_dir/<file>.sql`.
- **Two `@file`s on one line** run only the first. Load defaults and the
  driver as two separate commands.
- **A `;` at the end of an inline `--` comment** ends a top-level SQL
  statement early (ORA-00936). Harmless inside PL/SQL blocks.
- **Any bare `SELECT` leaks into the HTML** (the spool is on). Emit markup
  with `DBMS_OUTPUT.PUT_LINE` and pass user-visible strings (SQL text, names)
  through `DBMS_XMLGEN.CONVERT`.
- **Emitted text is pure ASCII.** Use HTML entities in markup and `\uXXXX`
  in JavaScript; a multi-byte character arrives as `?` on a non-UTF-8 client
  (lint check 25).
- **Lines stay under 32767 bytes** and per-window strings must not assume a
  small window count: stream long markup in a loop instead of `LISTAGG`.
- **PL/SQL declarations:** plain variables first, then the `@@` includes
  (they declare subprograms), with `metric_policy.plsql` first among them.
- **`v <> ''` is never true** in Oracle (an empty string is NULL): test
  `IS NOT NULL`.
- The driver pins `NLS_NUMERIC_CHARACTERS = '.,'` and English day / month
  names; keep both (numbers and names round-trip through strings).

## AWR traps

- Filter every AWR view with `dbid IN (~dbid_list)`, never `= ~dbid` (a PDB
  migrated from a non-CDB keeps history under its old DBID). Which DBIDs are
  in the list is decided in `sql/lib/dbid_resolve.sql` only; after changing it
  run `tools/test_dbid_resolve.sh <connect>` (needs a database, reads no AWR).
  `DBA_HIST_REPORTS` uses `~report_dbid_list`: a PDB's reports carry the CDB
  DBID.
- `DBA_HIST_SYSSTAT`, `_SYSTEM_EVENT` and `_BG_EVENT_SUMMARY` have no
  `*_DELTA` columns: compute end minus begin (see `02_load_profile.sql`).
- `DB CPU` exists only in `DBA_HIST_SYS_TIME_MODEL` (microseconds).
- `DBA_HIST_PARAMETER` fans out per container in a CDB: collapse by
  `con_id` (lowest wins).
- A skipped window (restart, missing snapshot) is unknown, never zero.
- Use `~step_hours/24` as the cadence multiplier, never a literal `7`.

## Client scripts and styles

`sql/lib/js_*.plsql` and `css_*.plsql` are generated. Edit
`sql/lib/src/*.js` or `*.css`, then run `tools/js2plsql.sh` (lint check 24
fails on a stale file). CSS alias tokens (`--surface`, `--line`, ...) are
declared on `body`, not `:root`, or the dark theme never reaches them.

## Scoring

There is one scoring rule and one policy table:
`sql/lib/metric_policy.plsql` (`policy_bucket()`). Every section that
assigns a severity calls it; the diagnostic views (sections 20-30) explain
findings but never add one. When you change the policy, regenerate
`docs/metric_policy.html` and the demo.

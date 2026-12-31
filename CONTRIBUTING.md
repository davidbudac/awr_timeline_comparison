# Contributing

Thanks for taking a look. This is a pure SQL\*Plus toolkit: the report is
built by anonymous PL/SQL blocks that print HTML through `DBMS_OUTPUT`, so a
few rules here are unusual. Read this before changing anything under `sql/`.

## Before you open a pull request

```sh
./tools/check.sh      # what CI runs: lint.sh, bash -n, Python parse,
                      # server and terminal UI tests, client JS unit tests,
                      # repository tools (no DB needed)
```

If you changed a section's markup or client script, also regenerate the
synthetic demo and commit it with the change (CI fails on a stale page):

```sh
python3 demo/gen_demo_report.py           # writes docs/examples/demo_busy_db*.html
python3 demo/gen_demo_explorer.py         # writes docs/examples/demo_busy_db_explorer.html
                                          # and demo_busy_db_explorer_classic.html
python3 docs/gen_policy_doc.py            # only when sql/lib/metric_policy.plsql changed
python3 docs/gen_site_data.py             # home page data, from the demo
NODE_PATH=<node_modules with playwright> node docs/gen_shots.js [name ...]
                                          # README and site screenshots, from the demo
```

CI checks the first three. Screenshots are not checked: retake them when the
pages look different.

Every SQL change should also be run against a real Oracle 19c database
(Diagnostic + Tuning Pack). `demo/verify_report.js` is a headless browser
smoke test that works on any generated report but a tidy one,
`demo/verify_explorer.js` on an explorer page with `DESIGN=classic`,
`demo/verify_tidy.js` on one with the default look (see `demo/README.md`).

## Ground rules

- **Read-only.** The driver and every numbered section issue `SELECT` only:
  no DDL, DML, `COMMIT` or scratch schema. Shared SQL lives in `@@`-included
  files under `sql/lib/`, or in a `BULK COLLECT`-ed collection inside one
  section. Only two directories write to a database, both optional and never
  part of a report run: `side/` (AWR baselines) and `repo/` (the repository
  database, never a source).
- **The preflight check knows the grants.** `sql/check/main.sql` tests the
  views that REFERENCE.md lists under "Grants"; change both together (lint
  check 36).
- **No new required grants.** A view not in the grant list of REFERENCE.md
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
- **The terminal UI edits no generator file either.** `tui/awr_tui.sh` is bash
  4.3+ and POSIX tools only, for AIX 7.2: no `tput`, `mktemp`, `readlink`, no
  Python. A new parameter of a wrapper needs a field in its form (a test
  compares them).
- **The repository changes no report and never writes to a source.** `repo/`
  holds all its DDL and DML and runs only in the repository database; sources
  are read over a link. `repo/source_user.sql`, which makes the account for that
  link, is the one script a DBA runs on a source. When a
  section starts to read another `DBA_HIST_*` view, add it to
  `repo/ddl/views.conf`, run `tools/gen_repo_ddl.sh --columns <connect>` against
  a 19c database and add the grant to `repo/source_user.sql` (lint check 39).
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
  statement early (ORA-00936). Harmless inside PL/SQL blocks (lint check
  38).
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

## The packed page

The file a report run writes holds the page compressed. `awr_trend.sql` includes
`sql/lib/page_head.sql`, then everything prints as ever, but the lines collect in
the session's memory; `sql/lib/pack_page.sql` packs them into one element and
`AWR_Z` (`sql/lib/src/js_unpack.js`) writes the page from it, unchanged.
`sql/lib/pack.plsql` describes the format.

- A section prints with `DBMS_OUTPUT.PUT_LINE` and must not
  `SET SERVEROUTPUT` (lint check 37).
- `python3 tools/unpack_report.py report.html > plain.html` gives the plain page
  back, for an editor, grep or diff.
- `demo/awrdemo/pack.py` is the Python twin; `tools/js_explorer_tests.js` holds
  the reader to it, value by value.
- Comments and indentation in `src/` cost nothing in a report: the generators
  drop them.

## The explorer report

`awr_explorer.sql` (`REPORT=explorer`) splits the work the other way round:
SQL extracts, the page compares. With `DESIGN=classic` the result has to be the
classic report, line by line, for any window: a change to a section is a change
in both places. The default page, tidy, shows the same numbers as rows.

- `sql/explorer/NN_*.sql` each print one data part: tables with one row per AWR
  snapshot interval, no windows, no scoring, packed by column into one element.
  `sql/lib/ix_put.plsql` describes the format and holds the snapshot list, the
  deltas and the writer.
- `sql/explorer/src/20_world.js` reads the tables and resolves the windows
  (the rules of `windows_cte.sql`). `src/NN_sXX_*.js` print the HTML of
  `sql/XX_*.sql` from it, one file per section, with the shared rules
  (`policy_bucket()`, the finding cards, the number formats) in
  `15_helpers.js` and `3x_*.js`. None of it touches the DOM; it runs in node.
- `src/90_page.js` puts the page together and writes it, with the classic
  report's own head, styles and scripts, which `awr_explorer.sql` prints after
  `<!--ix NAME-->` lines. `src/91_compare.js` is the Compare panel, `css_ix.css`
  its styles.
- `python3 tools/explorer_build.py` turns `src/` into `sql/explorer/app.plsql`,
  and refreshes `src/12_literals.js`: the fixed texts and scripts of the
  classic sections, taken from their `.sql` files. Run it after a change to
  either side; `tools/check.sh` fails on a stale file.
- `node tools/js_explorer_tests.js` compares every section with its Python twin
  (`demo/awrdemo/sections/`) for a weekly and a daily comparison, and tries odd
  snapshot grids. `demo/verify_report.js` runs on an explorer page with
  `DESIGN=classic` as it does on a classic report. On a database, compare a classic report and an explorer page
  for the same window.
- `DESIGN=tidy`, the default, is a second page on the same data: `src_tidy/` becomes
  `sql/explorer/tidy.plsql`, printed behind `app.plsql`; its styles are
  `sql/lib/src/css_tidy.css`; `page_tidy.sql` and `page_classic.sql` hold what
  the driver prints around either page. `10_rows.js` takes every number,
  score and severity from the functions of the classic sections and never
  scores by itself, `15_trace.js` the hour-by-hour history of a row (its last
  cell has to be the row's own figure; `verify_tidy.js` compares them),
  `20_draw.js` holds formats and marks, `25_classic_chart.js` the classic
  report's Activity charts (generated: `tools/explorer_build.py` cuts them out
  of `js_timeline.js` and `js_wingrid.js`, so change them there; their colours
  come from `js_wait_colors.plsql`, their other styles are copied from
  `_style.sql` into `css_tidy.css`), `30_parts.js` what a
  row opens to and the diagnosis, `35_charts.js` its charts, `36_motion.js` how
  rows travel to a new place, `37_stage.js` the panel that shows the row under
  the pointer, `38_scope.js` the curve of the whole history, `40_page.js` the
  page and its events. The page is written once; a new comparison goes through
  `COMPARE.change()` and updates it in place, so nothing may depend on a fresh
  document. `38_scope.js` scores every hour for the marks under the curve with
  `HL.policy_bucket`; `verify_tidy.js` compares them with the report's own. A new number in a section has to be reachable there
  too: `node tools/js_explorer_tests.js` compares the rows with the classic
  tables, `demo/verify_tidy.js` the names. Keep the page quiet: a row with a chart is
  for what moved, the rest is a name and a value (`verify_tidy.js` checks it).

## Scoring

There is one scoring rule and one policy table:
`sql/lib/metric_policy.plsql` (`policy_bucket()`). Every section that
assigns a severity calls it; the diagnostic views (sections 20-30) explain
findings but never add one. When you change the policy, regenerate
`docs/metric_policy.html` and the demo.

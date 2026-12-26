--
-- sql/defaults.sql
-- Canonical default values for awr_trend.sql substitution variables.
-- awr_trend.sql does NOT load this file itself, so an explicit caller
-- override (DEFINE before @-loading the driver) is never clobbered.
-- Callers that want defaults must @-load this file first, then run the
-- driver as a SEPARATE start command (a heredoc, or two SQL> commands) --
-- NOT both @files on one command line: SQL*Plus runs only the first @file
-- and treats @awr_trend.sql as a parameter to it, so the driver silently
-- never runs (exit 0, no report).  e.g.:
--   sqlplus user/pw@svc <<'SQL'
--   @sql/defaults.sql
--   @awr_trend.sql
--   SQL
-- The run_awr_trend.sh wrapper loads this file first (as a prompt-safety
-- net) and then sets its own DEFINEs in the same heredoc.
--
-- Edit these per environment if you want site-wide defaults.
--

DEFINE target_end = 'AUTO'
DEFINE win_hours  = 1
DEFINE weeks_back = 4
DEFINE top_n      = 10
DEFINE inst_num   = 0
-- dbids optional comma list of the AWR DBIDs to read.  Empty (the default)
-- chooses from the data: every history that does not overlap another one,
-- and one of those that do (a PDB with its own snapshots also sees the CDB
-- root's).  The rule is in sql/lib/dbid_resolve.sql.  Set it to pin the
-- report, e.g.  DEFINE dbids = '3730626044'.  Spaces are ignored.  A list
-- with no DBID that owns snapshots aborts the run (ORA-01722).
DEFINE dbids      = ''
DEFINE step       = 1
DEFINE step_unit  = 'w'
DEFINE template   = 'comprehensive'
-- debug = 'Y' prints one-line, timestamped progress markers to standard
-- output as each section begins (e.g. "[awr_trend 09:42:18.123] section
-- 06 top_sql ...").  Useful for spotting slow sections on large DBs.
-- Markers are written to stdout only; the HTML report is unaffected.
-- Any value other than 'Y' (case-insensitive) disables the markers.
-- Enabled by default; pass debug='N' (or any non-truthy value) to silence.
DEFINE debug      = 'Y'
-- marker_file optional path to a timeline-marker config file (datetime +
-- label milestones drawn as vertical lines on the dated charts).  Empty =
-- no markers.  See markers.example.sql for the format.
DEFINE marker_file = ''
-- profile_days optional "Day profile" section: every hour of the 24 h
-- ending at target_end is scored against the SAME hour-of-day on the N
-- prior days (1-day cadence, independent of step / step_unit) -- a
-- hour-of-day x metric heatmap that shows WHICH hour of the day changed.
-- 0 (the default) disables the section entirely (report byte-identical to
-- before the feature); a positive whole number is the number of prior
-- days to compare against (z-scores need at least 3).  Section 16 /
-- sql/lib/day_profile_cte.sql.
DEFINE profile_days = 0
-- sqlmon 'Y' (default) runs the SQL Monitor section (18) and the verdict's
-- SQL Monitor pills (17 R6-R9); 'N' skips both, i.e. every DBA_HIST_REPORTS
-- read (its XML parsing can take minutes on a busy DB).
DEFINE sqlmon = 'Y'
-- design picks the report's look (presentation only: every number is in all
-- of them).  Empty (the default) = the report's own: 'tidy' for
-- awr_explorer.sql, 'classic' for awr_trend.sql.  'tidy' (awr_explorer.sql
-- only) is one quiet page of rows, every change on one shared scale, each
-- row opens to its evidence.  'classic' is the v1.6 look, byte-identical to
-- before the option existed.  'quiet' keeps its layout in a neutral, shadcn-like skin (zinc greys, Geist,
-- hairline borders, release flags without boxes).  'dashboard' uses that
-- skin plus a scan-first Summary: KPI cards, the Activity charts as tabs,
-- the findings as an expandable table with "What changed around it"
-- beside it, and a Ctrl+K "Jump to" palette instead of the left rail.
-- Anything else aborts the run (ORA-01722), like an unknown template.
DEFINE design = ''
-- markers optional file-free timeline markers: a list of milestones
-- "WHEN|LABEL" separated by ";;", e.g.
--   DEFINE markers = '2026-06-10 09:00|Release 2.0;;2026-06-11 03:00|Patch'
-- Parsed in-session by sql/lib/markers_inline.sql, so no file on disk is
-- needed.  Ignored when marker_file is set (the file wins).  LABEL must not
-- contain a straight single quote, '|', ';;', or '~'; see that file's
-- header.  Empty = no inline markers.
DEFINE markers = ''
-- echarts selects where the report loads the Apache ECharts library from.
-- Empty (the default) keeps the public CDN
-- (https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js).  A URL
-- (http.../https...) is used verbatim as the <script src> -- point it at an
-- internal mirror on an air-gapped network.  A local filesystem path (e.g.
-- 'vendor/echarts.min.js') is used as the src here, and run_awr_trend.sh
-- then INLINES the file's bytes into the report after generation, producing
-- a single self-contained HTML file that renders charts with no network at
-- all.  (Pure-SQL*Plus callers get the URL/CDN behaviour; the inline step
-- lives in the wrapper -- see CONTRIBUTING.md.)  A pinned copy ships in the repo at
-- vendor/echarts.min.js (Apache-2.0), so echarts='vendor/echarts.min.js' is
-- turnkey offline out of a fresh clone.  The value must not contain a " .
DEFINE echarts = ''
-- The explorer report (awr_explorer.sql, REPORT=explorer in the wrapper)
-- holds the AWR history itself and compares windows in the browser.
-- history_days is how much of it to load, counted back from the newest
-- snapshot: 58 = 8 weeks plus 2 days, so an entire day still has 8 prior
-- weeks.  AWR keeping less is fine, the page uses what there is.
DEFINE history_days = 58
-- explorer_sql: 0 = every statement AWR holds.  30, say, keeps only those
-- that are among the 30 biggest of some snapshot (by elapsed, CPU, gets,
-- reads or executions, in total or per execution), for a smaller file on a
-- database with very many statements; totals and the schema, module and
-- action rankings stay exact.
DEFINE explorer_sql = 0

--
-- awr_explorer.sql -- AWR timeline comparison, computed in the browser (driver)
-- =====================================================================
--
-- The report of awr_trend.sql, with every section, chart and view, but no
-- comparison runs in the database: the page holds the AWR history itself
-- (about 8 weeks by default) and computes the report in the browser.  A
-- Compare panel under the top bar picks the windows: presets (the current
-- hour vs the last 4 weeks, an entire day vs the last 8 weeks, ...), any
-- other window and cadence, and weeks, days or weekdays left out of the
-- baseline.
--
-- Oracle 19c only (Diagnostic + Tuning Pack licensed).  Pure SQL*Plus.
-- READ-ONLY against the target database: only SELECTs on the AWR views, like
-- awr_trend.sql, with the same grants.
--
-- Usage:
--
--   ./run_awr_trend.sh with REPORT=explorer in the environment, or
--
--   sqlplus user/pw@svc
--   SQL> @sql/defaults.sql
--   SQL> @awr_explorer.sql
--
-- Substitution variables: those of awr_trend.sql, with the same meaning
-- (defaults in sql/defaults.sql).  target_end, win_hours, weeks_back, step
-- and step_unit only choose the comparison the page OPENS on, top_n and
-- profile_days what its panel starts with.  target_end = 'AUTO' opens on the
-- newest snapshot.  Its own:
--   history_days     58   days of AWR to load (8 weeks and 2 days, so a whole
--                         day still has 8 prior weeks); fewer when AWR keeps
--                         less, more when the arguments reach further back
--   explorer_sql      0   0 = every statement AWR holds; a number keeps only
--                         that many of the biggest per snapshot
--
-- Output: reports/awr_explorer_<DB>_<DBID>_<YYYYMMDDHH24MI>_run<run_id>.html
--
-- How it works: sql/explorer/00..50 each write one packed data part, one
-- value per AWR interval.  sql/explorer/app.plsql holds the page script
-- (sources in sql/explorer/src): one module per section file sql/NN_*.sql
-- that prints the same HTML from those parts.  The head, scripts and footer
-- of the classic report wait in <template> elements; for every selection the
-- script writes the complete classic page from them.  See CONTRIBUTING.md.
--

SET ECHO          OFF
SET VERIFY        OFF
SET FEEDBACK      OFF
SET HEADING       OFF
SET TERMOUT       OFF
SET TRIMSPOOL     ON
SET TRIMOUT       ON
SET PAGESIZE      0
SET LINESIZE      32767
SET LONG          200000
SET LONGCHUNKSIZE 200000
SET NUMWIDTH      20
SET DEFINE        '~'
SET SQLBLANKLINES ON
SET TAB           OFF
SET SERVEROUTPUT  ON SIZE UNLIMITED FORMAT WRAPPED

WHENEVER SQLERROR EXIT SQL.SQLCODE
WHENEVER OSERROR  EXIT FAILURE

-- the same session pins as awr_trend.sql, for the same reasons
ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,';
ALTER SESSION SET NLS_DATE_LANGUAGE = ENGLISH;

-- Tool version, the same number as in awr_trend.sql
DEFINE awr_version = '1.6.1'

-- --------------------------------------------------------------------
-- Resolve identity, DBIDs, target_end and the include files, once.  The
-- meaning of each variable is documented in awr_trend.sql.
-- --------------------------------------------------------------------
COLUMN run_id               NEW_VALUE run_id               NOPRINT
COLUMN dbid                 NEW_VALUE dbid                 NOPRINT
COLUMN dbid_list            NEW_VALUE dbid_list            NOPRINT
COLUMN dbid_skipped         NEW_VALUE dbid_skipped         NOPRINT
COLUMN report_dbid_list     NEW_VALUE report_dbid_list     NOPRINT
COLUMN db_name              NEW_VALUE db_name              NOPRINT
COLUMN host_name            NEW_VALUE host_name            NOPRINT
COLUMN db_version           NEW_VALUE db_version           NOPRINT
COLUMN caller_user          NEW_VALUE caller_user          NOPRINT
COLUMN generated_at_s       NEW_VALUE generated_at_s       NOPRINT
COLUMN target_end_resolved  NEW_VALUE target_end_resolved  NOPRINT
COLUMN target_end_requested NEW_VALUE target_end_requested NOPRINT
COLUMN step_hours           NEW_VALUE step_hours           NOPRINT
COLUMN report_path          NEW_VALUE report_path          NOPRINT
COLUMN template_name        NEW_VALUE template_name        NOPRINT
COLUMN template_dir         NEW_VALUE template_dir         NOPRINT
COLUMN debug_termout        NEW_VALUE debug_termout        NOPRINT
COLUMN marker_include       NEW_VALUE marker_include       NOPRINT
COLUMN sqlmon_on            NEW_VALUE sqlmon_on            NOPRINT
COLUMN sqlmon_include       NEW_VALUE sqlmon_include       NOPRINT
COLUMN design_name          NEW_VALUE design_name          NOPRINT
COLUMN design_head          NEW_VALUE design_head          NOPRINT
COLUMN design_tail          NEW_VALUE design_tail          NOPRINT
COLUMN dbg_ts               NEW_VALUE dbg_ts               NOPRINT
COLUMN ix_from              NEW_VALUE ix_from              NOPRINT
COLUMN ix_last_snap         NEW_VALUE ix_last_snap         NOPRINT
COLUMN ix_cell              NEW_VALUE ix_cell              NOPRINT

SELECT
    t.run_id                                                       AS run_id,
    dbr.dbid                                                       AS dbid,
    dbr.dbid_list                                                  AS dbid_list,
    dbr.dbid_skipped                                               AS dbid_skipped,
    dbr.report_dbid_list                                           AS report_dbid_list,
    TRIM(d.name)
        || CASE WHEN TO_NUMBER(SYS_CONTEXT('USERENV','CON_ID')) NOT IN (0,1)
                THEN ' / ' || SYS_CONTEXT('USERENV','CON_NAME')
                ELSE '' END                                        AS db_name,
    i.host_name                                                    AS host_name,
    i.version                                                      AS db_version,
    USER                                                           AS caller_user,
    TO_CHAR(SYSTIMESTAMP, 'YYYY-MM-DD HH24:MI:SS TZR')             AS generated_at_s,
    TO_CHAR(dbr.eff_ts, 'YYYY-MM-DD HH24:MI:SS')                   AS target_end_resolved,
    TO_CHAR(dbr.req_ts, 'YYYY-MM-DD HH24:MI:SS')                   AS target_end_requested,
    TO_CHAR(p.step_hours, 'FM99999999990.999999')                  AS step_hours,
    'reports/awr_explorer_'
        || REGEXP_REPLACE(TRIM(d.name), '[^A-Za-z0-9]+', '_') || '_'
        || dbr.dbid || '_'
        || TO_CHAR(SYSDATE, 'YYYYMMDDHH24MI')
        || '_run' || t.run_id
        || '.html'                                                 AS report_path,
    tpl.template_name                                              AS template_name,
    tpl.template_dir                                               AS template_dir,
    CASE WHEN UPPER(TRIM('~debug')) IN ('Y','YES','1','ON','TRUE','T')
         THEN 'ON' ELSE 'OFF' END                                  AS debug_termout,
    CASE WHEN TRIM('~marker_file') IS NOT NULL THEN TRIM('~marker_file')
         WHEN TRIM('~markers') IS NOT NULL THEN 'sql/lib/markers_inline.sql'
         ELSE 'sql/lib/no_markers.sql' END                         AS marker_include,
    sm.sqlmon_on                                                   AS sqlmon_on,
    CASE sm.sqlmon_on WHEN 'Y' THEN 'sql/explorer/50_sqlmon.sql'
                      ELSE 'sql/lib/no_sqlmon.sql' END             AS sqlmon_include,
    dsg.design_name                                                AS design_name,
    CASE dsg.design_name WHEN 'classic' THEN 'sql/lib/no_design.sql'
                         ELSE 'sql/lib/design_head.sql' END        AS design_head,
    CASE dsg.design_name WHEN 'classic' THEN 'sql/lib/no_design.sql'
                         ELSE 'sql/lib/design_tail.sql' END        AS design_tail
FROM v$database d
CROSS JOIN v$instance i
CROSS JOIN (
@@sql/lib/dbid_resolve.sql
) dbr
CROSS JOIN (
    SELECT TO_CHAR(SYSTIMESTAMP, 'YYYYMMDDHH24MISSFF3') AS run_id FROM dual
) t
CROSS JOIN (
    -- an unknown step_unit forces ORA-01722, like in awr_trend.sql
    SELECT TO_NUMBER('~step') *
           CASE LOWER(TRIM('~step_unit'))
               WHEN 'h' THEN 1
               WHEN 'd' THEN 24
               WHEN 'w' THEN 168
               ELSE TO_NUMBER('x')
           END AS step_hours
    FROM dual
) p
CROSS JOIN (
    -- an unknown template forces ORA-01722 too
    SELECT LOWER(TRIM('~template')) AS template_name,
           'sql/lib/templates/' ||
               CASE LOWER(TRIM('~template'))
                   WHEN 'comprehensive' THEN 'comprehensive'
                   WHEN 'simple'        THEN 'simple'
                   WHEN 'dev'           THEN 'dev'
                   ELSE TO_CHAR(TO_NUMBER('x'))
               END AS template_dir
    FROM dual
) tpl
CROSS JOIN (
    SELECT CASE WHEN UPPER(TRIM('~sqlmon')) IN ('N','NO','0','OFF','FALSE','F')
                THEN 'N' ELSE 'Y' END AS sqlmon_on
    FROM dual
) sm
CROSS JOIN (
    -- the look; an unknown one forces ORA-01722, like in awr_trend.sql
    SELECT CASE LOWER(TRIM('~design'))
               WHEN 'classic'   THEN 'classic'
               WHEN 'quiet'     THEN 'quiet'
               WHEN 'a'         THEN 'quiet'
               WHEN 'dashboard' THEN 'dashboard'
               WHEN 'dash'      THEN 'dashboard'
               WHEN 'c'         THEN 'dashboard'
               ELSE CASE WHEN TRIM('~design') IS NULL THEN 'classic'
                         ELSE TO_CHAR(TO_NUMBER('x')) END
           END AS design_name
    FROM dual
) dsg;

-- --------------------------------------------------------------------
-- The history to load, pinned once so every data part sees the same
-- snapshots even when one is taken or purged during the run:
--   ix_last_snap  the newest snapshot of dbid, or for a target_end in the
--                 past the last one within 2 days after it
--   ix_from       history_days before it, or further when window arguments
--                 were given that reach further back (the defaults do not
--                 count: a short history opens on a preset that fits it);
--                 moved up to the first snapshot that exists
--   ix_cell       minutes per cell of the ASH tables: the largest of 60, 30,
--                 20, 15 and 10 that is no longer than the AWR interval and
--                 starts where the snapshots are taken (a window can start at
--                 any snapshot)
-- --------------------------------------------------------------------
WITH last_snap AS (
    SELECT MAX(snap_id) AS snap_id, MAX(end_interval_time) AS end_ts
    FROM   dba_hist_snapshot
    WHERE  dbid IN (~dbid_list)
      AND  dbid = TO_NUMBER('~dbid')
      AND  (~inst_num = 0 OR instance_number = ~inst_num)
      AND  end_interval_time <= CAST(TO_DATE('~target_end_resolved', 'YYYY-MM-DD HH24:MI:SS') + 2 AS TIMESTAMP)
),
bound AS (
    SELECT snap_id,
           CAST(NVL(CAST(end_ts AS DATE), SYSDATE)
                - CASE WHEN ~win_hours = 1 AND ~step_hours = 168 AND ~weeks_back = 4 THEN ~history_days
                       ELSE GREATEST(~history_days, (~weeks_back * ~step_hours + ~win_hours) / 24 + 2)
                  END AS TIMESTAMP) AS from_ts
    FROM   last_snap
),
snaps AS (
    SELECT s.dbid, s.snap_id, MIN(CAST(s.end_interval_time AS DATE)) AS end_dt
    FROM   bound b JOIN dba_hist_snapshot s
      ON   s.dbid IN (~dbid_list)
     AND   (~inst_num = 0 OR s.instance_number = ~inst_num)
     AND   s.end_interval_time >= b.from_ts
    GROUP BY s.dbid, s.snap_id
),
marks AS (
    SELECT (end_dt - TRUNC(end_dt, 'HH24')) * 1440                                      AS mi,
           (end_dt - LAG(end_dt) OVER (PARTITION BY dbid ORDER BY snap_id)) * 1440      AS gap
    FROM   snaps
),
cells AS (
    SELECT c.COLUMN_VALUE AS cell
    FROM   TABLE(SYS.ODCINUMBERLIST(60, 30, 20, 15)) c CROSS JOIN marks m
    GROUP BY c.COLUMN_VALUE
    HAVING c.COLUMN_VALUE <= NVL(MEDIAN(m.gap), 60) * 1.1
       AND AVG(CASE WHEN LEAST(MOD(m.mi, c.COLUMN_VALUE), c.COLUMN_VALUE - MOD(m.mi, c.COLUMN_VALUE)) <= 1
                    THEN 1 ELSE 0 END) >= 0.9
)
SELECT TO_CHAR(NVL((SELECT snap_id FROM bound), -1))                       AS ix_last_snap,
       TO_CHAR(NVL((SELECT MIN(end_dt) FROM snaps), SYSDATE) - 2/1440,
               'YYYY-MM-DD HH24:MI:SS')                                   AS ix_from,
       TO_CHAR(NVL((SELECT MAX(cell) FROM cells), 10))                    AS ix_cell
FROM   dual;

SELECT TO_CHAR(SYSTIMESTAMP, 'HH24:MI:SS.FF3') AS dbg_ts FROM dual;
SET TERMOUT ~debug_termout
PROMPT [awr_trend ~dbg_ts] connected to ~db_name (DBID ~dbid) on host ~host_name as schema ~caller_user
SET TERMOUT OFF

SPOOL ~report_path

-- --------------------------------------------------------------------
-- The page as written: a line of text while the data is unpacked, the parts
-- of the classic page that need no data, each in a <template> (sql/explorer/
-- src/90_page.js puts them together, in the order of awr_trend.sql), then
-- the data parts and the page script.
-- --------------------------------------------------------------------
BEGIN
    DBMS_OUTPUT.PUT_LINE('<!DOCTYPE html>');
    DBMS_OUTPUT.PUT_LINE('<html lang="en"><head><meta charset="utf-8">');
    DBMS_OUTPUT.PUT_LINE('<meta name="viewport" content="width=device-width, initial-scale=1">');
    DBMS_OUTPUT.PUT_LINE('<title>AWR Timeline Comparison &mdash; run ' || '~run_id' || '</title>');
    DBMS_OUTPUT.PUT_LINE('<style>html{color-scheme:light dark} #ix-boot{margin:40vh auto 0;max-width:40em;padding:0 24px;'
        || 'font:15px/1.6 system-ui,sans-serif;text-align:center;opacity:.75}</style>');
    DBMS_OUTPUT.PUT_LINE('</head><body>');
    DBMS_OUTPUT.PUT_LINE('<p id="ix-boot">Reading the AWR history in this file&hellip;</p>');
    DBMS_OUTPUT.PUT_LINE('<noscript><p>This report needs JavaScript.</p></noscript>');
    -- ECharts: the same line as in awr_trend.sql (run_awr_trend.sh inlines a
    -- local file here).  The library stays loaded when the page is rewritten.
    DBMS_OUTPUT.PUT_LINE('<script src="'
        || CASE WHEN TRIM('~echarts') IS NULL
                THEN 'https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js'
                ELSE '~echarts' END
        || '" onerror="document.body.classList.add(''no-charts'')"></script>');
    DBMS_OUTPUT.PUT_LINE('<template id="ix-head">');
END;
/
@@sql/_style.sql
@@sql/lib/viz_head.sql
@@~design_head
@@sql/lib/css_navigation.plsql
@@sql/lib/css_ix.plsql
BEGIN
    DBMS_OUTPUT.PUT_LINE('</template><template id="ix-libs">');
    DBMS_OUTPUT.PUT_LINE('<div class="cdn-warn">Charts hidden: '
        || CASE WHEN TRIM('~echarts') IS NULL
                THEN 'the ECharts CDN (cdn.jsdelivr.net) could not be reached.'
                ELSE 'the ECharts library could not be loaded.' END
        || ' Tables still show every number.</div>');
    DBMS_OUTPUT.PUT_LINE('<script>window.AWR_DATA = window.AWR_DATA || {};</script>');
END;
/
@@sql/lib/js_wait_colors.plsql
@@sql/lib/js_microstrip.plsql
@@sql/lib/js_navigation.plsql
@@sql/lib/js_markers.plsql
@@~marker_include
@@sql/lib/js_wingrid.plsql
@@sql/lib/js_timeline.plsql
-- the scripts that sections 20, 25, 28, 22 and 26 include after their data
BEGIN DBMS_OUTPUT.PUT_LINE('</template><template id="ix-lib-js_loadresp">'); END;
/
@@sql/lib/js_loadresp.plsql
BEGIN DBMS_OUTPUT.PUT_LINE('</template><template id="ix-lib-js_onset">'); END;
/
@@sql/lib/js_onset.plsql
BEGIN DBMS_OUTPUT.PUT_LINE('</template><template id="ix-lib-js_reldelta">'); END;
/
@@sql/lib/js_reldelta.plsql
BEGIN DBMS_OUTPUT.PUT_LINE('</template><template id="ix-lib-js_waithist">'); END;
/
@@sql/lib/js_waithist.plsql
BEGIN DBMS_OUTPUT.PUT_LINE('</template><template id="ix-lib-js_winsim">'); END;
/
@@sql/lib/js_winsim.plsql
BEGIN
    DBMS_OUTPUT.PUT_LINE('</template><template id="ix-foot">');
    DBMS_OUTPUT.PUT_LINE('<footer class="report">');
    DBMS_OUTPUT.PUT_LINE('Generated by awr_explorer.sql v' || '~awr_version'
        || ' &mdash; run ' || '~run_id'
        || ' &mdash; read-only against the source database, no scratch schema.');
    DBMS_OUTPUT.PUT_LINE('</footer>');
END;
/
@@~design_tail
BEGIN DBMS_OUTPUT.PUT_LINE('</template>'); END;
/

-- the data parts
DEFINE _dbg_msg = 'explorer 00 meta (database, history range)'
@@sql/lib/debug_log.sql
@@sql/explorer/00_meta.sql
DEFINE _dbg_msg = 'explorer 10 counters (SYSSTAT, time model, SYSMETRIC, wait events per interval)'
@@sql/lib/debug_log.sql
@@sql/explorer/10_counters.sql
DEFINE _dbg_msg = 'explorer 20 activity (ASH per interval and wait class)'
@@sql/lib/debug_log.sql
@@sql/explorer/20_activity.sql
DEFINE _dbg_msg = 'explorer 30 sql (top statements of every interval)'
@@sql/lib/debug_log.sql
@@sql/explorer/30_sql.sql
DEFINE _dbg_msg = 'explorer 35 io (segments, files, file types)'
@@sql/lib/debug_log.sql
@@sql/explorer/35_io.sql
DEFINE _dbg_msg = 'explorer 40 params (parameter changes)'
@@sql/lib/debug_log.sql
@@sql/explorer/40_params.sql
DEFINE _dbg_msg = 'explorer 45 host (OSSTAT, PGA, memory, undo)'
@@sql/lib/debug_log.sql
@@sql/explorer/45_host.sql
DEFINE _dbg_msg = 'explorer 50 sqlmon (SQL Monitor captures from DBA_HIST_REPORTS; skipped when sqlmon=N)'
@@sql/lib/debug_log.sql
@@~sqlmon_include
DEFINE _dbg_msg = 'all data written; writing the page scripts'
@@sql/lib/debug_log.sql

@@sql/explorer/app.plsql
BEGIN DBMS_OUTPUT.PUT_LINE('</body></html>'); END;
/

SPOOL OFF

SET TERMOUT  ON
SET FEEDBACK ON
SET HEADING  ON
SET PAGESIZE 14

PROMPT
PROMPT ============================================================
PROMPT  Report written to: ~report_path
PROMPT  Run id: ~run_id
PROMPT  (read-only run -- no database objects created or modified)
PROMPT ============================================================
PROMPT

WHENEVER SQLERROR CONTINUE

--
-- server/sql/probe.sql -- snapshot calendar of one database, as JSON
-- =====================================================================
--
-- The only SQL the server owns.  READ-ONLY: SELECT statements and two
-- ALTER SESSION SET NLS_*, no object is created and no row is written.
-- Per hour: AWR snapshots, instance restarts, ASH samples.  It reads
-- DBA_HIST_SNAPSHOT and DBA_HIST_ACTIVE_SESS_HISTORY (and v$database,
-- through the shared resolver), bounded by DBID and by probe_days.
--
-- The AWR history is chosen by sql/lib/dbid_resolve.sql, the same file the
-- report uses, so the calendar shows the hours a report with the same
-- parameters would read.  Never copy that rule here.
--
-- A reader of the AWR repository (repo/) also owns the view AWRREPO_SOURCE:
-- whose copy it reads, the last snapshot pulled, the last pull and its error.
-- USER_VIEWS says whether it is there, and the FROM clause is set accordingly.
-- Any other database gives "repo":null.
--
-- Run by server/app/runner.py from the project root (the include path is
-- relative to it), after sql/defaults.sql and these DEFINEs:
--   target_end win_hours weeks_back step step_unit inst_num dbids
--   probe_days   how many days back to look
--
-- Output (parsed by server/app/snapcal.py), one short line per hour:
--   {"schema":1,"db_now":"...","dbid":"...","dbid_list":"...","dbid_skipped":"...",
--    "repo":{"source":"...","last_snap_end":"...","last_pull":"...","last_error":"..."},
--    "hours":[
--    ["YYYY-MM-DD HH24",snapshots,restart,closed,ash_samples]
--   ,[...]
--   ],"db_end":"..."}
-- A failed statement ends the run before the closing line, so a partial
-- answer is never valid JSON.
--
-- "Hour 09" is 09:00 to 10:00.  A snapshot counts for the hour it closes:
-- the one taken at 10:00:18 belongs to hour 09.  The 5 and 15 minutes are the
-- tolerances the report has for a window edge (sql/lib/windows_cte.sql).
--   restart  1 = the first snapshot after a restart is in this hour, so a
--            window over it has two startup times and is skipped
--   closed   1 = a snapshot in the last 15 minutes of the hour (or up to 5
--            minutes after), so a window can end here or start next hour
--

SET ECHO          OFF
SET VERIFY        OFF
SET FEEDBACK      OFF
SET HEADING       OFF
SET TRIMOUT       ON
SET TAB           OFF
SET PAGESIZE      0
SET LINESIZE      32767
SET DEFINE        '~'
SET SQLBLANKLINES ON

WHENEVER SQLERROR EXIT FAILURE
WHENEVER OSERROR  EXIT FAILURE

ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,';
ALTER SESSION SET NLS_DATE_LANGUAGE = ENGLISH;

COLUMN probe_now          NEW_VALUE probe_now          NOPRINT
COLUMN probe_dbid         NEW_VALUE probe_dbid         NOPRINT
COLUMN probe_dbid_list    NEW_VALUE probe_dbid_list    NOPRINT
COLUMN probe_dbid_skipped NEW_VALUE probe_dbid_skipped NOPRINT
COLUMN probe_repo_from    NEW_VALUE probe_repo_from    NOPRINT

-- A single @ on purpose: that path is relative to the working directory,
-- while @@ would look next to this file first.
-- The clock is read here, in the first query: the server pairs it with the
-- time it started the probe, and the queries below can take minutes.  The
-- closing line reads it again, for the time the probe ended.
SELECT TO_CHAR(SYSDATE, 'YYYY-MM-DD HH24:MI:SS') AS probe_now,
       TO_CHAR(dbr.dbid)  AS probe_dbid,
       dbr.dbid_list      AS probe_dbid_list,
       dbr.dbid_skipped   AS probe_dbid_skipped
FROM (
@sql/lib/dbid_resolve.sql
) dbr;

SELECT CASE COUNT(*)
         WHEN 0 THEN '(SELECT NULL AS source_alias, SYSDATE AS last_snap_end, SYSDATE AS last_pull,'
                     || ' NULL AS last_error FROM dual WHERE 1 = 0)'
         ELSE 'awrrepo_source'
       END AS probe_repo_from
FROM   user_views
WHERE  view_name = 'AWRREPO_SOURCE';

SELECT '{"schema":1,"db_now":"' || '~probe_now'
       || '","dbid":"' || '~probe_dbid'
       || '","dbid_list":"' || '~probe_dbid_list'
       || '","dbid_skipped":"' || '~probe_dbid_skipped'
       || '",'
FROM   dual;

-- The error is free text: control characters become blanks, and ASCIISTR with
-- its backslashes turned into JSON escapes leaves plain ASCII.
SELECT CASE COUNT(*)
         WHEN 0 THEN '"repo":null,"hours":['
         ELSE '"repo":{"source":"' || MAX(r.source_alias)
              || '","last_snap_end":"' || TO_CHAR(MAX(r.last_snap_end), 'YYYY-MM-DD HH24:MI:SS')
              || '","last_pull":"' || TO_CHAR(MAX(r.last_pull), 'YYYY-MM-DD HH24:MI:SS')
              || '","last_error":"'
              || REPLACE(REPLACE(ASCIISTR(REGEXP_REPLACE(SUBSTR(MAX(r.last_error), 1, 400), '[[:cntrl:]]+', ' ')),
                                 '\', '\u'), '"', '\"')
              || '"},"hours":['
       END
FROM   ~probe_repo_from r;

WITH snap AS (
    SELECT s.dbid, s.instance_number, s.snap_id, s.startup_time,
           CAST(s.end_interval_time AS DATE)                      AS end_ts,
           LAG(s.startup_time) OVER (
               PARTITION BY s.dbid, s.instance_number
               ORDER BY s.end_interval_time)                      AS prev_startup
    FROM   dba_hist_snapshot s
    WHERE  s.dbid IN (~probe_dbid_list)
      AND  (~inst_num = 0 OR s.instance_number = ~inst_num)
      AND  s.end_interval_time >= CAST(TRUNC(SYSDATE) - ~probe_days AS TIMESTAMP)
),
snap_h AS (
    SELECT TRUNC(end_ts - 301/86400, 'HH24')                      AS hr,
           COUNT(DISTINCT dbid || '/' || snap_id)                 AS n_snaps,
           MAX(CASE WHEN startup_time <> prev_startup
                    THEN 1 ELSE 0 END)                            AS restart,
           MAX(CASE WHEN end_ts >= TRUNC(end_ts - 301/86400, 'HH24') + 45/1440
                    THEN 1 ELSE 0 END)                            AS closed
    FROM   snap
    GROUP BY TRUNC(end_ts - 301/86400, 'HH24')
),
ash_h AS (
    SELECT TRUNC(CAST(a.sample_time AS DATE), 'HH24')             AS hr,
           COUNT(*)                                               AS n_ash
    FROM   dba_hist_active_sess_history a
    WHERE  a.dbid IN (~probe_dbid_list)
      AND  (~inst_num = 0 OR a.instance_number = ~inst_num)
      AND  a.sample_time >= CAST(TRUNC(SYSDATE) - ~probe_days AS TIMESTAMP)
    GROUP BY TRUNC(CAST(a.sample_time AS DATE), 'HH24')
),
hours AS (
    SELECT NVL(s.hr, a.hr)                                        AS hr,
           NVL(s.n_snaps, 0)                                      AS n_snaps,
           NVL(s.restart, 0)                                      AS restart,
           NVL(s.closed, 0)                                       AS closed,
           NVL(a.n_ash, 0)                                        AS n_ash
    FROM   snap_h s
    FULL OUTER JOIN ash_h a ON a.hr = s.hr
)
SELECT CASE WHEN ROW_NUMBER() OVER (ORDER BY hr) = 1 THEN ' ' ELSE ',' END
       || '["' || TO_CHAR(hr, 'YYYY-MM-DD HH24') || '",'
       || TO_CHAR(n_snaps) || ',' || TO_CHAR(restart) || ','
       || TO_CHAR(closed)  || ',' || TO_CHAR(n_ash) || ']'
FROM   hours
ORDER BY hr;

SELECT '],"db_end":"' || TO_CHAR(SYSDATE, 'YYYY-MM-DD HH24:MI:SS') || '"}'
FROM   dual;

WHENEVER SQLERROR CONTINUE

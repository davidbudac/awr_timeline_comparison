-- repo/test/hist_source.sql <account> <dbid of the root> <dbid to show> <days>
-- Test only.  Run as SYSDBA in the CDB root.  Makes the account <account>
-- (created before with repo/source_user.sql) a source with hourly snapshots:
-- same-named views on the root's own AWR of the last <days> days, thinned to the
-- first snapshot of each hour and numbered anew from 100001 on.  Counters stay
-- right, because AWR stores running totals; what AWR stores per interval (SQL and
-- segment statistics, metrics) is that of the kept snapshot, a part of the hour.
-- ASH, undo and memory rows of the skipped snapshots go to the next kept one, so
-- none is lost.  The views show another DBID, so that the root can be registered
-- as itself at the same time; only DBA_HIST_REPORTS keeps the real one, which a
-- pull takes from V$DATABASE.
-- Then: repo/add_source.sql with this account, a pull, repo/test/hist_shift.sql.
-- The real AWR is only read.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
DECLARE
    v_ts VARCHAR2(128);
BEGIN
    SELECT default_tablespace INTO v_ts FROM dba_users WHERE username = '&1';
    EXECUTE IMMEDIATE 'ALTER USER &1 QUOTA 10M ON ' || v_ts;
END;
/
CREATE TABLE &1..snap_map AS
WITH s AS (
    SELECT snap_id, begin_interval_time AS b, end_interval_time AS e,
           CASE WHEN ROW_NUMBER() OVER (PARTITION BY TRUNC(end_interval_time, 'HH24') ORDER BY snap_id) = 1 THEN 1 ELSE 0 END AS kept
    FROM   dba_hist_snapshot WHERE dbid = &2 AND end_interval_time >= TRUNC(SYSDATE) - &4),
n AS (SELECT snap_id, b, kept, SUM(kept) OVER (ORDER BY snap_id) + 1 - kept AS new_no FROM s)
SELECT snap_id, 100000 + new_no AS new_id, kept,
       NVL(LAG(CASE kept WHEN 1 THEN e END) IGNORE NULLS OVER (ORDER BY snap_id), b) AS begun
FROM   n JOIN (SELECT snap_id, e FROM s) USING (snap_id);
CREATE UNIQUE INDEX &1..snap_map_pk ON &1..snap_map (snap_id);
CREATE INDEX &1..snap_map_ix ON &1..snap_map (new_id);
EXEC DBMS_STATS.GATHER_TABLE_STATS('&1', 'SNAP_MAP')
DECLARE
    v_cols VARCHAR2(32000);
    v_snap BOOLEAN;
    v_n    PLS_INTEGER := 0;
    v_kept PLS_INTEGER;
BEGIN
    FOR t IN (SELECT DISTINCT table_name AS n FROM dba_tab_privs WHERE grantee = '&1' AND owner = 'SYS' AND table_name LIKE 'DBA\_HIST\_%' ESCAPE '\') LOOP
        v_cols := NULL;
        v_snap := FALSE;
        FOR c IN (SELECT column_name AS n FROM dba_tab_columns WHERE owner = 'SYS' AND table_name = t.n ORDER BY column_id) LOOP
            v_snap := v_snap OR (c.n = 'SNAP_ID' AND t.n NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_PDB_INSTANCE'));
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END
                || CASE WHEN c.n = 'DBID' AND t.n <> 'DBA_HIST_REPORTS' THEN '&3 AS "DBID"'
                        WHEN c.n = 'SNAP_ID' AND t.n NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_PDB_INSTANCE') THEN 'm.new_id AS "SNAP_ID"'
                        WHEN c.n = 'BEGIN_INTERVAL_TIME' THEN 'm.begun AS "BEGIN_INTERVAL_TIME"'
                        ELSE 's."' || c.n || '"' END;
        END LOOP;
        EXECUTE IMMEDIATE 'CREATE VIEW &1..' || t.n || ' AS SELECT ' || v_cols || ' FROM sys.' || t.n || ' s'
            || CASE WHEN v_snap THEN ' JOIN &1..snap_map m ON m.snap_id = s.snap_id' END
            || CASE t.n WHEN 'DBA_HIST_REPORTS' THEN ' WHERE 1 = 1' ELSE ' WHERE s.dbid = &2' END
            || CASE WHEN v_snap AND t.n NOT IN ('DBA_HIST_ACTIVE_SESS_HISTORY', 'DBA_HIST_UNDOSTAT', 'DBA_HIST_MEMORY_RESIZE_OPS') THEN ' AND m.kept = 1' END;
        v_n := v_n + 1;
    END LOOP;
    SELECT SUM(kept) INTO v_kept FROM &1..snap_map;
    DBMS_OUTPUT.PUT_LINE(v_n || ' views in &1, ' || v_kept || ' hourly snapshots');
END;
/

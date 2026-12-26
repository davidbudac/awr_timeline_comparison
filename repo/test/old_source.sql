-- repo/test/old_source.sql <account> <dbid of the root> <dbid to show>
-- Test only.  Run as SYSDBA in the CDB root.  Makes the account <account>
-- (created before with repo/source_user.sql) a source with five snapshots of long
-- ago: same-named views on the five newest snapshots of the root's own AWR (that
-- ended 10 minutes ago or earlier), every date of a row moved back with its
-- snapshot.  CUT is the first day of the month 400 days ago, the cut date of a
-- repository that keeps 400 days:
--   1001  in the month before CUT
--   1002  crosses CUT: it ends 5 minutes after it
--   1003  10 days after CUT
--   1004  40 days after CUT, in the next month
--   1006  one day later; there is no 1005, as if it had been purged
-- Table SNAP_MAP says which ones the views show (SHOWN), at first all.  The
-- views show another DBID, so that the root can be registered as itself at the
-- same time; only DBA_HIST_REPORTS keeps the real one, which a pull takes from
-- V$DATABASE.  The real AWR is only read.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
DECLARE
    v_ts VARCHAR2(128);
BEGIN
    SELECT default_tablespace INTO v_ts FROM dba_users WHERE username = '&1';
    EXECUTE IMMEDIATE 'ALTER USER &1 QUOTA 1M ON ' || v_ts;
END;
/
CREATE TABLE &1..snap_map (
    snap_id NUMBER PRIMARY KEY, new_id NUMBER, b DATE, e DATE, back INTERVAL DAY(4) TO SECOND(3), shown VARCHAR2(1) DEFAULT 'Y');
INSERT INTO &1..snap_map (snap_id, new_id, b, e, back)
SELECT snap_id, CASE n WHEN 5 THEN 1006 ELSE 1000 + n END, CAST(b AS DATE), CAST(e AS DATE),
       e - CAST(cut + CASE n WHEN 1 THEN -15 WHEN 2 THEN 5 / 1440 WHEN 3 THEN 10 WHEN 4 THEN 40 ELSE 41 END AS TIMESTAMP)
FROM  (SELECT snap_id, b, e, ROW_NUMBER() OVER (ORDER BY snap_id) AS n
       FROM  (SELECT snap_id, MIN(begin_interval_time) AS b, MAX(end_interval_time) AS e FROM sys.dba_hist_snapshot
              WHERE  dbid = &2 AND end_interval_time < SYSDATE - 10 / 1440 GROUP BY snap_id ORDER BY snap_id DESC)
       WHERE ROWNUM <= 5)
CROSS JOIN (SELECT TRUNC(SYSDATE - 400, 'MM') AS cut FROM dual);
COMMIT;
DECLARE
    v_cols VARCHAR2(32000);
    v_join VARCHAR2(200);
    v_n    PLS_INTEGER := 0;
BEGIN
    FOR t IN (SELECT DISTINCT table_name AS n FROM dba_tab_privs WHERE grantee = '&1' AND owner = 'SYS' AND table_name LIKE 'DBA\_HIST\_%' ESCAPE '\') LOOP
        SELECT CASE WHEN t.n = 'DBA_HIST_REPORTS' THEN 's.generation_time > m.b AND s.generation_time <= m.e'
                    WHEN t.n <> 'DBA_HIST_PDB_INSTANCE' AND COUNT(*) = 1 THEN 'm.snap_id = s.snap_id' END
        INTO   v_join FROM dba_tab_columns WHERE owner = 'SYS' AND table_name = t.n AND column_name = 'SNAP_ID';
        v_cols := NULL;
        FOR c IN (SELECT column_name AS n, data_type AS d FROM dba_tab_columns WHERE owner = 'SYS' AND table_name = t.n ORDER BY column_id) LOOP
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END
                || CASE WHEN c.n = 'DBID' AND t.n <> 'DBA_HIST_REPORTS' THEN '&3'
                        WHEN c.n = 'SNAP_ID' AND v_join IS NOT NULL THEN 'm.new_id'
                        WHEN c.d = 'DATE' AND v_join IS NOT NULL THEN 'CAST(s."' || c.n || '" - m.back AS DATE)'
                        WHEN c.d LIKE 'TIMESTAMP%' AND v_join IS NOT NULL THEN 's."' || c.n || '" - m.back'
                        ELSE 's."' || c.n || '"' END || ' AS "' || c.n || '"';
        END LOOP;
        EXECUTE IMMEDIATE 'CREATE VIEW &1..' || t.n || ' AS SELECT ' || v_cols || ' FROM sys.' || t.n || ' s'
            || CASE WHEN v_join IS NOT NULL THEN ' JOIN &1..snap_map m ON m.shown = ''Y'' AND ' || v_join END
            || CASE WHEN t.n <> 'DBA_HIST_REPORTS' THEN ' WHERE s.dbid = &2' END;
        v_n := v_n + 1;
    END LOOP;
    DBMS_OUTPUT.PUT_LINE(v_n || ' views in &1');
END;
/

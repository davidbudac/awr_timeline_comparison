-- B-0 spike, step 5.  Run as AWRREPO_SPK in PDB1.  No arguments, repeatable.
-- The incremental pull of plan B3 for one source: every table up to the same
-- snapshot :hi, one transaction, seconds per table.  Ends with a row count per
-- table against the source.
-- The lower bound is the last COMPLETE pull (AWR_SPK_STATE), never the highest
-- snap_id a table holds: ASH rows are flushed under the number of the snapshot
-- that is still open, so 03_pull.sql (which has no upper bound) stored half of
-- the ASH rows of the next snapshot.  Rows above the bound are pulled again.
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON SIZE UNLIMITED LINESIZE 200 PAGESIZE 200
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
DECLARE
    v_n PLS_INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_n FROM user_tables WHERE table_name = 'AWR_SPK_STATE';
    IF v_n = 0 THEN
        EXECUTE IMMEDIATE 'CREATE TABLE awr_spk_state AS SELECT dbid, MAX(snap_id) - 2 AS last_snap_id FROM dba_hist_snapshot GROUP BY dbid';
    END IF;
END;
/
DECLARE
    v_dbid NUMBER;
    v_hi   NUMBER;
    v_lo   NUMBER;
    v_t    NUMBER;
    v_t0   NUMBER := DBMS_UTILITY.GET_TIME;
    v_n    NUMBER;
    v_l    NUMBER;
    v_r    NUMBER;
    v_key  VARCHAR2(400);
    PROCEDURE say(p_t VARCHAR2, p_n NUMBER) IS
    BEGIN
        DBMS_OUTPUT.PUT_LINE(RPAD(p_t, 32) || LPAD(p_n, 9) || LPAD((DBMS_UTILITY.GET_TIME - v_t) / 100, 9) || ' s');
    END say;
BEGIN
    SELECT dbid INTO v_dbid FROM src_db;
    SELECT MAX(snap_id) INTO v_hi FROM dba_hist_snapshot@awr_spk_src
    WHERE  dbid = v_dbid AND end_interval_time <= SYSTIMESTAMP - INTERVAL '2' MINUTE;
    SELECT last_snap_id INTO v_lo FROM awr_spk_state WHERE dbid = v_dbid;
    DBMS_OUTPUT.PUT_LINE('snapshots ' || v_lo || ' < snap_id <= ' || v_hi);
    -- snapshot-keyed views
    FOR t IN (SELECT table_name FROM user_tab_columns
              WHERE column_name = 'SNAP_ID' AND table_name LIKE 'DBA\_HIST\_%' ESCAPE '\'
                AND table_name NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_SQLTEXT', 'DBA_HIST_PDB_INSTANCE', 'DBA_HIST_SEG_STAT_OBJ')
              ORDER BY table_name) LOOP
        v_t := DBMS_UTILITY.GET_TIME;
        EXECUTE IMMEDIATE 'DELETE FROM ' || t.table_name || ' WHERE dbid = :1 AND snap_id > :2' USING v_dbid, v_lo;
        EXECUTE IMMEDIATE 'INSERT INTO ' || t.table_name || ' SELECT * FROM ' || t.table_name
            || '@awr_spk_src WHERE dbid = :1 AND snap_id > :2 AND snap_id <= :3' USING v_dbid, v_lo, v_hi;
        say(t.table_name, SQL%ROWCOUNT);
    END LOOP;
    -- reports by report_id
    v_t := DBMS_UTILITY.GET_TIME;
    INSERT INTO dba_hist_reports SELECT * FROM dba_hist_reports@awr_spk_src
    WHERE dbid = v_dbid AND report_id > (SELECT MAX(report_id) FROM dba_hist_reports WHERE dbid = v_dbid);
    say('DBA_HIST_REPORTS', SQL%ROWCOUNT);
    -- lookup views without a LOB: the missing rows
    FOR t IN (SELECT 'DBA_HIST_SEG_STAT_OBJ' AS n, 'dbid, ts#, obj#, dataobj#, con_dbid' AS k FROM dual UNION ALL
              SELECT 'DBA_HIST_SERVICE_NAME', 'dbid, service_name_hash, con_dbid' FROM dual UNION ALL
              SELECT 'DBA_HIST_PDB_INSTANCE', 'dbid, instance_number, startup_time, con_dbid, open_time' FROM dual) LOOP
        v_t := DBMS_UTILITY.GET_TIME;
        EXECUTE IMMEDIATE 'INSERT INTO ' || t.n || ' SELECT * FROM ' || t.n || '@awr_spk_src WHERE dbid = :1 AND ('
            || t.k || ') NOT IN (SELECT ' || t.k || ' FROM ' || t.n || ')' USING v_dbid;
        say(t.n, SQL%ROWCOUNT);
    END LOOP;
    -- SQL text: a join of the remote CLOB with a local table in one statement
    v_t := DBMS_UTILITY.GET_TIME;
    INSERT INTO dba_hist_sqltext SELECT r.* FROM dba_hist_sqltext@awr_spk_src r
    WHERE  r.dbid = v_dbid AND (r.sql_id, r.con_dbid) NOT IN (SELECT l.sql_id, l.con_dbid FROM dba_hist_sqltext l WHERE l.dbid = v_dbid);
    say('DBA_HIST_SQLTEXT', SQL%ROWCOUNT);
    UPDATE awr_spk_state SET last_snap_id = v_hi WHERE dbid = v_dbid;
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('total ' || (DBMS_UTILITY.GET_TIME - v_t0) / 100 || ' s');
    -- the same rows on both sides up to :hi
    v_t := DBMS_UTILITY.GET_TIME;
    FOR t IN (SELECT table_name FROM user_tables WHERE table_name LIKE 'DBA\_HIST\_%' ESCAPE '\' ORDER BY 1) LOOP
        v_key := CASE WHEN t.table_name NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_SQLTEXT', 'DBA_HIST_PDB_INSTANCE', 'DBA_HIST_SEG_STAT_OBJ', 'DBA_HIST_SERVICE_NAME')
                      THEN ' AND snap_id <= ' || v_hi END;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || ' WHERE dbid = :1' || v_key INTO v_l USING v_dbid;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || '@awr_spk_src WHERE dbid = :1' || v_key INTO v_r USING v_dbid;
        DBMS_OUTPUT.PUT_LINE(CASE WHEN v_l = v_r THEN 'equal  ' ELSE 'DIFFER ' END || RPAD(t.table_name, 32) || LPAD(v_l, 10) || LPAD(v_r, 10));
    END LOOP;
    say('count check', NULL);
END;
/
EXIT

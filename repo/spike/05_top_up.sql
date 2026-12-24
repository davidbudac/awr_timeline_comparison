-- B-0 spike, step 5.  Run as AWRREPO_SPK in PDB1.  No arguments, repeatable.
-- The incremental pull of plan B3 for one source: every table up to the same
-- snapshot :hi, one transaction, seconds per table.  Ends with a check against
-- the source: snapshot-keyed tables by row count between the source's OLDEST
-- snapshot and :hi (the repository keeps what the source has purged), the other
-- tables by source keys the repository lacks.  Exits 1 when rows are missing.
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
    v_src_lo NUMBER;
    v_bad  PLS_INTEGER := 0;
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
    FOR t IN (SELECT 'DBA_HIST_SERVICE_NAME' AS n, 'dbid, service_name_hash, con_dbid' AS k FROM dual UNION ALL
              SELECT 'DBA_HIST_PDB_INSTANCE', 'dbid, instance_number, startup_time, con_dbid, open_time' FROM dual) LOOP
        v_t := DBMS_UTILITY.GET_TIME;
        EXECUTE IMMEDIATE 'INSERT INTO ' || t.n || ' SELECT * FROM ' || t.n || '@awr_spk_src WHERE dbid = :1 AND ('
            || t.k || ') NOT IN (SELECT ' || t.k || ' FROM ' || t.n || ')' USING v_dbid;
        say(t.n, SQL%ROWCOUNT);
    END LOOP;
    -- Segment names: the missing rows, and a stored row takes the source's name
    -- when that differs.  Never the other way round: the source replaces names
    -- by '** MISSING: ...' over time, and the repository keeps the name it has.
    v_t := DBMS_UTILITY.GET_TIME;
    MERGE INTO dba_hist_seg_stat_obj l
    USING (SELECT * FROM dba_hist_seg_stat_obj@awr_spk_src WHERE dbid = v_dbid) r
    ON (l.dbid = r.dbid AND l.ts# = r.ts# AND l.obj# = r.obj# AND l.dataobj# = r.dataobj# AND l.con_dbid = r.con_dbid)
    WHEN MATCHED THEN UPDATE SET
        l.owner = r.owner, l.object_name = r.object_name, l.subobject_name = r.subobject_name,
        l.object_type = r.object_type, l.tablespace_name = r.tablespace_name, l.partition_type = r.partition_type
        WHERE r.object_name NOT LIKE '** MISSING%'
          AND (l.owner <> r.owner OR l.object_name <> r.object_name
               OR DECODE(l.subobject_name, r.subobject_name, 0, 1) = 1
               OR DECODE(l.object_type, r.object_type, 0, 1) = 1
               OR DECODE(l.tablespace_name, r.tablespace_name, 0, 1) = 1
               OR DECODE(l.partition_type, r.partition_type, 0, 1) = 1)
    WHEN NOT MATCHED THEN INSERT
        (dbid, ts#, obj#, dataobj#, owner, object_name, subobject_name, object_type, tablespace_name, partition_type, con_dbid, con_id)
        VALUES (r.dbid, r.ts#, r.obj#, r.dataobj#, r.owner, r.object_name, r.subobject_name, r.object_type, r.tablespace_name, r.partition_type, r.con_dbid, r.con_id);
    say('DBA_HIST_SEG_STAT_OBJ', SQL%ROWCOUNT);
    -- SQL text: a join of the remote CLOB with a local table in one statement
    v_t := DBMS_UTILITY.GET_TIME;
    INSERT INTO dba_hist_sqltext SELECT r.* FROM dba_hist_sqltext@awr_spk_src r
    WHERE  r.dbid = v_dbid AND (r.sql_id, r.con_dbid) NOT IN (SELECT l.sql_id, l.con_dbid FROM dba_hist_sqltext l WHERE l.dbid = v_dbid);
    say('DBA_HIST_SQLTEXT', SQL%ROWCOUNT);
    UPDATE awr_spk_state SET last_snap_id = v_hi WHERE dbid = v_dbid;
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('total ' || (DBMS_UTILITY.GET_TIME - v_t0) / 100 || ' s');
    -- the same rows on both sides, from the source's oldest snapshot to :hi
    v_t := DBMS_UTILITY.GET_TIME;
    SELECT MIN(snap_id) INTO v_src_lo FROM dba_hist_snapshot@awr_spk_src WHERE dbid = v_dbid;
    DBMS_OUTPUT.PUT_LINE('rows of snapshots ' || v_src_lo || ' to ' || v_hi || ': repository, source');
    FOR t IN (SELECT c.table_name FROM user_tab_columns c
              WHERE c.column_name = 'SNAP_ID' AND c.table_name LIKE 'DBA\_HIST\_%' ESCAPE '\'
                AND c.table_name NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_SQLTEXT', 'DBA_HIST_PDB_INSTANCE', 'DBA_HIST_SEG_STAT_OBJ')
              ORDER BY 1) LOOP
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || ' WHERE dbid = :1 AND snap_id BETWEEN :2 AND :3'
            INTO v_l USING v_dbid, v_src_lo, v_hi;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || '@awr_spk_src WHERE dbid = :1 AND snap_id BETWEEN :2 AND :3'
            INTO v_r USING v_dbid, v_src_lo, v_hi;
        IF v_l <> v_r THEN v_bad := v_bad + 1; END IF;
        DBMS_OUTPUT.PUT_LINE(CASE WHEN v_l = v_r THEN 'equal  ' ELSE 'DIFFER ' END || RPAD(t.table_name, 32) || LPAD(v_l, 10) || LPAD(v_r, 10));
    END LOOP;
    -- the other tables: counts say nothing once either side has purged
    FOR t IN (SELECT 'DBA_HIST_SEG_STAT_OBJ' AS n, 'dbid, ts#, obj#, dataobj#, con_dbid' AS k FROM dual UNION ALL
              SELECT 'DBA_HIST_SERVICE_NAME', 'dbid, service_name_hash, con_dbid' FROM dual UNION ALL
              SELECT 'DBA_HIST_PDB_INSTANCE', 'dbid, instance_number, startup_time, con_dbid, open_time' FROM dual UNION ALL
              SELECT 'DBA_HIST_SQLTEXT', 'dbid, sql_id, con_dbid' FROM dual UNION ALL
              SELECT 'DBA_HIST_REPORTS', 'dbid, report_id' FROM dual) LOOP
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM (SELECT ' || t.k || ' FROM ' || t.n || '@awr_spk_src WHERE dbid = :1 MINUS SELECT '
            || t.k || ' FROM ' || t.n || ')' INTO v_r USING v_dbid;
        IF v_r > 0 THEN v_bad := v_bad + 1; END IF;
        DBMS_OUTPUT.PUT_LINE(CASE WHEN v_r = 0 THEN 'complete ' ELSE 'MISSING  ' END || RPAD(t.n, 32) || LPAD(v_r, 8) || ' source keys not here');
    END LOOP;
    say('check', v_bad);
    IF v_bad > 0 THEN RAISE_APPLICATION_ERROR(-20001, v_bad || ' table(s) lack rows of the source'); END IF;
END;
/
EXIT

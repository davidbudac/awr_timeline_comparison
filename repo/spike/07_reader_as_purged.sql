-- B-0 spike, step 7.  Run as SYSDBA in the CDB root; works in PDB1.
--   @repo/spike/07_reader_as_purged.sql <password for AWR_SPK_CDB1T>
-- Trial reader AWR_SPK_CDB1T: the views of AWR_SPK_CDB1, limited to what the
-- source still has after its own purge.  Snapshot-keyed views start at the
-- source's oldest snapshot (ASH at its own oldest), and segment names the
-- source has lost read '** MISSING' here too.  If a report through this reader
-- equals the source, purging explains every other difference.  Repeatable.
-- Loopback only: it reads the source's bounds and names in the CDB root.
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON LINESIZE 200
WHENEVER SQLERROR EXIT FAILURE
VARIABLE lo NUMBER
VARIABLE ash NUMBER
VARIABLE lost VARCHAR2(32767)
DECLARE
    v_dbid NUMBER;
BEGIN
    SELECT dbid INTO v_dbid FROM v$database;
    SELECT MIN(snap_id) INTO :lo FROM dba_hist_snapshot WHERE dbid = v_dbid;
    SELECT MIN(snap_id) INTO :ash FROM dba_hist_active_sess_history WHERE dbid = v_dbid;
    FOR r IN (SELECT obj#, dataobj#, ts#, con_dbid FROM dba_hist_seg_stat_obj
              WHERE dbid = v_dbid AND object_name LIKE '** MISSING%') LOOP
        :lost := :lost || CASE WHEN :lost IS NOT NULL THEN ',' END
              || r.obj# || '/' || r.dataobj# || '/' || r.ts# || '/' || r.con_dbid;
    END LOOP;
END;
/
ALTER SESSION SET CONTAINER = pdb1;
DECLARE
    v_n    PLS_INTEGER;
    v_text VARCHAR2(32767);
    v_cols VARCHAR2(32767);
BEGIN
    SELECT COUNT(*) INTO v_n FROM dba_users WHERE username = 'AWR_SPK_CDB1T';
    IF v_n = 0 THEN
        EXECUTE IMMEDIATE 'CREATE USER awr_spk_cdb1t IDENTIFIED BY "&1"';
    END IF;
    EXECUTE IMMEDIATE 'ALTER USER awr_spk_cdb1t DEFAULT TABLESPACE awr_spk_ts QUOTA 10M ON awr_spk_ts';
    EXECUTE IMMEDIATE 'GRANT CREATE SESSION TO awr_spk_cdb1t';
    SELECT COUNT(*) INTO v_n FROM dba_tables WHERE owner = 'AWR_SPK_CDB1T' AND table_name = 'AWR_SPK_LOST';
    IF v_n = 0 THEN
        EXECUTE IMMEDIATE 'CREATE TABLE awr_spk_cdb1t.awr_spk_lost (obj# NUMBER, dataobj# NUMBER, ts# NUMBER, con_dbid NUMBER) TABLESPACE awr_spk_ts';
    END IF;
    FOR t IN (SELECT table_name FROM dba_tab_privs WHERE grantee = 'AWR_SPK_CDB1') LOOP
        EXECUTE IMMEDIATE 'GRANT SELECT ON awrrepo_spk.' || t.table_name || ' TO awr_spk_cdb1t';
    END LOOP;
    EXECUTE IMMEDIATE 'DELETE FROM awr_spk_cdb1t.awr_spk_lost';
    EXECUTE IMMEDIATE q'[INSERT INTO awr_spk_cdb1t.awr_spk_lost
        SELECT TO_NUMBER(REGEXP_SUBSTR(k, '[^/]+', 1, 1)), TO_NUMBER(REGEXP_SUBSTR(k, '[^/]+', 1, 2)),
               TO_NUMBER(REGEXP_SUBSTR(k, '[^/]+', 1, 3)), TO_NUMBER(REGEXP_SUBSTR(k, '[^/]+', 1, 4))
        FROM  (SELECT REGEXP_SUBSTR(:1, '[^,]+', 1, LEVEL) AS k FROM dual CONNECT BY LEVEL <= REGEXP_COUNT(:2, ',') + 1)]'
        USING :lost, :lost;
    COMMIT;
    FOR v IN (SELECT view_name, text FROM dba_views WHERE owner = 'AWR_SPK_CDB1' ORDER BY view_name) LOOP
        v_text := v.text;
        IF v.view_name = 'DBA_HIST_SEG_STAT_OBJ' THEN
            v_cols := NULL;
            FOR c IN (SELECT column_name FROM dba_tab_columns WHERE owner = 'AWR_SPK_CDB1' AND table_name = v.view_name ORDER BY column_id) LOOP
                v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END || CASE c.column_name
                    WHEN 'TS#' THEN 'o.ts# + o.con_dbid * 100000 AS ts#'
                    WHEN 'OWNER' THEN q'[NVL2(x.obj#, '** MISSING **', o.owner) AS owner]'
                    WHEN 'OBJECT_NAME' THEN q'[NVL2(x.obj#, '** MISSING: ' || o.obj# || '/' || o.dataobj#, o.object_name) AS object_name]'
                    WHEN 'SUBOBJECT_NAME' THEN q'[NVL2(x.obj#, '** MISSING **', o.subobject_name) AS subobject_name]'
                    WHEN 'OBJECT_TYPE' THEN q'[NVL2(x.obj#, 'UNDEFINED', o.object_type) AS object_type]'
                    ELSE 'o."' || c.column_name || '"' END;
            END LOOP;
            v_text := 'SELECT ' || v_cols || ' FROM awrrepo_spk.dba_hist_seg_stat_obj o LEFT JOIN awr_spk_cdb1t.awr_spk_lost x'
                || ' ON o.object_name NOT LIKE ''** MISSING%'' AND x.obj# = o.obj# AND x.dataobj# = o.dataobj# AND x.ts# = o.ts# AND x.con_dbid = o.con_dbid'
                || ' WHERE o.dbid = (SELECT dbid FROM awrrepo_spk.src_db)';
        ELSE
            SELECT COUNT(*) INTO v_n FROM dba_tab_columns
            WHERE  owner = 'AWR_SPK_CDB1' AND table_name = v.view_name AND column_name = 'SNAP_ID'
              AND  table_name NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_SQLTEXT', 'DBA_HIST_PDB_INSTANCE');
            IF v_n = 1 THEN
                v_text := v_text || ' AND snap_id >= ' || CASE v.view_name WHEN 'DBA_HIST_ACTIVE_SESS_HISTORY' THEN :ash ELSE :lo END;
            END IF;
        END IF;
        EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW awr_spk_cdb1t.' || v.view_name || ' AS ' || v_text;
    END LOOP;
    SELECT COUNT(*) INTO v_n FROM dba_objects WHERE owner = 'AWR_SPK_CDB1T' AND status <> 'VALID';
    DBMS_OUTPUT.PUT_LINE('from snapshot ' || :lo || ' (ASH ' || :ash || '), ' || v_n || ' invalid views');
END;
/
EXIT

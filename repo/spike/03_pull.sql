-- B-0 spike, step 3.  Run as AWRREPO_SPK in PDB1.
--   @repo/spike/03_pull.sql <source EZConnect> <password of C##AWRSPK_SRC>
-- WARNING, do not reuse as is: the pull has no upper snapshot bound.  It stores
-- part of the ASH rows of the snapshot that is still open.  05_top_up.sql
-- repairs that; a real backfill must stop at a closed snapshot (RESULT.md,
-- change 2).
-- Database link, one table per view (columns taken from the source view),
-- full pull of the source's history for ONE DBID, indexes, statistics, and
-- the log table AWR_SPK_LOG (rows / seconds / segment size per table).
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON SIZE UNLIMITED LINESIZE 200 PAGESIZE 200
WHENEVER SQLERROR EXIT FAILURE
CREATE DATABASE LINK awr_spk_src CONNECT TO c##awrspk_src IDENTIFIED BY "&2" USING '&1';

CREATE TABLE awr_spk_log (
    table_name VARCHAR2(128), n_rows NUMBER, pull_s NUMBER, index_s NUMBER,
    table_mb NUMBER, lob_mb NUMBER, index_mb NUMBER, pulled_at DATE);

-- identity and users of the source
CREATE TABLE src_db AS SELECT dbid, name FROM v$database@awr_spk_src;
CREATE TABLE src_instance AS SELECT d.dbid, i.instance_number, i.instance_name, i.host_name, i.version
    FROM v$instance@awr_spk_src i CROSS JOIN v$database@awr_spk_src d;
CREATE TABLE src_users AS SELECT d.dbid, u.user_id, u.username, u.created
    FROM all_users@awr_spk_src u CROSS JOIN v$database@awr_spk_src d;

DECLARE
    v_dbid NUMBER;
    v_t    NUMBER;
    v_n    NUMBER;
    v_ps   NUMBER;
    v_is   NUMBER;
    PROCEDURE pull(p_view VARCHAR2, p_key VARCHAR2) IS
    BEGIN
        EXECUTE IMMEDIATE 'CREATE TABLE ' || p_view || ' AS SELECT * FROM '
            || p_view || '@awr_spk_src WHERE 1 = 0';
        v_t := DBMS_UTILITY.GET_TIME;
        EXECUTE IMMEDIATE 'INSERT /*+ APPEND */ INTO ' || p_view || ' SELECT * FROM '
            || p_view || '@awr_spk_src WHERE dbid = :1' USING v_dbid;
        v_n := SQL%ROWCOUNT;
        COMMIT;
        v_ps := (DBMS_UTILITY.GET_TIME - v_t) / 100;
        v_t := DBMS_UTILITY.GET_TIME;
        EXECUTE IMMEDIATE 'CREATE INDEX ' || SUBSTR(p_view, 10) || '_IX ON ' || p_view || '(' || p_key || ')';
        v_is := (DBMS_UTILITY.GET_TIME - v_t) / 100;
        INSERT INTO awr_spk_log
        SELECT p_view, v_n, v_ps, v_is,
               (SELECT NVL(SUM(bytes), 0) / 1048576 FROM user_segments WHERE segment_name = p_view),
               (SELECT NVL(SUM(s.bytes), 0) / 1048576 FROM user_segments s JOIN user_lobs l
                    ON s.segment_name IN (l.segment_name, l.index_name) WHERE l.table_name = p_view),
               (SELECT NVL(SUM(bytes), 0) / 1048576 FROM user_segments WHERE segment_name = SUBSTR(p_view, 10) || '_IX'),
               SYSDATE FROM dual;
        COMMIT;
        DBMS_OUTPUT.PUT_LINE(RPAD(p_view, 32) || LPAD(v_n, 10) || LPAD(v_ps, 9) || ' s');
    END pull;
BEGIN
    SELECT dbid INTO v_dbid FROM src_db;
    pull('DBA_HIST_SNAPSHOT', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_SYSSTAT', 'dbid,snap_id,instance_number,stat_name');
    pull('DBA_HIST_SYS_TIME_MODEL', 'dbid,snap_id,instance_number,stat_name');
    pull('DBA_HIST_SYSMETRIC_SUMMARY', 'dbid,snap_id,instance_number,metric_name');
    pull('DBA_HIST_SYSTEM_EVENT', 'dbid,snap_id,instance_number,event_name');
    pull('DBA_HIST_BG_EVENT_SUMMARY', 'dbid,snap_id,instance_number,event_name');
    pull('DBA_HIST_EVENT_HISTOGRAM', 'dbid,snap_id,instance_number,event_name');
    pull('DBA_HIST_ACTIVE_SESS_HISTORY', 'dbid,snap_id,instance_number,sample_time');
    pull('DBA_HIST_SQLSTAT', 'dbid,snap_id,instance_number,sql_id');
    pull('DBA_HIST_SQLTEXT', 'dbid,sql_id');
    pull('DBA_HIST_PARAMETER', 'dbid,snap_id,instance_number,parameter_name');
    pull('DBA_HIST_SEG_STAT', 'dbid,snap_id,instance_number,obj#');
    pull('DBA_HIST_SEG_STAT_OBJ', 'dbid,obj#,dataobj#');
    pull('DBA_HIST_FILESTATXS', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_TEMPSTATXS', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_IOSTAT_FILETYPE', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_OSSTAT', 'dbid,snap_id,instance_number,stat_name');
    pull('DBA_HIST_PGASTAT', 'dbid,snap_id,instance_number,name');
    pull('DBA_HIST_MEM_DYNAMIC_COMP', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_MEMORY_RESIZE_OPS', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_UNDOSTAT', 'dbid,snap_id,instance_number');
    pull('DBA_HIST_SERVICE_NAME', 'dbid,service_name_hash');
    pull('DBA_HIST_PDB_INSTANCE', 'dbid,instance_number');
    pull('DBA_HIST_REPORTS', 'dbid,report_id');
END;
/
EXEC DBMS_STATS.GATHER_SCHEMA_STATS(USER)
SELECT table_name, n_rows, pull_s, index_s, table_mb, lob_mb, index_mb FROM awr_spk_log ORDER BY table_mb DESC;
SELECT SUM(n_rows) n_rows, SUM(pull_s) pull_s, SUM(index_s) index_s, SUM(table_mb) table_mb, SUM(lob_mb) lob_mb, SUM(index_mb) index_mb FROM awr_spk_log;
EXIT

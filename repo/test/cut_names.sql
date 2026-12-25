-- repo/test/cut_names.sql <reader> <password> <connect descriptor of the repository>
-- Test only.  Run as the account of repo/test/cut_source.sql, after it.  The
-- source goes on changing after a pull: when a segment is dropped, its name
-- becomes "** MISSING", also for old snapshots, and the repository keeps the
-- name.  This freezes the account's segment names, with the lost ones as the
-- reader has them, so that the comparison is about everything else.  Prints
-- how many there are.  Needs CREATE TABLE, CREATE VIEW, CREATE DATABASE LINK.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
CREATE DATABASE LINK repo_reader CONNECT TO &1 IDENTIFIED BY "&2" USING '&3';
CREATE TABLE seg_names AS
SELECT s.dbid, s.ts#, s.obj#, s.dataobj#,
       NVL2(r.obj#, r.owner, s.owner) AS owner,
       NVL2(r.obj#, r.object_name, s.object_name) AS object_name,
       NVL2(r.obj#, r.subobject_name, s.subobject_name) AS subobject_name,
       NVL2(r.obj#, r.object_type, s.object_type) AS object_type,
       NVL2(r.obj#, r.tablespace_name, s.tablespace_name) AS tablespace_name,
       NVL2(r.obj#, r.partition_type, s.partition_type) AS partition_type,
       s.con_dbid, s.con_id, NVL2(r.obj#, 'Y', 'N') AS lost
FROM   dba_hist_seg_stat_obj s
LEFT   JOIN (SELECT * FROM dba_hist_seg_stat_obj@repo_reader WHERE object_name NOT LIKE '** %') r
       ON  s.object_name LIKE '** %' AND r.dbid = s.dbid AND r.con_dbid = s.con_dbid
       AND r.ts# = s.ts# AND r.obj# = s.obj# AND r.dataobj# = s.dataobj#;
CREATE OR REPLACE VIEW dba_hist_seg_stat_obj AS
SELECT dbid, ts#, obj#, dataobj#, owner, object_name, subobject_name, object_type, tablespace_name, partition_type, con_dbid, con_id
FROM   seg_names;
DECLARE
    v_lost PLS_INTEGER;
    v_all  PLS_INTEGER;
BEGIN
    SELECT COUNT(CASE lost WHEN 'Y' THEN 1 END), COUNT(*) INTO v_lost, v_all FROM seg_names;
    DBMS_OUTPUT.PUT_LINE('segment names: ' || v_all || ', lost on the source since they were pulled: ' || v_lost);
END;
/

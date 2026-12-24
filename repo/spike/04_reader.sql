-- B-0 spike, step 4.  Run as SYSDBA in the CDB root; works in PDB1.
--   @repo/spike/04_reader.sql <password of AWR_SPK_CDB1>
-- The reader schema exactly as plan B1 describes it: CREATE SESSION, SELECT on
-- the repository tables, and views with the names the report reads.
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = pdb1;
CREATE USER awr_spk_cdb1 IDENTIFIED BY "&1";
GRANT CREATE SESSION TO awr_spk_cdb1;
DECLARE
    v_dbid NUMBER;
    v_n    PLS_INTEGER := 0;
BEGIN
    SELECT dbid INTO v_dbid FROM awrrepo_spk.src_db;
    FOR t IN (SELECT table_name FROM dba_tables
              WHERE owner = 'AWRREPO_SPK' AND (table_name LIKE 'DBA\_HIST\_%' ESCAPE '\' OR table_name LIKE 'SRC\_%' ESCAPE '\')
              ORDER BY table_name) LOOP
        EXECUTE IMMEDIATE 'GRANT SELECT ON awrrepo_spk.' || t.table_name || ' TO awr_spk_cdb1';
        IF t.table_name LIKE 'DBA%' THEN
            EXECUTE IMMEDIATE 'CREATE VIEW awr_spk_cdb1.' || t.table_name
                || ' AS SELECT * FROM awrrepo_spk.' || t.table_name || ' WHERE dbid = ' || v_dbid;
            v_n := v_n + 1;
        END IF;
    END LOOP;
    EXECUTE IMMEDIATE 'CREATE VIEW awr_spk_cdb1.v$database AS SELECT name, dbid FROM awrrepo_spk.src_db WHERE dbid = ' || v_dbid;
    EXECUTE IMMEDIATE 'CREATE VIEW awr_spk_cdb1.v$instance AS SELECT instance_number, instance_name, host_name, version FROM awrrepo_spk.src_instance WHERE dbid = ' || v_dbid;
    EXECUTE IMMEDIATE 'CREATE VIEW awr_spk_cdb1.all_users AS SELECT username, user_id, created FROM awrrepo_spk.src_users WHERE dbid = ' || v_dbid;
    DBMS_OUTPUT.PUT_LINE(v_n || ' DBA_HIST views, 3 identity views');
END;
/
SELECT privilege FROM dba_sys_privs WHERE grantee = 'AWR_SPK_CDB1';
SELECT status, COUNT(*) FROM dba_objects WHERE owner = 'AWR_SPK_CDB1' GROUP BY status;
EXIT

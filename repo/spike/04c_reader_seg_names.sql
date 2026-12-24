-- B-0 spike, step 4c.  Run as SYSDBA in the CDB root; works in PDB1.
-- Sections 14 and 17 look a segment's name up by (dbid, ts#, obj#, dataobj#)
-- and take ANY row when two containers share that key (ORDER BY NULL), and they
-- add the I/O of both containers up under that one name.  Which row wins
-- changes when either side purges or adds rows.
-- Fix without touching the report: both views return a TS# that contains
-- CON_DBID, so the key is unique per container and each I/O row finds its own
-- name.  The report never prints TS# and joins it only between these two views.
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = pdb1;
DECLARE
    v_dbid NUMBER;
    v_cols VARCHAR2(32767);
BEGIN
    SELECT dbid INTO v_dbid FROM awrrepo_spk.src_db;
    FOR t IN (SELECT column_value AS n FROM TABLE(sys.odcivarchar2list('DBA_HIST_SEG_STAT', 'DBA_HIST_SEG_STAT_OBJ'))) LOOP
        v_cols := NULL;
        FOR c IN (SELECT column_name FROM dba_tab_columns WHERE owner = 'AWRREPO_SPK' AND table_name = t.n ORDER BY column_id) LOOP
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END
                || CASE WHEN c.column_name = 'TS#' THEN 'ts# + con_dbid * 100000 AS ts#' ELSE '"' || c.column_name || '"' END;
        END LOOP;
        EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW awr_spk_cdb1.' || t.n || ' AS SELECT ' || v_cols
            || ' FROM awrrepo_spk.' || t.n || ' WHERE dbid = ' || v_dbid;
    END LOOP;
END;
/
EXIT

-- B-0 spike, step 4b.  Run as SYSDBA in the CDB root; works in PDB1.
-- Section 29 names a user only when the ASH row's CON_ID equals the container
-- of the SESSION (SYS_CONTEXT, which a view cannot shadow).  In the repository
-- that is the repository's PDB, so the names of the source's own container were
-- lost and a user id of another container could get a wrong name.
-- Fix without touching the report: the two views section 29 reads swap the
-- source's own CON_ID with the CON_ID of the reading session.  The labels stay
-- right because DBA_HIST_PDB_INSTANCE is swapped the same way (it has a
-- CDB$ROOT row too).
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = pdb1;
DECLARE
    v_dbid NUMBER;
    v_own  NUMBER;
    v_cols VARCHAR2(32767);
BEGIN
    SELECT dbid INTO v_dbid FROM awrrepo_spk.src_db;
    -- CON_ID of the container the database link lands in: here the root.
    -- (dbid of the pulled history = con_dbid of that container.)
    SELECT MAX(con_id) INTO v_own FROM awrrepo_spk.dba_hist_pdb_instance WHERE dbid = v_dbid AND con_dbid = v_dbid;
    DBMS_OUTPUT.PUT_LINE('source con_id ' || v_own);
    FOR t IN (SELECT column_value AS n FROM TABLE(sys.odcivarchar2list('DBA_HIST_ACTIVE_SESS_HISTORY', 'DBA_HIST_PDB_INSTANCE'))) LOOP
        v_cols := NULL;
        FOR c IN (SELECT column_name FROM dba_tab_columns WHERE owner = 'AWRREPO_SPK' AND table_name = t.n ORDER BY column_id) LOOP
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END
                || CASE WHEN c.column_name = 'CON_ID'
                        THEN 'CASE con_id WHEN ' || v_own || ' THEN TO_NUMBER(SYS_CONTEXT(''USERENV'',''CON_ID''))'
                             || ' WHEN TO_NUMBER(SYS_CONTEXT(''USERENV'',''CON_ID'')) THEN ' || v_own || ' ELSE con_id END AS con_id'
                        ELSE '"' || c.column_name || '"' END;
        END LOOP;
        EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW awr_spk_cdb1.' || t.n || ' AS SELECT ' || v_cols
            || ' FROM awrrepo_spk.' || t.n || ' WHERE dbid = ' || v_dbid;
    END LOOP;
END;
/
EXIT

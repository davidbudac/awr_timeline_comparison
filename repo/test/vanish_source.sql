-- repo/test/vanish_source.sql <account>
-- Test only.  Run as SYSDBA in the PDB that is the source.  Makes the account
-- <account> (created before with repo/source_user.sql) a source that purges in
-- the middle of a pull: same-named views on the PDB's own history, without
-- the snapshots listed in its table GONE.  When DBA_HIST_SYS_TIME_MODEL, the
-- third table of a pull, is read, the snapshots of table DOOMED move to GONE.
-- The real AWR of the PDB is not touched.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
CREATE TABLE &1..gone (snap_id NUMBER);
CREATE TABLE &1..doomed (snap_id NUMBER);
CREATE FUNCTION &1..vanish RETURN NUMBER IS
    PRAGMA AUTONOMOUS_TRANSACTION;
BEGIN
    INSERT INTO gone SELECT snap_id FROM doomed;
    DELETE FROM doomed;
    COMMIT;
    RETURN 1;
END;
/
DECLARE
    v_cols VARCHAR2(32000);
    v_snap BOOLEAN;
    v_n    PLS_INTEGER := 0;
BEGIN
    FOR t IN (SELECT DISTINCT table_name AS n FROM dba_tab_privs WHERE grantee = '&1' AND owner = 'SYS' AND table_name LIKE 'DBA\_HIST\_%' ESCAPE '\') LOOP
        v_cols := NULL;
        v_snap := FALSE;
        FOR c IN (SELECT column_name FROM dba_tab_columns WHERE owner = 'SYS' AND table_name = t.n ORDER BY column_id) LOOP
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END || '"' || c.column_name || '"';
            v_snap := v_snap OR c.column_name = 'SNAP_ID';
        END LOOP;
        IF t.n IN ('DBA_HIST_REPORTS', 'DBA_HIST_PDB_INSTANCE') THEN
            v_snap := FALSE;
        END IF;
        EXECUTE IMMEDIATE 'CREATE VIEW &1..' || t.n || ' AS SELECT ' || v_cols || ' FROM sys.' || t.n || ' WHERE 1 = 1'
            || CASE WHEN v_snap THEN ' AND snap_id NOT IN (SELECT snap_id FROM &1..gone)' END
            || CASE WHEN t.n = 'DBA_HIST_SYS_TIME_MODEL' THEN ' AND (SELECT &1..vanish FROM dual) = 1' END;
        v_n := v_n + 1;
    END LOOP;
    DBMS_OUTPUT.PUT_LINE(v_n || ' views in &1');
END;
/

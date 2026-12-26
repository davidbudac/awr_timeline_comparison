-- repo/reader_views.sql -- makes the views of the readers again.
--   sqlplus <dba>@<repository PDB> @repo/reader_views.sql [alias]
-- from the project root.  Without an alias: the readers of all sources.
--
-- For sources that are registered already, after an update of repo/ that
-- changed the views (run repo/install.sql first, it replaces the packages).
-- Creates or replaces, in the schema AWR_<ALIAS>, the views add_source.sql
-- makes, and repeats their grants.  No history is touched and no source is
-- read.  Can be run any number of times.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
WHENEVER OSERROR EXIT FAILURE ROLLBACK
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
SELECT '' AS c1 FROM dual WHERE 1 = 0;
SET TERMOUT ON
DECLARE
    v_alias VARCHAR2(200) := UPPER(TRIM('&1'));
    v_done  PLS_INTEGER := 0;
@@repo/lib/make_views.sql
BEGIN
    FOR s IN (SELECT alias, reader FROM awrrepo.src_db WHERE v_alias IS NULL OR alias = v_alias ORDER BY alias) LOOP
        DBMS_OUTPUT.PUT_LINE(s.reader || ': ' || make_views(s.alias, s.reader) || ' views');
        v_done := v_done + 1;
    END LOOP;
    IF v_done = 0 THEN
        RAISE_APPLICATION_ERROR(-20100, CASE WHEN v_alias IS NULL THEN 'the repository has no source yet' ELSE 'there is no source ' || v_alias || ' in the repository' END);
    END IF;
END;
/
EXIT

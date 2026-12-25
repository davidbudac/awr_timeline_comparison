-- repo/drop_source.sql -- removes one source from the repository.
--   sqlplus <dba>@<repository PDB> @repo/drop_source.sql <alias> [<alias> | FORCE]
--
-- Run it from the project root.  Give the alias twice, or FORCE.  With one
-- argument the script asks for the alias again.  Drops the account
-- AWR_<ALIAS> with its views, deletes the source's rows from every repository
-- table, its log and its registry row, and drops its job and database link.
-- THE HISTORY IS GONE: what the source has purged cannot be pulled again.
-- The source itself is not touched.
-- Removes nothing and says so while a pull or purge of the source runs or a
-- session of the reader is connected.  No pull can start before it has ended.
-- Can be run again after an interruption.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
WHENEVER OSERROR EXIT FAILURE ROLLBACK
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
COLUMN c2 NEW_VALUE 2 NOPRINT
SELECT '' AS c1, '' AS c2 FROM dual WHERE 1 = 0;
COLUMN ask NEW_VALUE awr_ask NOPRINT
SELECT CASE WHEN TRIM('&2') IS NULL THEN 'ask_alias' ELSE 'ask_nothing' END AS ask FROM dual;
SET TERMOUT ON
DEFINE awr_again = '&2'
@@repo/lib/&awr_ask..sql
DECLARE
    v_alias  VARCHAR2(200) := UPPER(TRIM('&1'));
    v_again  VARCHAR2(200) := UPPER(TRIM('&awr_again'));
    v_reader VARCHAR2(200);
    v_n      PLS_INTEGER;

    -- autonomous: DDL commits, and the lock below must last
    PROCEDURE drop_reader IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        EXECUTE IMMEDIATE 'DROP USER ' || v_reader || ' CASCADE';
    END drop_reader;
BEGIN
    SELECT MAX(reader) INTO v_reader FROM awrrepo.src_db WHERE alias = v_alias;
    IF v_reader IS NULL THEN
        RAISE_APPLICATION_ERROR(-20100, 'there is no source ' || v_alias || ' in the repository');
    END IF;
    IF v_again IS NULL OR v_again NOT IN (v_alias, 'FORCE') THEN
        RAISE_APPLICATION_ERROR(-20100, 'not confirmed: give the alias twice, or FORCE. Nothing was removed.');
    END IF;
    IF NOT awrrepo.awr_admin.try_lock(v_alias) THEN
        RAISE_APPLICATION_ERROR(-20100, 'a pull of ' || v_alias
            || ' is running (or a purge, or another drop_source). Nothing was removed, try again when it has ended.');
    END IF;
    SELECT COUNT(*) INTO v_n FROM v$session WHERE username = v_reader;
    IF v_n > 0 THEN
        RAISE_APPLICATION_ERROR(-20100, v_n || ' session(s) of ' || v_reader || ' are connected (a report is running?). Nothing was removed.');
    END IF;
    SELECT COUNT(*) INTO v_n FROM dba_users WHERE username = v_reader;
    IF v_n > 0 THEN
        drop_reader;
    END IF;
    awrrepo.awr_admin.delete_source(v_alias);
    DBMS_OUTPUT.PUT_LINE('source ' || v_alias || ' removed');
END;
/
EXIT

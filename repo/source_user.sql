-- repo/source_user.sql -- the account a repository reads a SOURCE with.
--   sqlplus "sys@<source> as sysdba" @repo/source_user.sql <user>
-- from the project root (the file it includes is found from there).  The
-- password of a new user is asked for.
--
-- Run it AS SYSDBA.  The role DBA is not enough: it may read the views of SYS,
-- but not grant them (ORA-01031).  A DBA who got SELECT on all of them WITH
-- GRANT OPTION can run it too.  The script checks this before it changes
-- anything.  Run it in the container the repository will connect to:
--   * the root of a container database: <user> must be a common user (C##...).
--     It also gets CONTAINER_DATA = ALL.  Without that it sees only the rows of
--     the root itself, and nothing says so.
--   * a PDB or a non-CDB: a local user.
-- The user can log in and read the views the report reads, nothing else.
-- Nothing in repo/ runs this script by itself.  Repeatable: an existing user
-- keeps its password and gets the grants it lacks.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON LINESIZE 200 DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
WHENEVER OSERROR EXIT FAILURE
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
SELECT '' AS c1 FROM dual WHERE 1 = 0;
SET TERMOUT ON
ACCEPT src_user_pw CHAR PROMPT 'Password for &1 (ignored when the user exists): ' HIDE
VARIABLE pw VARCHAR2(128)
BEGIN /* awr_typed_password */
    :pw := q'"&src_user_pw"';
END;
/
UNDEFINE src_user_pw
@@repo/lib/forget_passwords.sql
DECLARE
    v_user  VARCHAR2(128) := UPPER(TRIM('&1'));
    v_root  BOOLEAN := SYS_CONTEXT('USERENV', 'CON_NAME') = 'CDB$ROOT';
    v_scope VARCHAR2(30);
    v_n     PLS_INTEGER;
    v_bad   VARCHAR2(4000);
    -- the README's list, required and optional: the repository needs them all
    v_views sys.odcivarchar2list := sys.odcivarchar2list(
        'DBA_HIST_SNAPSHOT', 'DBA_HIST_SYSSTAT', 'DBA_HIST_SYS_TIME_MODEL', 'DBA_HIST_SYSTEM_EVENT',
        'DBA_HIST_BG_EVENT_SUMMARY', 'DBA_HIST_SYSMETRIC_SUMMARY', 'DBA_HIST_SQLSTAT', 'DBA_HIST_SQLTEXT',
        'DBA_HIST_SEG_STAT', 'DBA_HIST_SEG_STAT_OBJ', 'DBA_HIST_FILESTATXS', 'DBA_HIST_TEMPSTATXS',
        'DBA_HIST_IOSTAT_FILETYPE', 'DBA_HIST_ACTIVE_SESS_HISTORY', 'DBA_HIST_PARAMETER', 'DBA_HIST_REPORTS',
        'DBA_HIST_EVENT_HISTOGRAM', 'DBA_HIST_SERVICE_NAME', 'DBA_HIST_PDB_INSTANCE', 'DBA_HIST_OSSTAT',
        'DBA_HIST_PGASTAT', 'DBA_HIST_MEM_DYNAMIC_COMP', 'DBA_HIST_MEMORY_RESIZE_OPS', 'DBA_HIST_UNDOSTAT',
        'V_$DATABASE', 'V_$INSTANCE');
BEGIN
    IF v_user IS NULL OR NOT REGEXP_LIKE(v_user, '^[A-Z][A-Z0-9_#$]{0,127}$') THEN
        RAISE_APPLICATION_ERROR(-20100, 'usage: @repo/source_user.sql <user>');
    END IF;
    IF v_root <> (v_user LIKE 'C##%') THEN
        RAISE_APPLICATION_ERROR(-20100, CASE WHEN v_root THEN 'in the root of a container database the name must start with C##'
                                             ELSE 'C## names are for the root of a container database' END);
    END IF;
    IF USER <> 'SYS' THEN
        SELECT COUNT(*), MIN(column_value) INTO v_n, v_bad FROM TABLE(v_views) v
        WHERE  NOT EXISTS (SELECT 1 FROM user_tab_privs_recd p
                           WHERE  p.owner = 'SYS' AND p.table_name = v.column_value AND p.privilege = 'SELECT' AND p.grantable = 'YES');
        IF v_n > 0 THEN
            RAISE_APPLICATION_ERROR(-20100, 'connect AS SYSDBA: ' || USER || ' may not grant SELECT on ' || v_n
                || ' of the views, ' || v_bad || ' for one (the role DBA is not enough). Nothing was changed.');
        END IF;
    END IF;
    v_scope := CASE WHEN v_root THEN ' CONTAINER = CURRENT' END;
    SELECT COUNT(*) INTO v_n FROM dba_users WHERE username = v_user;
    IF v_n = 0 THEN
        IF :pw IS NULL OR INSTR(:pw, '"') > 0 THEN
            RAISE_APPLICATION_ERROR(-20100, 'a new user needs a password, without a double quote');
        END IF;
        EXECUTE IMMEDIATE 'CREATE USER ' || v_user || ' IDENTIFIED BY "' || :pw || '"' || CASE WHEN v_root THEN ' CONTAINER = ALL' END;
    END IF;
    EXECUTE IMMEDIATE 'GRANT CREATE SESSION TO ' || v_user || v_scope;
    FOR v IN (SELECT column_value AS n FROM TABLE(v_views))
    LOOP
        EXECUTE IMMEDIATE 'GRANT SELECT ON sys.' || v.n || ' TO ' || v_user || v_scope;
    END LOOP;
    IF v_root THEN
        EXECUTE IMMEDIATE 'ALTER USER ' || v_user || ' SET CONTAINER_DATA = ALL CONTAINER = CURRENT';
    END IF;
    DBMS_OUTPUT.PUT_LINE('user ' || v_user || ' is ready in ' || SYS_CONTEXT('USERENV', 'CON_NAME')
        || CASE WHEN v_root THEN ' (with CONTAINER_DATA = ALL)' END);
END;
/
EXIT

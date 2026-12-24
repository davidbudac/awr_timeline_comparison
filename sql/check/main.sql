-- sql/check/main.sql
-- The preflight behind `./run_awr_trend.sh --check <connect>`: can this user,
-- on this database, get a useful report, and which comparison should come
-- first?  Plain text on the terminal, no spool, no HTML.  SELECT only.
--
-- Without the wrapper (two separate start commands, like the report):
--     SQL> @sql/defaults.sql
--     SQL> @sql/check/main.sql
--
-- Parts:
--   main.sql     identity, version, pack parameter and every grant.  All
--                dynamic SQL, so a missing grant is a printed line and never
--                an abort.
--   history.sql  the AWR history and how many prior windows each cadence
--                has.  Static SQL: only included when the views it needs
--                are readable.  (skip.sql is included instead.)
--   cadence.sql  one cadence, counted with the report's own rules:
--                dbid_resolve.sql + windows_cte.sql.
--
-- Two machine-readable lines, which the wrapper removes from the output:
--   #status ready | nohistory | blocked
--   #args   <win_hours> <weeks_back> <top_n> <inst_num> <step> <step_unit>
--           the wrapper's positional arguments after target_end
--
-- The view lists below are the grants of REFERENCE.md "Grants"; lint check
-- 36 compares the two.

SET ECHO OFF
SET VERIFY OFF
SET FEEDBACK OFF
SET HEADING OFF
SET PAGESIZE 0
SET LINESIZE 200
SET TRIMOUT ON
SET TAB OFF
SET DEFINE '~'
SET SQLBLANKLINES ON
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED
SET TERMOUT OFF

WHENEVER SQLERROR EXIT SQL.SQLCODE
WHENEVER OSERROR  EXIT FAILURE

ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,';
ALTER SESSION SET NLS_DATE_LANGUAGE = ENGLISH;

VARIABLE chk_blocked NUMBER
VARIABLE chk_hist    NUMBER
VARIABLE chk_n_w     NUMBER
VARIABLE chk_n_d     NUMBER
VARIABLE chk_n_h     NUMBER
VARIABLE chk_c_w     NUMBER
VARIABLE chk_c_d     NUMBER
VARIABLE chk_c_h     NUMBER
VARIABLE chk_r_w     VARCHAR2(200)
VARIABLE chk_r_d     VARCHAR2(200)
VARIABLE chk_r_h     VARCHAR2(200)

COLUMN chk_next      NEW_VALUE chk_next      NOPRINT

SET TERMOUT ON
DECLARE
    TYPE t_list IS TABLE OF VARCHAR2(120);
    -- view | what needs it
    v_req t_list := t_list(
        'DBA_HIST_SNAPSHOT', 'DBA_HIST_SYSSTAT', 'DBA_HIST_SYS_TIME_MODEL',
        'DBA_HIST_SYSTEM_EVENT', 'DBA_HIST_BG_EVENT_SUMMARY',
        'DBA_HIST_SYSMETRIC_SUMMARY', 'DBA_HIST_SQLSTAT', 'DBA_HIST_SQLTEXT',
        'DBA_HIST_SEG_STAT', 'DBA_HIST_SEG_STAT_OBJ', 'DBA_HIST_FILESTATXS',
        'DBA_HIST_TEMPSTATXS', 'DBA_HIST_IOSTAT_FILETYPE',
        'DBA_HIST_ACTIVE_SESS_HISTORY', 'DBA_HIST_PARAMETER',
        'DBA_HIST_REPORTS', 'V_$DATABASE', 'V_$INSTANCE');
    v_opt t_list := t_list(
        'DBA_HIST_EVENT_HISTOGRAM|wait latency histograms',
        'DBA_HIST_SERVICE_NAME|service names',
        'DBA_HIST_PDB_INSTANCE|PDB names',
        'DBA_HIST_OSSTAT|host CPU, load and paging',
        'DBA_HIST_PGASTAT|PGA use',
        'DBA_HIST_MEM_DYNAMIC_COMP|buffer cache and pool sizes',
        'DBA_HIST_MEMORY_RESIZE_OPS|SGA resize operations',
        'DBA_HIST_UNDOSTAT|undo and ORA-01555',
        'DBA_HIST_SQL_PLAN|the plan-change card''s copyable query');
    v_bad     t_list := t_list();
    v_name    VARCHAR2(200);
    v_host    VARCHAR2(200);
    v_ver     VARCHAR2(60);
    v_pack    VARCHAR2(200);
    v_blocked NUMBER := 0;
    v_hist    NUMBER := 1;

    PROCEDURE say(p_tag VARCHAR2, p_txt VARCHAR2) IS
    BEGIN
        DBMS_OUTPUT.PUT_LINE('  ' || RPAD(NVL(p_tag, ' '), 7) || p_txt);
    END;
    -- V_$X is the grantable object, V$X the name a query uses.
    FUNCTION readable(p_view VARCHAR2) RETURN BOOLEAN IS
        v NUMBER;
    BEGIN
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM '
            || REPLACE(p_view, 'V_$', 'V$') || ' WHERE 1 = 0' INTO v;
        RETURN TRUE;
    EXCEPTION
        WHEN OTHERS THEN RETURN FALSE;
    END;
BEGIN
    DBMS_OUTPUT.PUT_LINE(CHR(10) || 'Connection');
    BEGIN
        EXECUTE IMMEDIATE 'SELECT TRIM(name) FROM v$database' INTO v_name;
        EXECUTE IMMEDIATE 'SELECT host_name, version_full FROM v$instance'
            INTO v_host, v_ver;
    EXCEPTION
        WHEN OTHERS THEN NULL;
    END;
    v_ver := NVL(v_ver, DBMS_DB_VERSION.VERSION || '.' || DBMS_DB_VERSION.RELEASE);
    say('ok', NVL(v_name, 'connected')
        || CASE WHEN TO_NUMBER(SYS_CONTEXT('USERENV', 'CON_ID')) NOT IN (0, 1)
                THEN ' / ' || SYS_CONTEXT('USERENV', 'CON_NAME') END
        || CASE WHEN v_host IS NOT NULL THEN ' on ' || v_host END
        || ', user ' || USER);
    IF DBMS_DB_VERSION.VERSION < 19 THEN
        say('STOP', 'Oracle ' || v_ver || '. The report needs 19c.');
        v_blocked := 1;
    ELSIF DBMS_DB_VERSION.VERSION > 19 THEN
        say('note', 'Oracle ' || v_ver || '. The report is written and tested for 19c.');
    ELSE
        say('ok', 'Oracle ' || v_ver);
    END IF;

    DBMS_OUTPUT.PUT_LINE(CHR(10) || 'Licence');
    BEGIN
        EXECUTE IMMEDIATE 'SELECT value FROM v$parameter '
            || 'WHERE name = ''control_management_pack_access''' INTO v_pack;
        IF UPPER(v_pack) = 'NONE' THEN
            say('STOP', 'control_management_pack_access = NONE: this database does not use AWR.');
            v_blocked := 1;
        ELSIF INSTR(UPPER(v_pack), 'TUNING') = 0 THEN
            say('note', 'control_management_pack_access = ' || v_pack
                || ': run with SQLMON=N, SQL Monitor needs the Tuning Pack.');
        ELSE
            say('ok', 'control_management_pack_access = ' || v_pack);
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            say('note', 'Could not read control_management_pack_access.');
    END;
    say(NULL, 'The parameter is a setting, not proof: check that you own the Diagnostic');
    say(NULL, 'and Tuning Pack licences.');

    DBMS_OUTPUT.PUT_LINE(CHR(10) || 'Grants');
    FOR i IN 1 .. v_req.COUNT LOOP
        IF NOT readable(v_req(i)) THEN
            v_bad.EXTEND;
            v_bad(v_bad.COUNT) := v_req(i);
            IF v_req(i) IN ('DBA_HIST_SNAPSHOT', 'V_$DATABASE') THEN v_hist := 0; END IF;
        END IF;
    END LOOP;
    IF v_bad.COUNT = 0 THEN
        say('ok', 'All ' || v_req.COUNT || ' required views are readable.');
    ELSE
        v_blocked := 1;
        say('STOP', v_bad.COUNT || ' of ' || v_req.COUNT
            || ' required views are not readable. As a DBA:');
        FOR i IN 1 .. v_bad.COUNT LOOP
            say(NULL, '  GRANT SELECT ON SYS.' || v_bad(i) || ' TO ' || USER || ';');
        END LOOP;
    END IF;
    v_bad.DELETE;
    FOR i IN 1 .. v_opt.COUNT LOOP
        IF NOT readable(SUBSTR(v_opt(i), 1, INSTR(v_opt(i), '|') - 1)) THEN
            v_bad.EXTEND;
            v_bad(v_bad.COUNT) := v_opt(i);
        END IF;
    END LOOP;
    IF v_bad.COUNT = 0 THEN
        say('ok', 'All ' || v_opt.COUNT || ' optional views too.');
    ELSE
        say('note', v_bad.COUNT || ' of ' || v_opt.COUNT
            || ' optional views are not readable. The report runs without them:');
        FOR i IN 1 .. v_bad.COUNT LOOP
            say(NULL, '  GRANT SELECT ON SYS.'
                || RPAD(SUBSTR(v_bad(i), 1, INSTR(v_bad(i), '|') - 1)
                        || ' TO ' || USER || ';', 44)
                || ' -- ' || SUBSTR(v_bad(i), INSTR(v_bad(i), '|') + 1));
        END LOOP;
    END IF;

    :chk_blocked := v_blocked;
    :chk_hist    := v_hist;
END;
/

SET TERMOUT OFF
SELECT CASE :chk_hist WHEN 1 THEN 'sql/check/history.sql'
                      ELSE 'sql/check/skip.sql' END AS chk_next
FROM dual;
@@~chk_next

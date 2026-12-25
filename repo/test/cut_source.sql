-- repo/test/cut_source.sql <account> <from snap> <to snap> <from time> <to time> <SAFE | RAW>
-- Test only.  Run as SYSDBA on the SOURCE container.  Makes the account
-- <account> (created before with repo/source_user.sql) a source that is cut
-- to the history the repository holds: same-named views on the SYS views,
-- limited to the same snapshots and report times.  Without the cut, sections
-- that read the whole retention differ because one side has more history.
-- The two segment views get the same container-safe TS# as a reader, or the
-- source would add up two containers' segments under one name (B-0, change 5a).
-- RAW leaves that out: with 0 as first snapshot the account then sees what the
-- source showed at the last pull.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
DECLARE
    v_cols VARCHAR2(32000);
    v_cond VARCHAR2(400);
    v_n    PLS_INTEGER := 0;
BEGIN
    FOR t IN (SELECT DISTINCT table_name AS n FROM dba_tab_privs WHERE grantee = '&1' AND owner = 'SYS' AND table_name LIKE 'DBA\_HIST\_%' ESCAPE '\') LOOP
        v_cols := NULL;
        v_cond := NULL;
        FOR c IN (SELECT column_name FROM dba_tab_columns WHERE owner = 'SYS' AND table_name = t.n ORDER BY column_id) LOOP
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END
                || CASE WHEN '&6' = 'SAFE' AND c.column_name = 'TS#' AND t.n LIKE 'DBA\_HIST\_SEG\_STAT%' ESCAPE '\' THEN 'ts# + con_dbid * 100000 AS ts#'
                        ELSE '"' || c.column_name || '"' END;
            IF c.column_name = 'SNAP_ID' AND t.n NOT IN ('DBA_HIST_REPORTS', 'DBA_HIST_PDB_INSTANCE') THEN
                v_cond := ' AND snap_id BETWEEN &2 AND &3';
            END IF;
        END LOOP;
        IF t.n = 'DBA_HIST_REPORTS' THEN
            v_cond := ' AND generation_time > TO_DATE(''&4'', ''YYYYMMDDHH24MISS'') - 1/24 AND generation_time <= TO_DATE(''&5'', ''YYYYMMDDHH24MISS'')';
        END IF;
        EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW &1..' || t.n || ' AS SELECT ' || v_cols || ' FROM sys.' || t.n || ' WHERE 1 = 1' || v_cond;
        v_n := v_n + 1;
    END LOOP;
    DBMS_OUTPUT.PUT_LINE(v_n || ' cut views in &1 (&6), snapshots &2 to &3');
END;
/

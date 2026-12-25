-- repo/test/hist_shift.sql <alias> <days of a copy> <first copy> <last copy>
-- Test only.  Run in the repository.  Lengthens the history of a TEST source by
-- copies of its own first <days> days, moved back in time: copy 1 by <days> days,
-- copy 2 by twice as many, and so on.  Snapshot numbers go on downwards without a
-- gap.  Every date of a row moves with it, names and SQL texts are shared.  Use a
-- multiple of 7 days, so that weekdays keep their load.  Run copies in order, a
-- few per call: a copy commits per table, its snapshots last.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
DECLARE
    s      awrrepo.src_db%ROWTYPE;
    v_day  CONSTANT NUMBER := &2;
    v_base DATE;
    v_lo   NUMBER;
    v_n    NUMBER;
    v_c    VARCHAR2(32000);
    v_e    VARCHAR2(32000);
    v_rows NUMBER;
BEGIN
    EXECUTE IMMEDIATE q'[ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD']';
    SELECT * INTO s FROM awrrepo.src_db WHERE alias = UPPER('&1');
    -- the real part: what a pull has loaded
    SELECT MIN(from_snap_id) KEEP (DENSE_RANK FIRST ORDER BY pull_id) INTO v_lo FROM awrrepo.pull_log WHERE alias = s.alias AND batches > 0;
    IF v_lo IS NULL THEN
        SELECT MIN(snap_id) - 1 INTO v_lo FROM awrrepo.dba_hist_snapshot WHERE dbid = s.dbid AND snap_id > 100000;
    END IF;
    SELECT TRUNC(CAST(MIN(end_interval_time) AS DATE)) INTO v_base FROM awrrepo.dba_hist_snapshot WHERE dbid = s.dbid AND snap_id > v_lo;
    SELECT COUNT(DISTINCT snap_id) INTO v_n FROM awrrepo.dba_hist_snapshot WHERE dbid = s.dbid AND snap_id > v_lo AND end_interval_time < v_base + v_day;
    FOR k IN &3 .. &4 LOOP
        v_rows := 0;
        FOR t IN (SELECT table_name, kind, key_cols FROM awrrepo.repo_tables WHERE kind IN ('STAT', 'ASH', 'REPORTS', 'SNAPSHOT') ORDER BY CASE kind WHEN 'SNAPSHOT' THEN 99 ELSE load_no END) LOOP
            v_c := NULL;
            v_e := NULL;
            FOR c IN (SELECT column_name AS n, data_type AS d FROM dba_tab_columns WHERE owner = 'AWRREPO' AND table_name = t.table_name ORDER BY column_id) LOOP
                v_c := v_c || ', "' || c.n || '"';
                v_e := v_e || ', ' || CASE WHEN c.n = 'SNAP_ID' AND t.kind <> 'REPORTS' THEN 'snap_id - ' || k * v_n
                                           WHEN c.n = 'REPORT_ID' THEN 'report_id + ' || k * 1e7
                                           WHEN c.n = 'SAMPLE_ID' THEN 'sample_id - ' || k * v_day * 86400
                                           WHEN c.d = 'DATE' OR c.d LIKE 'TIMESTAMP%' THEN '"' || c.n || '" - NUMTODSINTERVAL(' || k * v_day || ', ''DAY'')'
                                           ELSE '"' || c.n || '"' END;
            END LOOP;
            EXECUTE IMMEDIATE 'INSERT /*+ APPEND */ INTO awrrepo.' || t.table_name || ' (' || SUBSTR(v_c, 3) || ') SELECT ' || SUBSTR(v_e, 3) || ' FROM awrrepo.' || t.table_name
                || ' WHERE dbid = :1 AND ' || CASE t.kind WHEN 'REPORTS' THEN 'generation_time >= :2 AND generation_time < :3' ELSE 'snap_id > :2 AND snap_id <= :3' END
                || ' ORDER BY ' || CASE t.kind WHEN 'STAT' THEN 'repo_date, ' || REPLACE(t.key_cols, 'DBID, SNAP_ID, INSTANCE_NUMBER, ') || ', snap_id' WHEN 'REPORTS' THEN 'generation_time' ELSE t.key_cols END
                USING s.dbid, CASE t.kind WHEN 'REPORTS' THEN TO_CHAR(v_base, 'YYYY-MM-DD') ELSE TO_CHAR(v_lo) END,
                      CASE t.kind WHEN 'REPORTS' THEN TO_CHAR(v_base + v_day, 'YYYY-MM-DD') ELSE TO_CHAR(v_lo + v_n) END;
            v_rows := v_rows + SQL%ROWCOUNT;
            IF t.kind = 'SNAPSHOT' THEN
                UPDATE awrrepo.src_db SET first_snap_id = v_lo + 1 - k * v_n WHERE alias = s.alias;
            END IF;
            COMMIT;
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('copy ' || k || ': ' || v_n || ' snapshots from ' || TO_CHAR(v_base - k * v_day, 'YYYY-MM-DD') || ', ' || v_rows || ' rows');
    END LOOP;
END;
/

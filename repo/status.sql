-- repo/status.sql -- the sources of the repository: last pull, content, size.
--   sqlplus <dba>@<repository PDB> @repo/status.sql [alias]
-- Read-only, and reads only the repository, no source.  Counts every row, so
-- it takes a while in a large repository.  MB of a source is its share, by
-- rows, of the table, index and LOB segments.  repo/verify.sql compares a
-- source with the repository.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 PAGESIZE 200 TAB OFF DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
SELECT '' AS c1 FROM dual WHERE 1 = 0;
SET TERMOUT ON
DECLARE
    v_alias VARCHAR2(200) := UPPER(TRIM('&1'));
    v_n     NUMBER;
    v_all   NUMBER;
    v_mb    NUMBER;
    v_share NUMBER;
    v_rows  NUMBER;
    v_size  NUMBER;
    v_dup   NUMBER;
    v_src   PLS_INTEGER := 0;
BEGIN
    FOR s IN (SELECT d.*, (SELECT COUNT(DISTINCT snap_id) FROM awrrepo.dba_hist_snapshot x WHERE x.dbid = d.dbid) AS snaps,
                     (SELECT CAST(MIN(end_interval_time) AS DATE) FROM awrrepo.dba_hist_snapshot x WHERE x.dbid = d.dbid) AS first_end
              FROM awrrepo.src_db d WHERE v_alias IS NULL OR d.alias = v_alias ORDER BY d.alias) LOOP
        v_src := v_src + 1;
        DBMS_OUTPUT.PUT_LINE('=== ' || s.alias || CASE s.enabled WHEN 'N' THEN '  DISABLED' END);
        DBMS_OUTPUT.PUT_LINE('database   ' || s.db_name || ', container ' || s.src_con_name || ', DBID ' || s.dbid || ', reader ' || s.reader);
        DBMS_OUTPUT.PUT_LINE('last pull  ' || CASE WHEN s.last_pull IS NULL THEN 'never' ELSE TO_CHAR(s.last_pull, 'YYYY-MM-DD HH24:MI') || ', ' || ROUND((SYSDATE - s.last_pull) * 1440) || ' minutes ago' END);
        IF s.last_error IS NOT NULL THEN
            DBMS_OUTPUT.PUT_LINE('LAST ERROR ' || s.last_error);
        END IF;
        DBMS_OUTPUT.PUT_LINE('snapshots  ' || s.snaps || CASE WHEN s.snaps > 0 THEN ', ' || s.first_snap_id || ' to ' || s.last_snap_id || ', '
            || TO_CHAR(s.first_end, 'YYYY-MM-DD HH24:MI') || ' to ' || TO_CHAR(s.last_end_time, 'YYYY-MM-DD HH24:MI') END);
        FOR g IN (SELECT prev + 1 AS lo, snap_id - 1 AS hi
                  FROM   (SELECT snap_id, LAG(snap_id) OVER (ORDER BY snap_id) AS prev
                          FROM   (SELECT DISTINCT snap_id FROM awrrepo.dba_hist_snapshot WHERE dbid = s.dbid))
                  WHERE  snap_id > prev + 1 ORDER BY snap_id) LOOP
            -- a purge that was faster than the pull, or dropped on the source
            DBMS_OUTPUT.PUT_LINE('HOLE       snapshots ' || g.lo || ' to ' || g.hi || ' are not in the repository');
        END LOOP;
        IF s.snaps > 0 THEN
            DBMS_OUTPUT.PUT_LINE(RPAD('table', 32) || LPAD('rows', 14) || LPAD('MB', 10));
            v_rows := 0;
            v_size := 0;
            FOR t IN (SELECT table_name FROM awrrepo.repo_tables ORDER BY table_name) LOOP
                EXECUTE IMMEDIATE 'SELECT COUNT(CASE WHEN dbid = :1 THEN 1 END), COUNT(*) FROM awrrepo.' || t.table_name INTO v_n, v_all USING s.dbid;
                SELECT NVL(SUM(g.bytes), 0) / 1048576 INTO v_mb FROM dba_segments g
                WHERE  g.owner = 'AWRREPO'
                AND    g.segment_name IN (SELECT t.table_name FROM dual UNION ALL
                                          SELECT index_name FROM dba_indexes WHERE owner = 'AWRREPO' AND table_name = t.table_name UNION ALL
                                          SELECT segment_name FROM dba_lobs WHERE owner = 'AWRREPO' AND table_name = t.table_name);
                v_share := v_mb * CASE WHEN v_all > 0 THEN v_n / v_all ELSE 0 END;
                v_rows := v_rows + v_n;
                v_size := v_size + v_share;
                DBMS_OUTPUT.PUT_LINE(RPAD(t.table_name, 32) || LPAD(v_n, 14) || LPAD(TO_CHAR(v_share, 'FM9999990.0'), 10));
            END LOOP;
            DBMS_OUTPUT.PUT_LINE(RPAD('total', 32) || LPAD(v_rows, 14) || LPAD(TO_CHAR(v_size, 'FM9999990.0'), 10));
            -- the report would pick one of several names at random
            SELECT COUNT(*) INTO v_dup FROM (
                SELECT 1 FROM awrrepo.dba_hist_seg_stat_obj WHERE dbid = s.dbid
                GROUP BY ts# + con_dbid * 100000, obj#, dataobj# HAVING COUNT(*) > 1);
            IF v_dup > 0 THEN
                DBMS_OUTPUT.PUT_LINE('WARNING: ' || v_dup || ' segment keys have more than one name');
            END IF;
        END IF;
        DBMS_OUTPUT.PUT_LINE('.');
    END LOOP;
    IF v_src = 0 THEN
        RAISE_APPLICATION_ERROR(-20100, CASE WHEN v_alias IS NULL THEN 'the repository has no source yet' ELSE 'there is no source ' || v_alias || ' in the repository' END);
    END IF;
END;
/
EXIT

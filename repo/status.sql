-- repo/status.sql -- the sources of the repository: jobs, lag, check, size.
--   sqlplus <dba>@<repository PDB> @repo/status.sql [alias] [QUICK]
-- from the project root.  Use "" for the alias to see every source.
--
-- Read-only.  Per source: the last pull and its error, the job, how far the
-- source is ahead, holes in the history, and a line per table: rows and MB
-- here, and the comparison with the source over its link (row counts of the
-- snapshots the source still has, up to the last pull; for names, SQL texts
-- and reports the keys that are missing here).  A source that does not answer
-- is reported, the rest still shows.
-- Counts every row, here and there, so it takes a while in a large
-- repository; QUICK leaves the table lines out.  MB of a source is its share,
-- by rows, of the table, index and LOB segments.
-- For scripts: repo/verify.sql has the same comparison and an exit code.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 PAGESIZE 200 TAB OFF DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
SET TERMOUT OFF
COLUMN c1 NEW_VALUE 1 NOPRINT
COLUMN c2 NEW_VALUE 2 NOPRINT
SELECT '' AS c1, '' AS c2 FROM dual WHERE 1 = 0;
SET TERMOUT ON
DECLARE
    v_alias VARCHAR2(200) := UPPER(TRIM('&1'));
    v_quick BOOLEAN := UPPER(NVL(TRIM('&2'), 'x')) = 'QUICK';
    v_n     NUMBER;
    v_all   NUMBER;
    v_mb    NUMBER;
    v_share NUMBER;
    v_rows  NUMBER;
    v_size  NUMBER;
    v_dup   NUMBER;
    v_src   PLS_INTEGER := 0;
    v_bad   PLS_INTEGER;
    v_lag   awrrepo.awr_pull.lag_t;
    v_chk   awrrepo.awr_pull.checks_t;
    v_none  awrrepo.awr_pull.checks_t;
    v_up    BOOLEAN;
    v_free  BOOLEAN;
    v_text  VARCHAR2(400);

    PROCEDURE say(p_msg VARCHAR2) IS
    BEGIN
        DBMS_OUTPUT.PUT_LINE(p_msg);
    END say;

    -- state, next and last run of a job of the repository
    PROCEDURE say_job(p_label VARCHAR2, p_job VARCHAR2) IS
        v_out VARCHAR2(400) := 'THERE IS NO JOB ' || p_job || ', run repo/install.sql again';
    BEGIN
        FOR j IN (SELECT enabled, state, next_run_date, last_start_date, run_count, failure_count FROM dba_scheduler_jobs WHERE owner = 'AWRREPO' AND job_name = p_job) LOOP
            v_out := p_job || CASE WHEN j.enabled = 'TRUE' THEN ', ' || LOWER(j.state) || ', next run ' || TO_CHAR(j.next_run_date, 'YYYY-MM-DD HH24:MI')
                                   ELSE ' IS DISABLED in the scheduler' END
                || ', ' || j.run_count || ' runs, ' || j.failure_count || ' failed';
        END LOOP;
        say(p_label || v_out);
    END say_job;
BEGIN
    IF v_alias IS NULL THEN
        SELECT keep_days INTO v_n FROM awrrepo.repo_setting;
        say('retention  ' || v_n || ' days, for every source');
        say_job('purge job  ', 'AWR_PURGE_JOB');
        FOR p IN (SELECT alias, MAX(started) AS started, MAX(status || ', ' || message) KEEP (DENSE_RANK LAST ORDER BY purge_id) AS text FROM awrrepo.purge_log
                  WHERE  alias LIKE '(%' GROUP BY alias ORDER BY alias DESC) LOOP
            say('           ' || p.alias || ' ' || TO_CHAR(p.started, 'YYYY-MM-DD HH24:MI') || ', ' || p.text);
        END LOOP;
        say('.');
    END IF;
    FOR s IN (SELECT d.*, (SELECT COUNT(DISTINCT snap_id) FROM awrrepo.dba_hist_snapshot x WHERE x.dbid = d.dbid) AS snaps,
                     (SELECT CAST(MIN(end_interval_time) AS DATE) FROM awrrepo.dba_hist_snapshot x WHERE x.dbid = d.dbid) AS first_end
              FROM awrrepo.src_db d WHERE v_alias IS NULL OR d.alias = v_alias ORDER BY d.alias) LOOP
        v_src := v_src + 1;
        v_up := TRUE;
        v_chk := v_none;
        say('=== ' || s.alias || CASE s.enabled WHEN 'N' THEN '  DISABLED: it is not pulled' END);
        say('database   ' || s.db_name || ', container ' || s.src_con_name || ', DBID ' || s.dbid || ', reader ' || s.reader);
        say('last pull  ' || CASE WHEN s.last_pull IS NULL THEN 'never' ELSE TO_CHAR(s.last_pull, 'YYYY-MM-DD HH24:MI') || ', ' || ROUND((SYSDATE - s.last_pull) * 1440) || ' minutes ago' END
            || CASE WHEN s.last_snap_id IS NULL THEN '. The job waits for the first pull: EXEC awrrepo.awr_pull.pull(''' || s.alias || ''')' END);
        FOR p IN (SELECT started FROM awrrepo.pull_log WHERE alias = s.alias AND status = 'RUNNING' ORDER BY pull_id DESC FETCH FIRST 1 ROW ONLY) LOOP
            -- whoever holds the lock is alive
            v_free := awrrepo.awr_admin.try_lock(s.alias);
            say(CASE WHEN v_free THEN 'CUT OFF    the pull started ' ELSE 'running    a pull, since ' END
                || TO_CHAR(p.started, 'YYYY-MM-DD HH24:MI'));
            ROLLBACK;
            IF NOT v_free AND p.started < SYSDATE - 3 / 24 THEN
                say('WARNING    that is ' || TRUNC((SYSDATE - p.started) * 24) || ' hours ago. Unless it is a large first pull, look at its session: MODULE = ''AWR_PULL ' || s.alias || '''.');
                say('           It can wait for a link that hangs. Until it ends, the source is neither pulled nor purged.');
            END IF;
        END LOOP;
        IF s.last_error IS NOT NULL THEN
            say('LAST ERROR ' || s.last_error);
        END IF;
        say_job('job        ', 'AWR_PULL_' || s.alias);
        FOR p IN (SELECT started, status, snapshots, cut, message FROM awrrepo.purge_log WHERE alias = s.alias ORDER BY purge_id DESC FETCH FIRST 1 ROW ONLY) LOOP
            v_text := p.status;
            IF p.status = 'RUNNING' THEN
                v_free := awrrepo.awr_admin.try_lock(s.alias);
                ROLLBACK;
                IF v_free THEN
                    v_text := 'CUT OFF: its session ended first, the next purge removes the rest';
                END IF;
            END IF;
            say('last purge ' || TO_CHAR(p.started, 'YYYY-MM-DD HH24:MI') || ', ' || v_text || ', ' || p.snapshots || ' snapshots before ' || TO_CHAR(p.cut, 'YYYY-MM-DD')
                || CASE WHEN p.message NOT LIKE 'WARNING: %' THEN ', ' || p.message END);
            IF p.message LIKE 'WARNING: %' THEN
                say(REPLACE(p.message, 'WARNING: ', 'WARNING    '));
            END IF;
        END LOOP;
        say('snapshots  ' || s.snaps || CASE WHEN s.snaps > 0 THEN ', ' || s.first_snap_id || ' to ' || s.last_snap_id || ', '
            || TO_CHAR(s.first_end, 'YYYY-MM-DD HH24:MI') || ' to ' || TO_CHAR(s.last_end_time, 'YYYY-MM-DD HH24:MI') END);
        FOR g IN (SELECT prev + 1 AS lo, snap_id - 1 AS hi
                  FROM   (SELECT snap_id, LAG(snap_id) OVER (ORDER BY snap_id) AS prev
                          FROM   (SELECT DISTINCT snap_id FROM awrrepo.dba_hist_snapshot WHERE dbid = s.dbid))
                  WHERE  snap_id > prev + 1 ORDER BY snap_id) LOOP
            -- a purge that was faster than the pull, or dropped on the source
            say('HOLE       snapshots ' || g.lo || ' to ' || g.hi || ' are not in the repository');
        END LOOP;
        IF s.last_end_time IS NOT NULL THEN
            BEGIN
                v_lag := awrrepo.awr_pull.lag_of(s.alias);
                say('lag        ' || v_lag.snapshots || ' snapshots, ' || v_lag.minutes || ' minutes; ' || v_lag.closed || ' of them ready to be pulled. Newest on the source: '
                    || v_lag.newest_snap_id || ', ' || TO_CHAR(v_lag.newest_end, 'YYYY-MM-DD HH24:MI'));
                IF v_lag.lost > 0 THEN
                    say('GAP        the source has purged ' || v_lag.lost || ' snapshot(s) before they were pulled: ' || v_lag.lost_list);
                END IF;
                IF NOT v_quick THEN
                    v_chk := awrrepo.awr_pull.compare(s.alias);
                END IF;
            EXCEPTION
                WHEN OTHERS THEN
                    say('NOT CHECKED, the source does not answer: ' || SQLERRM);
                    v_up := FALSE;
                    ROLLBACK;
            END;
        END IF;
        IF s.snaps > 0 AND NOT v_quick THEN
            say(RPAD('table', 30) || LPAD('rows', 12) || LPAD('MB', 9) || CASE WHEN v_up THEN '   compared: ' || LPAD('here', 10) || LPAD('source', 11) END);
            v_rows := 0;
            v_size := 0;
            v_bad := 0;
            FOR t IN (SELECT table_name, ROW_NUMBER() OVER (ORDER BY load_no) AS i FROM awrrepo.repo_tables ORDER BY load_no) LOOP
                EXECUTE IMMEDIATE 'SELECT COUNT(CASE WHEN dbid = :1 THEN 1 END), COUNT(*) FROM awrrepo.' || t.table_name INTO v_n, v_all USING s.dbid;
                SELECT NVL(SUM(g.bytes), 0) / 1048576 INTO v_mb FROM dba_segments g
                WHERE  g.owner = 'AWRREPO'
                AND    g.segment_name IN (SELECT t.table_name FROM dual UNION ALL
                                          SELECT index_name FROM dba_indexes WHERE owner = 'AWRREPO' AND table_name = t.table_name UNION ALL
                                          SELECT segment_name FROM dba_lobs WHERE owner = 'AWRREPO' AND table_name = t.table_name);
                v_share := v_mb * CASE WHEN v_all > 0 THEN v_n / v_all ELSE 0 END;
                v_rows := v_rows + v_n;
                v_size := v_size + v_share;
                v_text := NULL;
                IF v_chk.EXISTS(t.i) THEN
                    v_text := '   ' || RPAD(v_chk(t.i).result, 10) || CASE WHEN v_chk(t.i).n_missing IS NULL
                        THEN LPAD(v_chk(t.i).n_here, 10) || LPAD(v_chk(t.i).n_there, 11)
                        ELSE '  ' || v_chk(t.i).n_missing || ' keys only on the source' END;
                    IF v_chk(t.i).result IN ('DIFFERS', 'MISSING') THEN
                        v_bad := v_bad + 1;
                    END IF;
                END IF;
                say(RPAD(t.table_name, 30) || LPAD(v_n, 12) || LPAD(TO_CHAR(v_share, 'FM9999990.0'), 9) || v_text);
            END LOOP;
            say(RPAD('total', 30) || LPAD(v_rows, 12) || LPAD(TO_CHAR(v_size, 'FM9999990.0'), 9));
            IF v_up THEN
                say(CASE v_bad WHEN 0 THEN 'check      no difference to the source' ELSE 'CHECK      ' || v_bad || ' TABLES DIFFER FROM THE SOURCE' END);
            END IF;
            -- the report would pick one of several names at random
            SELECT COUNT(*) INTO v_dup FROM (
                SELECT 1 FROM awrrepo.dba_hist_seg_stat_obj WHERE dbid = s.dbid
                GROUP BY ts# + con_dbid * 100000, obj#, dataobj# HAVING COUNT(*) > 1);
            IF v_dup > 0 THEN
                say('WARNING: ' || v_dup || ' segment keys have more than one name');
            END IF;
        END IF;
        say('.');
    END LOOP;
    IF v_src = 0 THEN
        RAISE_APPLICATION_ERROR(-20100, CASE WHEN v_alias IS NULL THEN 'the repository has no source yet' ELSE 'there is no source ' || v_alias || ' in the repository' END);
    END IF;
END;
/
EXIT

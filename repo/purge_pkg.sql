-- repo/purge_pkg.sql -- package AWRREPO.AWR_PURGE.  Called by repo/install.sql.
-- Removes the history that is older than REPO_SETTING.KEEP_DAYS (one value for
-- all sources, 400 = 13 months), and keeps the rest tidy.  The scheduler job
-- AWR_PURGE_JOB runs DAILY every night.  By hand:
--   EXEC awrrepo.awr_purge.purge            every source, and the old logs
--   EXEC awrrepo.awr_purge.purge('PROD1')   one source
--   EXEC awrrepo.awr_purge.compact(DATE '2026-11-01')    rewrite that month
--
-- How a purge works
--   * It cuts at the first day of a month (AWR_ADMIN.CUT_DATE), so the tables
--     with history lose whole partitions.
--   * No purge and pull of a source at the same time: the caller's transaction
--     holds the SRC_LOCK rows from start to end, everything else commits in
--     autonomous transactions.
--   * First the snapshots that began before the cut leave DBA_HIST_SNAPSHOT, one
--     transaction per source.  From then on no reader sees them.  A snapshot
--     with a wrong date (HIDE_SNAPSHOTS) can keep old ones: the purge then ends
--     OK with a WARNING in PURGE_LOG.MESSAGE, which status.sql shows.
--   * Then the partitions below the cut are dropped.  One that still has a
--     snapshot of any source stays: that source could not be locked, or only
--     one source is being purged.  The next purge of all sources drops it.
--   * Then the rows of the one snapshot that crossed the cut are deleted from the
--     partitions that stay, and the SQL texts that no row names any more.
--   * No step depends on what this run did before: after an interruption the next
--     purge removes what is left.  Only the texts are looked for just when this
--     purge removed something or the one before did not end OK: the search reads
--     all ASH and SQL statistics of the source.
--   * The other names (segments, services, users) stay: they are few, and a
--     source still has most of them.
CREATE OR REPLACE PACKAGE awrrepo.awr_purge AUTHID DEFINER AS
    -- Commits what the calling session has not committed yet.  One source that
    -- fails does not keep the others from being purged; raises at the end.
    PROCEDURE purge(p_alias VARCHAR2 DEFAULT NULL);

    -- Only by hand, no job calls it: it writes the whole month again, as redo
    -- too.  Rewrites the partitions of a month: every pull starts new blocks, and
    -- rows that were deleted, by drop_source for example, leave holes that a pull
    -- never fills.  p_month: any day of that month.  Without it: every finished
    -- month that was not rewritten yet; those are renamed from SYS_P<n> to
    -- M_<yyyy>_<mm>.  A pull waits meanwhile.
    PROCEDURE compact(p_month DATE DEFAULT NULL);

    -- What the job runs: PURGE, then fresh optimizer statistics for the tables
    -- that have grown by STALE_PERCENT.
    PROCEDURE daily;
    -- The daily job.  Leaves an existing one alone, but for what it calls.
    PROCEDURE make_job;
END awr_purge;
/
CREATE OR REPLACE PACKAGE BODY awrrepo.awr_purge AS

    c_batch CONSTANT PLS_INTEGER := 50000;
    c_wait  CONSTANT PLS_INTEGER := 60;    -- times 10 seconds for a source that something else works on

    TYPE alias_t IS TABLE OF src_db.alias%TYPE INDEX BY PLS_INTEGER;
    TYPE part_t IS RECORD (
        table_name     VARCHAR2(128),
        partition_name VARCHAR2(128),
        upto           DATE);              -- the partition holds rows before this
    TYPE parts_t IS TABLE OF part_t INDEX BY PLS_INTEGER;
    -- one source during a purge
    TYPE work_t IS RECORD (
        alias  src_db.alias%TYPE,
        dbid   NUMBER,
        log_id NUMBER,
        last   purge_log.status%TYPE,      -- how its purge before this one ended
        first  NUMBER,                     -- rows of older snapshots must go
        begun  DATE,                       -- reports generated earlier too
        note   VARCHAR2(1000),             -- a warning for the log
        snaps  NUMBER := 0,
        n_rows NUMBER := 0);
    TYPE works_t IS TABLE OF work_t INDEX BY PLS_INTEGER;

    PROCEDURE stop(p_msg VARCHAR2) IS
    BEGIN
        RAISE_APPLICATION_ERROR(-20104, SUBSTR(p_msg, 1, 2000));
    END stop;

    PROCEDURE say(p_msg VARCHAR2) IS
    BEGIN
        DBMS_OUTPUT.PUT_LINE(p_msg);
    END say;

    FUNCTION log_start(p_alias VARCHAR2, p_cut DATE) RETURN NUMBER IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        v_id NUMBER;
    BEGIN
        -- this session holds the lock of the source, so these are dead
        UPDATE purge_log SET status = 'KILLED', message = 'cancelled, or its session ended first; the next purge that ends OK removes the rest'
        WHERE  alias = p_alias AND status = 'RUNNING';
        INSERT INTO purge_log (alias, started, status, cut) VALUES (p_alias, SYSDATE, 'RUNNING', p_cut) RETURNING purge_id INTO v_id;
        COMMIT;
        RETURN v_id;
    END log_start;

    PROCEDURE log_end(p_id NUMBER, p_status VARCHAR2, p_snaps NUMBER, p_rows NUMBER, p_msg VARCHAR2) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        UPDATE purge_log SET ended = SYSDATE, status = p_status, snapshots = p_snaps, n_rows = p_rows, message = SUBSTR(p_msg, 1, 1000)
        WHERE  purge_id = p_id;
        COMMIT;
    END log_end;

    -- A line about something that is not one source: ALIAS is in parentheses.
    PROCEDURE log_line(p_what VARCHAR2, p_started DATE, p_status VARCHAR2, p_cut DATE, p_msg VARCHAR2) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        INSERT INTO purge_log (alias, started, ended, status, cut, message) VALUES (p_what, p_started, SYSDATE, p_status, p_cut, SUBSTR(p_msg, 1, 1000));
        COMMIT;
    END log_line;

    -- The monthly partitions, oldest first, without the empty P_FIRST.
    FUNCTION months RETURN parts_t IS
        r      parts_t;
        v_i    PLS_INTEGER;
        v_text VARCHAR2(200);
    BEGIN
        FOR p IN (SELECT p.table_name, p.partition_name, p.high_value FROM user_tab_partitions p JOIN repo_tables t ON t.table_name = p.table_name
                  WHERE  p.partition_name <> 'P_FIRST' ORDER BY p.partition_position, t.load_no) LOOP
            v_text := p.high_value;   -- a LONG: TO_DATE(' 2026-01-01 ... or TIMESTAMP' 2026-01-01 ...
            v_i := r.COUNT + 1;
            r(v_i).table_name := p.table_name;
            r(v_i).partition_name := p.partition_name;
            r(v_i).upto := TO_DATE(REGEXP_SUBSTR(v_text, '\d{4}-\d\d-\d\d'), 'YYYY-MM-DD');
        END LOOP;
        RETURN r;
    END months;

    FUNCTION schema_mb RETURN NUMBER IS
        v NUMBER;
    BEGIN
        SELECT NVL(SUM(bytes), 0) / 1048576 INTO v FROM user_segments;
        RETURN v;
    END schema_mb;

    -- Step 1 of a source: its old snapshots leave the readers' sight.
    FUNCTION hide_snapshots(p_alias VARCHAR2, p_cut DATE) RETURN work_t IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        s    src_db%ROWTYPE;
        w    work_t;
        v_to     NUMBER;   -- the last snapshot that goes
        v_left   NUMBER;   -- older than the cut, but they stay
        v_old    NUMBER;   -- the first of them
        v_old_b  DATE;
        v_min_b  DATE;
        v_keep   NUMBER;   -- the first snapshot inside the retention
        v_keep_b DATE;
    BEGIN
        SELECT * INTO s FROM src_db WHERE alias = p_alias;
        w.alias := s.alias;
        w.dbid := s.dbid;
        IF s.last_snap_id IS NULL THEN
            RETURN w;   -- never pulled, LOG_ID stays empty
        END IF;
        -- NULL: the first purge of this source.  Before log_start, which adds a row.
        SELECT MAX(status) KEEP (DENSE_RANK LAST ORDER BY purge_id) INTO w.last FROM purge_log WHERE alias = p_alias;
        w.log_id := log_start(p_alias, p_cut);
        BEGIN
            -- The clock of a source can have been wrong for a while.  So a snapshot
            -- goes when it, or a later one, began before the cut and none up to there
            -- is inside the retention: one wrong old date does not take good
            -- snapshots along.  A date in the future is wrong for certain and keeps
            -- nothing.  Any other wrong date can keep snapshots too long: said below.
            SELECT MAX(CASE WHEN begun < p_cut AND n_inside = 0 THEN snap_id END),
                   COUNT(CASE WHEN begun < p_cut AND n_inside > 0 THEN 1 END),
                   MIN(CASE WHEN begun < p_cut AND n_inside > 0 THEN snap_id END),
                   MIN(CASE WHEN begun < p_cut AND n_inside > 0 THEN begun END) KEEP (DENSE_RANK FIRST ORDER BY CASE WHEN begun < p_cut AND n_inside > 0 THEN snap_id END NULLS LAST),
                   MIN(CASE WHEN begun < p_cut AND n_inside > 0 THEN begun END),
                   MIN(CASE WHEN inside = 1 THEN snap_id END),
                   MIN(CASE WHEN inside = 1 THEN begun END) KEEP (DENSE_RANK FIRST ORDER BY CASE WHEN inside = 1 THEN snap_id END NULLS LAST)
            INTO   v_to, v_left, v_old, v_old_b, v_min_b, v_keep, v_keep_b
            FROM  (SELECT snap_id, begun, inside, SUM(inside) OVER (ORDER BY snap_id) AS n_inside
                   FROM  (SELECT snap_id, CAST(MIN(begin_interval_time) AS DATE) AS begun,
                                 CASE WHEN MIN(begin_interval_time) >= p_cut AND MIN(begin_interval_time) < SYSDATE + 1 THEN 1 ELSE 0 END AS inside
                          FROM   dba_hist_snapshot WHERE dbid = s.dbid GROUP BY snap_id));
            IF v_left > 0 THEN
                w.note := 'WARNING: ' || v_left || ' snapshot(s) dated before the cut stay, the first is ' || v_old || ' of ' || TO_CHAR(v_old_b, 'YYYY-MM-DD')
                    || ': snapshot ' || v_keep || ' before it is dated ' || TO_CHAR(v_keep_b, 'YYYY-MM-DD') || ', inside the retention. A clock was wrong. '
                    || 'Until they go, the month ' || TO_CHAR(v_min_b, 'YYYY-MM') || ' and all after it stay, for every source. See "Wrong dates" in repo/README.md';
            END IF;
            IF v_to IS NOT NULL THEN
                SELECT COUNT(DISTINCT snap_id) INTO w.snaps FROM dba_hist_snapshot WHERE dbid = s.dbid AND snap_id <= v_to;
                DELETE FROM dba_hist_snapshot WHERE dbid = s.dbid AND snap_id <= v_to;
                w.n_rows := SQL%ROWCOUNT;
            END IF;
            -- Empty when a source that is not pulled any more has lost its last
            -- snapshot: nothing is there, and the next pull goes on after LAST_SNAP_ID.
            SELECT MIN(snap_id), CAST(MIN(begin_interval_time) AS DATE) INTO w.first, w.begun FROM dba_hist_snapshot WHERE dbid = s.dbid;
            UPDATE src_db SET first_snap_id = w.first WHERE alias = s.alias AND DECODE(first_snap_id, w.first, 0, 1) = 1;
            COMMIT;
            w.first := NVL(w.first, s.last_snap_id + 1);
            w.begun := NVL(w.begun, NVL(s.last_end_time, p_cut));
        EXCEPTION
            WHEN OTHERS THEN
                ROLLBACK;
                log_end(w.log_id, 'FAILED', 0, 0, SQLERRM);
                RAISE;
        END;
        RETURN w;
    END hide_snapshots;

    -- Step 2: the partitions below the cut that no source needs.  Returns how
    -- many it dropped.
    FUNCTION drop_months(p_cut DATE) RETURN PLS_INTEGER IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        v_parts parts_t := months;
        v_start DATE := SYSDATE;
        v_first DATE;
        v_n     PLS_INTEGER := 0;
        v_rows  NUMBER := 0;
        v_r     NUMBER;
        v_mb    NUMBER;
    BEGIN
        -- a snapshot has rows from the day it began
        SELECT CAST(MIN(begin_interval_time) AS DATE) INTO v_first FROM dba_hist_snapshot;
        FOR i IN 1 .. v_parts.COUNT LOOP
            IF v_parts(i).upto <= LEAST(p_cut, NVL(v_first, p_cut)) THEN
                IF v_n = 0 THEN
                    v_mb := schema_mb;
                END IF;
                DBMS_APPLICATION_INFO.SET_MODULE('AWR_PURGE', v_parts(i).table_name || ' ' || v_parts(i).partition_name);
                SELECT NVL(MAX(num_rows), 0) INTO v_r FROM user_tab_partitions WHERE table_name = v_parts(i).table_name AND partition_name = v_parts(i).partition_name;
                EXECUTE IMMEDIATE 'ALTER TABLE ' || v_parts(i).table_name || ' DROP PARTITION ' || v_parts(i).partition_name;
                v_n := v_n + 1;
                v_rows := v_rows + v_r;
            END IF;
        END LOOP;
        IF v_n > 0 THEN
            log_line('(partitions)', v_start, 'OK', p_cut, v_n || ' partitions dropped, about ' || v_rows || ' rows, ' || ROUND(v_mb - schema_mb) || ' MB');
            say(v_n || ' partitions before ' || TO_CHAR(p_cut, 'YYYY-MM-DD') || ' dropped, about ' || v_rows || ' rows, ' || ROUND(v_mb - schema_mb) || ' MB');
        END IF;
        DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
        RETURN v_n;
    EXCEPTION
        WHEN OTHERS THEN
            DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
            log_line('(partitions)', v_start, 'FAILED', p_cut, v_n || ' partitions dropped, then ' || SQLERRM);
            RAISE;
    END drop_months;

    -- Step 3 of a source.  In the partitions below the cut nothing is deleted:
    -- they are gone, or go as a whole when the last source lets go of them.
    PROCEDURE remove_rest(w IN OUT NOCOPY work_t, p_cut DATE, p_dropped PLS_INTEGER) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        v_n   NUMBER;
        v_msg VARCHAR2(2000);
    BEGIN
        FOR t IN (SELECT table_name, kind FROM repo_tables WHERE kind IN ('STAT', 'ASH', 'REPORTS') ORDER BY load_no) LOOP
            DBMS_APPLICATION_INFO.SET_MODULE('AWR_PURGE ' || w.alias, t.table_name);
            LOOP
                IF t.kind = 'REPORTS' THEN
                    EXECUTE IMMEDIATE 'DELETE FROM ' || t.table_name || ' WHERE dbid = :1 AND generation_time >= :2 AND generation_time < :3 AND ROWNUM <= :4'
                        USING w.dbid, p_cut, w.begun, c_batch;
                ELSE
                    EXECUTE IMMEDIATE 'DELETE FROM ' || t.table_name || ' WHERE dbid = :1 AND snap_id < :2 AND ' || CASE t.kind WHEN 'ASH' THEN 'sample_time' ELSE 'repo_date' END
                        || ' >= :3 AND ROWNUM <= :4' USING w.dbid, w.first, p_cut, c_batch;
                END IF;
                v_n := SQL%ROWCOUNT;
                COMMIT;
                w.n_rows := w.n_rows + v_n;
                EXIT WHEN v_n < c_batch;
            END LOOP;
        END LOOP;
        IF w.n_rows > 0 OR w.last <> 'OK' OR p_dropped > 0 THEN
            -- A purge that did not end OK can have removed the rows and not the texts.
            DBMS_APPLICATION_INFO.SET_MODULE('AWR_PURGE ' || w.alias, 'DBA_HIST_SQLTEXT');
            DELETE FROM dba_hist_sqltext t WHERE dbid = w.dbid
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_sqlstat x WHERE x.dbid = w.dbid AND x.sql_id = t.sql_id)
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_active_sess_history x WHERE x.dbid = w.dbid AND x.sql_id = t.sql_id)
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_active_sess_history x WHERE x.dbid = w.dbid AND x.top_level_sql_id = t.sql_id)
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_reports x WHERE x.dbid = w.dbid AND x.key1 = t.sql_id);
            w.n_rows := w.n_rows + SQL%ROWCOUNT;
            COMMIT;
        END IF;
        DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
        log_end(w.log_id, 'OK', w.snaps, w.n_rows, w.note);
        say(w.alias || ': ' || w.snaps || ' snapshots before ' || TO_CHAR(p_cut, 'YYYY-MM-DD') || ' removed, ' || w.n_rows || ' rows deleted');
        IF w.note IS NOT NULL THEN
            say(w.alias || ': ' || w.note);
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            v_msg := SQLERRM;
            ROLLBACK;
            DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
            log_end(w.log_id, 'FAILED', w.snaps, w.n_rows, v_msg);
            RAISE;
    END remove_rest;

    PROCEDURE trim_logs(p_cut DATE) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        -- 25 rows per pull: the detail is kept for 35 days only
        DELETE FROM pull_log_table WHERE pull_id IN (SELECT pull_id FROM pull_log WHERE started < SYSDATE - 35);
        DELETE FROM pull_log WHERE started < p_cut;
        DELETE FROM purge_log WHERE started < p_cut;
        COMMIT;
    END trim_logs;

    -- A dropped or rewritten partition waits for a pull that is writing.
    PROCEDURE wait_for_tables IS
    BEGIN
        EXECUTE IMMEDIATE 'ALTER SESSION SET ddl_lock_timeout = 600';
    END wait_for_tables;

    PROCEDURE purge(p_alias VARCHAR2 DEFAULT NULL) IS
        v_cut     DATE := awr_admin.cut_date;
        v_bad     VARCHAR2(2000);
        v_todo    alias_t;
        v_left    PLS_INTEGER;
        v_works   works_t;
        v_n       PLS_INTEGER := 0;
        v_i       PLS_INTEGER;
        v_ok      BOOLEAN := TRUE;
        v_dropped PLS_INTEGER := 0;

        PROCEDURE failed(p_name VARCHAR2, p_msg VARCHAR2) IS
        BEGIN
            v_bad := SUBSTR(v_bad || CHR(10) || p_name || ': ' || p_msg, 1, 1900);
        END failed;
    BEGIN
        COMMIT;
        wait_for_tables;
        SELECT alias BULK COLLECT INTO v_todo FROM src_db WHERE p_alias IS NULL OR alias = UPPER(p_alias) ORDER BY alias;
        IF p_alias IS NOT NULL AND v_todo.COUNT = 0 THEN
            stop('there is no source ' || UPPER(p_alias) || ' in SRC_DB');
        END IF;
        -- From here to the end this transaction holds the locks: no COMMIT in it.
        FOR t IN 0 .. c_wait LOOP
            v_i := v_todo.FIRST;
            WHILE v_i IS NOT NULL LOOP
                IF awr_admin.try_lock(v_todo(v_i)) THEN
                    v_n := v_n + 1;
                    v_works(v_n).alias := v_todo(v_i);
                    v_todo.DELETE(v_i);
                END IF;
                v_i := v_todo.NEXT(v_i);
            END LOOP;
            EXIT WHEN v_todo.COUNT = 0 OR t = c_wait;
            DBMS_SESSION.SLEEP(10);
        END LOOP;
        v_i := v_todo.FIRST;
        WHILE v_i IS NOT NULL LOOP
            log_line(v_todo(v_i), SYSDATE, 'FAILED', v_cut, 'a pull, another purge or drop_source has worked on it for 10 minutes, nothing purged');
            failed(v_todo(v_i), 'a pull, another purge or drop_source has worked on it for 10 minutes, nothing purged');
            v_i := v_todo.NEXT(v_i);
        END LOOP;

        FOR i IN 1 .. v_n LOOP
            BEGIN
                v_works(i) := hide_snapshots(v_works(i).alias, v_cut);
            EXCEPTION
                WHEN OTHERS THEN
                    failed(v_works(i).alias, SQLERRM);
            END;
        END LOOP;

        -- Only a pull that has not got beyond the cut yet can still write there: no
        -- partition goes while one runs.  That includes a first pull, which may have
        -- begun under a longer retention.
        FOR s IN (SELECT alias FROM src_db WHERE NVL(last_end_time, v_cut - 1) < v_cut) LOOP
            v_ok := awr_admin.try_lock(s.alias) AND v_ok;
        END LOOP;
        IF v_ok THEN
            BEGIN
                v_dropped := drop_months(v_cut);
            EXCEPTION
                WHEN OTHERS THEN
                    failed('partitions', SQLERRM);
            END;
        END IF;

        FOR i IN 1 .. v_n LOOP
            IF v_works(i).log_id IS NOT NULL THEN
                BEGIN
                    remove_rest(v_works(i), v_cut, v_dropped);
                EXCEPTION
                    WHEN OTHERS THEN
                        failed(v_works(i).alias, SQLERRM);
                END;
            END IF;
        END LOOP;
        IF p_alias IS NULL THEN
            trim_logs(v_cut);
        END IF;
        COMMIT;
        IF v_bad IS NOT NULL THEN
            stop('not purged:' || v_bad);
        END IF;
    END purge;

    PROCEDURE compact(p_month DATE DEFAULT NULL) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        v_parts parts_t := months;
        v_start DATE := SYSDATE;
        v_open  DATE;
        v_name  VARCHAR2(128);
        v_n     PLS_INTEGER := 0;
        v_mb    NUMBER := schema_mb;
    BEGIN
        COMMIT;
        wait_for_tables;
        -- a month is finished when every source has been pulled beyond its end
        SELECT LEAST(TRUNC(SYSDATE), NVL(MIN(last_end_time), SYSDATE)) INTO v_open FROM src_db WHERE enabled = 'Y' AND last_end_time IS NOT NULL;
        FOR i IN 1 .. v_parts.COUNT LOOP
            IF ADD_MONTHS(TRUNC(p_month, 'MM'), 1) = v_parts(i).upto
               OR (p_month IS NULL AND v_parts(i).partition_name LIKE 'SYS\_P%' ESCAPE '\' AND v_parts(i).upto <= v_open) THEN
                DBMS_APPLICATION_INFO.SET_MODULE('AWR_COMPACT', v_parts(i).table_name || ' ' || v_parts(i).partition_name);
                EXECUTE IMMEDIATE 'ALTER TABLE ' || v_parts(i).table_name || ' MOVE PARTITION ' || v_parts(i).partition_name || ' UPDATE INDEXES';
                v_n := v_n + 1;
                v_name := 'M_' || TO_CHAR(ADD_MONTHS(v_parts(i).upto, -1), 'YYYY_MM');
                -- last, so that a partition with this name is a finished one
                IF v_parts(i).upto <= v_open AND v_parts(i).partition_name <> v_name THEN
                    EXECUTE IMMEDIATE 'ALTER TABLE ' || v_parts(i).table_name || ' RENAME PARTITION ' || v_parts(i).partition_name || ' TO ' || v_name;
                END IF;
            END IF;
        END LOOP;
        DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
        IF v_n > 0 THEN
            log_line('(compaction)', v_start, 'OK', v_open, v_n || ' partitions rewritten, ' || ROUND(v_mb - schema_mb) || ' MB less');
            say(v_n || ' partitions rewritten, ' || ROUND(v_mb - schema_mb) || ' MB less');
        END IF;
        COMMIT;
    EXCEPTION
        WHEN OTHERS THEN
            DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
            log_line('(compaction)', v_start, 'FAILED', NVL(v_open, v_start), v_n || ' partitions rewritten, then ' || SQLERRM);
            RAISE;
    END compact;

    PROCEDURE daily IS
        v_bad VARCHAR2(4000);
    BEGIN
        BEGIN
            purge;
        EXCEPTION
            WHEN OTHERS THEN
                v_bad := SQLERRM;
        END;
        -- The database's own nightly task does the same; where that is switched
        -- off, or its window is too short, this is what keeps the plans right.
        DBMS_STATS.GATHER_SCHEMA_STATS(ownname => 'AWRREPO', options => 'GATHER AUTO', degree => 1);
        IF v_bad IS NOT NULL THEN
            stop(v_bad);
        END IF;
    END daily;

    PROCEDURE make_job IS
        v_action VARCHAR2(4000);
    BEGIN
        SELECT MAX(job_action) INTO v_action FROM user_scheduler_jobs WHERE job_name = 'AWR_PURGE_JOB';
        IF v_action IS NULL THEN
            DBMS_SCHEDULER.CREATE_JOB(
                job_name        => 'AWRREPO.AWR_PURGE_JOB',
                job_type        => 'STORED_PROCEDURE',
                job_action      => 'AWRREPO.AWR_PURGE.DAILY',
                start_date      => SYSTIMESTAMP,
                repeat_interval => 'FREQ=DAILY;BYHOUR=2;BYMINUTE=50;BYSECOND=0',
                enabled         => TRUE,
                comments        => 'AWR repository: removes history older than REPO_SETTING.KEEP_DAYS');
        ELSIF v_action <> 'AWRREPO.AWR_PURGE.DAILY' THEN
            DBMS_SCHEDULER.SET_ATTRIBUTE('AWRREPO.AWR_PURGE_JOB', 'job_action', 'AWRREPO.AWR_PURGE.DAILY');   -- the first versions ran PURGE
        END IF;
    END make_job;
END awr_purge;
/

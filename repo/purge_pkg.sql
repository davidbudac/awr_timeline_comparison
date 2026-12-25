-- repo/purge_pkg.sql -- package AWRREPO.AWR_PURGE.  Called by repo/install.sql.
-- Removes the history that is older than REPO_SETTING.KEEP_DAYS (one value for
-- all sources, 400 = 13 months).  The scheduler job AWR_PURGE_JOB runs it daily.
--   EXEC awrrepo.awr_purge.purge            every source, and the old logs
--   EXEC awrrepo.awr_purge.purge('PROD1')   one source
--
-- How it works
--   * No purge and pull of a source at the same time: both hold its SRC_LOCK row.
--   * First, in one transaction, the old snapshots leave DBA_HIST_SNAPSHOT and
--     SRC_DB.FIRST_SNAP_ID moves up to the oldest one left.  From then on no
--     reader sees them.
--   * Then every table loses the rows below FIRST_SNAP_ID, in batches.  That
--     condition does not depend on this run: after an interruption the next
--     purge removes what is left.  Only the SQL texts are looked for just when
--     this purge removed rows or the one before did not end OK: the search reads
--     all ASH and SQL statistics of the source.
--   * REMOVE_OLD is the only place that knows how rows leave a table.
--   * SQL texts that no row names any more go too.  The other names (segments,
--     services, users) stay: they are few, and a source still has most of them.
CREATE OR REPLACE PACKAGE awrrepo.awr_purge AUTHID DEFINER AS
    -- Commits what the calling session has not committed yet.  One source that
    -- fails does not keep the others from being purged; raises at the end.
    PROCEDURE purge(p_alias VARCHAR2 DEFAULT NULL);
    -- The daily job.  Leaves an existing one alone.
    PROCEDURE make_job;
END awr_purge;
/
CREATE OR REPLACE PACKAGE BODY awrrepo.awr_purge AS

    c_batch CONSTANT PLS_INTEGER := 50000;

    PROCEDURE stop(p_msg VARCHAR2) IS
    BEGIN
        RAISE_APPLICATION_ERROR(-20104, SUBSTR(p_msg, 1, 2000));
    END stop;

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

    -- Removes the rows of one table that belong to no snapshot any more.
    -- p_first: the oldest snapshot that stays, p_begin: when it began.
    PROCEDURE remove_old(p_table VARCHAR2, p_kind VARCHAR2, p_dbid NUMBER, p_first NUMBER, p_begin DATE, p_rows IN OUT NUMBER) IS
        v_n NUMBER;
    BEGIN
        LOOP
            IF p_kind = 'REPORTS' THEN
                EXECUTE IMMEDIATE 'DELETE FROM ' || p_table || ' WHERE dbid = :1 AND generation_time < :2 AND ROWNUM <= :3' USING p_dbid, p_begin, c_batch;
            ELSE
                EXECUTE IMMEDIATE 'DELETE FROM ' || p_table || ' WHERE dbid = :1 AND snap_id < :2 AND ROWNUM <= :3' USING p_dbid, p_first, c_batch;
            END IF;
            v_n := SQL%ROWCOUNT;
            COMMIT;
            p_rows := p_rows + v_n;
            EXIT WHEN v_n < c_batch;
        END LOOP;
    END remove_old;

    -- The caller holds the lock of the source; this commits, hence autonomous.
    PROCEDURE purge_source(p_alias VARCHAR2, p_cut DATE) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        s       src_db%ROWTYPE;
        v_id    NUMBER;
        v_to    NUMBER;
        v_begin DATE;
        v_snaps NUMBER := 0;
        v_rows  NUMBER := 0;
        v_last  purge_log.status%TYPE;
        v_msg   VARCHAR2(2000);
    BEGIN
        SELECT * INTO s FROM src_db WHERE alias = p_alias;
        IF s.first_snap_id IS NULL THEN
            RETURN;   -- nothing pulled yet
        END IF;
        -- NULL: the first purge of this source.  Before log_start, which adds a row.
        SELECT MAX(status) KEEP (DENSE_RANK LAST ORDER BY purge_id) INTO v_last FROM purge_log WHERE alias = p_alias;
        v_id := log_start(p_alias, p_cut);
        SELECT MAX(snap_id) INTO v_to FROM dba_hist_snapshot WHERE dbid = s.dbid AND end_interval_time < p_cut;
        IF v_to IS NOT NULL THEN
            SELECT COUNT(DISTINCT snap_id) INTO v_snaps FROM dba_hist_snapshot WHERE dbid = s.dbid AND snap_id <= v_to;
            DELETE FROM dba_hist_snapshot WHERE dbid = s.dbid AND snap_id <= v_to;
            v_rows := SQL%ROWCOUNT;
            -- a source that is not pulled any more can lose its last snapshot
            SELECT NVL(MIN(snap_id), s.last_snap_id + 1) INTO s.first_snap_id FROM dba_hist_snapshot WHERE dbid = s.dbid;
            UPDATE src_db SET first_snap_id = s.first_snap_id WHERE alias = s.alias;
            COMMIT;
        END IF;
        SELECT NVL(CAST(MIN(begin_interval_time) AS DATE), p_cut) INTO v_begin FROM dba_hist_snapshot WHERE dbid = s.dbid AND snap_id = s.first_snap_id;
        FOR t IN (SELECT table_name, kind FROM repo_tables WHERE kind IN ('STAT', 'ASH', 'REPORTS') ORDER BY load_no) LOOP
            DBMS_APPLICATION_INFO.SET_MODULE('AWR_PURGE ' || s.alias, t.table_name);
            remove_old(t.table_name, t.kind, s.dbid, s.first_snap_id, v_begin, v_rows);
        END LOOP;
        IF v_rows > 0 OR v_last <> 'OK' THEN
            -- A purge that did not end OK can have removed the rows and not the texts.
            DELETE FROM dba_hist_sqltext t WHERE dbid = s.dbid
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_sqlstat x WHERE x.dbid = s.dbid AND x.sql_id = t.sql_id)
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_active_sess_history x WHERE x.dbid = s.dbid AND x.sql_id = t.sql_id)
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_active_sess_history x WHERE x.dbid = s.dbid AND x.top_level_sql_id = t.sql_id)
            AND    NOT EXISTS (SELECT 1 FROM dba_hist_reports x WHERE x.dbid = s.dbid AND x.key1 = t.sql_id);
            v_rows := v_rows + SQL%ROWCOUNT;
            COMMIT;
        END IF;
        DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
        log_end(v_id, 'OK', v_snaps, v_rows, NULL);
        DBMS_OUTPUT.PUT_LINE(s.alias || ': ' || v_snaps || ' snapshots before ' || TO_CHAR(p_cut, 'YYYY-MM-DD') || ' removed, ' || v_rows || ' rows in all');
    EXCEPTION
        WHEN OTHERS THEN
            v_msg := SQLERRM;
            ROLLBACK;
            DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
            log_end(v_id, 'FAILED', v_snaps, v_rows, v_msg);
            RAISE;
    END purge_source;

    PROCEDURE purge(p_alias VARCHAR2 DEFAULT NULL) IS
        v_keep NUMBER;
        v_cut  DATE;
        v_bad  VARCHAR2(2000);
        v_n    PLS_INTEGER := 0;

        PROCEDURE lock_source(p_name VARCHAR2) IS
        BEGIN
            FOR i IN 1 .. 60 LOOP
                IF awr_admin.try_lock(p_name) THEN
                    RETURN;
                END IF;
                DBMS_SESSION.SLEEP(10);
            END LOOP;
            INSERT INTO purge_log (alias, started, ended, status, cut, message)
            VALUES (p_name, SYSDATE, SYSDATE, 'FAILED', v_cut, 'a pull has been running for 10 minutes, nothing purged');
            COMMIT;
            stop('a pull of ' || p_name || ' has been running for 10 minutes, nothing purged');
        END lock_source;
    BEGIN
        COMMIT;
        SELECT keep_days INTO v_keep FROM repo_setting;
        v_cut := TRUNC(SYSDATE) - v_keep;
        FOR s IN (SELECT alias FROM src_db WHERE p_alias IS NULL OR alias = UPPER(p_alias) ORDER BY alias) LOOP
            v_n := v_n + 1;
            BEGIN
                lock_source(s.alias);
                purge_source(s.alias, v_cut);
            EXCEPTION
                WHEN OTHERS THEN
                    v_bad := SUBSTR(v_bad || CHR(10) || s.alias || ': ' || SQLERRM, 1, 1900);
            END;
            COMMIT;
        END LOOP;
        IF p_alias IS NULL THEN
            -- 25 rows per pull: the detail is kept for 35 days only
            DELETE FROM pull_log_table WHERE pull_id IN (SELECT pull_id FROM pull_log WHERE started < SYSDATE - 35);
            DELETE FROM pull_log WHERE started < v_cut;
            DELETE FROM purge_log WHERE started < v_cut;
            COMMIT;
        ELSIF v_n = 0 THEN
            stop('there is no source ' || UPPER(p_alias) || ' in SRC_DB');
        END IF;
        IF v_bad IS NOT NULL THEN
            stop('not purged:' || v_bad);
        END IF;
    END purge;

    PROCEDURE make_job IS
        v_n PLS_INTEGER;
    BEGIN
        SELECT COUNT(*) INTO v_n FROM user_scheduler_jobs WHERE job_name = 'AWR_PURGE_JOB';
        IF v_n = 0 THEN
            DBMS_SCHEDULER.CREATE_JOB(
                job_name        => 'AWRREPO.AWR_PURGE_JOB',
                job_type        => 'STORED_PROCEDURE',
                job_action      => 'AWRREPO.AWR_PURGE.PURGE',
                start_date      => SYSTIMESTAMP,
                repeat_interval => 'FREQ=DAILY;BYHOUR=2;BYMINUTE=50;BYSECOND=0',
                enabled         => TRUE,
                comments        => 'AWR repository: removes history older than REPO_SETTING.KEEP_DAYS');
        END IF;
    END make_job;
END awr_purge;
/

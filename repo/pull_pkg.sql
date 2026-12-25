-- repo/pull_pkg.sql -- package AWRREPO.AWR_PULL.  Called by repo/install.sql.
-- Copies the AWR of one source over its database link.  Run by hand:
--   EXEC awrrepo.awr_pull.pull('PROD1')          everything since the last pull
--   EXEC awrrepo.awr_pull.pull('PROD1', 3)       at most 3 days of history
--   EXEC awrrepo.awr_pull.verify('PROD1')        compare with the source
--
-- How a pull works
--   * One pull of a source at a time, and none while drop_source removes it:
--     the caller's transaction holds the row of SRC_LOCK from start to end
--     (AWR_ADMIN.TRY_LOCK), everything else runs in an autonomous one.
--   * One upper bound for every table: the newest snapshot that is closed.  ASH
--     rows of the open snapshot already exist, so no table may go further.
--   * The lower bound is SRC_DB.LAST_SNAP_ID, never what a table holds.
--   * A batch is the snapshots of one day.  Its rows are first copied into the
--     staging tables of this session (no lock, nothing visible), then the names
--     and SQL texts they need are stored, then ONE local transaction writes all
--     tables and moves LAST_SNAP_ID.  A pull that dies leaves whole batches
--     only, and the next pull goes on from there.
--   * Every table is read by a statement of its own, so a purge on the source
--     can fall between two of them.  After the last read the source is asked
--     whether it still has the batch's snapshots; if not, the batch is given up.
--   * The write is a direct-path insert: that is what basic compression needs.
--     Such a transaction may not touch a link, hence the staging tables.
CREATE OR REPLACE PACKAGE awrrepo.awr_pull AUTHID DEFINER AS
    -- p_max_days   stop after that many day batches (default: all)
    -- p_settle_min a snapshot counts as closed that many minutes after its end
    -- Commits what the calling session has not committed yet.
    PROCEDURE pull(p_alias VARCHAR2, p_max_days NUMBER DEFAULT NULL, p_settle_min NUMBER DEFAULT 5);

    -- Row counts of source and repository between the source's oldest snapshot
    -- and the last pull; for the names, keys the source has and the repository
    -- lacks.  Raises ORA-20103 when counts differ or keys are missing.
    PROCEDURE verify(p_alias VARCHAR2);
END awr_pull;
/
CREATE OR REPLACE PACKAGE BODY awrrepo.awr_pull AS

    busy EXCEPTION;
    PRAGMA EXCEPTION_INIT(busy, -54);

    TYPE num_by_name IS TABLE OF NUMBER INDEX BY VARCHAR2(128);
    g_rows  num_by_name;   -- rows, seconds reading, seconds writing per table
    g_read  num_by_name;
    g_write num_by_name;
    g_staged num_by_name;  -- rows of the current batch in the staging tables
    g_pull_id NUMBER;

    PROCEDURE stop(p_msg VARCHAR2) IS
    BEGIN
        RAISE_APPLICATION_ERROR(-20102, SUBSTR(p_msg, 1, 2000));
    END stop;

    PROCEDURE run(p_sql VARCHAR2) IS
    BEGIN
        EXECUTE IMMEDIATE p_sql;
    END run;

    PROCEDURE add_to(p_map IN OUT NOCOPY num_by_name, p_name VARCHAR2, p_n NUMBER) IS
    BEGIN
        p_map(p_name) := CASE WHEN p_map.EXISTS(p_name) THEN p_map(p_name) ELSE 0 END + p_n;
    END add_to;

    FUNCTION secs(p_since NUMBER) RETURN NUMBER IS
    BEGIN
        RETURN (DBMS_UTILITY.GET_TIME - p_since) / 100;
    END secs;

    FUNCTION stage_of(p_table VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN 'STG_' || SUBSTR(p_table, 10);
    END stage_of;

    FUNCTION cols(p_table VARCHAR2, p_alias VARCHAR2 DEFAULT NULL) RETURN VARCHAR2 IS
        v VARCHAR2(32000);
    BEGIN
        FOR c IN (SELECT column_name FROM user_tab_columns WHERE table_name = p_table AND column_name <> 'REPO_DATE' ORDER BY column_id) LOOP
            v := v || CASE WHEN v IS NOT NULL THEN ', ' END || p_alias || '"' || c.column_name || '"';
        END LOOP;
        RETURN v;
    END cols;

    -- l.a = r.a AND l.b = r.b for a key list
    FUNCTION key_join(p_key VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN REGEXP_REPLACE(REPLACE(p_key, ', ', ' AND '), '([A-Z_#]+)( AND |$)', 'l.\1 = r.\1\2');
    END key_join;

    -- ------------------------------------------------------------------
    -- log (autonomous, so that it survives a failed pull)
    -- ------------------------------------------------------------------
    PROCEDURE log_start(s src_db%ROWTYPE) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        g_rows.DELETE; g_read.DELETE; g_write.DELETE;
        INSERT INTO pull_log (alias, dbid, started, status, from_snap_id) VALUES (s.alias, s.dbid, SYSDATE, 'RUNNING', s.last_snap_id)
        RETURNING pull_id INTO g_pull_id;
        COMMIT;
    END log_start;

    PROCEDURE log_batch(p_to NUMBER, p_n NUMBER) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        v_t VARCHAR2(128);
        v_n NUMBER;
        v_r NUMBER;
        v_w NUMBER;
    BEGIN
        UPDATE pull_log SET to_snap_id = NVL(p_to, to_snap_id), snapshots = snapshots + p_n, batches = batches + 1 WHERE pull_id = g_pull_id;
        DELETE FROM pull_log_table WHERE pull_id = g_pull_id;
        v_t := g_rows.FIRST;
        WHILE v_t IS NOT NULL LOOP
            v_n := g_rows(v_t);
            v_r := CASE WHEN g_read.EXISTS(v_t) THEN g_read(v_t) ELSE 0 END;
            v_w := CASE WHEN g_write.EXISTS(v_t) THEN g_write(v_t) ELSE 0 END;
            INSERT INTO pull_log_table (pull_id, table_name, n_rows, read_s, write_s)
            VALUES (g_pull_id, v_t, v_n, v_r, v_w);
            v_t := g_rows.NEXT(v_t);
        END LOOP;
        COMMIT;
    END log_batch;

    PROCEDURE log_end(p_alias VARCHAR2, p_status VARCHAR2, p_msg VARCHAR2) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        UPDATE pull_log SET ended = SYSDATE, status = p_status, message = SUBSTR(p_msg, 1, 1000) WHERE pull_id = g_pull_id;
        IF p_status = 'OK' THEN
            UPDATE src_db SET last_pull = SYSDATE, last_error = NULL WHERE alias = p_alias;
        ELSE
            UPDATE src_db SET last_error = TO_CHAR(SYSDATE, 'YYYY-MM-DD HH24:MI') || ' ' || SUBSTR(p_msg, 1, 1000) WHERE alias = p_alias AND enabled = 'Y';
        END IF;
        COMMIT;
    END log_end;

    -- ------------------------------------------------------------------
    -- steps of a pull
    -- ------------------------------------------------------------------
    -- Reads the registry row and locks it until the next commit.
    FUNCTION lock_row(p_alias VARCHAR2) RETURN src_db%ROWTYPE IS
        s src_db%ROWTYPE;
    BEGIN
        SELECT * INTO s FROM src_db WHERE alias = UPPER(p_alias) FOR UPDATE NOWAIT;
        IF s.enabled <> 'Y' THEN
            stop('source ' || s.alias || ' is disabled' || CASE WHEN s.last_error IS NOT NULL THEN ' (' || s.last_error || ')' END);
        END IF;
        RETURN s;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            stop('there is no source ' || UPPER(p_alias) || ' in SRC_DB');
        WHEN busy THEN
            stop('another session has locked the registry row of ' || UPPER(p_alias));
    END lock_row;

    -- Copies the rows of snapshots p_lo + 1 .. p_hi into the staging tables.
    PROCEDURE stage(s src_db%ROWTYPE, p_lo NUMBER, p_hi NUMBER, p_from DATE, p_to DATE) IS
        v_t NUMBER;
    BEGIN
        FOR t IN (SELECT table_name, kind FROM repo_tables WHERE kind IN ('SNAPSHOT', 'STAT', 'ASH', 'REPORTS') ORDER BY load_no) LOOP
            v_t := DBMS_UTILITY.GET_TIME;
            run('TRUNCATE TABLE ' || stage_of(t.table_name));
            IF t.kind = 'REPORTS' THEN
                -- Reports are filed under V$DATABASE.DBID, also those of a PDB.
                -- They are stored under the registered DBID, where the report
                -- looks for them.  An hour of overlap catches late ones.
                EXECUTE IMMEDIATE 'INSERT INTO ' || stage_of(t.table_name) || ' (' || cols(t.table_name) || ') SELECT '
                    || REPLACE(cols(t.table_name), '"DBID"', TO_CHAR(s.dbid)) || ' FROM ' || t.table_name || '@' || s.db_link
                    || ' WHERE dbid = :1 AND generation_time > :2 AND generation_time <= :3' USING s.src_dbid, p_from - 1/24, p_to;
            ELSE
                EXECUTE IMMEDIATE 'INSERT INTO ' || stage_of(t.table_name) || ' (' || cols(t.table_name) || ') SELECT ' || cols(t.table_name)
                    || ' FROM ' || t.table_name || '@' || s.db_link || ' WHERE dbid = :1 AND snap_id > :2 AND snap_id <= :3' USING s.dbid, p_lo, p_hi;
            END IF;
            g_staged(t.table_name) := SQL%ROWCOUNT;
            COMMIT;
            add_to(g_read, t.table_name, secs(v_t));
        END LOOP;
    END stage;

    -- Called after the last read of a batch.  A snapshot the source has purged
    -- since the first read left later tables without its rows.  This sees every
    -- purge that could have: a purge first hides the snapshot from the view
    -- (WRM$_SNAPSHOT.STATUS = 2), then deletes its rows (traced on 19.27).
    PROCEDURE check_batch(s src_db%ROWTYPE, p_lo NUMBER, p_first NUMBER, p_hi NUMBER, p_snaps NUMBER) IS
        v_snaps NUMBER;
        v_rows  NUMBER;
    BEGIN
        EXECUTE IMMEDIATE 'SELECT COUNT(DISTINCT snap_id), COUNT(*) FROM dba_hist_snapshot@' || s.db_link
            || ' WHERE dbid = :1 AND snap_id > :2 AND snap_id <= :3' INTO v_snaps, v_rows USING s.dbid, p_lo, p_hi;
        COMMIT;
        IF v_snaps <> p_snaps OR v_rows <> g_staged('DBA_HIST_SNAPSHOT') THEN
            stop('the snapshots ' || p_first || ' to ' || p_hi || ' changed on the source during the pull (' || p_snaps || ' at the start, '
                || v_snaps || ' now): it is purging. Nothing of this batch was stored, start the pull again');
        END IF;
    END check_batch;

    -- Names and SQL texts.  They are stored before the snapshots that need
    -- them, so a reader never sees a snapshot without its names.
    PROCEDURE load_names(s src_db%ROWTYPE) IS
        TYPE id_t IS TABLE OF VARCHAR2(13);
        v_ids id_t;
        v_sql VARCHAR2(4000);
        v_n   NUMBER;
        v_t   NUMBER;
        v_set VARCHAR2(4000);
        v_dif VARCHAR2(4000);
    BEGIN
        FOR t IN (SELECT table_name, kind, key_cols FROM repo_tables WHERE kind IN ('LOOKUP', 'SEGNAME', 'SQLTEXT') ORDER BY load_no) LOOP
            v_t := DBMS_UTILITY.GET_TIME;
            IF t.kind = 'SQLTEXT' THEN
                run('TRUNCATE TABLE stg_sql_id');
                EXECUTE IMMEDIATE q'[INSERT INTO stg_sql_id
                    SELECT sql_id FROM (
                        SELECT sql_id, con_dbid FROM stg_sqlstat UNION
                        SELECT sql_id, con_dbid FROM stg_active_sess_history WHERE sql_id IS NOT NULL UNION
                        SELECT top_level_sql_id, con_dbid FROM stg_active_sess_history WHERE top_level_sql_id IS NOT NULL UNION
                        SELECT CAST(key1 AS VARCHAR2(13)), con_dbid FROM stg_reports WHERE component_name = 'sqlmonitor' AND LENGTH(key1) = 13) n
                    WHERE NOT EXISTS (SELECT 1 FROM dba_hist_sqltext x WHERE x.dbid = :1 AND x.sql_id = n.sql_id AND x.con_dbid = n.con_dbid)
                    GROUP BY sql_id]' USING s.dbid;
                -- One statement per text: a CLOB can cross a link only in a plain
                -- INSERT ... SELECT, a join with a local table raises ORA-22992.
                EXECUTE IMMEDIATE 'SELECT sql_id FROM stg_sql_id' BULK COLLECT INTO v_ids;
                v_n := 0;
                v_sql := 'INSERT INTO dba_hist_sqltext (' || cols(t.table_name) || ') SELECT ' || cols(t.table_name, 'r.')
                    || ' FROM dba_hist_sqltext@' || s.db_link || ' r WHERE r.dbid = :1 AND r.sql_id = :2'
                    || ' AND r.con_dbid NOT IN (SELECT l.con_dbid FROM dba_hist_sqltext l WHERE l.dbid = :3 AND l.sql_id = :4)';
                FOR i IN 1 .. v_ids.COUNT LOOP
                    EXECUTE IMMEDIATE v_sql USING s.dbid, v_ids(i), s.dbid, v_ids(i);
                    v_n := v_n + SQL%ROWCOUNT;
                END LOOP;
            ELSIF t.kind = 'SEGNAME' THEN
                -- The source loses names over time ("** MISSING: ...", also
                -- "** TRANSIENT: ...").  A real name replaces a stored one, such
                -- a placeholder never does.
                v_set := NULL;
                v_dif := NULL;
                FOR c IN (SELECT column_name FROM user_tab_columns WHERE table_name = t.table_name
                          AND INSTR(', ' || t.key_cols || ',', ', ' || column_name || ',') = 0 AND column_name <> 'CON_ID' ORDER BY column_id) LOOP
                    v_set := v_set || CASE WHEN v_set IS NOT NULL THEN ', ' END || 'l.' || c.column_name || ' = r.' || c.column_name;
                    v_dif := v_dif || CASE WHEN v_dif IS NOT NULL THEN ' OR ' END || 'DECODE(l.' || c.column_name || ', r.' || c.column_name || ', 0, 1) = 1';
                END LOOP;
                EXECUTE IMMEDIATE 'MERGE INTO ' || t.table_name || ' l USING (SELECT * FROM ' || t.table_name || '@' || s.db_link
                    || ' WHERE dbid = :1) r ON (' || key_join(t.key_cols) || ') WHEN MATCHED THEN UPDATE SET ' || v_set
                    || ' WHERE r.object_name NOT LIKE ''** %'' AND (' || v_dif || ') WHEN NOT MATCHED THEN INSERT (' || cols(t.table_name)
                    || ') VALUES (' || cols(t.table_name, 'r.') || ')' USING s.dbid;
            ELSE
                EXECUTE IMMEDIATE 'INSERT INTO ' || t.table_name || ' (' || cols(t.table_name) || ') SELECT ' || cols(t.table_name, 'r.')
                    || ' FROM ' || t.table_name || '@' || s.db_link || ' r WHERE r.dbid = :1 AND NOT EXISTS (SELECT 1 FROM ' || t.table_name
                    || ' l WHERE ' || key_join(t.key_cols) || ')' USING s.dbid;
            END IF;
            IF t.kind <> 'SQLTEXT' THEN
                v_n := SQL%ROWCOUNT;
            END IF;
            COMMIT;
            add_to(g_rows, t.table_name, v_n);
            add_to(g_write, t.table_name, secs(v_t));
        END LOOP;
    END load_names;

    -- The one transaction that makes a batch visible.
    PROCEDURE load_batch(p_alias VARCHAR2, p_lo NUMBER, p_hi NUMBER, p_first NUMBER, p_day DATE, p_to DATE) IS
        s     src_db%ROWTYPE;
        v_t   NUMBER;
        v_n   NUMBER;
        v_sql VARCHAR2(32767);
        v_key VARCHAR2(400);
    BEGIN
        s := lock_row(p_alias);
        IF s.last_snap_id <> p_lo THEN
            stop('LAST_SNAP_ID of ' || p_alias || ' was changed during the pull');
        END IF;
        FOR t IN (SELECT table_name, kind, key_cols FROM repo_tables WHERE kind IN ('SNAPSHOT', 'STAT', 'ASH', 'REPORTS') ORDER BY load_no) LOOP
            v_t := DBMS_UTILITY.GET_TIME;
            v_sql := 'INSERT /*+ APPEND */ INTO ' || t.table_name || ' (' || cols(t.table_name) || CASE t.kind WHEN 'STAT' THEN ', repo_date' END
                || ') SELECT ' || cols(t.table_name) || CASE t.kind WHEN 'STAT' THEN ', :1' END || ' FROM ' || stage_of(t.table_name) || ' r';
            IF t.kind = 'STAT' THEN
                -- rows of one statistic side by side: compresses best
                v_key := REPLACE(t.key_cols, 'DBID, SNAP_ID, INSTANCE_NUMBER, ');
                EXECUTE IMMEDIATE v_sql || ' ORDER BY ' || v_key || ', snap_id' USING p_day;
            ELSIF t.kind = 'REPORTS' THEN
                run(v_sql || ' WHERE NOT EXISTS (SELECT 1 FROM ' || t.table_name || ' l WHERE ' || key_join(t.key_cols) || ')');
            ELSE
                run(v_sql || ' ORDER BY ' || t.key_cols);
            END IF;
            v_n := SQL%ROWCOUNT;
            add_to(g_rows, t.table_name, v_n);
            add_to(g_write, t.table_name, secs(v_t));
            -- what came over the link must be what is stored
            IF t.kind = 'REPORTS' THEN
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || stage_of(t.table_name) INTO v_n;
            END IF;
            IF v_n <> g_staged(t.table_name) THEN
                stop(t.table_name || ': ' || g_staged(t.table_name) || ' rows read, ' || v_n || ' to store');
            END IF;
        END LOOP;
        UPDATE src_db SET last_snap_id = p_hi, first_snap_id = NVL(first_snap_id, p_first), last_end_time = p_to WHERE alias = s.alias;
        COMMIT;
    END load_batch;

    PROCEDURE clear_stage IS
    BEGIN
        FOR t IN (SELECT table_name FROM user_tables WHERE table_name LIKE 'STG\_%' ESCAPE '\' AND temporary = 'Y') LOOP
            run('TRUNCATE TABLE ' || t.table_name);
        END LOOP;
    END clear_stage;

    -- A whole pull.  The caller holds the lock of the source, and this commits
    -- all the time, hence autonomous.
    PROCEDURE run_pull(p_alias VARCHAR2, p_max_days NUMBER, p_settle_min NUMBER) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        TYPE num_t  IS TABLE OF NUMBER;
        TYPE date_t IS TABLE OF DATE;
        s       src_db%ROWTYPE;
        v_ids   num_t;
        v_ends  date_t;
        v_now   DATE;
        v_i     PLS_INTEGER;
        v_j     PLS_INTEGER;
        v_lo    NUMBER;
        v_from  DATE;
        v_to    DATE;
        v_new   BOOLEAN;
        v_done  PLS_INTEGER := 0;
        v_snaps PLS_INTEGER := 0;
        v_t0    NUMBER := DBMS_UTILITY.GET_TIME;
        v_t     NUMBER;
        v_msg   VARCHAR2(4000);
        v_hole  VARCHAR2(400);
    BEGIN
        g_pull_id := NULL;
        s := lock_row(p_alias);
        COMMIT;
        log_start(s);
        -- Rows copied over a link into a temporary table vanish at COMMIT when
        -- TEMP_UNDO_ENABLED is TRUE (19.27), without an error.
        run('ALTER SESSION SET temp_undo_enabled = FALSE');
        awr_admin.refresh_identity(s.alias);
        v_now := TO_DATE(awr_admin.remote_value(s.db_link, q'[SELECT TO_CHAR(SYSDATE, 'YYYY-MM-DD HH24:MI:SS') FROM dual]'), 'YYYY-MM-DD HH24:MI:SS');
        EXECUTE IMMEDIATE 'SELECT snap_id, CAST(MAX(end_interval_time) AS DATE) FROM dba_hist_snapshot@' || s.db_link
            || ' WHERE dbid = :1 AND snap_id > :2 GROUP BY snap_id'
            || ' HAVING CAST(MAX(end_interval_time) AS DATE) >= :3 AND CAST(MAX(end_interval_time) AS DATE) <= :4 ORDER BY snap_id'
            BULK COLLECT INTO v_ids, v_ends
            USING s.dbid, NVL(s.last_snap_id, -1), CASE WHEN s.last_snap_id IS NULL THEN NVL(s.backfill_from, DATE '1900-01-01') ELSE DATE '1900-01-01' END,
                  v_now - p_settle_min / 1440;
        COMMIT;
        v_new := s.first_snap_id IS NULL;
        IF s.last_snap_id IS NULL AND v_ids.COUNT > 0 THEN
            -- the first pull starts below the oldest snapshot it takes
            UPDATE src_db SET last_snap_id = v_ids(1) - 1 WHERE alias = s.alias AND last_snap_id IS NULL;
            COMMIT;
            s.last_snap_id := v_ids(1) - 1;
        END IF;
        IF NOT v_new AND v_ids.COUNT > 0 AND v_ids(1) > s.last_snap_id + 1 THEN
            v_hole := 'the source no longer has the snapshots ' || (s.last_snap_id + 1) || ' to ' || (v_ids(1) - 1) || ', they are not in the repository. ';
            DBMS_OUTPUT.PUT_LINE('WARNING: ' || v_hole || 'Pull more often than the source purges.');
        END IF;
        v_lo := s.last_snap_id;
        v_from := s.last_end_time;
        v_i := 1;
        WHILE v_i <= v_ids.COUNT AND v_done < NVL(p_max_days, 1e6) LOOP
            v_t := DBMS_UTILITY.GET_TIME;
            -- a batch: consecutive snapshots that ended on the same day
            v_j := v_i;
            WHILE v_j < v_ids.COUNT AND TRUNC(v_ends(v_j + 1)) = TRUNC(v_ends(v_i)) LOOP
                v_j := v_j + 1;
            END LOOP;
            v_to := v_ends(v_j);
            DBMS_APPLICATION_INFO.SET_MODULE('AWR_PULL ' || s.alias, 'snapshots ' || v_ids(v_i) || '-' || v_ids(v_j));
            stage(s, v_lo, v_ids(v_j), NVL(v_from, v_ends(v_i)), v_to);
            load_names(s);
            check_batch(s, v_lo, v_ids(v_i), v_ids(v_j), v_j - v_i + 1);
            load_batch(s.alias, v_lo, v_ids(v_j), v_ids(v_i), TRUNC(v_ends(v_i)), v_to);
            v_snaps := v_snaps + v_j - v_i + 1;
            log_batch(v_ids(v_j), v_j - v_i + 1);
            DBMS_OUTPUT.PUT_LINE(s.alias || ': ' || TO_CHAR(v_ends(v_i), 'YYYY-MM-DD') || '  snapshots ' || v_ids(v_i) || ' to ' || v_ids(v_j)
                || ' (' || (v_j - v_i + 1) || ')  ' || secs(v_t) || ' s');
            v_lo := v_ids(v_j);
            v_from := v_to;
            v_i := v_j + 1;
            v_done := v_done + 1;
        END LOOP;
        clear_stage;
        IF v_done > 1 OR v_new THEN
            -- After a backfill the optimizer knows nothing of these tables yet.
            -- Hourly pulls leave that to the nightly statistics job.
            FOR t IN (SELECT table_name FROM repo_tables) LOOP
                DBMS_STATS.GATHER_TABLE_STATS(ownname => 'AWRREPO', tabname => t.table_name, degree => 1, no_invalidate => FALSE);
            END LOOP;
        END IF;
        COMMIT;
        log_end(s.alias, 'OK', v_hole || CASE WHEN v_i <= v_ids.COUNT THEN 'stopped after ' || v_done || ' day(s), '
            || (v_ids.COUNT - v_i + 1) || ' snapshots left' END);
        DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
        DBMS_OUTPUT.PUT_LINE(s.alias || ': ' || v_snaps || ' snapshots, last one ' || NVL(TO_CHAR(v_lo), 'none') || ', ' || secs(v_t0) || ' s');
    EXCEPTION
        WHEN OTHERS THEN
            v_msg := SQLERRM;
            ROLLBACK;
            DBMS_APPLICATION_INFO.SET_MODULE(NULL, NULL);
            IF g_pull_id IS NOT NULL THEN
                log_end(s.alias, 'FAILED', v_msg);
                g_pull_id := NULL;
            END IF;
            RAISE;
    END run_pull;

    PROCEDURE pull(p_alias VARCHAR2, p_max_days NUMBER DEFAULT NULL, p_settle_min NUMBER DEFAULT 5) IS
    BEGIN
        -- an open change of the caller could block the autonomous transaction
        COMMIT;
        IF NOT awr_admin.try_lock(p_alias) THEN
            stop('another pull of ' || UPPER(p_alias) || ' is running, or drop_source is removing it');
        END IF;
        run_pull(p_alias, p_max_days, p_settle_min);
        COMMIT;
    EXCEPTION
        WHEN OTHERS THEN
            ROLLBACK;
            RAISE;
    END pull;

    PROCEDURE verify(p_alias VARCHAR2) IS
        s        src_db%ROWTYPE;
        v_src_lo NUMBER;
        v_lo     NUMBER;
        v_here   NUMBER;
        v_there  NUMBER;
        v_bad    PLS_INTEGER := 0;
    BEGIN
        BEGIN
            SELECT * INTO s FROM src_db WHERE alias = UPPER(p_alias);
        EXCEPTION
            WHEN NO_DATA_FOUND THEN stop('there is no source ' || UPPER(p_alias) || ' in SRC_DB');
        END;
        IF s.first_snap_id IS NULL THEN
            stop('nothing has been pulled from ' || s.alias || ' yet');
        END IF;
        EXECUTE IMMEDIATE 'SELECT MIN(snap_id) FROM dba_hist_snapshot@' || s.db_link || ' WHERE dbid = :1' INTO v_src_lo USING s.dbid;
        DBMS_OUTPUT.PUT_LINE('source ' || s.alias || ': repository from snapshot ' || s.first_snap_id || ' to ' || s.last_snap_id
            || ', source from ' || v_src_lo);
        FOR t IN (SELECT table_name, kind, key_cols FROM repo_tables ORDER BY load_no) LOOP
            IF t.kind IN ('SNAPSHOT', 'STAT', 'ASH') THEN
                -- ASH is purged on its own, so its oldest snapshot can be newer
                EXECUTE IMMEDIATE 'SELECT MIN(snap_id) FROM ' || t.table_name || '@' || s.db_link || ' WHERE dbid = :1' INTO v_lo USING s.dbid;
                v_lo := GREATEST(s.first_snap_id, v_src_lo, CASE WHEN t.kind = 'ASH' THEN NVL(v_lo, 0) ELSE 0 END);
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || ' WHERE dbid = :1 AND snap_id BETWEEN :2 AND :3'
                    INTO v_here USING s.dbid, v_lo, s.last_snap_id;
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || '@' || s.db_link || ' WHERE dbid = :1 AND snap_id BETWEEN :2 AND :3'
                    INTO v_there USING s.dbid, v_lo, s.last_snap_id;
                IF v_here <> v_there THEN
                    v_bad := v_bad + 1;
                END IF;
                DBMS_OUTPUT.PUT_LINE(CASE WHEN v_here = v_there THEN 'equal    ' ELSE 'DIFFERS  ' END || RPAD(t.table_name, 30)
                    || LPAD(v_here, 11) || ' rows here' || LPAD(v_there, 11) || ' on the source');
            ELSE
                -- Counts say nothing here: the repository keeps what a source purges.
                -- A text counts per container: the same SQL_ID can come up in another
                -- container after the last pull.
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM (SELECT ' || REGEXP_REPLACE(t.key_cols, '^DBID, ') || ' FROM ' || t.table_name || '@' || s.db_link
                    || ' r WHERE dbid = ' || CASE t.kind WHEN 'REPORTS' THEN s.src_dbid ELSE s.dbid END
                    || CASE t.kind WHEN 'REPORTS' THEN ' AND generation_time <= :1 AND generation_time >= (SELECT CAST(MIN(end_interval_time) AS DATE) FROM dba_hist_snapshot WHERE dbid = :2)'
                                   WHEN 'SQLTEXT' THEN ' AND :1 IS NOT NULL AND (sql_id, con_dbid) IN (SELECT sql_id, con_dbid FROM dba_hist_sqlstat WHERE dbid = :2)'
                                   ELSE ' AND :1 IS NOT NULL AND :2 IS NOT NULL' END
                    || ' MINUS SELECT ' || REGEXP_REPLACE(t.key_cols, '^DBID, ') || ' FROM ' || t.table_name || ' WHERE dbid = :3)'
                    INTO v_there USING s.last_end_time, s.dbid, s.dbid;
                -- a name that came up since the last pull is not missing yet
                IF v_there > 0 AND t.kind IN ('REPORTS', 'SQLTEXT') THEN
                    v_bad := v_bad + 1;
                END IF;
                DBMS_OUTPUT.PUT_LINE(CASE WHEN v_there = 0 THEN 'complete ' WHEN t.kind IN ('REPORTS', 'SQLTEXT') THEN 'MISSING  ' ELSE 'new      ' END
                    || RPAD(t.table_name, 30) || LPAD(v_there, 11) || ' keys only on the source');
            END IF;
        END LOOP;
        COMMIT;
        IF v_bad > 0 THEN
            RAISE_APPLICATION_ERROR(-20103, v_bad || ' table(s) of ' || s.alias || ' differ from the source: see DIFFERS and MISSING above');
        END IF;
    END verify;
END awr_pull;
/

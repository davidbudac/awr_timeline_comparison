-- repo/admin_pkg.sql -- package AWRREPO.AWR_ADMIN.  Called by repo/install.sql.
-- What add_source.sql and drop_source.sql need from the owner of the
-- repository: the database link of a source, the checks of a source, the
-- text of the reader views, its scheduler job, and the removal of its rows.
-- A DBA calls SET_ENABLED directly:
--   EXEC awrrepo.awr_admin.set_enabled('PROD1', 'N')    no pull until 'Y'
-- It reads a source only with SELECT, over the source's link.
CREATE OR REPLACE PACKAGE awrrepo.awr_admin AUTHID DEFINER AS
    -- A snapshot is closed, and may be pulled, this many minutes after it ended.
    -- The one margin for every table and every source.  DBA_HIST_SNAPSHOT shows
    -- a snapshot only when its flush is over, so the margin is for what is
    -- written around it: persisted reports of its last minute, and a clock that
    -- is a little off.  5 is also more than the longest flush seen on the test
    -- database (2.6 minutes in 2,800 snapshots).
    settle_min CONSTANT PLS_INTEGER := 5;

    -- History before this is not kept: the first day of the month in which the
    -- retention (REPO_SETTING.KEEP_DAYS) ends.  A snapshot that began earlier is
    -- not pulled at first, and purged later.  Whole months, so that the purge can
    -- drop partitions; what is kept is KEEP_DAYS and up to 30 days more.
    FUNCTION cut_date RETURN DATE;

    -- What check_source found out about a source.
    TYPE source_t IS RECORD (
        dbid     NUMBER,          -- the history to pull
        src_dbid NUMBER,          -- V$DATABASE.DBID
        con_dbid NUMBER,          -- container the link lands in
        con_id   NUMBER,
        con_name VARCHAR2(128),
        db_name  VARCHAR2(30));

    -- Runs a one-row, one-column query ON the source.  SYSDATE and SYS_CONTEXT
    -- in a query over a link are evaluated here, not there; this avoids that.
    FUNCTION remote_value(p_link VARCHAR2, p_sql VARCHAR2) RETURN VARCHAR2;

    -- Private link AWR_SRC_<ALIAS>.  Returns its full name.  Where GLOBAL_NAMES
    -- is TRUE the link is named after the source's global name, with the alias
    -- as connection qualifier.
    FUNCTION create_link(p_alias VARCHAR2, p_user VARCHAR2, p_password VARCHAR2, p_connect VARCHAR2) RETURN VARCHAR2;
    PROCEDURE drop_link(p_link VARCHAR2);

    -- Every check add_source makes.  Raises ORA-20101 with the reason.
    FUNCTION check_source(p_link VARCHAR2, p_dbid NUMBER, p_no_pdb BOOLEAN DEFAULT FALSE) RETURN source_t;
    -- NULL when the two clocks agree within a few minutes, else a warning.
    FUNCTION clock_warning(p_here DATE, p_there DATE) RETURN VARCHAR2;

    -- One job at a time per source.  FALSE when a pull or a removal of it is at
    -- work in another session.  Held until the caller commits or rolls back, or
    -- his session ends, so the work itself runs in autonomous transactions.
    -- Raises ORA-20101 when there is no such source.
    FUNCTION try_lock(p_alias VARCHAR2) RETURN BOOLEAN;

    PROCEDURE register(p_alias VARCHAR2, p_link VARCHAR2, p_src source_t, p_backfill_days NUMBER);
    -- Takes back what register stored, for an add_source that fails later.
    PROCEDURE unregister(p_alias VARCHAR2);

    -- Brings what V$DATABASE, V$INSTANCE and ALL_USERS show to a reader up to
    -- date.  Raises ORA-20101 when the link leads to another database now.
    PROCEDURE refresh_identity(p_alias VARCHAR2);

    -- The scheduler job AWR_PULL_<ALIAS>.  make_job leaves an existing one alone.
    PROCEDURE make_job(p_alias VARCHAR2);
    PROCEDURE drop_job(p_alias VARCHAR2);
    -- When the job runs next: settle_min + 1 minutes after the next expected
    -- snapshot.  The repeat interval of the job; the scheduler asks at each start.
    FUNCTION next_run(p_alias VARCHAR2) RETURN TIMESTAMP WITH TIME ZONE;
    -- 'N': no pull of the source, by the job or by hand, until 'Y'.  A pull that
    -- is running stops before its next batch.
    PROCEDURE set_enabled(p_alias VARCHAR2, p_enabled VARCHAR2);

    -- The views a reader has: those the report reads, and AWRREPO_SOURCE, which
    -- says whose copy this is and when it was last pulled (for server/).
    FUNCTION view_names RETURN sys.odcivarchar2list;
    -- SELECT text of one of them.
    FUNCTION view_text(p_alias VARCHAR2, p_view VARCHAR2) RETURN VARCHAR2;

    -- Removes the job, the rows, the registry row and the link of a source.  Raises
    -- ORA-20101 when a pull of it is running.  Commits.
    PROCEDURE delete_source(p_alias VARCHAR2);
END awr_admin;
/
CREATE OR REPLACE PACKAGE BODY awrrepo.awr_admin AS

    PROCEDURE stop(p_msg VARCHAR2) IS
    BEGIN
        RAISE_APPLICATION_ERROR(-20101, SUBSTR(p_msg, 1, 2000));
    END stop;

    PROCEDURE say(p_msg VARCHAR2) IS
    BEGIN
        DBMS_OUTPUT.PUT_LINE(p_msg);
    END say;

    FUNCTION cut_date RETURN DATE IS
        v_keep NUMBER;
    BEGIN
        SELECT keep_days INTO v_keep FROM repo_setting;
        RETURN TRUNC(SYSDATE - v_keep, 'MM');
    END cut_date;

    FUNCTION remote_value(p_link VARCHAR2, p_sql VARCHAR2) RETURN VARCHAR2 IS
        v_out   VARCHAR2(4000);
        changed EXCEPTION;
        PRAGMA EXCEPTION_INIT(changed, -4062);

        PROCEDURE ask IS
        BEGIN
            EXECUTE IMMEDIATE REPLACE(q'[DECLARE
                c INTEGER; n INTEGER; v VARCHAR2(4000);
            BEGIN
                c := DBMS_SQL.OPEN_CURSOR@LNK;
                DBMS_SQL.PARSE@LNK(c, :q, 1);
                DBMS_SQL.DEFINE_COLUMN@LNK(c, 1, v, 4000);
                n := DBMS_SQL.EXECUTE_AND_FETCH@LNK(c);
                DBMS_SQL.COLUMN_VALUE@LNK(c, 1, v);
                DBMS_SQL.CLOSE_CURSOR@LNK(c);
                :r := v;
            END;]', '@LNK', '@' || p_link) USING IN p_sql, OUT v_out;
        END ask;
    BEGIN
        ask;
        RETURN v_out;
    EXCEPTION
        WHEN changed THEN
            -- ORA-04062 comes up once when DBMS_SQL on the other side is not the
            -- one this block was compiled against: the source was patched, or the
            -- link of that name led elsewhere before.  The next call compiles again.
            ask;
            RETURN v_out;
    END remote_value;

    PROCEDURE close_link(p_link VARCHAR2) IS
    BEGIN
        COMMIT;
        EXECUTE IMMEDIATE 'ALTER SESSION CLOSE DATABASE LINK ' || p_link;
    EXCEPTION
        WHEN OTHERS THEN
            NULL;   -- not open
    END close_link;

    PROCEDURE drop_link(p_link VARCHAR2) IS
        v_n PLS_INTEGER;
    BEGIN
        SELECT COUNT(*) INTO v_n FROM user_db_links WHERE db_link = UPPER(p_link);
        IF v_n > 0 THEN
            close_link(p_link);
            EXECUTE IMMEDIATE 'DROP DATABASE LINK ' || p_link;
        END IF;
    END drop_link;

    FUNCTION create_link(p_alias VARCHAR2, p_user VARCHAR2, p_password VARCHAR2, p_connect VARCHAR2) RETURN VARCHAR2 IS
        v_name VARCHAR2(261) := 'AWR_SRC_' || UPPER(p_alias);
        v_full VARCHAR2(261);
        v_err  VARCHAR2(2000);

        PROCEDURE mk IS
        BEGIN
            EXECUTE IMMEDIATE 'CREATE DATABASE LINK ' || v_name || ' CONNECT TO ' || DBMS_ASSERT.ENQUOTE_NAME(UPPER(p_user))
                || ' IDENTIFIED BY "' || p_password || '" USING ' || DBMS_ASSERT.ENQUOTE_LITERAL(p_connect);
            -- the database adds its DB_DOMAIN to the name
            SELECT db_link INTO v_full FROM user_db_links
            WHERE  db_link = v_name OR (INSTR(v_name, '@') = 0 AND db_link LIKE REPLACE(v_name, '_', '\_') || '.%' ESCAPE '\')
                OR (INSTR(v_name, '@') > 0 AND db_link LIKE REPLACE(SUBSTR(v_name, 1, INSTR(v_name, '@') - 1), '_', '\_') || '%@'
                    || REPLACE(SUBSTR(v_name, INSTR(v_name, '@') + 1), '_', '\_') ESCAPE '\');
        END mk;
        PROCEDURE try IS
            v_x NUMBER;
        BEGIN
            v_err := NULL;
            EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM dual@' || v_full INTO v_x;
        EXCEPTION
            WHEN OTHERS THEN
                v_err := SQLERRM;
                close_link(v_full);
        END try;
        -- Asks the source.  The text of ORA-02085 has the name too, but in the
        -- language of the session.
        FUNCTION global_name_of(p_link VARCHAR2) RETURN VARCHAR2 IS
            v_global VARCHAR2(4000);
        BEGIN
            EXECUTE IMMEDIATE 'ALTER SESSION SET GLOBAL_NAMES = FALSE';
            EXECUTE IMMEDIATE 'SELECT global_name FROM global_name@' || p_link INTO v_global;
            close_link(p_link);
            EXECUTE IMMEDIATE 'ALTER SESSION SET GLOBAL_NAMES = TRUE';
            RETURN UPPER(v_global);
        EXCEPTION
            WHEN OTHERS THEN
                EXECUTE IMMEDIATE 'ALTER SESSION SET GLOBAL_NAMES = TRUE';
                RAISE;
        END global_name_of;
    BEGIN
        IF p_user IS NULL OR p_connect IS NULL OR p_password IS NULL THEN
            stop('the source needs a connect descriptor, a user and a password');
        END IF;
        IF INSTR(p_password, '"') > 0 THEN
            stop('the password of the source user cannot contain a double quote');
        END IF;
        -- left over from an add_source that was interrupted
        FOR l IN (SELECT db_link FROM user_db_links
                  WHERE (db_link LIKE REPLACE(v_name, '_', '\_') || '.%' ESCAPE '\' OR db_link = v_name
                         OR db_link LIKE '%@' || REPLACE(v_name, '_', '\_') ESCAPE '\')
                    AND  db_link NOT IN (SELECT db_link FROM src_db)) LOOP
            drop_link(l.db_link);
        END LOOP;
        mk;
        try;
        IF v_err LIKE 'ORA-02085%' THEN
            -- GLOBAL_NAMES = TRUE: the link must bear the source's global name
            v_name := global_name_of(v_full) || '@' || v_name;
            drop_link(v_full);
            mk;
            try;
        END IF;
        IF v_err IS NOT NULL THEN
            drop_link(v_full);
            stop('the link does not work: ' || v_err);
        END IF;
        RETURN v_full;
    END create_link;

    FUNCTION clock_warning(p_here DATE, p_there DATE) RETURN VARCHAR2 IS
        v_min NUMBER := ROUND((p_there - p_here) * 1440, 1);
    BEGIN
        IF ABS(v_min) <= 3 THEN
            RETURN NULL;
        END IF;
        RETURN 'WARNING: the source''s clock is ' || ABS(v_min) || ' minutes ' || CASE WHEN v_min > 0 THEN 'ahead of' ELSE 'behind' END
            || ' this database. AUTO in a report means the last full hour of THIS clock.';
    END clock_warning;

    -- Views the link user cannot read, one ORA text per line.
    FUNCTION unreadable(p_link VARCHAR2) RETURN VARCHAR2 IS
        v_out VARCHAR2(4000);
        v_x   NUMBER;
    BEGIN
        FOR t IN (SELECT table_name AS n FROM repo_tables UNION ALL
                  SELECT 'V$DATABASE' FROM dual UNION ALL SELECT 'V$INSTANCE' FROM dual UNION ALL SELECT 'ALL_USERS' FROM dual ORDER BY 1) LOOP
            BEGIN
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.n || '@' || p_link || ' WHERE ROWNUM = 1' INTO v_x;
            EXCEPTION
                WHEN OTHERS THEN
                    v_out := SUBSTR(v_out || CHR(10) || '  ' || t.n || ': ' || SUBSTR(SQLERRM, 1, 80), 1, 1800);
            END;
        END LOOP;
        RETURN v_out;
    END unreadable;

    -- Differences between the source's columns and the repository's.  A VARCHAR2
    -- or RAW that is shorter on the source is no difference.
    FUNCTION column_differences(p_link VARCHAR2) RETURN VARCHAR2 IS
        v_out VARCHAR2(4000);
        c     SYS_REFCURSOR;
        v_msg VARCHAR2(400);
    BEGIN
        OPEN c FOR q'[
            WITH s AS (
                SELECT table_name, column_name, data_type, data_length AS len
                FROM   all_tab_columns@]' || p_link || q'[
                WHERE  owner = 'SYS' AND table_name LIKE 'DBA\_HIST\_%' ESCAPE '\'),
            r AS (
                SELECT c.table_name, c.column_name, c.data_type, NVL(NULLIF(c.char_length, 0), c.data_length) AS len
                FROM   user_tab_columns c JOIN repo_tables t ON t.table_name = c.table_name
                WHERE  c.column_name <> 'REPO_DATE')
            SELECT NVL(s.table_name, r.table_name) || '.' || NVL(s.column_name, r.column_name) || ': '
                   || CASE WHEN r.column_name IS NULL THEN 'only on the source (' || s.data_type || ')'
                           WHEN s.column_name IS NULL THEN 'only in the repository'
                           ELSE s.data_type || '(' || s.len || ') on the source, ' || r.data_type || '(' || r.len || ') here' END
            FROM   (SELECT * FROM s WHERE table_name IN (SELECT table_name FROM repo_tables)) s
            FULL   JOIN r ON r.table_name = s.table_name AND r.column_name = s.column_name
            WHERE  s.column_name IS NULL OR r.column_name IS NULL OR s.data_type <> r.data_type
               OR  (s.data_type IN ('VARCHAR2', 'RAW', 'CHAR') AND s.len > r.len)
            ORDER  BY 1]';
        LOOP
            FETCH c INTO v_msg;
            EXIT WHEN c%NOTFOUND;
            v_out := SUBSTR(v_out || CHR(10) || '  ' || v_msg, 1, 1800);
        END LOOP;
        CLOSE c;
        RETURN v_out;
    END column_differences;

    FUNCTION check_source(p_link VARCHAR2, p_dbid NUMBER, p_no_pdb BOOLEAN DEFAULT FALSE) RETURN source_t IS
        r       source_t;
        v_list  VARCHAR2(4000);
        v_n     PLS_INTEGER := 0;
        v_only  NUMBER;
        v_found BOOLEAN := FALSE;
        c       SYS_REFCURSOR;
        v_dbid  NUMBER;
        v_cnt   NUMBER;
        v_from  DATE;
        v_to    DATE;
        v_other VARCHAR2(20);
    BEGIN
        v_list := unreadable(p_link);
        IF v_list IS NOT NULL THEN
            stop('the source user cannot read:' || v_list || CHR(10) || 'Grant SELECT on them (repo/source_user.sql on the source, AS SYSDBA).');
        END IF;

        v_list := column_differences(p_link);
        IF v_list IS NOT NULL THEN
            stop('the columns of the source differ from the repository:' || v_list || CHR(10)
                || 'Nothing is pulled until they are equal (repo/README.md, "Columns differ").');
        END IF;

        EXECUTE IMMEDIATE 'SELECT name, dbid, con_dbid FROM v$database@' || p_link INTO r.db_name, r.src_dbid, r.con_dbid;
        r.con_id   := TO_NUMBER(remote_value(p_link, q'[SELECT SYS_CONTEXT('USERENV', 'CON_ID') FROM dual]'));
        r.con_name := remote_value(p_link, q'[SELECT SYS_CONTEXT('USERENV', 'CON_NAME') FROM dual]');
        say('source: database ' || r.db_name || ', container ' || r.con_name || ' (con_id ' || r.con_id || ', DBID ' || r.con_dbid || ')');

        -- A common user in the root without CONTAINER_DATA sees only the root's
        -- own rows, and nothing says so.  PDB_INSTANCE shows it.
        IF r.con_name = 'CDB$ROOT' AND NOT p_no_pdb THEN
            EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM dba_hist_pdb_instance@' || p_link || ' WHERE con_id > 1' INTO v_cnt;
            IF v_cnt = 0 THEN
                stop('the source user sees no row of any PDB: it lacks CONTAINER_DATA. On the source, in the root, run'
                    || ' ALTER USER <user> SET CONTAINER_DATA = ALL CONTAINER = CURRENT'
                    || ' (repo/source_user.sql does it). If this CDB really has no PDB, pass NOPDB as last argument.');
            END IF;
        END IF;

        v_list := clock_warning(SYSDATE, TO_DATE(remote_value(p_link, q'[SELECT TO_CHAR(SYSDATE, 'YYYY-MM-DD HH24:MI:SS') FROM dual]'), 'YYYY-MM-DD HH24:MI:SS'));
        say(NVL(v_list, 'clocks: agree'));

        -- The histories the link user sees.  A PDB can see two: its own and the
        -- root's.  They must never be mixed, so exactly one is registered.
        say('AWR histories on the source:');
        OPEN c FOR 'SELECT dbid, COUNT(DISTINCT snap_id), CAST(MIN(end_interval_time) AS DATE), CAST(MAX(end_interval_time) AS DATE)'
            || ' FROM dba_hist_snapshot@' || p_link || ' GROUP BY dbid ORDER BY dbid';
        LOOP
            FETCH c INTO v_dbid, v_cnt, v_from, v_to;
            EXIT WHEN c%NOTFOUND;
            v_n := v_n + 1;
            v_only := v_dbid;
            v_found := v_found OR v_dbid = p_dbid;
            say('  DBID ' || RPAD(v_dbid, 12) || LPAD(v_cnt, 7) || ' snapshots  ' || TO_CHAR(v_from, 'YYYY-MM-DD HH24:MI') || ' to '
                || TO_CHAR(v_to, 'YYYY-MM-DD HH24:MI') || CASE WHEN v_dbid = r.con_dbid THEN '  (own history of ' || r.con_name || ')'
                                                              WHEN v_dbid = r.src_dbid THEN '  (history of the root)' END);
        END LOOP;
        CLOSE c;
        IF v_n = 0 THEN
            stop('the source has no AWR snapshot');
        ELSIF p_dbid IS NOT NULL AND NOT v_found THEN
            stop('the source has no snapshot of DBID ' || p_dbid || ', see the list above');
        ELSIF p_dbid IS NULL AND v_n > 1 THEN
            stop('the source shows ' || v_n || ' histories, see the list above: run again with the DBID of the one to keep');
        END IF;
        r.dbid := NVL(p_dbid, v_only);
        SELECT MAX(alias) INTO v_other FROM src_db WHERE dbid = r.dbid;
        IF v_other IS NOT NULL THEN
            stop('DBID ' || r.dbid || ' is already registered as source ' || v_other);
        END IF;
        say('history to pull: DBID ' || r.dbid);
        close_link(p_link);
        RETURN r;
    END check_source;

    FUNCTION try_lock(p_alias VARCHAR2) RETURN BOOLEAN IS
        v_alias src_lock.alias%TYPE;
        busy    EXCEPTION;
        PRAGMA EXCEPTION_INIT(busy, -54);
    BEGIN
        SELECT alias INTO v_alias FROM src_lock WHERE alias = UPPER(p_alias) FOR UPDATE NOWAIT;
        RETURN TRUE;
    EXCEPTION
        WHEN busy THEN
            RETURN FALSE;
        WHEN NO_DATA_FOUND THEN
            stop('there is no source ' || UPPER(p_alias) || ' in SRC_DB');
    END try_lock;

    PROCEDURE register(p_alias VARCHAR2, p_link VARCHAR2, p_src source_t, p_backfill_days NUMBER) IS
    BEGIN
        INSERT INTO src_lock (alias) VALUES (UPPER(p_alias));
        INSERT INTO src_db (alias, dbid, src_dbid, src_con_dbid, src_con_id, src_con_name, db_name, db_link, reader, backfill_from)
        VALUES (UPPER(p_alias), p_src.dbid, p_src.src_dbid, p_src.con_dbid, p_src.con_id, p_src.con_name, p_src.db_name, p_link,
                'AWR_' || UPPER(p_alias), CASE WHEN p_backfill_days IS NOT NULL THEN SYSDATE - p_backfill_days END);
        COMMIT;
        refresh_identity(p_alias);
    END register;

    PROCEDURE drop_job(p_alias VARCHAR2) IS
        v_n PLS_INTEGER;
    BEGIN
        SELECT COUNT(*) INTO v_n FROM user_scheduler_jobs WHERE job_name = 'AWR_PULL_' || UPPER(p_alias);
        IF v_n > 0 THEN
            DBMS_SCHEDULER.DROP_JOB('AWRREPO.AWR_PULL_' || UPPER(p_alias), force => TRUE);
        END IF;
    END drop_job;

    FUNCTION next_run(p_alias VARCHAR2) RETURN TIMESTAMP WITH TIME ZONE IS
        v_last DATE;
        v_step NUMBER;   -- minutes between two snapshots
        v_next DATE;
    BEGIN
        SELECT last_end_time INTO v_last FROM src_db WHERE alias = UPPER(p_alias);
        SELECT MEDIAN(ended - prev) * 1440 INTO v_step
        FROM  (SELECT ended, LAG(ended) OVER (ORDER BY snap_id) AS prev
               FROM  (SELECT x.snap_id, CAST(MAX(x.end_interval_time) AS DATE) AS ended
                      FROM   dba_hist_snapshot x JOIN src_db d ON d.dbid = x.dbid
                      WHERE  d.alias = UPPER(p_alias) AND x.snap_id > d.last_snap_id - 10
                      GROUP  BY x.snap_id));
        -- never less often than hourly, so that a source without a schedule of
        -- its own, or one that was changed to a shorter one, is not left behind
        v_step := LEAST(GREATEST(ROUND(NVL(v_step, 60)), 10), 60) / 1440;
        v_next := NVL(v_last, SYSDATE) + (settle_min + 1) / 1440;
        -- not the slot that this very run serves: snapshots drift by seconds
        v_next := v_next + GREATEST(CEIL((SYSDATE + v_step / 3 - v_next) / v_step), 0) * v_step;
        RETURN SYSTIMESTAMP + NUMTODSINTERVAL(v_next - SYSDATE, 'DAY');
    EXCEPTION
        WHEN OTHERS THEN
            -- an error here would end the job for good
            RETURN SYSTIMESTAMP + INTERVAL '1' HOUR;
    END next_run;

    PROCEDURE make_job(p_alias VARCHAR2) IS
        v_job VARCHAR2(128) := 'AWR_PULL_' || UPPER(p_alias);
        v_n   PLS_INTEGER;
    BEGIN
        SELECT COUNT(*) INTO v_n FROM user_scheduler_jobs WHERE job_name = v_job;
        IF v_n > 0 THEN
            RETURN;
        END IF;
        DBMS_SCHEDULER.CREATE_JOB(
            job_name            => 'AWRREPO.' || v_job,
            job_type            => 'STORED_PROCEDURE',
            job_action          => 'AWRREPO.AWR_PULL.JOB_PULL',
            number_of_arguments => 1,
            start_date          => next_run(p_alias),
            repeat_interval     => 'awrrepo.awr_admin.next_run(''' || UPPER(p_alias) || ''')',
            enabled             => FALSE,
            comments            => 'AWR repository: pull of source ' || UPPER(p_alias));
        DBMS_SCHEDULER.SET_JOB_ARGUMENT_VALUE('AWRREPO.' || v_job, 1, UPPER(p_alias));
        DBMS_SCHEDULER.ENABLE('AWRREPO.' || v_job);
    END make_job;

    PROCEDURE set_enabled(p_alias VARCHAR2, p_enabled VARCHAR2) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
    BEGIN
        IF p_enabled IS NULL OR UPPER(p_enabled) NOT IN ('Y', 'N') THEN
            stop('enabled is Y or N');
        END IF;
        UPDATE src_db SET enabled = UPPER(p_enabled) WHERE alias = UPPER(p_alias) AND NVL(last_error, 'x') <> 'being dropped';
        IF SQL%ROWCOUNT = 0 THEN
            ROLLBACK;
            stop('there is no source ' || UPPER(p_alias) || ' in SRC_DB, or it is being dropped');
        END IF;
        COMMIT;
    END set_enabled;

    PROCEDURE unregister(p_alias VARCHAR2) IS
    BEGIN
        drop_job(p_alias);
        DELETE FROM src_instance WHERE dbid IN (SELECT dbid FROM src_db WHERE alias = UPPER(p_alias));
        DELETE FROM src_users WHERE dbid IN (SELECT dbid FROM src_db WHERE alias = UPPER(p_alias));
        DELETE FROM src_db WHERE alias = UPPER(p_alias);
        DELETE FROM src_lock WHERE alias = UPPER(p_alias);
        COMMIT;
    END unregister;

    -- A user the source has dropped keeps its name here.
    PROCEDURE refresh_identity(p_alias VARCHAR2) IS
        s      src_db%ROWTYPE;
        v_src  NUMBER;
        v_con  NUMBER;
        v_name VARCHAR2(30);
    BEGIN
        SELECT * INTO s FROM src_db WHERE alias = UPPER(p_alias);
        EXECUTE IMMEDIATE 'SELECT dbid, con_dbid, name FROM v$database@' || s.db_link INTO v_src, v_con, v_name;
        IF v_src <> s.src_dbid OR v_con <> s.src_con_dbid THEN
            stop('the link of ' || s.alias || ' now leads to another database (DBID ' || v_src || ', container ' || v_con || '; registered '
                || s.src_dbid || ', ' || s.src_con_dbid || ')');
        END IF;
        UPDATE src_db SET db_name = v_name WHERE alias = s.alias AND db_name <> v_name;
        EXECUTE IMMEDIATE 'MERGE INTO src_instance l USING (SELECT instance_number, instance_name, host_name, version FROM v$instance@' || s.db_link
            || ') r ON (l.dbid = ' || s.dbid || ' AND l.instance_number = r.instance_number)'
            || ' WHEN MATCHED THEN UPDATE SET l.instance_name = r.instance_name, l.host_name = r.host_name, l.version = r.version'
            || ' WHEN NOT MATCHED THEN INSERT (dbid, instance_number, instance_name, host_name, version) VALUES ('
            || s.dbid || ', r.instance_number, r.instance_name, r.host_name, r.version)';
        EXECUTE IMMEDIATE 'MERGE INTO src_users l USING (SELECT user_id, username, created FROM all_users@' || s.db_link
            || ') r ON (l.dbid = ' || s.dbid || ' AND l.user_id = r.user_id)'
            || ' WHEN MATCHED THEN UPDATE SET l.username = r.username, l.created = r.created WHERE l.username <> r.username OR l.created <> r.created'
            || ' WHEN NOT MATCHED THEN INSERT (dbid, user_id, username, created) VALUES (' || s.dbid || ', r.user_id, r.username, r.created)';
        COMMIT;
    END refresh_identity;

    FUNCTION view_names RETURN sys.odcivarchar2list IS
        v_out sys.odcivarchar2list;
    BEGIN
        SELECT table_name BULK COLLECT INTO v_out FROM (
            SELECT table_name FROM repo_tables UNION ALL
            SELECT 'V$DATABASE' FROM dual UNION ALL SELECT 'V$INSTANCE' FROM dual UNION ALL
            SELECT 'ALL_USERS' FROM dual UNION ALL SELECT 'AWRREPO_SOURCE' FROM dual) ORDER BY table_name;
        RETURN v_out;
    END view_names;

    FUNCTION view_text(p_alias VARCHAR2, p_view VARCHAR2) RETURN VARCHAR2 IS
        s      src_db%ROWTYPE;
        v_cols VARCHAR2(32000);
        v_expr VARCHAR2(400);
    BEGIN
        SELECT * INTO s FROM src_db WHERE alias = UPPER(p_alias);
        CASE p_view
            WHEN 'V$DATABASE' THEN
                RETURN 'SELECT db_name AS name, src_dbid AS dbid FROM awrrepo.src_db WHERE dbid = ' || s.dbid;
            WHEN 'V$INSTANCE' THEN
                RETURN 'SELECT instance_number, instance_name, host_name, version FROM awrrepo.src_instance WHERE dbid = ' || s.dbid;
            WHEN 'ALL_USERS' THEN
                RETURN 'SELECT username, user_id, created FROM awrrepo.src_users WHERE dbid = ' || s.dbid;
            WHEN 'AWRREPO_SOURCE' THEN
                RETURN 'SELECT alias AS source_alias, last_end_time AS last_snap_end, last_pull, last_error FROM awrrepo.src_db WHERE dbid = ' || s.dbid;
            ELSE NULL;
        END CASE;
        FOR c IN (SELECT column_name FROM user_tab_columns WHERE table_name = p_view AND column_name <> 'REPO_DATE' ORDER BY column_id) LOOP
            v_expr := '"' || c.column_name || '"';
            IF c.column_name = 'CON_ID' AND p_view IN ('DBA_HIST_ACTIVE_SESS_HISTORY', 'DBA_HIST_PDB_INSTANCE') THEN
                -- "Who added the load" names a user only when the row's CON_ID is
                -- that of the reading session.  That is the repository's
                -- container, so the source's own container takes its place.
                v_expr := 'CASE WHEN con_dbid = ' || s.src_con_dbid || ' AND con_id <> 0 THEN TO_NUMBER(SYS_CONTEXT(''USERENV'', ''CON_ID''))'
                    || ' WHEN con_id = TO_NUMBER(SYS_CONTEXT(''USERENV'', ''CON_ID'')) THEN ' || s.src_con_id || ' ELSE con_id END AS con_id';
            ELSIF c.column_name = 'TS#' AND p_view IN ('DBA_HIST_SEG_STAT', 'DBA_HIST_SEG_STAT_OBJ') THEN
                -- The report joins these two views by (TS#, OBJ#, DATAOBJ#), which
                -- two containers can share.  With the container in TS# every
                -- segment has one name.  The report never prints TS#.
                v_expr := 'ts# + con_dbid * 100000 AS ts#';
            END IF;
            v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END || v_expr;
        END LOOP;
        RETURN 'SELECT ' || v_cols || ' FROM awrrepo.' || p_view || ' WHERE dbid = ' || s.dbid;
    END view_text;

    -- Everything of a source but its registry row.  Autonomous, because it
    -- commits often and the caller's lock must last.
    PROCEDURE delete_rows(p_alias VARCHAR2) IS
        PRAGMA AUTONOMOUS_TRANSACTION;
        s       src_db%ROWTYPE;
        v_n     NUMBER;
        v_rows  NUMBER;
        v_other PLS_INTEGER;

        PROCEDURE del(p_table VARCHAR2) IS
        BEGIN
            LOOP
                EXECUTE IMMEDIATE 'DELETE FROM ' || p_table || ' WHERE dbid = :1 AND ROWNUM <= 50000' USING s.dbid;
                EXIT WHEN SQL%ROWCOUNT = 0;
                v_rows := v_rows + SQL%ROWCOUNT;
                COMMIT;
            END LOOP;
            COMMIT;
        END del;
    BEGIN
        SELECT * INTO s FROM src_db WHERE alias = UPPER(p_alias);
        -- if this is interrupted, no pull may go on with what is left
        UPDATE src_db SET enabled = 'N', last_error = 'being dropped' WHERE alias = s.alias;
        COMMIT;
        drop_job(s.alias);
        -- The snapshots go first: a reader never sees one without its rows.
        FOR t IN (SELECT table_name, kind FROM repo_tables ORDER BY load_no) LOOP
            v_rows := 0;
            SELECT COUNT(*) INTO v_other FROM src_db WHERE alias <> s.alias;
            -- With other sources registered, one of them may be loading right now,
            -- so only a repository with this single source is emptied by TRUNCATE.
            IF v_other = 0 THEN
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.table_name || ' WHERE dbid = :1' INTO v_n USING s.dbid;
                EXECUTE IMMEDIATE 'TRUNCATE TABLE ' || t.table_name || ' DROP ALL STORAGE';
                v_rows := v_n;
            END IF;
            del(t.table_name);
            say(RPAD(t.table_name, 32) || LPAD(v_rows, 12) || ' rows removed');
        END LOOP;
        del('src_instance');
        del('src_users');
        DELETE FROM pull_log_table WHERE pull_id IN (SELECT pull_id FROM pull_log WHERE dbid = s.dbid);
        DELETE FROM pull_log WHERE dbid = s.dbid;
        DELETE FROM purge_log WHERE alias = s.alias;
        COMMIT;
        drop_link(s.db_link);
        COMMIT;
    END delete_rows;

    PROCEDURE delete_source(p_alias VARCHAR2) IS
    BEGIN
        IF NOT try_lock(p_alias) THEN
            stop('a pull of ' || UPPER(p_alias) || ' is running (or another drop_source), try again when it has ended');
        END IF;
        delete_rows(p_alias);
        DELETE FROM src_db WHERE alias = UPPER(p_alias);
        DELETE FROM src_lock WHERE alias = UPPER(p_alias);
        COMMIT;
    END delete_source;
END awr_admin;
/

--
-- sql/explorer/30_sql.sql -- explorer report, data part "sql"
--
-- DBA_HIST_SQLSTAT of the loaded history: every statement (up to 32,000, by
-- elapsed time), or with explorer_sql > 0 only those that are ever among the
-- explorer_sql biggest of a snapshot (by elapsed, CPU, gets, reads,
-- executions, or any of the first four per execution).  What is left out is
-- added up per snapshot and schema / module / action, so totals and the
-- schema, module and action rankings lose nothing.
--
--   env     schema, module, action behind an env number
--   sqli    one row per kept statement, over the whole AWR history of the
--           DBIDs, as section 06 prints it: first and last seen, plans,
--           executions, rows, distinct modules, last schema / module /
--           action / optimizer mode, force signature, SQL profile
--   sqlp    its plans, over the same history (group: SQL_ID, t = plan hash):
--           first and last seen, rows, executions, elapsed, gets
--   ashs    their ASH samples per cell (20_activity.sql), by event (group:
--           SQL_ID, event; di = 0)
--   sql     one row per snapshot, plan and env (group: SQL_ID, empty = the
--           rest): plan hash, env, executions, elapsed, CPU, I/O wait,
--           application, concurrency and cluster wait in microseconds,
--           buffer gets, disk reads, rows
--   text    the first 8,000 characters of the SQL text, as much as section 06
--           prints, and the full length of a longer one (group: SQL_ID;
--           di = 0, t = 0)
--
-- Consumed substitution variables: explorer_sql, top_n, sqlmon_on, ix_cell,
-- report_dbid_list + those of sql/lib/ix_put.plsql.
--
SET DEFINE '~'

DECLARE
    c_env CONSTANT VARCHAR2(200) := q'[NVL(v.parsing_schema_name, '(unknown)') || CHR(9) || NVL(v.module, '(none)') || CHR(9) || NVL(v.action, '(none)')]';
    v_ids  SYS.ODCIVARCHAR2LIST;
    c      SYS_REFCURSOR;
    v_id   VARCHAR2(20);
    v_last VARCHAR2(20);
    v_lob  CLOB;
    v_n    PLS_INTEGER;
    TYPE txt_t IS TABLE OF VARCHAR2(32767) INDEX BY PLS_INTEGER;
    TYPE ord_t IS TABLE OF PLS_INTEGER INDEX BY VARCHAR2(4100);
    v_txt  txt_t;
    v_ord  ord_t;                -- the text without digits, SQL_ID -> its place in v_txt
    v_key  VARCHAR2(4100);

    @@sql/lib/ix_put.plsql
BEGIN
    OPEN c FOR ix_snaps || q'[
        , q AS (
            SELECT s.dbid, s.snap_id, v.sql_id, SUM(v.elapsed_time_delta) AS e, SUM(v.cpu_time_delta) AS c,
                   SUM(v.buffer_gets_delta) AS g, SUM(v.disk_reads_delta) AS r, SUM(v.executions_delta) AS x
            FROM   ix_s s JOIN dba_hist_sqlstat v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            WHERE  v.dbid IN (~dbid_list)
            GROUP BY s.dbid, s.snap_id, v.sql_id
        ),
        k AS (
            SELECT sql_id,
                   LEAST(ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY e DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY c DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY g DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY r DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY x DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY e / NULLIF(x, 0) DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY c / NULLIF(x, 0) DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY g / NULLIF(x, 0) DESC NULLS LAST),
                         ROW_NUMBER() OVER (PARTITION BY dbid, snap_id ORDER BY r / NULLIF(x, 0) DESC NULLS LAST)) AS rk,
                   e
            FROM   q
        )
        SELECT sql_id FROM (
            SELECT sql_id, SUM(e) AS e FROM k GROUP BY sql_id HAVING ~explorer_sql = 0 OR MIN(rk) <= GREATEST(~explorer_sql, ~top_n)
            ORDER BY e DESC NULLS LAST, sql_id)
        WHERE ROWNUM <= 32000]';
    FETCH c BULK COLLECT INTO v_ids;
    CLOSE c;

    ix_open;
    ix_tab('env', 'schema:x,module:x,action:x', q'[
        SELECT NULL, 0, ORA_HASH(e), MAX(e) FROM (
            SELECT DISTINCT ]' || c_env || q'[ AS e
            FROM   ix_s s JOIN dba_hist_sqlstat v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            WHERE  v.dbid IN (~dbid_list))
        GROUP BY ORA_HASH(e) ORDER BY 3]');
    ix_tab('sqli', 'first:m,last:m,plans:",execs:",snaps:",modules:",schema:x,module:x,action:x,opt:x,sig:",profile:x', q'[
        SELECT v.sql_id, 0, 0,
               TO_CHAR(MIN(s.begin_interval_time), 'YYYY-MM-DD HH24:MI') || CHR(9) || TO_CHAR(MAX(s.end_interval_time), 'YYYY-MM-DD HH24:MI')
               || CHR(9) || COUNT(DISTINCT NULLIF(v.plan_hash_value, 0)) || CHR(9) || SUM(NVL(v.executions_delta, 0))
               || CHR(9) || COUNT(*) || CHR(9) || COUNT(DISTINCT v.module)
               || CHR(9) || MAX(v.parsing_schema_name) KEEP (DENSE_RANK LAST ORDER BY v.snap_id)
               || CHR(9) || MAX(v.module) KEEP (DENSE_RANK LAST ORDER BY CASE WHEN v.module IS NOT NULL THEN 1 ELSE 0 END, v.snap_id)
               || CHR(9) || MAX(v.action) KEEP (DENSE_RANK LAST ORDER BY CASE WHEN v.action IS NOT NULL THEN 1 ELSE 0 END, v.snap_id)
               || CHR(9) || MAX(v.optimizer_mode) KEEP (DENSE_RANK LAST ORDER BY CASE WHEN v.optimizer_mode IS NOT NULL THEN 1 ELSE 0 END, v.snap_id)
               || CHR(9) || TO_CHAR(MAX(v.force_matching_signature)) || CHR(9) || MAX(v.sql_profile)
        FROM   dba_hist_sqlstat v JOIN dba_hist_snapshot s
          ON   s.dbid = v.dbid AND s.snap_id = v.snap_id AND s.instance_number = v.instance_number
        WHERE  v.dbid IN (~dbid_list) AND (~inst_num = 0 OR v.instance_number = ~inst_num)
          AND  v.sql_id IN (SELECT column_value FROM TABLE(:ids))
        GROUP BY v.sql_id ORDER BY v.sql_id]', FALSE, v_ids);
    ix_tab('sqlp:ar', 'first:m,last:m,snaps,execs,ela,gets', q'[
        SELECT v.sql_id, 0, v.plan_hash_value,
               TO_CHAR(MIN(s.begin_interval_time), 'YYYY-MM-DD HH24:MI') || CHR(9) || TO_CHAR(MAX(s.end_interval_time), 'YYYY-MM-DD HH24:MI')
               || CHR(9) || COUNT(*) || CHR(9) || SUM(NVL(v.executions_delta, 0)) || CHR(9) || SUM(NVL(v.elapsed_time_delta, 0))
               || CHR(9) || SUM(NVL(v.buffer_gets_delta, 0))
        FROM   dba_hist_sqlstat v JOIN dba_hist_snapshot s
          ON   s.dbid = v.dbid AND s.snap_id = v.snap_id AND s.instance_number = v.instance_number
        WHERE  v.dbid IN (~dbid_list) AND (~inst_num = 0 OR v.instance_number = ~inst_num)
          AND  v.sql_id IN (SELECT column_value FROM TABLE(:ids))
        GROUP BY v.sql_id, v.plan_hash_value ORDER BY v.sql_id, MIN(s.begin_interval_time)]', FALSE, v_ids);

    ix_tab('ashs:gr', 'n', q'[
        , ix_lim AS (SELECT /*+ MATERIALIZE */ MAX(end_interval_time) AS hi FROM ix_s)
        SELECT sql_id || CHR(9) || ev, 0, m, TO_CHAR(COUNT(*)) FROM (
            SELECT h.sql_id, CASE WHEN h.session_state = 'ON CPU' THEN 'CPU' ELSE NVL(h.event, 'unknown') END AS ev,
                   FLOOR(ROUND((CAST(h.sample_time AS DATE) - DATE '1970-01-01') * 1440, 4) / ~ix_cell) AS m
            FROM   dba_hist_active_sess_history h
            WHERE  h.dbid IN (~dbid_list) AND (~inst_num = 0 OR h.instance_number = ~inst_num)
              AND  h.sample_time >= TO_TIMESTAMP('~ix_from', 'YYYY-MM-DD HH24:MI:SS')
              AND  h.sample_time <  (SELECT hi FROM ix_lim) + INTERVAL '1' HOUR
              AND  h.sql_id IN (SELECT column_value FROM TABLE(:ids))
              AND (h.session_state = 'ON CPU' OR NVL(h.wait_class, 'x') <> 'Idle'))
        GROUP BY sql_id, ev, m ORDER BY sql_id, ev, m]', FALSE, v_ids);
    ix_tab('sql:gr', 'plan:s,env:k,execs,ela,cpu:c,io,app,cc,cl,gets:r3,reads,rows:r3', q'[
        , k AS (SELECT /*+ MATERIALIZE */ column_value AS sql_id FROM TABLE(:ids)),
        q AS (
            SELECT s.di, s.snap_id, k.sql_id, CASE WHEN k.sql_id IS NOT NULL THEN v.plan_hash_value END AS ph,
                   ORA_HASH(]' || c_env || q'[) AS env,
                   SUM(NVL(v.executions_delta, 0)) AS x, SUM(NVL(v.elapsed_time_delta, 0)) AS e,
                   SUM(NVL(v.cpu_time_delta, 0)) AS c, SUM(NVL(v.iowait_delta, 0)) AS io,
                   SUM(NVL(v.apwait_delta, 0)) AS ap, SUM(NVL(v.ccwait_delta, 0)) AS cc, SUM(NVL(v.clwait_delta, 0)) AS cl,
                   SUM(NVL(v.buffer_gets_delta, 0)) AS g, SUM(NVL(v.disk_reads_delta, 0)) AS r,
                   SUM(NVL(v.rows_processed_delta, 0)) AS rp
            FROM   ix_s s JOIN dba_hist_sqlstat v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            LEFT JOIN k ON k.sql_id = v.sql_id
            WHERE  v.dbid IN (~dbid_list)
            GROUP BY s.di, s.snap_id, k.sql_id, CASE WHEN k.sql_id IS NOT NULL THEN v.plan_hash_value END, ORA_HASH(]' || c_env || q'[)
        )
        SELECT sql_id, di, snap_id, ph || CHR(9) || env || CHR(9) || x || CHR(9) || e || CHR(9) || c || CHR(9) || io || CHR(9)
               || ap || CHR(9) || cc || CHR(9) || cl || CHR(9) || g || CHR(9) || r || CHR(9) || rp
        FROM   q ORDER BY sql_id, di, snap_id, ph, env]', FALSE, v_ids);

    -- the first 8,000 characters of the texts.  In the order of the texts
    -- without their digits: statements that differ in a literal follow each
    -- other, and what a text has in common with one before it packs to
    -- nothing (pack.plsql)
    ix_0 := DBMS_UTILITY.GET_TIME;
    ix_begin('text:gr', 'len,piece:x');
    OPEN c FOR 'SELECT sql_id, sql_text FROM dba_hist_sqltext WHERE dbid IN (~dbid_list)'
        || ' AND (sql_id IN (SELECT column_value FROM TABLE(:ids))'
        || CASE WHEN '~sqlmon_on' = 'Y' THEN ' OR sql_id IN (SELECT key1 FROM dba_hist_reports WHERE component_name = ''sqlmonitor'''
                || ' AND dbid IN (~report_dbid_list) AND period_start_time >= TO_TIMESTAMP(''~ix_from'', ''YYYY-MM-DD HH24:MI:SS''))' END
        || ') ORDER BY sql_id' USING v_ids;
    LOOP
        FETCH c INTO v_id, v_lob;
        EXIT WHEN c%NOTFOUND;
        IF v_last IS NULL OR v_last <> v_id THEN
            v_n := NVL(DBMS_LOB.GETLENGTH(v_lob), 0);
            v_txt(v_txt.COUNT + 1) := CASE WHEN v_n > 8000 THEN v_n END || ix_t || DBMS_LOB.SUBSTR(v_lob, 8000, 1);
            v_key := TRANSLATE(SUBSTR(v_txt(v_txt.COUNT), INSTR(v_txt(v_txt.COUNT), ix_t), 1000), 'x0123456789', 'x') || ix_t || v_id;
            v_ord(v_key) := v_txt.COUNT;
            v_last := v_id;
        END IF;
    END LOOP;
    CLOSE c;
    v_key := v_ord.FIRST;
    WHILE v_key IS NOT NULL LOOP
        ix_row(SUBSTR(v_key, INSTR(v_key, ix_t, -1) + 1), 0, 0, v_txt(v_ord(v_key)));
        v_key := v_ord.NEXT(v_key);
    END LOOP;
    ix_end;
    ix_close('sql');
END;
/

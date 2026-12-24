--
-- sql/explorer/20_activity.sql -- explorer report, data part "activity"
--
-- DBA_HIST_ACTIVE_SESS_HISTORY, sample counts (one sample = 10 s), ON CPU or
-- in a non-idle wait.
--   ashm    per minute, by wait class and event (group; ON CPU = CPU, CPU).
--           di holds 1 for foreground sessions, 0 for the rest; t = minutes
--           since 1970, DB-local
--   ashw    per cell, foreground only, by one session attribute (group:
--           attribute 1 service hash, 2 module, 3 machine, 4 program,
--           5 user_id and con_id, 6 con_id; value).  A value outside the 200
--           biggest of its attribute counts under the value o
--   ashq    per cell, largest temp and PGA bytes one statement held at one
--           sample instant (group: SQL_ID, - = none, * = all sessions of the
--           instance); the statements that are among the 5 largest of any
--           cell
--   svc, usr, con   the names behind the numbers of ashw
--
-- A cell is ix_cell minutes long (60, or the snapshot interval when that is
-- shorter); t = its number since 1970.
--
-- Consumed substitution variables: ix_cell + those of sql/lib/ix_put.plsql.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    c_raw CONSTANT VARCHAR2(2000) := q'[
        , ix_lim AS (SELECT /*+ MATERIALIZE */ MAX(end_interval_time) AS hi FROM ix_s),
        ix_di AS (SELECT /*+ MATERIALIZE */ DISTINCT dbid, instance_number, di FROM ix_s),
        a AS (
            SELECT d.di, h.*, (CAST(h.sample_time AS DATE) - DATE '1970-01-01') * 1440 AS mi
            FROM   ix_di d JOIN dba_hist_active_sess_history h
              ON   h.dbid = d.dbid AND h.instance_number = d.instance_number
            WHERE  h.dbid IN (~dbid_list)
              AND  h.sample_time >= TO_TIMESTAMP('~ix_from', 'YYYY-MM-DD HH24:MI:SS')
              AND  h.sample_time <  (SELECT hi FROM ix_lim) + INTERVAL '1' HOUR
        )]';
    c_act CONSTANT VARCHAR2(200) := q'[ (a.session_state = 'ON CPU' OR NVL(a.wait_class, 'x') <> 'Idle') ]';

    @@sql/lib/ix_put.plsql
BEGIN
    ix_open;
    ix_tab('ashm', 'n', c_raw || q'[
        SELECT g, fg, m, TO_CHAR(COUNT(*)) FROM (
            SELECT CASE WHEN a.session_state = 'ON CPU' THEN 'CPU' || CHR(9) || 'CPU'
                        ELSE NVL(a.wait_class, 'Other') || CHR(9) || NVL(a.event, 'Other') END AS g,
                   CASE WHEN a.session_type = 'FOREGROUND' THEN 1 ELSE 0 END AS fg,
                   FLOOR(ROUND(a.mi, 4)) AS m
            FROM   a WHERE ]' || c_act || q'[)
        GROUP BY g, fg, m ORDER BY g, fg, m]');
    ix_tab('ashw', 'n', c_raw || q'[
        , w AS (
            SELECT a.di, FLOOR(ROUND(a.mi, 4) / ~ix_cell) AS m, a.service_hash, a.module, a.machine, a.user_id, a.con_id,
                   REGEXP_REPLACE(a.program, '\(([A-Z])([0-9][0-9A-Z]{2}|[A-Z][0-9]{2})\)$', '(\1nnn)') AS program,
                   COUNT(*) AS n
            FROM   a WHERE a.session_type = 'FOREGROUND' AND ]' || c_act || q'[
            GROUP BY a.di, FLOOR(ROUND(a.mi, 4) / ~ix_cell), a.service_hash, a.module, a.machine, a.user_id, a.con_id,
                   REGEXP_REPLACE(a.program, '\(([A-Z])([0-9][0-9A-Z]{2}|[A-Z][0-9]{2})\)$', '(\1nnn)')
        ),
        x AS (
            SELECT w.di, w.m, q.g, w.n,
                   CASE q.g WHEN 1 THEN CASE WHEN w.service_hash IS NULL THEN 'n' ELSE 'v' || TO_CHAR(w.service_hash) END
                            WHEN 2 THEN CASE WHEN w.module  IS NULL THEN 'n' ELSE 'v' || w.module END
                            WHEN 3 THEN CASE WHEN w.machine IS NULL THEN 'n' ELSE 'v' || w.machine END
                            WHEN 4 THEN CASE WHEN w.program IS NULL THEN 'n' ELSE 'v' || w.program END
                            WHEN 5 THEN CASE WHEN w.user_id IS NULL THEN 'n'
                                             ELSE 'v' || TO_CHAR(w.user_id) || ',' || TO_CHAR(NVL(w.con_id, 0)) END
                            ELSE CASE WHEN w.con_id IS NULL THEN 'n' ELSE 'v' || TO_CHAR(w.con_id) END END AS k
            FROM   w CROSS JOIN (SELECT LEVEL AS g FROM dual CONNECT BY LEVEL <= 6) q
        ),
        k AS (
            SELECT g, k, ROW_NUMBER() OVER (PARTITION BY g ORDER BY SUM(n) DESC, k) AS rk FROM x GROUP BY g, k
        )
        SELECT grp, di, m, TO_CHAR(SUM(n)) FROM (
            SELECT TO_CHAR(x.g) || CHR(9) || CASE WHEN k.rk <= 200 THEN x.k ELSE 'o' END AS grp, x.di, x.m, x.n
            FROM   x JOIN k ON k.g = x.g AND k.k = x.k)
        GROUP BY grp, di, m ORDER BY grp, di, m]');
    ix_tab('ashq', 'temp,pga', c_raw || q'[
        , p AS (
            SELECT a.di, FLOOR(ROUND(a.mi, 4) / ~ix_cell) AS m, a.sample_id AS smp, NVL(a.sql_id, '-') AS q,
                   SUM(NVL(a.temp_space_allocated, 0)) AS tb, SUM(NVL(a.pga_allocated, 0)) AS pb
            FROM   a GROUP BY a.di, FLOOR(ROUND(a.mi, 4) / ~ix_cell), a.sample_id, NVL(a.sql_id, '-')
        ),
        i AS (SELECT di, m, smp, SUM(tb) AS tb, SUM(pb) AS pb FROM p GROUP BY di, m, smp),
        c AS (
            SELECT di, m, q, MAX(tb) AS tb, MAX(pb) AS pb,
                   ROW_NUMBER() OVER (PARTITION BY di, m ORDER BY MAX(tb) DESC, q) AS r_t,
                   ROW_NUMBER() OVER (PARTITION BY di, m ORDER BY MAX(pb) DESC, q) AS r_p
            FROM   p GROUP BY di, m, q
        )
        SELECT q, di, m, TO_CHAR(tb) || CHR(9) || TO_CHAR(pb) FROM (
            SELECT '*' AS q, di, m, MAX(tb) AS tb, MAX(pb) AS pb FROM i GROUP BY di, m
            UNION ALL
            SELECT q, di, m, tb, pb FROM c
            WHERE  q IN (SELECT q FROM c WHERE (r_t <= 5 AND tb > 0) OR (r_p <= 5 AND pb > 0)))
        ORDER BY q, di, m]');
    ix_tab('svc', 'name', q'[
        SELECT TO_CHAR(service_name_hash), 0, 0, MAX(service_name)
        FROM   dba_hist_service_name WHERE dbid IN (~dbid_list) GROUP BY service_name_hash ORDER BY 1]', TRUE, TRUE);
    ix_tab('usr', 'name', q'[
        SELECT TO_CHAR(user_id), 0, TO_NUMBER(SYS_CONTEXT('USERENV', 'CON_ID')), username FROM all_users ORDER BY 1]', TRUE, TRUE);
    ix_tab('con', 'name', q'[
        SELECT TO_CHAR(con_id), 0, 0, MAX(pdb_name) KEEP (DENSE_RANK LAST ORDER BY open_time)
        FROM   dba_hist_pdb_instance WHERE dbid IN (~dbid_list) GROUP BY con_id ORDER BY 1]', TRUE, TRUE);
    ix_close('activity');
END;
/

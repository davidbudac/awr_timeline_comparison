--
-- sql/explorer/50_sqlmon.sql -- explorer report, data part "sqlmon"
--
--   mon     every captured SQL Monitor execution of the loaded history
--           (DBA_HIST_REPORTS; group: SQL_ID, di = instance, t = start time,
--           epoch seconds): report_id, elapsed microseconds, bytes read +
--           written, plan hash, parallel servers asked and got, status,
--           user, module
--
-- Left out of the run by sqlmon = N (sql/lib/no_sqlmon.sql).
--
-- Consumed substitution variables: report_dbid_list + those of
-- sql/lib/ix_put.plsql.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    @@sql/lib/ix_put.plsql
BEGIN
    ix_open;
    ix_tab('mon', 'report,ela,io,plan,req,got,status,user,module', q'{
        , lim AS (SELECT MIN(end_interval_time) AS lo, MAX(end_interval_time) AS hi FROM ix_s),
        e AS (
            SELECT /*+ NO_MERGE */ r.report_id, r.key1 AS sql_id, r.instance_number AS inst,
                   TO_DATE(r.key3 DEFAULT NULL ON CONVERSION ERROR, 'MM:DD:YYYY HH24:MI:SS') AS started,
                   r.report_summary
            FROM   dba_hist_reports r CROSS JOIN lim
            WHERE  r.component_name = 'sqlmonitor'
              AND  r.dbid IN (~report_dbid_list)
              AND  (~inst_num = 0 OR r.instance_number = ~inst_num)
              AND  r.report_summary IS NOT NULL
              AND  r.key1 IS NOT NULL
              AND  r.period_start_time >= CAST(lim.lo AS TIMESTAMP) - INTERVAL '1' DAY
              AND  r.period_start_time <= CAST(lim.hi AS TIMESTAMP) + INTERVAL '1' DAY
        )
        SELECT e.sql_id, e.inst, ROUND((e.started - DATE '1970-01-01') * 86400),
               e.report_id || CHR(9) || NVL(x.elapsed_us, 0) || CHR(9) || (NVL(x.read_bytes, 0) + NVL(x.write_bytes, 0))
               || CHR(9) || x.plan_hash || CHR(9) || x.px_req || CHR(9) || x.px_alloc || CHR(9) || x.status
               || CHR(9) || x.username || CHR(9) || x.module
        FROM   e, XMLTABLE('/report_repository_summary/sql' PASSING XMLTYPE(e.report_summary)
                   COLUMNS status      VARCHAR2(30)  PATH 'status',
                           username    VARCHAR2(128) PATH 'user',
                           module      VARCHAR2(64)  PATH 'module',
                           plan_hash   NUMBER        PATH 'plan_hash',
                           px_req      NUMBER        PATH 'px_servers_requested',
                           px_alloc    NUMBER        PATH 'px_servers_allocated',
                           elapsed_us  NUMBER        PATH 'stats[@type="monitor"]/stat[@name="elapsed_time"]',
                           read_bytes  NUMBER        PATH 'stats[@type="monitor"]/stat[@name="read_bytes"]',
                           write_bytes NUMBER        PATH 'stats[@type="monitor"]/stat[@name="write_bytes"]') x
        WHERE  e.started IS NOT NULL AND e.started < (SELECT CAST(hi AS DATE) + 1/24 FROM lim)
        ORDER BY e.sql_id, e.inst, e.started, e.report_id}', FALSE, TRUE);
    ix_close('sqlmon');
END;
/

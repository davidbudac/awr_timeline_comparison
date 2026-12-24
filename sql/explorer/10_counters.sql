--
-- sql/explorer/10_counters.sql -- explorer report, data part "counters"
--
--   stat    DBA_HIST_SYSSTAT: the template's load statistics plus the ones
--           sections 16, 17, 20 and 25 read, change per snapshot
--   tm      DBA_HIST_SYS_TIME_MODEL, every statistic, microseconds
--   metric  DBA_HIST_SYSMETRIC_SUMMARY, average and largest one-minute value
--           (group: name, unit): the template's metrics plus the usage rows
--           of section 03 and the five of section 20
--   ev      DBA_HIST_SYSTEM_EVENT without the Idle class: waits,
--           microseconds, and both for foreground sessions (group: event,
--           wait class)
--   bg      DBA_HIST_BG_EVENT_SUMMARY, the same without the foreground part
--   hist    DBA_HIST_EVENT_HISTOGRAM for the events of ev: waits (group:
--           event, bucket in ms).  Optional grant.
--
-- Consumed substitution variables: template_dir + those of
-- sql/lib/ix_put.plsql.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    v_stat VARCHAR2(8000) := q'['user calls','execute count','session logical reads','physical reads','physical writes',]'
        || q'['redo size','user commits','user rollbacks','DB time','bytes sent via SQL*Net to client']';
    v_met  VARCHAR2(8000) := q'['User Transaction Per Sec','User Commits Per Sec','User Rollbacks Per Sec','Executions Per Sec',]'
        || q'['User Calls Per Sec','Total Parse Count Per Sec','Open Cursors Per Sec','Logons Per Sec','Session Count',]'
        || q'['Current Logons Count','Current Open Cursors Count','Logical Reads Per Sec','Physical Reads Per Sec',]'
        || q'['Physical Writes Per Sec','DB Block Changes Per Sec','Redo Generated Per Sec','I/O Megabytes per Second',]'
        || q'['Network Traffic Volume Per Sec','SQL Service Response Time','Database Time Per Sec']';
    v_ev   NUMBER;

    @@sql/lib/ix_put.plsql
BEGIN
    FOR r IN (SELECT stat_name FROM (
        @@~template_dir/sysstat_load_targets.sql
    )) LOOP v_stat := v_stat || ',''' || REPLACE(r.stat_name, '''', '''''') || ''''; END LOOP;
    FOR r IN (SELECT metric_name FROM (
        @@~template_dir/sysmetric_targets.sql
    )) LOOP v_met := v_met || ',''' || REPLACE(r.metric_name, '''', '''''') || ''''; END LOOP;

    ix_open;
    ix_cum('stat', 'd', 'dba_hist_sysstat', 'v.stat_name', ix_lst_t('v.value'), 'v.stat_name IN (' || v_stat || ')');
    ix_cum('tm', 'us', 'dba_hist_sys_time_model', 'v.stat_name', ix_lst_t('v.value'), '1 = 1');
    ix_tab('metric', 'avg,max', '
        SELECT v.metric_name || CHR(9) || v.metric_unit, s.di, s.snap_id,
               TO_CHAR(ROUND(v.average, CASE WHEN ABS(v.average) < 1 AND v.average <> 0 THEN 11 - CEIL(LOG(10, ABS(v.average))) ELSE 11 END))
               || CHR(9) || TO_CHAR(ROUND(v.maxval, CASE WHEN ABS(v.maxval) < 1 AND v.maxval <> 0 THEN 11 - CEIL(LOG(10, ABS(v.maxval))) ELSE 11 END))
        FROM   ix_s s JOIN dba_hist_sysmetric_summary v
          ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
        WHERE  v.dbid IN (~dbid_list) AND v.metric_name IN (' || v_met || ')
        ORDER BY 1, 2, 3');
    ix_cum('ev', 'n,us,nfg,usfg', 'dba_hist_system_event', 'v.event_name || CHR(9) || v.wait_class',
        ix_lst_t('v.total_waits', 'v.time_waited_micro', 'v.total_waits_fg', 'v.time_waited_micro_fg'),
        'v.wait_class <> ''Idle''');
    ix_cum('bg', 'n,us', 'dba_hist_bg_event_summary', 'v.event_name || CHR(9) || NVL(v.wait_class, ''Other'')',
        ix_lst_t('v.total_waits', 'v.time_waited_micro'), 'NVL(v.wait_class, ''Other'') <> ''Idle''');
    -- ix_cum's rows, on the event's id and the bucket as numbers: this view has
    -- many millions of rows and sorting them by name takes twice as long.
    -- An event no session waited on is never ranked, so it is left out; a PDB
    -- without system events of its own skips the view altogether.
    SELECT COUNT(*) INTO v_ev FROM dba_hist_system_event
    WHERE  dbid IN (~dbid_list) AND wait_class <> 'Idle' AND time_waited_micro > 0 AND ROWNUM = 1;
    ix_tab('hist', 'n', ',
        e AS (SELECT /*+ MATERIALIZE */ event_id, MAX(event_name) AS event_name
              FROM   dba_hist_system_event
              WHERE  dbid IN (~dbid_list) AND wait_class <> ''Idle'' AND time_waited_micro > 0
              GROUP BY event_id),
        x AS (SELECT s.di, s.snap_id, s.rn, s.startup_time AS st, v.event_id, v.wait_time_milli AS ms,
                     SUM(NVL(v.wait_count, 0)) AS n
              FROM   ix_s s JOIN dba_hist_event_histogram v
                ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
              WHERE  v.dbid IN (~dbid_list) AND v.wait_class <> ''Idle'' AND ' || v_ev || ' = 1
              AND    v.event_id IN (SELECT event_id FROM e)
              GROUP BY s.di, s.snap_id, s.rn, s.startup_time, v.event_id, v.wait_time_milli),
        y AS (SELECT x.*, LAG(st) OVER (PARTITION BY event_id, ms, di ORDER BY snap_id) AS ls,
                     LAG(n) OVER (PARTITION BY event_id, ms, di ORDER BY snap_id) AS ln FROM x)
        SELECT e.event_name || CHR(9) || TO_CHAR(y.ms), y.di, y.snap_id,
               CASE WHEN y.rn > 1 THEN TO_CHAR(y.n - CASE WHEN y.ls = y.st THEN y.ln ELSE 0 END) END
        FROM   y JOIN e ON e.event_id = y.event_id
        WHERE  y.ls IS NULL OR y.ls <> y.st OR y.n <> y.ln
        ORDER BY y.event_id, y.ms, y.di, y.snap_id', TRUE);
    ix_close('counters');
END;
/

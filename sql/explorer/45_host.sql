--
-- sql/explorer/45_host.sql -- explorer report, data part "host"
--
-- What section 30 reads besides ASH.  Values are as the view holds them
-- (counters since startup too), written when they change; every view is an
-- optional grant.
--   os      DBA_HIST_OSSTAT (group: statistic)
--   pga     DBA_HIST_PGASTAT (group: name)
--   mem     DBA_HIST_MEM_DYNAMIC_COMP, current size (group: component)
--   undo    DBA_HIST_UNDOSTAT; t = begin time, epoch seconds: end time, undo
--           blocks, transactions, longest query (s) and its SQL_ID, most
--           concurrent transactions, ORA-01555, out of space, tuned retention
--   resize  DBA_HIST_MEMORY_RESIZE_OPS, grow and shrink; t = start time
--           (group: component): operation, mode, initial, target and final
--           size, status, end time
--
-- Consumed substitution variables: those of sql/lib/ix_put.plsql.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    @@sql/lib/ix_put.plsql

    PROCEDURE gauge(p_name VARCHAR2, p_view VARCHAR2, p_grp VARCHAR2, p_val VARCHAR2, p_in VARCHAR2) IS
    BEGIN
        ix_tab(p_name, 'v', ', n AS (SELECT s.*, LEAD(snap_id) OVER (PARTITION BY di ORDER BY snap_id) AS nx FROM ix_s s),'
            || ' p AS (SELECT s.di, s.snap_id, s.nx, ' || p_grp || ' AS g, MAX(' || p_val
            || ') KEEP (DENSE_RANK FIRST ORDER BY NVL(v.con_id, 0)) AS val FROM n s JOIN ' || p_view
            || ' v ON v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number'
            || ' WHERE v.dbid IN (~dbid_list) AND ' || p_grp || ' IN (' || p_in || ') GROUP BY s.di, s.snap_id, s.nx, ' || p_grp || '),'
            || ' q AS (SELECT p.*, LAG(val) OVER (PARTITION BY g, di ORDER BY snap_id) AS lv,'
            || ' LAG(nx) OVER (PARTITION BY g, di ORDER BY snap_id) AS lx, LEAD(snap_id) OVER (PARTITION BY g, di ORDER BY snap_id) AS ns FROM p)'
            || ' SELECT g, di, snap_id, TO_CHAR(val) FROM q WHERE lx IS NULL OR lx <> snap_id OR DECODE(lv, val, 0, 1) = 1'
            || ' UNION ALL SELECT g, di, nx, NULL FROM q WHERE nx <> NVL(ns, 0) ORDER BY 1, 2, 3', TRUE);
    END gauge;
BEGIN
    ix_open;
    gauge('os', 'dba_hist_osstat', 'v.stat_name', 'v.value',
        q'['NUM_CPUS','NUM_CPU_CORES','NUM_CPU_SOCKETS','PHYSICAL_MEMORY_BYTES','FREE_MEMORY_BYTES','LOAD','BUSY_TIME','IDLE_TIME',]'
        || q'['USER_TIME','SYS_TIME','NICE_TIME','IOWAIT_TIME','RSRC_MGR_CPU_WAIT_TIME','VM_IN_BYTES','VM_OUT_BYTES']');
    gauge('pga', 'dba_hist_pgastat', 'v.name', 'v.value',
        q'['total PGA allocated','total PGA inuse','aggregate PGA target parameter','over allocation count']');
    gauge('mem', 'dba_hist_mem_dynamic_comp', 'LOWER(v.component)', 'v.current_size',
        q'['default buffer cache','shared pool','large pool','sga target','pga target']');
    ix_tab('undo', 'end,ub,tx,mq,mqs,mc,e1555,enos,tr', q'[
        , d AS (SELECT dbid, instance_number, di FROM ix_s GROUP BY dbid, instance_number, di)
        SELECT NULL, d.di, ROUND((v.begin_time - DATE '1970-01-01') * 86400),
               ROUND((MAX(v.end_time) - DATE '1970-01-01') * 86400) || CHR(9) || MAX(v.undoblks) || CHR(9) || MAX(v.txncount)
               || CHR(9) || MAX(v.maxquerylen) || CHR(9) || MAX(v.maxquerysqlid) KEEP (DENSE_RANK LAST ORDER BY v.maxquerylen NULLS FIRST)
               || CHR(9) || MAX(v.maxconcurrency) || CHR(9) || MAX(v.ssolderrcnt) || CHR(9) || MAX(v.nospaceerrcnt)
               || CHR(9) || MIN(v.tuned_undoretention)
        FROM   d JOIN dba_hist_undostat v ON v.dbid = d.dbid AND v.instance_number = d.instance_number
        WHERE  v.end_time >= TO_DATE('~ix_from', 'YYYY-MM-DD HH24:MI:SS')
        GROUP BY d.di, v.begin_time, NVL(v.con_id, 0)
        ORDER BY d.di, v.begin_time, NVL(v.con_id, 0)]', TRUE);
    ix_tab('resize', 'op,mode,ini,tgt,fin,status,end', q'[
        , d AS (SELECT dbid, instance_number, di FROM ix_s GROUP BY dbid, instance_number, di)
        SELECT DISTINCT v.component, d.di, ROUND((v.start_time - DATE '1970-01-01') * 86400),
               v.oper_type || CHR(9) || v.oper_mode || CHR(9) || v.initial_size || CHR(9) || v.target_size || CHR(9)
               || v.final_size || CHR(9) || v.status || CHR(9) || ROUND((v.end_time - DATE '1970-01-01') * 86400)
        FROM   d JOIN dba_hist_memory_resize_ops v ON v.dbid = d.dbid AND v.instance_number = d.instance_number
        WHERE  v.oper_type IN ('GROW', 'SHRINK') AND v.start_time >= TO_DATE('~ix_from', 'YYYY-MM-DD HH24:MI:SS')
        ORDER BY 1, 2, 3, 4]', TRUE, TRUE);
    ix_close('host');
END;
/

--
-- sql/explorer/40_params.sql -- explorer report, data part "params"
--
--   param   DBA_HIST_PARAMETER: the parameters that hold more than one value
--           in the loaded history, or are missing from a snapshot (group:
--           name).  A row is written when the value changes: = + the value,
--           or - when the parameter is not there.  Sections 12 and 17 read
--           the value at a window's end snapshot, of the lowest instance (or
--           inst_num) and, in a CDB root, of the lowest con_id: so do these
--           rows
--   cpus    cpu_count of every instance, when it changes
--
-- Consumed substitution variables: those of sql/lib/ix_put.plsql.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    @@sql/lib/ix_put.plsql
BEGIN
    ix_open;
    ix_tab('param', 'value', q'[
        , s AS (
            SELECT x.* FROM ix_s x
            JOIN  (SELECT dbid, MIN(instance_number) AS inst FROM ix_s GROUP BY dbid) i
              ON   i.dbid = x.dbid AND i.inst = x.instance_number
        ),
        c AS (
            SELECT v.parameter_name AS nm
            FROM   s JOIN dba_hist_parameter v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            WHERE  v.dbid IN (~dbid_list)
            GROUP BY v.parameter_name
            HAVING COUNT(DISTINCT v.value) + MAX(CASE WHEN v.value IS NULL THEN 1 ELSE 0 END) > 1
                OR COUNT(DISTINCT s.di * 1e9 + s.snap_id) < (SELECT COUNT(*) FROM s)
        ),
        p AS (
            SELECT s.di, s.snap_id, v.parameter_name AS nm,
                   MAX(v.value) KEEP (DENSE_RANK FIRST ORDER BY v.con_id, v.con_dbid) AS val
            FROM   s JOIN dba_hist_parameter v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            WHERE  v.dbid IN (~dbid_list) AND v.parameter_name IN (SELECT nm FROM c)
            GROUP BY s.di, s.snap_id, v.parameter_name
        ),
        g AS (
            SELECT c.nm, s.di, s.snap_id, CASE WHEN p.nm IS NULL THEN '-' ELSE '=' || p.val END AS val
            FROM   c CROSS JOIN s LEFT JOIN p ON p.nm = c.nm AND p.di = s.di AND p.snap_id = s.snap_id
        )
        SELECT nm, di, snap_id, val FROM (
            SELECT g.*, LAG(val) OVER (PARTITION BY nm, di ORDER BY snap_id) AS lv,
                   COUNT(DISTINCT val) OVER (PARTITION BY nm) AS nv FROM g)
        WHERE  nv > 1 AND (lv IS NULL OR lv <> val) ORDER BY nm, di, snap_id]', FALSE, TRUE);
    ix_tab('cpus', 'n', q'[
        , p AS (
            SELECT s.di, s.snap_id, MAX(v.value) KEEP (DENSE_RANK FIRST ORDER BY v.con_id, v.con_dbid) AS val
            FROM   ix_s s JOIN dba_hist_parameter v
              ON   v.dbid = s.dbid AND v.snap_id = s.snap_id AND v.instance_number = s.instance_number
            WHERE  v.dbid IN (~dbid_list) AND v.parameter_name = 'cpu_count'
            GROUP BY s.di, s.snap_id
        )
        SELECT NULL, di, snap_id, val FROM (
            SELECT p.*, LAG(val) OVER (PARTITION BY di ORDER BY snap_id) AS lv FROM p)
        WHERE  lv IS NULL OR lv <> val ORDER BY di, snap_id]', FALSE, TRUE);
    ix_close('params');
END;
/

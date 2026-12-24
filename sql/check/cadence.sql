-- sql/check/cadence.sql
-- One cadence of the preflight.  The caller (history.sql) DEFINEs step,
-- step_unit, weeks_back and chk_key (w / d / h), under TERMOUT OFF.  Sets
--   :chk_n_<key>  usable prior windows
--   :chk_c_<key>  1 when the Current window is usable
--   :chk_r_<key>  why the Current window is not, else the prior windows' most
--                 frequent reason
-- with the includes the report itself uses, so the numbers match its own.
SELECT dbr.dbid                                                  AS dbid,
       dbr.dbid_list                                             AS dbid_list,
       TO_CHAR(dbr.eff_ts, 'YYYY-MM-DD HH24:MI:SS')              AS target_end_resolved,
       TO_CHAR(~step * CASE '~step_unit' WHEN 'h' THEN 1 WHEN 'd' THEN 24 ELSE 168 END,
               'FM99999999990.999999')                           AS step_hours
FROM (
@@sql/lib/dbid_resolve.sql
) dbr;

BEGIN
    WITH
@@sql/lib/windows_cte.sql
    SELECT COUNT(CASE WHEN week_offset > 0 AND valid_flag = 'Y' THEN 1 END),
           COUNT(CASE WHEN week_offset = 0 AND valid_flag = 'Y' THEN 1 END),
           NVL(MAX(CASE WHEN week_offset = 0 THEN skip_reason END), STATS_MODE(skip_reason))
    INTO   :chk_n_~chk_key, :chk_c_~chk_key, :chk_r_~chk_key
    FROM   windows_rollup;
END;
/

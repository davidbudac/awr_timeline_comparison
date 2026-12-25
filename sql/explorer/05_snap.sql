--
-- sql/explorer/05_snap.sql -- explorer report, data part "snap"
--
--   snap    the snapshots of the loaded history (group: DBID, instance): end
--           time as CAST AS DATE makes it (whole seconds), the exact end,
--           begin and startup time, all epoch seconds of the DB-local clock.
--           The page pairs windows with them by the rules of
--           sql/lib/windows_cte.sql
--
-- Consumed substitution variables: those of sql/lib/ix_put.plsql.
--
SET DEFINE '~'

DECLARE
    @@sql/lib/ix_put.plsql
BEGIN
    ix_open;
    ix_tab('snap', 'end:d,exact:f1,begin:d1,startup:d', q'[
        SELECT TO_CHAR(dbid) || CHR(9) || TO_CHAR(instance_number), di, snap_id,
               TO_CHAR(ROUND((CAST(end_interval_time AS DATE) - DATE '1970-01-01') * 86400)) || CHR(9)
               || TO_CHAR(ROUND((TRUNC(CAST(end_interval_time AS DATE), 'MI') - DATE '1970-01-01') * 86400)
                          + CASE WHEN EXTRACT(MINUTE FROM end_interval_time) = TO_NUMBER(TO_CHAR(CAST(end_interval_time AS DATE), 'MI'))
                                 THEN 0 ELSE -60 END
                          + EXTRACT(SECOND FROM end_interval_time)) || CHR(9)
               || TO_CHAR(ROUND((CAST(begin_interval_time AS DATE) - DATE '1970-01-01') * 86400)) || CHR(9)
               || TO_CHAR(ROUND((CAST(startup_time AS DATE) - DATE '1970-01-01') * 86400))
        FROM   ix_s ORDER BY di, snap_id]');
    ix_close('snap');
END;
/

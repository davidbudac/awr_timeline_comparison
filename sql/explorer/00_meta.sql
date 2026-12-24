--
-- sql/explorer/00_meta.sql -- explorer report: who and what, and data part
-- "snap"
--
-- 1. AWR_META, one JSON object: database, instance, the DBIDs read and left
--    out, tool version, the template's target lists, and open, the
--    comparison the page starts on.  The arguments of the run only choose
--    that comparison; the page holds the whole history and can switch to
--    any other.
--      open.auto   1 = target_end AUTO: start at the newest snapshot
--      open.end    the requested end snapped to a snapshot, epoch seconds of
--                  the DB-local clock; open.req the end as asked
--      open.plain  1 = the window arguments are the defaults (1 h, 4 windows,
--                  weekly), so the page may pick another preset when the
--                  history is too short for that one
-- 2. the snapshots of the loaded history, one row per instance: end time as
--    CAST AS DATE makes it (whole seconds), the exact end, begin and
--    startup time, all epoch seconds of the DB-local clock.  The page pairs
--    windows with them by the rules of sql/lib/windows_cte.sql.
--
-- Consumed substitution variables: db_name, host_name, db_version, dbid,
-- dbid_list, dbid_skipped, report_dbid_list, inst_num, awr_version, run_id,
-- caller_user, generated_at_s, template_name, template_dir, target_end,
-- target_end_resolved, target_end_requested, win_hours, weeks_back,
-- step_hours, top_n, profile_days, history_days, sqlmon_on, ix_cell,
-- ix_from, ix_last_snap.
--
SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    v_list VARCHAR2(32767);

    @@sql/lib/ix_put.plsql

    FUNCTION js(p VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN '"' || REPLACE(REPLACE(REPLACE(ASCIISTR(p), '\', '\' || 'u'), '"', '\"'), '<', '\' || 'u003c') || '"';
    END js;

    FUNCTION epoch(p_s VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN TO_CHAR(ROUND((TO_DATE(p_s, 'YYYY-MM-DD HH24:MI:SS') - DATE '1970-01-01') * 86400), 'TM9');
    END epoch;

    PROCEDURE put(p VARCHAR2) IS BEGIN DBMS_OUTPUT.PUT_LINE(p); END put;
BEGIN
    put('<script>window.AWR_META={"schema":3,"db_name":' || js('~db_name') || ',"host":' || js('~host_name')
        || ',"version":' || js('~db_version') || ',"dbid":~dbid,"dbid_list":"~dbid_list","dbid_skipped":"~dbid_skipped"'
        || ',"report_dbid_list":"~report_dbid_list","inst_num":' || TO_NUMBER('~inst_num')
        || ',"con_id":' || TO_NUMBER(SYS_CONTEXT('USERENV', 'CON_ID'))
        || ',"awr_version":"~awr_version","run_id":"~run_id","caller":' || js('~caller_user')
        || ',"generated":' || js('~generated_at_s') || ',"template":"~template_name","sqlmon":"~sqlmon_on"'
        || ',"top_n":' || TO_NUMBER('~top_n') || ',"profile_days":' || TO_NUMBER('~profile_days')
        || ',"history_days":' || TO_NUMBER('~history_days') || ',"cell":~ix_cell');
    v_list := NULL;
    FOR r IN (SELECT stat_name FROM (
        @@~template_dir/sysstat_load_targets.sql
    )) LOOP v_list := v_list || CASE WHEN v_list IS NOT NULL THEN ',' END || js(r.stat_name); END LOOP;
    put(',"load":[' || v_list || ']');
    v_list := NULL;
    FOR r IN (SELECT metric_name, is_additive FROM (
        @@~template_dir/sysmetric_targets.sql
    )) LOOP v_list := v_list || CASE WHEN v_list IS NOT NULL THEN ',' END
        || '[' || js(r.metric_name) || ',' || js(r.is_additive) || ']'; END LOOP;
    put(',"metric":[' || v_list || ']');
    v_list := NULL;
    FOR r IN (SELECT event_name FROM (
        @@~template_dir/wait_event_targets.sql
    )) LOOP v_list := v_list || CASE WHEN v_list IS NOT NULL THEN ',' END || js(r.event_name); END LOOP;
    put(',"wait":[' || v_list || ']');
    put(',"open":{"auto":' || CASE WHEN UPPER(TRIM('~target_end')) IN ('AUTO', 'NOW') OR TRIM('~target_end') IS NULL THEN 1 ELSE 0 END
        || ',"end":' || epoch('~target_end_resolved') || ',"req":' || epoch('~target_end_requested')
        || ',"win_h":' || RTRIM(TO_CHAR(~win_hours, 'FM99999990.999999'), '.')
        || ',"step_h":' || RTRIM(TO_CHAR(~step_hours, 'FM99999990.999999'), '.')
        || ',"n":' || TO_NUMBER('~weeks_back')
        || ',"plain":' || CASE WHEN ~win_hours = 1 AND ~step_hours = 168 AND ~weeks_back = 4 THEN 1 ELSE 0 END || '}};</script>');

    ix_open;
    ix_tab('snap', 'end,exact,begin,startup', q'[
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

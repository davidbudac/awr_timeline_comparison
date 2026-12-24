-- sql/check/history.sql
-- Second half of the preflight (see main.sql): which AWR history there is
-- and which comparison it can carry.  TERMOUT is OFF on entry.
COLUMN dbid                NEW_VALUE dbid                NOPRINT
COLUMN dbid_list           NEW_VALUE dbid_list           NOPRINT
COLUMN target_end_resolved NEW_VALUE target_end_resolved NOPRINT
COLUMN step_hours          NEW_VALUE step_hours          NOPRINT
COLUMN win_hours           NEW_VALUE win_hours           NOPRINT

-- A window needs one whole snapshot interval, so the suggested width follows
-- it: 1 hour up to the hourly default, else the interval rounded up.
SELECT TO_CHAR(GREATEST(1, CEIL(NVL(MEDIAN(gap_min), 60) / 60 - 0.1))) AS win_hours
FROM (
    SELECT (CAST(end_interval_time AS DATE)
            - LAG(CAST(end_interval_time AS DATE)) OVER
                  (PARTITION BY dbid, instance_number ORDER BY end_interval_time)) * 1440 AS gap_min
    FROM   dba_hist_snapshot
    WHERE  end_interval_time > SYSTIMESTAMP - INTERVAL '7' DAY
);

-- Hourly windows sit side by side, so that step is the window's width.
DEFINE step = ~win_hours
DEFINE step_unit = 'h'
DEFINE weeks_back = 8
DEFINE chk_key = 'h'
@@sql/check/cadence.sql
DEFINE step = 1
DEFINE step_unit = 'd'
DEFINE weeks_back = 7
DEFINE chk_key = 'd'
@@sql/check/cadence.sql
DEFINE step_unit = 'w'
DEFINE weeks_back = 4
DEFINE chk_key = 'w'
@@sql/check/cadence.sql

SET TERMOUT ON
DECLARE
    v_snaps NUMBER;
    v_first DATE;
    v_last  DATE;
    v_gap   NUMBER;
    v_sys   NUMBER := 1;
    v_end   DATE := TO_DATE('~target_end_resolved', 'YYYY-MM-DD HH24:MI:SS');
    v_args  VARCHAR2(100);
    v_best  VARCHAR2(100);
    v_days  NUMBER;

    PROCEDURE say(p_tag VARCHAR2, p_txt VARCHAR2) IS
    BEGIN
        DBMS_OUTPUT.PUT_LINE('  ' || RPAD(NVL(p_tag, ' '), 7) || p_txt);
    END;
    FUNCTION stamp(p_d DATE, p_mask VARCHAR2 DEFAULT 'Dy DD Mon YYYY HH24:MI') RETURN VARCHAR2 IS
    BEGIN
        RETURN TO_CHAR(p_d, p_mask, 'NLS_DATE_LANGUAGE=ENGLISH');
    END;
    -- The report scores from 3 usable prior windows on.
    PROCEDURE cadence(p_name VARCHAR2, p_what VARCHAR2, p_n NUMBER, p_of NUMBER,
                      p_cur NUMBER, p_why VARCHAR2) IS
    BEGIN
        say(CASE WHEN p_cur = 1 AND p_n >= 3 THEN 'ok' ELSE '-' END,
            RPAD(p_name, 9) || RPAD(p_what, 32) || p_n || ' of ' || p_of || ' usable'
            || CASE WHEN p_cur = 0 THEN ', the current window is not: ' || p_why
                    WHEN p_n < 3   THEN ', 3 needed: ' || p_why END);
    END;
BEGIN
    DBMS_OUTPUT.PUT_LINE(CHR(10) || 'AWR history');
    SELECT COUNT(DISTINCT snap_id), MIN(CAST(end_interval_time AS DATE)),
           MAX(CAST(end_interval_time AS DATE)), MEDIAN(gap_min)
    INTO   v_snaps, v_first, v_last, v_gap
    FROM  (SELECT snap_id, end_interval_time,
                  (CAST(end_interval_time AS DATE)
                   - LAG(CAST(end_interval_time AS DATE)) OVER
                         (PARTITION BY dbid, instance_number ORDER BY end_interval_time)) * 1440 AS gap_min
           FROM   dba_hist_snapshot
           WHERE  dbid IN (~dbid_list));

    IF v_snaps = 0 THEN
        say('STOP', 'No AWR snapshots here. In a PDB, connect to the CDB root instead, or turn');
        say(NULL, 'on awr_pdb_autoflush_enabled and give the PDB a snapshot interval.');
        DBMS_OUTPUT.PUT_LINE('#status '
            || CASE WHEN :chk_blocked = 1 THEN 'blocked' ELSE 'nohistory' END);
        RETURN;
    END IF;

    v_days := v_last - v_first;
    say('ok', v_snaps || ' snapshots over ' || CASE WHEN v_days < 3 THEN TO_CHAR(v_days, 'FM0.0') ELSE TO_CHAR(ROUND(v_days)) END
        || ' days, one every ' || NVL(TO_CHAR(ROUND(v_gap)), '?') || ' min, the last at '
        || stamp(v_last));
    IF v_last < SYSDATE - GREATEST(3, 3 * NVL(v_gap, 60) / 60) / 24 THEN
        say('note', 'The last snapshot is old. Is the snapshot job (MMON) running?');
    END IF;
    BEGIN
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM dba_hist_sysstat WHERE dbid IN (~dbid_list) AND ROWNUM = 1'
            INTO v_sys;
    EXCEPTION
        WHEN OTHERS THEN NULL;       -- a missing grant is already listed above
    END;
    IF v_sys = 0 THEN
        say('note', 'This container has snapshots but no system statistics: the load profile and');
        say(NULL, 'the verdict stay empty. Connect to the CDB root, or let the PDB collect its');
        say(NULL, 'own AWR (awr_pdb_autoflush_enabled).');
    END IF;

    DBMS_OUTPUT.PUT_LINE(CHR(10) || 'What you can compare with '
        || stamp(v_end - ~win_hours / 24, 'Dy DD Mon HH24:MI') || ' to ' || stamp(v_end, 'HH24:MI'));
    cadence('weekly', 'the same hour, 4 prior weeks', :chk_n_w, 4, :chk_c_w, :chk_r_w);
    cadence('daily',  'the same hour, 7 prior days',  :chk_n_d, 7, :chk_c_d, :chk_r_d);
    cadence('hourly', CASE '~win_hours' WHEN '1' THEN 'the 8 hours just before' ELSE 'the 8 windows just before' END, :chk_n_h, 8, :chk_c_h, :chk_r_h);
    IF v_days < 29 THEN
        say('note', 'Weekly comparison needs 29 days of AWR (19c keeps 8 by default). To keep 35,');
        say(NULL, 'a DBA can run this. It changes the database and needs SYSAUX space:');
        say(NULL, '  EXEC DBMS_WORKLOAD_REPOSITORY.MODIFY_SNAPSHOT_SETTINGS(retention => 50400)');
    END IF;

    IF    :chk_c_w = 1 AND :chk_n_w >= 3 THEN
        v_best := 'weekly';  v_args := '~win_hours 4 10 0 1 w';
    ELSIF :chk_c_d = 1 AND :chk_n_d >= 3 THEN
        v_best := 'daily';   v_args := '~win_hours 7 10 0 1 d';
    ELSIF :chk_c_h = 1 AND :chk_n_h >= 3 THEN
        v_best := 'hourly';  v_args := '~win_hours 8 10 0 ~win_hours h';
    END IF;
    IF v_best IS NOT NULL THEN
        DBMS_OUTPUT.PUT_LINE(CHR(10) || CASE WHEN :chk_blocked = 1 THEN 'After that, start' ELSE 'Start' END || ' with the ' || v_best || ' comparison'
            || CASE WHEN v_sys = 0 THEN ' (here: Top SQL and activity only)' END || '.');
        DBMS_OUTPUT.PUT_LINE('#args ' || v_args);
    ELSE
        DBMS_OUTPUT.PUT_LINE(CHR(10) || 'No comparison has 3 usable prior windows for this hour. Pick another end time,');
        DBMS_OUTPUT.PUT_LINE('or come back when more snapshots exist.');
    END IF;
    DBMS_OUTPUT.PUT_LINE('#status '
        || CASE WHEN :chk_blocked = 1 THEN 'blocked'
                WHEN v_best IS NULL   THEN 'nohistory'
                ELSE 'ready' END);
END;
/

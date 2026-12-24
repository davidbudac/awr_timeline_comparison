--
-- 09_ash_timeline.sql
-- Active sessions from DBA_HIST_ACTIVE_SESS_HISTORY (ON-CPU rows bucketed
-- as 'CPU', Idle waits excluded) over the full span: from (target_end -
-- weeks_back*step_hours/24 days - win_hours) up to target_end, so every
-- compared window is covered in context.
--
-- This section shows nothing of its own: it is the DATA of the "Activity,
-- whole span" charts at the top of every view (section#activity, skeleton
-- in 00_params.sql, drawn by sql/lib/js_timeline.plsql), of the DB time
-- card's ASH bars, "Peak" and "CPU" rows, and of the Timeline's Activity
-- lane row.  (Its own hourly chart and its two per-window tables were
-- removed: the Activity charts show the same samples.)
--
-- Bucket width = ~bucket_hours = LEAST(step_hours, 1). For sub-hour cadences
-- (e.g. 15-min comparisons), buckets shrink to step_hours so each window is
-- still a single bucket; for hourly+ cadences, buckets stay 1h.
--
-- ASH persists 1 in 10 in-memory samples, i.e. one row per session per 10s,
-- so a fully-busy session contributes 360 rows/hour. AAS for a bucket is
-- sample_count / (bucket_hours * 360).
--
-- ONE scan of DBA_HIST_ACTIVE_SESS_HISTORY, grouped by bucket, wait class,
-- wait event, the compared windows a sample falls in and its minute:
-- window.AWR_DATA.ashx = {t0, end, bh, wh, classes, vals, win, winfg}
--   t0 / end   span start / end ('YYYY-MM-DD HH24:MI'), bh = chart bucket
--              in hours = this section's own fine bucket (bucket_hours:
--              1 h, or the cadence when it is shorter); coarsened to a
--              whole multiple of it only past 10000 buckets (more than a
--              year of hourly buckets: 52 weekly or 365 daily windows stay
--              hourly).  The
--              cap bounds the payload (about 5 bytes a value, 30 series
--              at most: under 1.5 MB) and the client draws at most one
--              step per pixel column (js_timeline downsamples, keeping
--              each column's busiest bucket), so it is not a speed cap;
--   classes    wait classes in a fixed stacking order (CPU first);
--   vals       per class, one AAS per chart bucket, oldest first (a zero,
--              never a gap, so nothing left-compacts);
--   win        per class, one AAS per compared window, oldest first
--              (samples inside that window / 360 / win_hours), every
--              session -- the stripe tooltip and the Activity lane;
--   winfg      the same for FOREGROUND sessions only (session_type) -- the
--              DB time card's chart: DB time is foreground time, and ASH's
--              foreground samples are its sampled estimate, so the card's
--              bars and its DB time headline measure the same thing;
--   wh         win_hours.  Numbers are dot-decimal (NLS pinned).
-- window.AWR_DATA.ashe = {t0, end, bh, wh, classes, ecls, vals, win} -- the same
-- shape BY WAIT EVENT (ON CPU = 'CPU', ranked like any event): the 14
-- events with the most samples over the span (ties by name), biggest
-- first = bottom of the stack, then one "Other events" series summing
-- every other event (left out with 14 events or fewer).  Event names
-- are JSON-escaped (json_escape); "Other events" = the class total minus
-- the top events, per bucket and per window, so both charts stack to the
-- same totals.  ecls (v1.6.1) = each series' wait class, parallel to
-- classes ("CPU" for CPU, null for "Other events"; an event seen under two
-- classes keeps the first by name): the charts' linked highlight.
-- ashx.fine / ashe.fine = {bm, capped, segs, vals} -- the 1-minute
-- detail the charts switch to when zoomed into the compared windows,
-- from the SAME scan (the GROUP BY also keys a sample inside a covered
-- window by its minute; outside every window that key is NULL, so the
-- rest of the grouping is unchanged):
--   bm       bucket minutes (1);
--   segs     [[first minute since t0, minutes], ...] oldest first: the
--            compared windows (skipped ones too: ASH does not care about
--            snapshot pairs), overlapping windows merged into one segment,
--            so a shared minute is counted ONCE (a time series, unlike
--            win above);
--   vals     per series (classes / events, the same series and order as
--            above, "Other events" = the minute's total less the top 14),
--            the INTEGER sample count of every minute of every segment in
--            order (AAS = n / 6: ASH keeps one sample per 10 s), a run of
--            k >= 2 zero minutes written as -k;
--   capped   1 when the cap left windows out: at most 40000 minutes (about
--            28 days of windows; 168 hourly windows = 10140, 52 weekly
--            1-hour windows = 3180), so past it only the Current and the
--            most recent windows that fit get the detail (one window
--            longer than the cap keeps its last 40000 minutes).  About 2
--            to 4 bytes a busy minute per series, a zero run a few bytes.
-- ashx.pk (plan 041) = [[week_offset, aas, "YYYY-MM-DD HH24:MI"], ...]
-- oldest first, one entry per compared window: its BUSIEST MINUTE, all
-- sessions (the minute's samples over every class / 6) and the minute's
-- start; [k, null, null] = unknown (a skipped window, a window outside
-- the fine reach above, or no ASH sample at all) -- never 0 for unknown.
-- Ties: the earliest minute.  Not scored.
-- ashx.cpu (plan 042) = {n, used, cur} -- the CPU capacity of each
-- compared window, oldest first, null = unknown (a skipped window, a
-- window where one instance was skipped, a missing row), never 0:
--   n     cpu_count (DBA_HIST_PARAMETER at the window's END snapshot per
--         instance, the lowest con_id as in section 12, summed over the
--         valid instances: what the instance may use, CPU threads or the
--         instance-caging limit -- not the host's cores);
--   used  DB CPU in active sessions (DBA_HIST_SYS_TIME_MODEL 'DB CPU',
--         microseconds, end - begin per instance, summed, / the window's
--         real span MAX(dur_sec), the 08 idiom: foreground CPU time);
--   cur   {n, used, pct = used / n x 100, ash = the Current window's
--         FOREGROUND ASH on-CPU AAS, winfg's CPU value}: the DB time
--         card's capacity row and the Activity chart's cpu_count line
--         (js_timeline).  ASH counts a session ON CPU while it runs OR
--         waits in the run queue; DB CPU counts only the CPU used.
-- Not scored.
-- plus the Activity lane's row (sql/lib/timeline.plsql; Current vs the
-- mean of the valid prior windows, not scored).  A sample belongs to
-- EVERY window whose span [start, start + win_hours) contains it: with
-- step >= win_hours that is at most one; when win_hours > step_hours the
-- windows overlap and a sample counts toward each of them, so every
-- window holds its full win_hours of samples and the divisor is right.
--
-- Read-only: pulls ASH rows into a PL/SQL collection in-memory, computes
-- per-bucket aggregates, and renders directly.  No scratch table.
--

SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: 09_ash_timeline BEGIN -->'); END;
/

DECLARE
    v_range_start  DATE;
    v_range_end    DATE;
    v_bucket_hours  NUMBER := ~bucket_hours;          -- 0.25 .. 1
    v_total_buckets NUMBER;
    v_total_hours   NUMBER;
    -- A CLOB, so a long span with many buckets (weeks_back=4 at 15-min
    -- cadence -> 2700+ buckets) can't overflow PL/SQL's 32767-byte
    -- VARCHAR2 limit and abort the run with ORA-06502.
    v_class_vals   CLOB;

    -- ASH aggregates: "<key>|<class or event>" -> samples
    TYPE t_cell_tab IS TABLE OF NUMBER INDEX BY VARCHAR2(200);

    TYPE t_class_tab IS TABLE OF NUMBER INDEX BY VARCHAR2(64);
    v_class_totals t_class_tab;

    v_ck           VARCHAR2(200);
    v_total_n      NUMBER := 0;
    v_aas          NUMBER;
    -- v1.6.0 Timeline: chart buckets (v_m fine buckets each) and windows
    v_m            PLS_INTEGER;
    v_bh           NUMBER;
    v_nc           PLS_INTEGER;
    v_ccells       t_cell_tab;          -- (chart bucket | class) -> samples
    v_wcells       t_cell_tab;          -- (week_offset | class)  -> samples
    v_wfcells      t_cell_tab;          -- the same, foreground sessions only
    v_eccells      t_cell_tab;          -- (chart bucket | event) -> samples
    v_ewcells      t_cell_tab;          -- (week_offset | event)  -> samples
    v_etot         t_class_tab;         -- event -> samples over the span
    v_valid        VARCHAR2(4000);      -- '|k=Y|k=N|...' per window
    v_lb           VARCHAR2(32767);     -- lob_add's buffer (one WRITEAPPEND per 30 KB or so)
    -- the 1-minute detail inside the compared windows (ashx.fine / ashe.fine,
    -- see the header): at most v_fcap minutes; windows j >= v_jmin (window
    -- steps after range_start, the Current window is j = weeks_back) and
    -- minutes >= v_mmin (only when one window alone passes the cap)
    v_fcap         CONSTANT PLS_INTEGER := 40000;
    v_nf           NUMBER;
    v_jmin         NUMBER;
    v_mmin         NUMBER := 0;
    v_mend         NUMBER;
    v_fa           NUMBER;
    v_fb           NUMBER;
    v_ns           PLS_INTEGER := 0;
    TYPE t_int_tab IS TABLE OF NUMBER INDEX BY PLS_INTEGER;
    -- v1.6.1: each event's wait class (ashe.ecls: the charts' linked
    -- highlight); an event seen under two classes keeps the first by name
    TYPE t_str_tab IS TABLE OF VARCHAR2(64) INDEX BY VARCHAR2(64);
    v_ecls         t_str_tab;
    v_sa           t_int_tab;           -- segment s: first minute (since range_start)
    v_se           t_int_tab;           -- segment s: end minute (exclusive)
    v_fc           t_cell_tab;          -- (minute | class) -> samples
    v_fe           t_cell_tab;          -- (minute | event) -> samples
    v_ft           t_cell_tab;          -- (minute | 'Other events') -> samples, filled per payload
    v_fm           t_int_tab;           -- plan 041: minute -> samples, every class
    TYPE t_lab_tab IS TABLE OF VARCHAR2(40) INDEX BY PLS_INTEGER;
    @@sql/lib/put_clob_chunked.plsql
    @@sql/lib/json_escape.plsql
    @@sql/lib/fmt_num.plsql
    @@sql/lib/band_glyph.plsql
    @@sql/lib/anchor_id.plsql
    @@sql/lib/finding_cards.plsql
    @@sql/lib/off_label.plsql
    @@sql/lib/wingrid.plsql
    @@sql/lib/timeline.plsql

    -- an AAS as a compact dot-decimal JS number (3 decimals, no trailing zeros)
    FUNCTION aas_tok(p NUMBER) RETURN VARCHAR2 IS
    BEGIN
        RETURN RTRIM(TO_CHAR(ROUND(NVL(p, 0), 3), 'FM9999999990D999',
                             'NLS_NUMERIC_CHARACTERS=''.,'''), '.');
    END aas_tok;

    -- bh / wh as a JSON number: a leading zero (wg_tok gives '.25', which
    -- JS reads but JSON does not), up to 6 decimals
    FUNCTION hr_tok(p NUMBER) RETURN VARCHAR2 IS
    BEGIN
        RETURN RTRIM(TO_CHAR(ROUND(p, 6), 'FM9999999990D999999',
                             'NLS_NUMERIC_CHARACTERS=''.,'''), '.');
    END hr_tok;

    -- add n to the (key -> samples) cell k
    PROCEDURE bump(p_tab IN OUT NOCOPY t_cell_tab, p_k VARCHAR2, p_n NUMBER) IS
    BEGIN
        IF p_tab.EXISTS(p_k) THEN
            p_tab(p_k) := p_tab(p_k) + p_n;
        ELSE
            p_tab(p_k) := p_n;
        END IF;
    END bump;

    -- append p to v_class_vals through the v_lb buffer (thousands of
    -- values per series: one WRITEAPPEND per 30 KB or so, not per value);
    -- lob_add(NULL, TRUE) flushes
    PROCEDURE lob_add(p VARCHAR2, p_flush BOOLEAN DEFAULT FALSE) IS
    BEGIN
        IF LENGTH(v_lb) + NVL(LENGTH(p), 0) > 30000 OR p_flush THEN
            IF v_lb IS NOT NULL THEN
                DBMS_LOB.WRITEAPPEND(v_class_vals, LENGTH(v_lb), v_lb);
            END IF;
            v_lb := NULL;
        END IF;
        v_lb := v_lb || p;
    END lob_add;

    -- one series of the 1-minute detail: integer ASH samples per minute
    -- (AAS = n / 6), minute by minute over the segments in order, a run of
    -- k >= 2 zero minutes written as -k (the values are never negative).
    -- Keys are minute || '|' || p_nm, as the scan's v_fc / v_fe.
    PROCEDURE fine_put(p_tab IN t_cell_tab, p_nm VARCHAR2) IS
        v_z  PLS_INTEGER := 0;
        v_f  BOOLEAN := TRUE;
        v_x  NUMBER;
        v_k  VARCHAR2(200);
    BEGIN
        DBMS_LOB.TRIM(v_class_vals, 0);
        FOR s IN 1 .. v_ns LOOP
            FOR m IN v_sa(s) .. v_se(s) - 1 LOOP
                v_k := TO_CHAR(m) || '|' || p_nm;
                v_x := CASE WHEN p_tab.EXISTS(v_k) THEN p_tab(v_k) ELSE 0 END;
                IF v_x = 0 THEN
                    v_z := v_z + 1;
                ELSE
                    IF v_z > 0 THEN
                        lob_add(CASE WHEN NOT v_f THEN ',' END
                            || CASE WHEN v_z = 1 THEN '0' ELSE '-' || TO_CHAR(v_z) END);
                        v_f := FALSE;
                        v_z := 0;
                    END IF;
                    lob_add(CASE WHEN NOT v_f THEN ',' END || TO_CHAR(v_x));
                    v_f := FALSE;
                END IF;
            END LOOP;
        END LOOP;
        IF v_z > 0 THEN
            lob_add(CASE WHEN NOT v_f THEN ',' END
                || CASE WHEN v_z = 1 THEN '0' ELSE '-' || TO_CHAR(v_z) END);
        END IF;
        lob_add(NULL, TRUE);
        DBMS_OUTPUT.PUT_LINE('[');
        put_clob_chunked(v_class_vals);
        DBMS_OUTPUT.PUT_LINE(']');
    END fine_put;

    -- the head of a fine block: bm, capped, the segments [first minute, minutes]
    PROCEDURE fine_head IS
    BEGIN
        DBMS_LOB.TRIM(v_class_vals, 0);
        FOR s IN 1 .. v_ns LOOP
            lob_add(CASE WHEN s > 1 THEN ',' END || '[' || TO_CHAR(v_sa(s)) || ','
                || TO_CHAR(v_se(s) - v_sa(s)) || ']');
        END LOOP;
        lob_add(NULL, TRUE);
        DBMS_OUTPUT.PUT_LINE('"fine":{"bm":1,"capped":'
            || CASE WHEN v_jmin > 0 OR v_mmin > 0 THEN '1' ELSE '0' END || ',"segs":[');
        put_clob_chunked(v_class_vals);
        DBMS_OUTPUT.PUT_LINE('],"vals":[');
    END fine_head;

    -- the Timeline's fixed stacking order: CPU at the bottom, then the
    -- usual suspects, anything unknown before Other
    FUNCTION cls_rank(p VARCHAR2) RETURN PLS_INTEGER IS
    BEGIN
        RETURN CASE p WHEN 'CPU' THEN 1 WHEN 'User I/O' THEN 2 WHEN 'System I/O' THEN 3
                      WHEN 'Commit' THEN 4 WHEN 'Application' THEN 5 WHEN 'Concurrency' THEN 6
                      WHEN 'Network' THEN 7 WHEN 'Configuration' THEN 8 WHEN 'Scheduler' THEN 9
                      WHEN 'Cluster' THEN 10 WHEN 'Administrative' THEN 11 WHEN 'Queueing' THEN 12
                      WHEN 'Other' THEN 99 ELSE 50 END;
    END cls_rank;
BEGIN
    DBMS_LOB.CREATETEMPORARY(v_class_vals, TRUE);
    SELECT CAST(TO_TIMESTAMP('~target_end_resolved', 'YYYY-MM-DD HH24:MI:SS') AS DATE)
               - ~weeks_back*(~step_hours/24) - ~win_hours/24,
           CAST(TO_TIMESTAMP('~target_end_resolved', 'YYYY-MM-DD HH24:MI:SS') AS DATE)
    INTO   v_range_start, v_range_end
    FROM   dual;

    -- rounded: a third of a day times 24 is not quite 8, and CEIL below would
    -- add an empty bucket
    v_total_hours   := GREATEST(ROUND((v_range_end - v_range_start) * 24, 6), 1);
    -- CEIL, not ROUND: bucket assignment uses FLOOR(elapsed/bucket), so a
    -- fractional final bucket has index = FLOOR(total/bucket) which equals
    -- ROUND(total/bucket) only when the tail is >= half a bucket -- otherwise
    -- ROUND drops it and the last partial bucket vanishes.  CEIL always keeps
    -- it; integer cadences give ROUND=CEIL, so aligned runs are unchanged (F4).
    v_total_buckets := GREATEST(CEIL(v_total_hours / v_bucket_hours), 1);
    -- the Activity charts' bucket: v_m fine buckets, more than one only
    -- past 10000 buckets (see the header)
    v_m  := GREATEST(1, CEIL(v_total_buckets / 10000));
    v_bh := v_m * v_bucket_hours;
    v_nc := CEIL(v_total_buckets / v_m);
    -- the 1-minute detail's reach (the header): the most recent windows
    -- whose union stays within v_fcap minutes, the Current one always
    IF ~step_hours >= ~win_hours THEN
        v_nf := FLOOR(v_fcap / (~win_hours * 60));
    ELSE
        v_nf := FLOOR((v_fcap / 60 - ~win_hours) / ~step_hours) + 1;
    END IF;
    v_nf   := LEAST(~weeks_back + 1, GREATEST(v_nf, 1));
    v_jmin := ~weeks_back - v_nf + 1;
    v_mend := ROUND((v_range_end - v_range_start) * 1440);
    IF ~win_hours * 60 > v_fcap THEN
        v_mmin := GREATEST(0, v_mend - v_fcap);
    END IF;
    -- the segments: those windows as minute ranges, overlapping ones merged
    FOR j IN v_jmin .. ~weeks_back LOOP
        v_fa := GREATEST(ROUND(j * ~step_hours * 60), v_mmin);
        v_fb := LEAST(ROUND((j * ~step_hours + ~win_hours) * 60), v_mend);
        IF v_fb > v_fa THEN
            IF v_ns > 0 AND v_fa <= v_se(v_ns) THEN
                v_se(v_ns) := GREATEST(v_se(v_ns), v_fb);
            ELSE
                v_ns := v_ns + 1;
                v_sa(v_ns) := v_fa;
                v_se(v_ns) := v_fb;
            END IF;
        END IF;
    END LOOP;
    --
    -- Pull aggregated ASH into a PL/SQL collection.  The view is large;
    -- we GROUP BY the two keys we need so the round trip is small.
    --
    FOR r IN (
        -- bucket_key = floor((sample - range_start) hours / bucket_hours).
        -- Direct floor on a fractional bucket avoids the TRUNC('HH') trap
        -- that collapsed every sub-hour cadence into one bar.
        -- j_lo .. j_hi (v1.6.0) = the compared windows the sample falls in,
        -- as window STEPS after range_start: the window of offset o starts
        -- j = weeks_back - o steps after range_start and holds a sample h
        -- hours after range_start when j * step <= h < j * step + win, i.e.
        -- (h - win) / step < j <= h / step.  An empty range (j_lo > j_hi)
        -- = between windows; overlapping windows (win > step) give a range
        -- of more than one.  fg = 1 for a FOREGROUND session's sample.
        -- event_name (v1.6.0 Activity charts): the wait event, ON CPU = 'CPU'.
        -- mk (the 1-minute detail) = minutes since range_start for a sample
        -- inside a compared window within the fine reach (j_hi >= v_jmin:
        -- the latest window holding it is one of the covered ones), else
        -- NULL; a time series, so a sample shared by overlapping windows
        -- still lands in its one minute.
        SELECT bucket_key, wait_class, event_name, j_lo, j_hi, fg, mk, COUNT(*) AS sample_count
        FROM (
          SELECT bucket_key, wait_class, event_name, j_lo, j_hi, fg,
                 CASE WHEN j_lo <= j_hi AND j_hi >= v_jmin AND hm >= v_mmin
                      THEN FLOOR(hm) END AS mk
          FROM (
            SELECT FLOOR(h / v_bucket_hours) AS bucket_key,
                   ROUND(h * 60, 4) AS hm,
                   CASE WHEN session_state = 'ON CPU' THEN 'CPU'
                        ELSE NVL(wait_class, 'Other') END AS wait_class,
                   CASE WHEN session_state = 'ON CPU' THEN 'CPU'
                        ELSE NVL(event, 'Other') END AS event_name,
                   GREATEST(0, FLOOR((ROUND(h, 6) - ~win_hours) / ~step_hours) + 1) AS j_lo,
                   LEAST(~weeks_back, FLOOR(ROUND(h, 6) / ~step_hours))           AS j_hi,
                   CASE WHEN session_type = 'FOREGROUND' THEN 1 ELSE 0 END      AS fg
            FROM (
                SELECT (CAST(ash.sample_time AS DATE) - v_range_start) * 24 AS h,
                       ash.session_state, ash.wait_class, ash.event, ash.session_type
                FROM   dba_hist_active_sess_history ash
                WHERE  ash.dbid IN (~dbid_list)
                  AND  (~inst_num = 0 OR ash.instance_number = ~inst_num)
                  AND  ash.sample_time >= CAST(v_range_start AS TIMESTAMP)
                  AND  ash.sample_time <  CAST(v_range_end   AS TIMESTAMP)
                  AND  (ash.session_state = 'ON CPU' OR NVL(ash.wait_class, 'x') <> 'Idle')
            )
          )
        )
        GROUP BY bucket_key, wait_class, event_name, j_lo, j_hi, fg, mk
    ) LOOP
        IF r.mk IS NOT NULL THEN
            bump(v_fc, TO_CHAR(r.mk) || '|' || r.wait_class, r.sample_count);
            bump(v_fe, TO_CHAR(r.mk) || '|' || r.event_name, r.sample_count);
            IF v_fm.EXISTS(r.mk) THEN
                v_fm(r.mk) := v_fm(r.mk) + r.sample_count;
            ELSE
                v_fm(r.mk) := r.sample_count;
            END IF;
        END IF;
        v_total_n := v_total_n + r.sample_count;
        v_ck := TO_CHAR(FLOOR(r.bucket_key / v_m)) || '|' || r.wait_class;
        IF v_ccells.EXISTS(v_ck) THEN
            v_ccells(v_ck) := v_ccells(v_ck) + r.sample_count;
        ELSE
            v_ccells(v_ck) := r.sample_count;
        END IF;
        bump(v_eccells, TO_CHAR(FLOOR(r.bucket_key / v_m)) || '|' || r.event_name, r.sample_count);
        IF NOT v_ecls.EXISTS(r.event_name) THEN
            v_ecls(r.event_name) := r.wait_class;
        ELSIF r.wait_class < v_ecls(r.event_name) THEN
            v_ecls(r.event_name) := r.wait_class;
        END IF;
        IF v_etot.EXISTS(r.event_name) THEN
            v_etot(r.event_name) := v_etot(r.event_name) + r.sample_count;
        ELSE
            v_etot(r.event_name) := r.sample_count;
        END IF;
        FOR j IN r.j_lo .. r.j_hi LOOP
            bump(v_ewcells, TO_CHAR(~weeks_back - j) || '|' || r.event_name, r.sample_count);
            v_ck := TO_CHAR(~weeks_back - j) || '|' || r.wait_class;
            IF v_wcells.EXISTS(v_ck) THEN
                v_wcells(v_ck) := v_wcells(v_ck) + r.sample_count;
            ELSE
                v_wcells(v_ck) := r.sample_count;
            END IF;
            IF r.fg = 1 THEN
                IF v_wfcells.EXISTS(v_ck) THEN
                    v_wfcells(v_ck) := v_wfcells(v_ck) + r.sample_count;
                ELSE
                    v_wfcells(v_ck) := r.sample_count;
                END IF;
            END IF;
        END LOOP;
        IF v_class_totals.EXISTS(r.wait_class) THEN
            v_class_totals(r.wait_class) := v_class_totals(r.wait_class) + r.sample_count;
        ELSE
            v_class_totals(r.wait_class) := r.sample_count;
        END IF;
    END LOOP;

    -- each compared window's validity, from the shared windows_rollup CTE
    -- (one Y/N per offset whatever the RAC instance count)
    FOR r IN (
        WITH
        @@sql/lib/windows_cte.sql
        SELECT week_offset, valid_flag
        FROM   windows_rollup
        ORDER BY week_offset DESC
    ) LOOP
        v_valid := NVL(v_valid, '|') || r.week_offset || '=' || r.valid_flag || '|';
    END LOOP;

    --
    -- The Activity charts' payload (AWR_DATA.ashx, see
    -- the header) and the Activity lane's row, both from the scan above.
    --
    DECLARE
        v_ci    VARCHAR2(64);
        v_i     PLS_INTEGER;
        v_k     PLS_INTEGER;
        v_cov   NUMBER;
        v_n2    NUMBER;
        v_row   VARCHAR2(32767);
        v_tot   VARCHAR2(4000);
        v_leg   VARCHAR2(4000);
        v_gut   VARCHAR2(4000);
        v_cur   NUMBER;
        v_mu    NUMBER;
        v_sum   NUMBER;
        v_cnt   PLS_INTEGER;
        TYPE t_names IS TABLE OF VARCHAR2(64) INDEX BY PLS_INTEGER;
        TYPE t_nums  IS TABLE OF NUMBER INDEX BY PLS_INTEGER;
        v_cls   t_names;
        v_wtot  t_nums;          -- per window offset: total AAS
        v_cc    t_nums;          -- per class index: Current AAS
        v_cm    t_nums;          -- per class index: prior mean AAS
        -- plan 041: each window's busiest minute (week_offset -> AAS / minute)
        v_pkv   t_nums;
        v_pkm   t_nums;
        v_pj    NUMBER;
        v_pa    NUMBER;
        v_pb    NUMBER;
        v_pbest NUMBER;
        v_pmin  NUMBER;
        v_ptok  VARCHAR2(200);
        -- plan 042: CPU capacity per window (week_offset -> value), the
        -- windows it is unknown for, the Current window's foreground ASH on CPU
        v_cpn   t_nums;
        v_cpu   t_nums;
        v_cpw   t_lab_tab;
        v_cash  NUMBER;
    BEGIN
        -- plan 042: cpu_count and DB CPU per compared window (ashx.cpu, see
        -- the header).  A window counts only when EVERY instance row of it
        -- is valid (RAC: otherwise DB CPU would sum fewer instances than
        -- the ASH scan, which filters on inst_num only).
        FOR r IN (
            WITH
            @@sql/lib/windows_cte.sql
            ,
            cpu_par AS (
                -- the lowest con_id (the instance-level value), as in 12
                SELECT w.week_offset, w.instance_number,
                       MAX(p.value) KEEP (DENSE_RANK FIRST
                           ORDER BY p.con_id, p.con_dbid) AS pval
                FROM   valid_windows w
                JOIN   dba_hist_parameter p
                  ON   p.dbid = w.dbid
                 AND   p.snap_id = w.end_snap_id
                 AND   p.instance_number = w.instance_number
                 AND   p.parameter_name IN ('cpu_count', 'CPU_COUNT')   -- V$ names are lower case
                GROUP BY w.week_offset, w.instance_number
            ),
            cpu_tm AS (
                -- DB CPU (time model, microseconds): pairs -> bounds
                SELECT w.week_offset, w.instance_number,
                       SUM(CASE WHEN tm.snap_id = w.begin_snap_id THEN tm.value END) AS beg_val,
                       SUM(CASE WHEN tm.snap_id = w.end_snap_id   THEN tm.value END) AS end_val
                FROM   valid_windows w
                JOIN   dba_hist_sys_time_model tm
                  ON   tm.dbid = w.dbid
                 AND   tm.snap_id IN (w.begin_snap_id, w.end_snap_id)
                 AND   tm.instance_number = w.instance_number
                 AND   tm.stat_name = 'DB CPU'
                GROUP BY w.week_offset, w.instance_number
            ),
            win_inst AS (
                SELECT week_offset, COUNT(*) AS n_all,
                       SUM(CASE WHEN valid_flag = 'Y' THEN 1 ELSE 0 END) AS n_ok
                FROM   windows
                GROUP BY week_offset
            ),
            cpu_inst AS (
                SELECT w.week_offset, w.dur_sec,
                       CASE WHEN REGEXP_LIKE(TRIM(cp.pval), '^[0-9]+$')
                            THEN TO_NUMBER(TRIM(cp.pval)) END AS cpus,
                       CASE WHEN ct.end_val >= ct.beg_val
                            THEN (ct.end_val - ct.beg_val) / 1e6 END AS cpu_sec
                FROM   valid_windows w
                LEFT JOIN cpu_par cp
                  ON   cp.week_offset = w.week_offset
                 AND   cp.instance_number = w.instance_number
                LEFT JOIN cpu_tm ct
                  ON   ct.week_offset = w.week_offset
                 AND   ct.instance_number = w.instance_number
            )
            SELECT ci.week_offset,
                   MAX(wi.n_all) - MAX(wi.n_ok) AS n_skip,
                   CASE WHEN COUNT(ci.cpus) = COUNT(*) THEN SUM(ci.cpus) END AS cpus,
                   CASE WHEN COUNT(ci.cpu_sec) = COUNT(*) AND MAX(ci.dur_sec) > 0
                        THEN SUM(ci.cpu_sec) / MAX(ci.dur_sec) END AS cpu_aas
            FROM   cpu_inst ci
            JOIN   win_inst wi ON wi.week_offset = ci.week_offset
            GROUP BY ci.week_offset
        ) LOOP
            IF r.n_skip > 0 THEN
                v_cpw(r.week_offset) := 'an instance skipped';
            ELSE
                IF r.cpus > 0 THEN
                    v_cpn(r.week_offset) := r.cpus;
                END IF;
                IF r.cpu_aas IS NOT NULL THEN
                    v_cpu(r.week_offset) := r.cpu_aas;
                END IF;
            END IF;
        END LOOP;

        -- the classes in stacking order (insertion sort, a dozen at most)
        v_ci := v_class_totals.FIRST;
        WHILE v_ci IS NOT NULL LOOP
            v_i := v_cls.COUNT + 1;
            WHILE v_i > 1 AND (cls_rank(v_cls(v_i - 1)) > cls_rank(v_ci)
                    OR (cls_rank(v_cls(v_i - 1)) = cls_rank(v_ci) AND v_cls(v_i - 1) > v_ci)) LOOP
                v_cls(v_i) := v_cls(v_i - 1);
                v_i := v_i - 1;
            END LOOP;
            v_cls(v_i) := v_ci;
            v_ci := v_class_totals.NEXT(v_ci);
        END LOOP;

        DBMS_OUTPUT.PUT_LINE('<script>AWR_DATA.ashx={"t0":"'
            || TO_CHAR(v_range_start, 'YYYY-MM-DD HH24:MI') || '","end":"'
            || TO_CHAR(v_range_end, 'YYYY-MM-DD HH24:MI') || '","bh":' || hr_tok(v_bh)
            || ',"wh":' || hr_tok(~win_hours) || ',"classes":[');
        FOR c IN 1 .. v_cls.COUNT LOOP
            DBMS_OUTPUT.PUT_LINE(CASE WHEN c > 1 THEN ',' END || '"' || REPLACE(v_cls(c), '"', '\"') || '"');
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('],"vals":[');
        FOR c IN 1 .. v_cls.COUNT LOOP
            DBMS_LOB.TRIM(v_class_vals, 0);
            FOR b IN 0 .. v_nc - 1 LOOP
                v_ck := TO_CHAR(b) || '|' || v_cls(c);
                v_n2 := CASE WHEN v_ccells.EXISTS(v_ck) THEN v_ccells(v_ck) ELSE 0 END;
                -- the last chart bucket may cover less than bh
                v_cov := LEAST(v_bh, v_total_hours - b * v_bh);
                lob_add(CASE WHEN b > 0 THEN ',' END
                    || aas_tok(CASE WHEN v_cov > 0 THEN v_n2 / (360 * v_cov) ELSE 0 END));
            END LOOP;
            lob_add(NULL, TRUE);
            DBMS_OUTPUT.PUT_LINE(CASE WHEN c > 1 THEN ',' END || '[');
            put_clob_chunked(v_class_vals);
            DBMS_OUTPUT.PUT_LINE(']');
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('],"win":[');
        FOR c IN 1 .. v_cls.COUNT LOOP
            v_row := NULL;
            v_sum := 0;
            v_cnt := 0;
            FOR k IN REVERSE 0 .. ~weeks_back LOOP
                v_ck := TO_CHAR(k) || '|' || v_cls(c);
                v_aas := CASE WHEN v_wcells.EXISTS(v_ck) THEN v_wcells(v_ck) ELSE 0 END / (360 * ~win_hours);
                v_row := v_row || CASE WHEN k < ~weeks_back THEN ',' END || aas_tok(v_aas);
                v_wtot(k) := CASE WHEN v_wtot.EXISTS(k) THEN v_wtot(k) ELSE 0 END + v_aas;
                IF k = 0 THEN
                    v_cc(c) := v_aas;
                ELSIF INSTR(v_valid, '|' || k || '=Y|') > 0 THEN
                    v_sum := v_sum + v_aas;
                    v_cnt := v_cnt + 1;
                END IF;
            END LOOP;
            v_cm(c) := CASE WHEN v_cnt > 0 THEN v_sum / v_cnt END;
            DBMS_OUTPUT.PUT_LINE(CASE WHEN c > 1 THEN ',' END || '[' || v_row || ']');
        END LOOP;
        -- foreground sessions only (the DB time card's chart)
        DBMS_OUTPUT.PUT_LINE('],"winfg":[');
        FOR c IN 1 .. v_cls.COUNT LOOP
            v_row := NULL;
            FOR k IN REVERSE 0 .. ~weeks_back LOOP
                v_ck := TO_CHAR(k) || '|' || v_cls(c);
                v_row := v_row || CASE WHEN k < ~weeks_back THEN ',' END
                    || aas_tok(CASE WHEN v_wfcells.EXISTS(v_ck) THEN v_wfcells(v_ck) ELSE 0 END
                               / (360 * ~win_hours));
            END LOOP;
            DBMS_OUTPUT.PUT_LINE(CASE WHEN c > 1 THEN ',' END || '[' || v_row || ']');
        END LOOP;
        -- plan 041: each window's busiest minute, all sessions (ashx.pk, see
        -- the header): only a valid window inside the fine reach is known
        FOR k IN 0 .. ~weeks_back LOOP
            v_pj := ~weeks_back - k;
            IF v_total_n > 0 AND v_pj >= v_jmin
               AND NVL(INSTR(v_valid, '|' || k || '=Y|'), 0) > 0 THEN
                v_pa := GREATEST(ROUND(v_pj * ~step_hours * 60), v_mmin);
                v_pb := LEAST(ROUND((v_pj * ~step_hours + ~win_hours) * 60), v_mend);
                v_pbest := -1;
                v_pmin  := NULL;
                FOR mi IN v_pa .. v_pb - 1 LOOP
                    v_n2 := CASE WHEN v_fm.EXISTS(mi) THEN v_fm(mi) ELSE 0 END;
                    IF v_n2 > v_pbest THEN
                        v_pbest := v_n2;
                        v_pmin  := mi;
                    END IF;
                END LOOP;
                IF v_pmin IS NOT NULL THEN
                    v_pkv(k) := v_pbest / 6;
                    v_pkm(k) := v_pmin;
                END IF;
            END IF;
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('],"pk":[');
        v_row := NULL;
        FOR k IN REVERSE 0 .. ~weeks_back LOOP
            v_ptok := CASE WHEN k < ~weeks_back THEN ',' END || '[' || TO_CHAR(k) || ','
                || CASE WHEN v_pkv.EXISTS(k)
                        THEN aas_tok(v_pkv(k)) || ',"'
                             || TO_CHAR(v_range_start + v_pkm(k) / 1440, 'YYYY-MM-DD HH24:MI') || '"'
                        ELSE 'null,null' END || ']';
            IF LENGTH(v_row) + LENGTH(v_ptok) > 30000 THEN
                DBMS_OUTPUT.PUT_LINE(v_row);
                v_row := NULL;
            END IF;
            v_row := v_row || v_ptok;
        END LOOP;
        IF v_row IS NOT NULL THEN
            DBMS_OUTPUT.PUT_LINE(v_row);
        END IF;
        -- plan 042: the CPU capacity (ashx.cpu, see the header), oldest
        -- first, null = unknown; lines flushed under 30000 bytes
        DBMS_OUTPUT.PUT_LINE('],"cpu":{"n":[');
        FOR p IN 1 .. 2 LOOP
            IF p = 2 THEN
                DBMS_OUTPUT.PUT_LINE('],"used":[');
            END IF;
            v_row := NULL;
            FOR k IN REVERSE 0 .. ~weeks_back LOOP
                v_ptok := CASE WHEN k < ~weeks_back THEN ',' END
                    || CASE WHEN p = 1 AND v_cpn.EXISTS(k) THEN aas_tok(v_cpn(k))
                            WHEN p = 2 AND v_cpu.EXISTS(k) THEN aas_tok(v_cpu(k))
                            ELSE 'null' END;
                IF LENGTH(v_row) + LENGTH(v_ptok) > 30000 THEN
                    DBMS_OUTPUT.PUT_LINE(v_row);
                    v_row := NULL;
                END IF;
                v_row := v_row || v_ptok;
            END LOOP;
            IF v_row IS NOT NULL THEN
                DBMS_OUTPUT.PUT_LINE(v_row);
            END IF;
        END LOOP;
        -- the Current window's foreground ASH on CPU, only for a window
        -- whose every instance is valid (the DB CPU it is compared with)
        v_cash := NULL;
        IF v_total_n > 0 AND NVL(INSTR(v_valid, '|0=Y|'), 0) > 0 AND NOT v_cpw.EXISTS(0) THEN
            v_cash := CASE WHEN v_wfcells.EXISTS('0|CPU') THEN v_wfcells('0|CPU') ELSE 0 END
                      / (360 * ~win_hours);
        END IF;
        DBMS_OUTPUT.PUT_LINE('],"cur":{"n":'
            || CASE WHEN v_cpn.EXISTS(0) THEN aas_tok(v_cpn(0)) ELSE 'null' END
            || ',"used":' || CASE WHEN v_cpu.EXISTS(0) THEN aas_tok(v_cpu(0)) ELSE 'null' END
            || ',"pct":' || CASE WHEN v_cpn.EXISTS(0) AND v_cpu.EXISTS(0)
                                 THEN aas_tok(v_cpu(0) / v_cpn(0) * 100) ELSE 'null' END
            || ',"ash":' || CASE WHEN v_cash IS NOT NULL THEN aas_tok(v_cash) ELSE 'null' END
            || '}},');
        -- the 1-minute detail by wait class (the header)
        fine_head;
        FOR c IN 1 .. v_cls.COUNT LOOP
            IF c > 1 THEN DBMS_OUTPUT.PUT_LINE(','); END IF;
            fine_put(v_fc, v_cls(c));
        END LOOP;
        DBMS_OUTPUT.PUT_LINE(']}};</script>');

        -- the same BY WAIT EVENT (AWR_DATA.ashe, see the header): pick the
        -- top 14 by samples (ties: name ascending), biggest first
        DECLARE
            v_top  t_names;
            v_seen t_class_tab;
            v_best VARCHAR2(64);
            v_en   VARCHAR2(64);
            v_ns_ev PLS_INTEGER;
        BEGIN
            FOR p IN 1 .. 14 LOOP
                v_best := NULL;
                v_en := v_etot.FIRST;
                WHILE v_en IS NOT NULL LOOP
                    IF NOT v_seen.EXISTS(v_en)
                       AND (v_best IS NULL OR v_etot(v_en) > v_etot(v_best)
                            OR (v_etot(v_en) = v_etot(v_best) AND v_en < v_best)) THEN
                        v_best := v_en;
                    END IF;
                    v_en := v_etot.NEXT(v_en);
                END LOOP;
                EXIT WHEN v_best IS NULL;
                v_seen(v_best) := 1;
                v_top(p) := v_best;
            END LOOP;
            -- series count: the top events, plus "Other events" when any is left
            v_ns_ev := v_top.COUNT + CASE WHEN v_etot.COUNT > v_top.COUNT THEN 1 ELSE 0 END;
            DBMS_OUTPUT.PUT_LINE('<script>AWR_DATA.ashe={"t0":"'
                || TO_CHAR(v_range_start, 'YYYY-MM-DD HH24:MI') || '","end":"'
                || TO_CHAR(v_range_end, 'YYYY-MM-DD HH24:MI') || '","bh":' || hr_tok(v_bh)
                || ',"wh":' || hr_tok(~win_hours) || ',"classes":[');
            FOR e IN 1 .. v_ns_ev LOOP
                DBMS_OUTPUT.PUT_LINE(CASE WHEN e > 1 THEN ',' END || '"'
                    || CASE WHEN e <= v_top.COUNT THEN json_escape(v_top(e)) ELSE 'Other events' END || '"');
            END LOOP;
            -- ecls: each series' wait class, parallel to classes (CPU for
            -- CPU, null for Other events)
            v_row := NULL;
            FOR e IN 1 .. v_ns_ev LOOP
                v_row := v_row || CASE WHEN e > 1 THEN ',' END
                    || CASE WHEN e <= v_top.COUNT THEN '"' || json_escape(v_ecls(v_top(e))) || '"' ELSE 'null' END;
            END LOOP;
            DBMS_OUTPUT.PUT_LINE('],"ecls":[' || v_row);
            DBMS_OUTPUT.PUT_LINE('],"vals":[');
            FOR e IN 1 .. v_ns_ev LOOP
                DBMS_LOB.TRIM(v_class_vals, 0);
                FOR b IN 0 .. v_nc - 1 LOOP
                    v_n2 := 0;
                    IF e <= v_top.COUNT THEN
                        v_ck := TO_CHAR(b) || '|' || v_top(e);
                        IF v_eccells.EXISTS(v_ck) THEN v_n2 := v_eccells(v_ck); END IF;
                    ELSE
                        -- Other events: the bucket's total less the top events
                        FOR c IN 1 .. v_cls.COUNT LOOP
                            v_ck := TO_CHAR(b) || '|' || v_cls(c);
                            IF v_ccells.EXISTS(v_ck) THEN v_n2 := v_n2 + v_ccells(v_ck); END IF;
                        END LOOP;
                        FOR t IN 1 .. v_top.COUNT LOOP
                            v_ck := TO_CHAR(b) || '|' || v_top(t);
                            IF v_eccells.EXISTS(v_ck) THEN v_n2 := v_n2 - v_eccells(v_ck); END IF;
                        END LOOP;
                    END IF;
                    v_cov := LEAST(v_bh, v_total_hours - b * v_bh);
                    lob_add(CASE WHEN b > 0 THEN ',' END
                        || aas_tok(CASE WHEN v_cov > 0 THEN v_n2 / (360 * v_cov) ELSE 0 END));
                END LOOP;
                lob_add(NULL, TRUE);
                DBMS_OUTPUT.PUT_LINE(CASE WHEN e > 1 THEN ',' END || '[');
                put_clob_chunked(v_class_vals);
                DBMS_OUTPUT.PUT_LINE(']');
            END LOOP;
            DBMS_OUTPUT.PUT_LINE('],"win":[');
            FOR e IN 1 .. v_ns_ev LOOP
                v_row := NULL;
                FOR k IN REVERSE 0 .. ~weeks_back LOOP
                    v_n2 := 0;
                    IF e <= v_top.COUNT THEN
                        v_ck := TO_CHAR(k) || '|' || v_top(e);
                        IF v_ewcells.EXISTS(v_ck) THEN v_n2 := v_ewcells(v_ck); END IF;
                    ELSE
                        FOR c IN 1 .. v_cls.COUNT LOOP
                            v_ck := TO_CHAR(k) || '|' || v_cls(c);
                            IF v_wcells.EXISTS(v_ck) THEN v_n2 := v_n2 + v_wcells(v_ck); END IF;
                        END LOOP;
                        FOR t IN 1 .. v_top.COUNT LOOP
                            v_ck := TO_CHAR(k) || '|' || v_top(t);
                            IF v_ewcells.EXISTS(v_ck) THEN v_n2 := v_n2 - v_ewcells(v_ck); END IF;
                        END LOOP;
                    END IF;
                    v_row := v_row || CASE WHEN k < ~weeks_back THEN ',' END
                        || aas_tok(v_n2 / (360 * ~win_hours));
                END LOOP;
                DBMS_OUTPUT.PUT_LINE(CASE WHEN e > 1 THEN ',' END || '[' || v_row || ']');
            END LOOP;
            -- the 1-minute detail by wait event: "Other events" = the
            -- minute's total less the top events (integer samples, exact)
            IF v_ns_ev > v_top.COUNT THEN
                FOR s IN 1 .. v_ns LOOP
                    FOR mi IN v_sa(s) .. v_se(s) - 1 LOOP
                        v_n2 := 0;
                        FOR c IN 1 .. v_cls.COUNT LOOP
                            v_ck := TO_CHAR(mi) || '|' || v_cls(c);
                            IF v_fc.EXISTS(v_ck) THEN v_n2 := v_n2 + v_fc(v_ck); END IF;
                        END LOOP;
                        FOR t IN 1 .. v_top.COUNT LOOP
                            v_ck := TO_CHAR(mi) || '|' || v_top(t);
                            IF v_fe.EXISTS(v_ck) THEN v_n2 := v_n2 - v_fe(v_ck); END IF;
                        END LOOP;
                        IF v_n2 <> 0 THEN
                            v_ft(TO_CHAR(mi) || '|Other events') := v_n2;
                        END IF;
                    END LOOP;
                END LOOP;
            END IF;
            DBMS_OUTPUT.PUT_LINE('],');
            fine_head;
            FOR e IN 1 .. v_ns_ev LOOP
                IF e > 1 THEN DBMS_OUTPUT.PUT_LINE(','); END IF;
                IF e <= v_top.COUNT THEN
                    fine_put(v_fe, v_top(e));
                ELSE
                    fine_put(v_ft, 'Other events');
                END IF;
            END LOOP;
            DBMS_OUTPUT.PUT_LINE(']}};</script>');
        END;

        -- The Activity lane: one row of stacked columns (drawn client-side
        -- from ashx.win), the Current total printed, the gutter = total and
        -- the three largest classes vs the mean of the valid prior windows.
        IF v_total_n > 0 THEN
            v_sum := 0;
            v_cnt := 0;
            FOR k IN REVERSE 0 .. ~weeks_back LOOP
                v_tot := v_tot || CASE WHEN k < ~weeks_back THEN ',' END || wg_tok(v_wtot(k));
                IF k > 0 AND INSTR(v_valid, '|' || k || '=Y|') > 0 THEN
                    v_sum := v_sum + v_wtot(k);
                    v_cnt := v_cnt + 1;
                END IF;
            END LOOP;
            v_cur := v_wtot(0);
            v_mu  := CASE WHEN v_cnt > 0 THEN v_sum / v_cnt END;
            FOR c IN 1 .. v_cls.COUNT LOOP
                v_leg := v_leg || '<li><i class="sw" data-wc="' || DBMS_XMLGEN.CONVERT(v_cls(c))
                    || '"></i>' || DBMS_XMLGEN.CONVERT(v_cls(c)) || '</li>';
            END LOOP;
            v_gut := '<div class="g" role="cell" title="ASH active sessions, Current vs the mean of the '
                || 'valid prior windows; ASH is not scored"><div class="gl1">'
                || REPLACE(delta_span(v_cur, v_mu, NULL, 'Y'), 'class="d ', 'class="d d1 ')
                || '<span class="z">total</span></div>';
            -- the three classes with the most Current activity
            FOR n IN 1 .. LEAST(3, v_cls.COUNT) LOOP
                v_k := NULL;
                FOR c IN 1 .. v_cls.COUNT LOOP
                    IF (v_k IS NULL OR v_cc(c) > v_cc(v_k))
                       AND INSTR(v_gut, 'data-wc="' || DBMS_XMLGEN.CONVERT(v_cls(c)) || '"') = 0 THEN
                        v_k := c;
                    END IF;
                END LOOP;
                EXIT WHEN v_k IS NULL OR v_cc(v_k) <= 0;
                v_gut := v_gut || '<span class="d3"><i class="sw" data-wc="' || DBMS_XMLGEN.CONVERT(v_cls(v_k))
                    || '"></i>' || DBMS_XMLGEN.CONVERT(v_cls(v_k)) || ' '
                    || REGEXP_REPLACE(delta_span(v_cc(v_k), v_cm(v_k), NULL, 'Y'), '<[^>]+>', '') || '</span>';
            END LOOP;
            v_gut := v_gut || '</div>';
            v_row := '<div class="r ash" id="tl-activity" data-v="' || v_tot || '"'
                || ' data-name="Active sessions (ASH)" data-unit="AAS" role="row">'
                || '<div class="l" role="rowheader"><span class="nm">'
                || ent('Active sessions', 'activity', 'chart') || '</span>'
                || '<span class="sub">ASH, by wait class</span><ul class="leg">' || v_leg || '</ul>'
                || '<span class="axn" aria-hidden="true"></span></div>';
            FOR k IN REVERSE 0 .. ~weeks_back LOOP
                v_row := v_row || '<div class="c' || CASE WHEN k = 0 THEN ' cur' END || '" data-w="' || k
                    || '"><span class="v">' || fmt_num(v_wtot(k)) || '</span></div>';
            END LOOP;
            DBMS_OUTPUT.PUT_LINE(tl_open('activity') || v_row || v_gut || '</div>' || tl_close);
        END IF;
    END;

    DBMS_LOB.FREETEMPORARY(v_class_vals);
END;
/

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: 09_ash_timeline END -->'); END;
/

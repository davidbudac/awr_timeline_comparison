--
-- 04_waits_fg.sql
-- Foreground wait-event deltas from DBA_HIST_SYSTEM_EVENT.
-- The view stores CUMULATIVE counters per snapshot, so delta per window =
-- value_at_end_snap - value_at_begin_snap.  We filter out 'Idle' waits and
-- keep the top-N per window, plus one row per wait_class for the rollup.
-- Each group is rendered twice: total time waited (s) and average time
-- per wait (ms = time_waited_us / total_waits / 1000).
-- Read-only: no scratch table.
--

SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: 04_waits_fg BEGIN -->'); END;
/

DECLARE
    v_weeks_back NUMBER := ~weeks_back;
    v_top_n      NUMBER := ~top_n;
    v_header     VARCHAR2(32767);   -- one th (about 45 bytes) per window
    v_row        VARCHAR2(32767);
    v_seen_we    CLOB;              -- anchor_uniq memos (sql/lib/anchor_id.plsql)
    v_seen_wa    CLOB;
    v_us         NUMBER;
    v_us_s       VARCHAR2(64);
    v_ms         NUMBER;
    v_ms_s       VARCHAR2(64);
    v_rank_s     VARCHAR2(64);
    v_weeks_json VARCHAR2(4000);
    v_class_json CLOB;
    v_palette    VARCHAR2(400) :=
        '["#2563eb","#a855f7","#14b8a6","#f59e0b","#ef4444","#ec4899","#6366f1",' ||
        '"#84cc16","#f97316","#0ea5e9","#d946ef","#64748b"]';

    TYPE t_evt_rec IS RECORD (
        event_name      VARCHAR2(64),
        wait_class      VARCHAR2(64),
        cur_us          NUMBER,
        cur_ms          NUMBER,
        cur_rnk         NUMBER,
        mu_us           NUMBER,
        sd_us           NUMBER,
        n_us            NUMBER,
        mu_ms           NUMBER,
        sd_ms           NUMBER,
        n_ms            NUMBER,
        spark_vals      VARCHAR2(4000),
        spark_ms_vals   VARCHAR2(4000),
        week_us_vals    VARCHAR2(4000),
        week_ms_vals    VARCHAR2(4000),
        week_rnk_vals   VARCHAR2(4000)
    );
    TYPE t_evt_tab IS TABLE OF t_evt_rec;
    v_evts t_evt_tab;

    TYPE t_class_rec IS RECORD (
        wait_class    VARCHAR2(64),
        cur_us        NUMBER,
        mu_us         NUMBER,
        sd_us         NUMBER,
        n_us          NUMBER,
        week_vals     VARCHAR2(4000)
    );
    TYPE t_class_tab IS TABLE OF t_class_rec;
    v_classes t_class_tab;

    -- Materiality + table-wide shift (v1.5.0): the Current window's total
    -- non-idle wait time (share denominator for score_cells), and a
    -- pre-pass over the time table that detects a table-wide shift --
    -- >= 5 flagged rows whose % deltas sit within a narrow band (CV < 0.15),
    -- i.e. one throughput-style story, not N separate findings.
    v_tot_cur_us NUMBER;
    v_shift      VARCHAR2(1) := 'N';
    v_n_flag     PLS_INTEGER := 0;
    v_sum_pct    NUMBER := 0;
    v_sumsq_pct  NUMBER := 0;
    v_pct        NUMBER;
    v_mean_pct   NUMBER;
    v_sd_pct     NUMBER;
    v_share      NUMBER;
    v_cell       VARCHAR2(40);
    v_moved      PLS_INTEGER := 0;    -- Table A rows scored large / moderate (library row text)
    v_news       VARCHAR2(2000);      -- plan 040: the wait classes of those rows, as card ids
    v_ntok       VARCHAR2(100);
    -- The Timeline's event rows are in AAS per window: that window's
    -- seconds waited / its REAL snapshot span (valid_windows dur_sec, MAX
    -- over the instances), the divisor of 07's wait-class rows, so an
    -- event row never reads above its own class row when a span is longer
    -- than win_hours (test DB: 3846 s, the event read 8.60 AAS against its
    -- class card's 8.06).  v_span: week_offset -> span (s), valid windows
    -- only; v_aas: one row's prior AAS values.
    TYPE t_num_tab IS TABLE OF NUMBER INDEX BY PLS_INTEGER;
    v_span       t_num_tab;
    v_aas        t_num_tab;
    v_tl_csv     VARCHAR2(32767);
    v_a          NUMBER;
    v_a_n        PLS_INTEGER;
    v_a_mu       NUMBER;
    v_a_sd       NUMBER;
    v_k          PLS_INTEGER;

    -- include order: metric_policy first (lint 14 / 16), then fmt_num ->
    -- band_glyph -> score_cells (lint 13 / 17).
    @@sql/lib/metric_policy.plsql
    @@sql/lib/nth_csv.plsql
    @@sql/lib/fmt_num.plsql
    @@sql/lib/band_glyph.plsql
    @@sql/lib/score_cells.plsql
    @@sql/lib/is_essential.plsql
    @@sql/lib/anchor_id.plsql
    @@sql/lib/finding_cards.plsql
    @@sql/lib/off_label.plsql
    @@sql/lib/wingrid.plsql
    @@sql/lib/timeline.plsql
BEGIN
    DBMS_OUTPUT.PUT_LINE('<section id="waits-fg" class="vw in-s in-a lib lopen" style="--os:3"><h2>Foreground waits'
        || '<small class="h2sub">Where foreground sessions waited: top ' || v_top_n
        || ' events by time and by average wait, and the wait classes</small></h2>');

    DBMS_OUTPUT.PUT_LINE('<div class="chart-wrap chart-small" id="waits-fg-stack"></div>');

    SELECT '['
        || LISTAGG('"' || TO_CHAR(
               CAST(TO_TIMESTAMP('~target_end_resolved', 'YYYY-MM-DD HH24:MI:SS') AS DATE)
               - (~step_hours/24)*week_offset, '~period_axis_fmt', 'NLS_DATE_LANGUAGE=ENGLISH') || '"', ',')
               WITHIN GROUP (ORDER BY week_offset DESC)
        || ']'
    INTO   v_weeks_json
    FROM   (SELECT LEVEL - 1 AS week_offset FROM dual CONNECT BY LEVEL <= ~weeks_back + 1);

    v_class_json := NULL;
    FOR c IN (
        WITH
        @@sql/lib/windows_cte.sql
        ,
        wait_targets AS (
            @@~template_dir/wait_event_targets.sql
        ),
        pairs AS (
            SELECT w.week_offset, se.wait_class, se.snap_id, se.instance_number,
                   se.total_waits, se.time_waited_micro,
                   w.begin_snap_id, w.end_snap_id
            FROM   valid_windows w
            JOIN   dba_hist_system_event se
                ON se.dbid = w.dbid
               AND se.snap_id IN (w.begin_snap_id, w.end_snap_id)
               AND se.instance_number = w.instance_number
               AND se.wait_class <> 'Idle'
               AND ( EXISTS (SELECT 1 FROM wait_targets WHERE event_name = '*')
                     OR se.event_name IN (SELECT event_name FROM wait_targets) )
        ),
        bounds AS (
            SELECT week_offset, instance_number, wait_class,
                   SUM(CASE WHEN snap_id = begin_snap_id THEN time_waited_micro END) AS beg_us,
                   SUM(CASE WHEN snap_id = end_snap_id   THEN time_waited_micro END) AS end_us
            FROM   pairs
            GROUP BY week_offset, instance_number, wait_class
        ),
        class_deltas AS (
            SELECT week_offset, wait_class,
                   SUM(NVL(end_us, 0) - NVL(beg_us, 0)) AS time_waited_us
            FROM   bounds
            GROUP BY week_offset, wait_class
        ),
        all_weeks AS (
            SELECT LEVEL - 1 AS week_offset FROM dual CONNECT BY LEVEL <= ~weeks_back + 1
        ),
        classes AS (
            SELECT DISTINCT wait_class FROM class_deltas WHERE time_waited_us > 0
        ),
        grid AS (
            SELECT c.wait_class, w.week_offset, cd.time_waited_us
            FROM   classes c
            CROSS JOIN all_weeks w
            LEFT JOIN class_deltas cd
                   ON cd.wait_class = c.wait_class AND cd.week_offset = w.week_offset
        )
        SELECT wait_class,
               MAX(CASE WHEN week_offset = 0 THEN time_waited_us END) AS cur_us,
               LISTAGG(
                   CASE WHEN time_waited_us IS NULL THEN 'null'
                        ELSE TO_CHAR(time_waited_us/1e6, 'FM99999999990D000000',
                                     'NLS_NUMERIC_CHARACTERS=''.,''')
                   END, ','
               ) WITHIN GROUP (ORDER BY week_offset DESC) AS vals_csv
        FROM   grid
        GROUP BY wait_class
        HAVING SUM(NVL(time_waited_us, 0)) > 0
        ORDER BY MAX(CASE WHEN week_offset = 0 THEN time_waited_us END) DESC NULLS LAST,
                 wait_class
    ) LOOP
        v_class_json := CASE WHEN v_class_json IS NULL THEN '' ELSE v_class_json || ',' END
            || '{"name":"' || REPLACE(c.wait_class, '"', '\"')
            || '","vals":[' || c.vals_csv || ']}';
    END LOOP;

    DBMS_OUTPUT.PUT_LINE('<script>');
    DBMS_OUTPUT.PUT_LINE('(function(){');
    DBMS_OUTPUT.PUT_LINE('AWR_DATA.waitsFg = {weeks:' || v_weeks_json
        || ',classes:[' || NVL(v_class_json, '') || ']};');
    DBMS_OUTPUT.PUT_LINE('if(!window.echarts) return;');
    DBMS_OUTPUT.PUT_LINE('var el=document.getElementById("waits-fg-stack"); if(!el) return;');
    DBMS_OUTPUT.PUT_LINE('var d=AWR_DATA.waitsFg, palette=' || v_palette || ';');
    DBMS_OUTPUT.PUT_LINE('var cs=getComputedStyle(document.body);');
    DBMS_OUTPUT.PUT_LINE('var fg=cs.getPropertyValue("--fg").trim()||"#333";');
    DBMS_OUTPUT.PUT_LINE('var mu=cs.getPropertyValue("--muted").trim()||"#888";');
    DBMS_OUTPUT.PUT_LINE('var gr=cs.getPropertyValue("--border").trim()||"#e0e0e0";');
    DBMS_OUTPUT.PUT_LINE('var chart=echarts.init(el);');
    DBMS_OUTPUT.PUT_LINE('chart.setOption({');
    DBMS_OUTPUT.PUT_LINE('  tooltip:{trigger:"axis",axisPointer:{type:"shadow"},valueFormatter:function(v){return v==null?"\u2014":(+v).toFixed(2)+"s";}},');
    DBMS_OUTPUT.PUT_LINE('  legend:{bottom:0,textStyle:{color:fg,fontSize:11},itemWidth:12,itemHeight:8},');
    DBMS_OUTPUT.PUT_LINE('  grid:{left:60,right:16,top:10,bottom:42,containLabel:true},');
    DBMS_OUTPUT.PUT_LINE('  xAxis:{type:"value",axisLabel:{color:mu,formatter:"{value}s"},splitLine:{lineStyle:{color:gr}}},');
    DBMS_OUTPUT.PUT_LINE('  yAxis:{type:"category",data:d.weeks,axisLabel:{color:fg,fontWeight:600}},');
    -- B7: color each wait_class series from the shared AWR_WAIT_COLORS map
    -- (sql/lib/js_wait_colors.plsql), falling back to the positional palette
    -- for any class not in that map -- same idiom as sections 09/10, so
    -- colors match the ASH/DB-time charts. Legend follows automatically.
    DBMS_OUTPUT.PUT_LINE('  series:d.classes.map(function(c,i){var color=(window.AWR_WAIT_COLORS||{})[c.name]||palette[i%palette.length];return {name:c.name,type:"bar",stack:"total",barWidth:"55%",emphasis:{focus:"series"},itemStyle:{color:color},data:c.vals.map(function(v){return v==null?0:v;})};})');
    DBMS_OUTPUT.PUT_LINE('});');
    DBMS_OUTPUT.PUT_LINE('new ResizeObserver(function(){chart.resize();}).observe(el);');
    -- Re-apply axis/legend colors from the CSS vars when the theme flips (F14).
    DBMS_OUTPUT.PUT_LINE('document.addEventListener("awr:theme",function(){var c2=getComputedStyle(document.body),fg2=c2.getPropertyValue("--fg").trim()||"#333",mu2=c2.getPropertyValue("--muted").trim()||"#888",gr2=c2.getPropertyValue("--border").trim()||"#e0e0e0";');
    DBMS_OUTPUT.PUT_LINE('chart.setOption({legend:{textStyle:{color:fg2}},xAxis:{axisLabel:{color:mu2},splitLine:{lineStyle:{color:gr2}}},yAxis:{axisLabel:{color:fg2}}});});');
    -- X2: highlight the bar for the window clicked/selected elsewhere on the
    -- page. d.weeks is ordered oldest..current (week_offset v_weeks_back..0),
    -- so window offset w maps to array index (n-1-w); e.detail.w===null clears.
    DBMS_OUTPUT.PUT_LINE('document.addEventListener("awr:window",function(e){');
    DBMS_OUTPUT.PUT_LINE('  var w=e.detail?e.detail.w:null, n=d.weeks.length;');
    DBMS_OUTPUT.PUT_LINE('  chart.dispatchAction({type:"downplay"});');
    DBMS_OUTPUT.PUT_LINE('  if(w===null||w===undefined||!n) return;');
    DBMS_OUTPUT.PUT_LINE('  chart.dispatchAction({type:"highlight",dataIndex:n-1-w});');
    DBMS_OUTPUT.PUT_LINE('});');
    DBMS_OUTPUT.PUT_LINE('})();');
    DBMS_OUTPUT.PUT_LINE('</script>');

    -- ===============================================================
    -- Top-N events: collect once, render two tables (s) and (ms/wait)
    -- ===============================================================
    WITH
    @@sql/lib/windows_cte.sql
    ,
    wait_targets AS (
        @@~template_dir/wait_event_targets.sql
    ),
    pairs AS (
        SELECT w.week_offset, se.event_name, se.wait_class,
               se.snap_id, se.instance_number,
               se.total_waits, se.time_waited_micro,
               w.begin_snap_id, w.end_snap_id
        FROM   valid_windows w
        JOIN   dba_hist_system_event se
            ON se.dbid = w.dbid
           AND se.snap_id IN (w.begin_snap_id, w.end_snap_id)
           AND se.instance_number = w.instance_number
           AND se.wait_class <> 'Idle'
           AND ( EXISTS (SELECT 1 FROM wait_targets WHERE event_name = '*')
                 OR se.event_name IN (SELECT event_name FROM wait_targets) )
    ),
    bounds AS (
        SELECT week_offset, instance_number, event_name, wait_class,
               SUM(CASE WHEN snap_id = begin_snap_id THEN total_waits END)       AS beg_waits,
               SUM(CASE WHEN snap_id = end_snap_id   THEN total_waits END)       AS end_waits,
               SUM(CASE WHEN snap_id = begin_snap_id THEN time_waited_micro END) AS beg_us,
               SUM(CASE WHEN snap_id = end_snap_id   THEN time_waited_micro END) AS end_us
        FROM   pairs
        GROUP BY week_offset, instance_number, event_name, wait_class
    ),
    deltas AS (
        SELECT week_offset, event_name, wait_class,
               SUM(NVL(end_waits, 0) - NVL(beg_waits, 0)) AS total_waits,
               SUM(NVL(end_us,    0) - NVL(beg_us,    0)) AS time_waited_us
        FROM   bounds
        GROUP BY week_offset, event_name, wait_class
    ),
    ranked AS (
        SELECT d.*,
               RANK() OVER (PARTITION BY week_offset ORDER BY time_waited_us DESC) AS rnk
        FROM   deltas d
        WHERE  time_waited_us > 0
    ),
    top_n_events AS (
        SELECT week_offset, event_name, wait_class, total_waits, time_waited_us, rnk
        FROM   ranked
        WHERE  rnk <= (SELECT top_n FROM run_params)
    ),
    all_weeks AS (
        SELECT LEVEL - 1 AS week_offset FROM dual CONNECT BY LEVEL <= ~weeks_back + 1
    ),
    events AS (
        SELECT DISTINCT event_name, wait_class FROM top_n_events
    ),
    grid AS (
        -- Measures (time_waited_us, total_waits) come from `deltas` (FULL
        -- history) so a prior window where the event ranked below top_n still
        -- contributes to the mu/sd/n baseline -- otherwise a newly-spiking
        -- event gets n=0 priors and renders "insufficient history" instead of
        -- the crit/warn finding this report exists to surface (F1). `rnk` stays
        -- from top_n_events: NULL below the cutoff is correct for the rank CSV.
        SELECT e.event_name, e.wait_class, w.week_offset,
               d.time_waited_us, d.total_waits, t.rnk
        FROM   events e
        CROSS JOIN all_weeks w
        LEFT JOIN deltas d
               ON d.event_name = e.event_name AND d.week_offset = w.week_offset
        LEFT JOIN top_n_events t
               ON t.event_name = e.event_name AND t.week_offset = w.week_offset
    )
    SELECT event_name,
           MAX(wait_class) AS wait_class,
           MAX(CASE WHEN week_offset = 0 THEN time_waited_us END) AS cur_us,
           MAX(CASE WHEN week_offset = 0
                     AND NVL(total_waits, 0) > 0
                     THEN time_waited_us / total_waits / 1000 END) AS cur_ms,
           MAX(CASE WHEN week_offset = 0 THEN rnk END) AS cur_rnk,
           -- Prior-window stats for the scoring mechanism mirroring
           -- sql/07_summary.sql. Two-step: time waited (us) baseline for
           -- the (s) table, avg-per-wait (ms) baseline for the (ms) table.
           -- Units are passed through raw -- z and pct are unit-invariant.
           AVG(CASE WHEN week_offset > 0 THEN time_waited_us END)    AS mu_us,
           STDDEV(CASE WHEN week_offset > 0 THEN time_waited_us END) AS sd_us,
           COUNT(CASE WHEN week_offset > 0 AND time_waited_us IS NOT NULL
                      THEN 1 END)                                     AS n_us,
           AVG(CASE WHEN week_offset > 0 AND NVL(total_waits, 0) > 0
                    THEN time_waited_us / total_waits / 1000 END)    AS mu_ms,
           STDDEV(CASE WHEN week_offset > 0 AND NVL(total_waits, 0) > 0
                       THEN time_waited_us / total_waits / 1000 END) AS sd_ms,
           COUNT(CASE WHEN week_offset > 0 AND NVL(total_waits, 0) > 0
                       AND time_waited_us IS NOT NULL
                      THEN 1 END)                                     AS n_ms,
           -- ','||token + SUBSTR: LISTAGG drops NULL measures (and their
           -- delimiter), which would left-compact the CSV and misalign the
           -- positional slots; ','||NULL = ',' keeps the empty slot.
           SUBSTR(LISTAGG(',' || TO_CHAR(time_waited_us/1e6, 'FM99999999990D000000',
                                         'NLS_NUMERIC_CHARACTERS=''.,'''))
               WITHIN GROUP (ORDER BY week_offset DESC), 2) AS spark_vals,
           SUBSTR(LISTAGG(',' || CASE WHEN NVL(total_waits, 0) = 0 THEN NULL
                        ELSE TO_CHAR(time_waited_us/total_waits/1000,
                                     'FM99999999990D000000',
                                     'NLS_NUMERIC_CHARACTERS=''.,''') END)
               WITHIN GROUP (ORDER BY week_offset DESC), 2) AS spark_ms_vals,
           SUBSTR(LISTAGG(',' || TO_CHAR(time_waited_us/1e6, 'FM99999999990D000000',
                                         'NLS_NUMERIC_CHARACTERS=''.,'''))
               WITHIN GROUP (ORDER BY week_offset ASC), 2) AS week_us_vals,
           SUBSTR(LISTAGG(',' || CASE WHEN NVL(total_waits, 0) = 0 THEN NULL
                        ELSE TO_CHAR(time_waited_us/total_waits/1000,
                                     'FM99999999990D000000',
                                     'NLS_NUMERIC_CHARACTERS=''.,''') END)
               WITHIN GROUP (ORDER BY week_offset ASC), 2) AS week_ms_vals,
           SUBSTR(LISTAGG(',' || TO_CHAR(rnk))
               WITHIN GROUP (ORDER BY week_offset ASC), 2) AS week_rnk_vals
    BULK COLLECT INTO v_evts
    FROM   grid
    GROUP BY event_name
    ORDER BY
        CASE WHEN MAX(CASE WHEN week_offset = 0 THEN rnk END) IS NULL THEN 1 ELSE 0 END,
        MAX(CASE WHEN week_offset = 0 THEN rnk END) NULLS LAST,
        MAX(time_waited_us) DESC;

    -- Current window's total non-idle foreground wait (materiality share).
    SELECT SUM(NVL(end_us, 0) - NVL(beg_us, 0))
    INTO   v_tot_cur_us
    FROM (
        WITH
        @@sql/lib/windows_cte.sql
        ,
        wait_targets AS (
            @@~template_dir/wait_event_targets.sql
        ),
        pairs AS (
            SELECT se.event_name, se.instance_number, se.snap_id, se.time_waited_micro,
                   w.begin_snap_id, w.end_snap_id
            FROM   valid_windows w
            JOIN   dba_hist_system_event se
                ON se.dbid = w.dbid
               AND se.snap_id IN (w.begin_snap_id, w.end_snap_id)
               AND se.instance_number = w.instance_number
               AND se.wait_class <> 'Idle'
               AND ( EXISTS (SELECT 1 FROM wait_targets WHERE event_name = '*')
                     OR se.event_name IN (SELECT event_name FROM wait_targets) )
            WHERE  w.week_offset = 0
        )
        SELECT SUM(CASE WHEN snap_id = begin_snap_id THEN time_waited_micro END) AS beg_us,
               SUM(CASE WHEN snap_id = end_snap_id   THEN time_waited_micro END) AS end_us
        FROM   pairs
        GROUP BY instance_number, event_name
    );

    -- Pre-pass for the table-wide-shift note (time table only).
    FOR i IN 1 .. NVL(v_evts.COUNT, 0) LOOP
        v_share := CASE WHEN v_tot_cur_us > 0 THEN v_evts(i).cur_us / v_tot_cur_us END;
        IF score_bucket(v_evts(i).cur_us, v_evts(i).mu_us, v_evts(i).sd_us,
                        v_evts(i).n_us, v_share, 'WAIT',
                        v_evts(i).event_name, v_evts(i).wait_class) IN ('large', 'moderate')
           AND v_evts(i).mu_us <> 0 THEN
            v_pct := (v_evts(i).cur_us - v_evts(i).mu_us) / ABS(v_evts(i).mu_us) * 100;
            v_n_flag    := v_n_flag + 1;
            v_sum_pct   := v_sum_pct + v_pct;
            v_sumsq_pct := v_sumsq_pct + v_pct * v_pct;
        END IF;
    END LOOP;
    IF v_n_flag >= 5 THEN
        v_mean_pct := v_sum_pct / v_n_flag;
        v_sd_pct   := SQRT(GREATEST(v_sumsq_pct / v_n_flag - v_mean_pct * v_mean_pct, 0));
        IF v_mean_pct <> 0 AND v_sd_pct / ABS(v_mean_pct) < 0.15 THEN
            v_shift := 'Y';
        END IF;
    END IF;

    IF NVL(v_evts.COUNT, 0) = 0 THEN
        DBMS_OUTPUT.PUT_LINE('<p style="color:var(--muted)">No foreground wait activity in '
            || 'DBA_HIST_SYSTEM_EVENT for any valid window. Try a wider <code>win_hours</code>, more <code>weeks_back</code>, or a busier <code>target_end</code>.</p>');
    END IF;

    -- Table A: total time waited (s)
    DBMS_OUTPUT.PUT_LINE('<h3>Top ' || v_top_n || ' events &mdash; time waited (s)</h3>');
    IF v_shift = 'Y' THEN
        DBMS_OUTPUT.PUT_LINE('<p class="shift-note"><b>Table-wide shift:</b> '
            || v_n_flag || ' of ' || v_evts.COUNT || ' events moved together ('
            || CASE WHEN v_mean_pct >= 0 THEN '&#9650; ' ELSE '&#9660; ' END
            || TO_CHAR(ABS(v_mean_pct), 'FM99990') || '% &plusmn; '
            || TO_CHAR(v_sd_pct, 'FM99990') || ' points) &mdash; one throughput-style change, '
            || 'not ' || v_n_flag || ' separate findings. Large rows are demoted to moderate.</p>');
    END IF;
    -- v1.6.0 column order: Current, the band cells (score_cells), trend,
    -- then the prior windows as plain values.
    v_header := '<thead><tr><th>Event</th><th class="num" data-w="0">Current (s)</th>'
        || band_head || '<th class="trend">Trend</th>';
    FOR k IN 1 .. v_weeks_back LOOP
        v_header := v_header || '<th class="num" data-w="' || k || '">&minus;'
            || off_label(k) || ' (s)</th>';
    END LOOP;
    v_header := v_header || '</tr></thead>';
    DBMS_OUTPUT.PUT_LINE('<table id="waits-fg-time">' || v_header || '<tbody>');

    FOR i IN 1 .. NVL(v_evts.COUNT, 0) LOOP
        v_row := '<tr id="' || anchor_uniq(anchor_id('we', v_evts(i).event_name), v_evts(i).event_name, v_seen_we)
            || '" data-imp="' || is_essential('WAIT', v_evts(i).event_name) || '">'
            || '<td>' || DBMS_XMLGEN.CONVERT(v_evts(i).event_name) || '</td>'
            || '<td class="num" data-w="0"' || fmt_num_title(v_evts(i).cur_us/1e6) || '><b>' ||
                fmt_num(v_evts(i).cur_us/1e6)
            || CASE WHEN v_evts(i).cur_rnk IS NOT NULL
                    THEN ' <span class="badge info">#' || v_evts(i).cur_rnk || '</span>' ELSE '' END
            || '</b></td>';
        -- score in seconds (the display unit of the Normal-range text; the
        -- bucket is unit-invariant, the wait floor is the share)
        v_share := CASE WHEN v_tot_cur_us > 0 THEN v_evts(i).cur_us / v_tot_cur_us END;
        v_row := v_row || score_cells(v_evts(i).cur_us/1e6,
                                       v_evts(i).mu_us/1e6,
                                       v_evts(i).sd_us/1e6,
                                       v_evts(i).n_us,
                                       v_share, 'WAIT', v_evts(i).event_name,
                                       v_evts(i).wait_class, v_shift)
            || '<td class="trend" data-spark="' || NVL(v_evts(i).spark_vals, '')
            || '" data-spark-title="' || DBMS_XMLGEN.CONVERT(v_evts(i).event_name) || '"></td>';

        FOR k IN 1 .. v_weeks_back LOOP
            v_us_s   := nth_csv(v_evts(i).week_us_vals,  k + 1);
            v_rank_s := nth_csv(v_evts(i).week_rnk_vals, k + 1);
            IF v_us_s IS NULL OR v_us_s = '' THEN
                v_row := v_row || '<td class="num" data-w="' || k || '">&mdash;';
            ELSE
                v_us := TO_NUMBER(v_us_s, 'FM99999999990D000000',
                                  'NLS_NUMERIC_CHARACTERS=''.,''');
                v_row := v_row || '<td class="num" data-w="' || k || '">'
                      || fmt_num(v_us);
            END IF;
            IF v_rank_s IS NOT NULL THEN
                v_row := v_row || ' <span class="badge skip">#' || v_rank_s || '</span>';
            END IF;
            v_row := v_row || '</td>';
        END LOOP;
        v_row := v_row || '</tr>';
        DBMS_OUTPUT.PUT_LINE(v_row);
    END LOOP;
    DBMS_OUTPUT.PUT_LINE('</tbody></table>');

    -- v1.6.0 Timeline: the "Waits" lane's event rows, from the same
    -- collection as Table A, in its order; rows past the 10th fold under
    -- "+ Show N more events" (at most 16).  Id tl-we-<event>, the label
    -- links to the Table A row (sql/lib/timeline.plsql).
    -- Values: AAS per window = the window's seconds waited (Table A's
    -- per-window slots, so a skipped window stays an empty slot) / that
    -- window's real span (v_span, below), as 07's wait-class rows; data-mu
    -- / data-sd = AVG / STDDEV (sample; 0 for one value) of the prior
    -- windows' AAS values, so the normal zone and the sort agree with the
    -- bars.  The severity (data-sev) and the gutter's Delta / z / band are
    -- Table A's, scored on seconds: the gutter always agrees with the
    -- severity dot and with the table row the label links to.  When the
    -- windows' spans differ (a snapshot late at an edge), that Delta / z
    -- can differ by a few % from one computed on the AAS bars; with equal
    -- spans the two are identical.
    IF NVL(v_evts.COUNT, 0) > 0 THEN
        FOR r_sp IN (
            WITH
            @@sql/lib/windows_cte.sql
            SELECT week_offset, MAX(dur_sec) AS dur_sec
            FROM   valid_windows
            GROUP BY week_offset
        ) LOOP
            v_span(r_sp.week_offset) := r_sp.dur_sec;
        END LOOP;
    END IF;
    FOR i IN 1 .. LEAST(NVL(v_evts.COUNT, 0), 16) LOOP
        v_share := CASE WHEN v_tot_cur_us > 0 THEN v_evts(i).cur_us / v_tot_cur_us END;
        v_cell  := score_bucket(v_evts(i).cur_us / 1e6, v_evts(i).mu_us / 1e6, v_evts(i).sd_us / 1e6, v_evts(i).n_us,
                                v_share, 'WAIT', v_evts(i).event_name, v_evts(i).wait_class, v_shift);
        -- the row's AAS CSV, oldest first (tl_csv's slots), and the prior
        -- windows' mean / sample sd
        v_tl_csv := NULL;
        v_aas.DELETE;
        v_a_n  := 0;
        v_a_mu := 0;
        FOR k IN REVERSE 0 .. v_weeks_back LOOP
            v_a := tl_val(v_evts(i).spark_vals, k);
            IF v_a IS NOT NULL AND v_span.EXISTS(k) THEN
                v_a := CASE WHEN v_span(k) > 0 THEN v_a / v_span(k) END;
            ELSE
                v_a := NULL;
            END IF;
            v_tl_csv := v_tl_csv || CASE WHEN k < v_weeks_back THEN ',' END || wg_tok(v_a);
            IF k > 0 AND v_a IS NOT NULL THEN
                v_aas(k) := v_a;
                v_a_n    := v_a_n + 1;
                v_a_mu   := v_a_mu + v_a;
            END IF;
        END LOOP;
        IF v_a_n = 0 THEN
            v_a_mu := NULL;
            v_a_sd := NULL;
        ELSE
            v_a_mu := v_a_mu / v_a_n;
            v_a_sd := 0;
            IF v_a_n > 1 THEN
                v_k := v_aas.FIRST;
                WHILE v_k IS NOT NULL LOOP
                    v_a_sd := v_a_sd + (v_aas(v_k) - v_a_mu) * (v_aas(v_k) - v_a_mu);
                    v_k    := v_aas.NEXT(v_k);
                END LOOP;
                v_a_sd := SQRT(v_a_sd / (v_a_n - 1));
            END IF;
        END IF;
        DBMS_OUTPUT.PUT_LINE(CASE WHEN i = 1 THEN tl_open('waits') END
            || tl_bars(v_tl_csv, v_a_mu, v_a_sd, v_cell,
                       tl_lab(ent(DBMS_XMLGEN.CONVERT(v_evts(i).event_name), anchor_uniq(anchor_id('we', v_evts(i).event_name), v_evts(i).event_name, v_seen_we), 'event'),
                              DBMS_XMLGEN.CONVERT(v_evts(i).wait_class) || ', AAS', NULL, v_evts(i).wait_class),
                       tl_gut(v_evts(i).cur_us / 1e6, v_evts(i).mu_us / 1e6,
                              v_evts(i).sd_us / 1e6, v_cell),
                       'tl-' || anchor_uniq(anchor_id('we', v_evts(i).event_name), v_evts(i).event_name, v_seen_we),
                       'w' || CASE WHEN i > 10 THEN ' more' END,
                       DBMS_XMLGEN.CONVERT(v_evts(i).event_name), 'AAS')
            || CASE WHEN i = LEAST(v_evts.COUNT, 16) THEN tl_close END);
    END LOOP;

    -- the evidence library's count: Table A rows that moved
    FOR i IN 1 .. NVL(v_evts.COUNT, 0) LOOP
        v_share := CASE WHEN v_tot_cur_us > 0 THEN v_evts(i).cur_us / v_tot_cur_us END;
        IF score_bucket(v_evts(i).cur_us / 1e6, v_evts(i).mu_us / 1e6, v_evts(i).sd_us / 1e6, v_evts(i).n_us,
                        v_share, 'WAIT', v_evts(i).event_name, v_evts(i).wait_class, v_shift)
           IN ('large', 'moderate') THEN
            v_moved := v_moved + 1;
            -- plan 040: the library row starts open only when one of these
            -- classes has no finding card (chrome libNews, sql/00_params.sql)
            v_ntok := 'card:' || card_id(card_group('WAIT:' || v_evts(i).wait_class));
            IF INSTR(' ' || v_news || ' ', ' ' || v_ntok || ' ') = 0 AND NVL(LENGTH(v_news), 0) < 1800 THEN
                v_news := TRIM(v_news || ' ' || v_ntok);
            END IF;
        END IF;
    END LOOP;

    -- Table B: avg time per wait (ms)
    DBMS_OUTPUT.PUT_LINE('<h3>Top ' || v_top_n || ' events &mdash; avg time per wait (ms)</h3>');
    v_header := '<thead><tr><th>Event</th><th class="num" data-w="0">Current (ms)</th>'
        || band_head || '<th class="trend">Trend</th>';
    FOR k IN 1 .. v_weeks_back LOOP
        v_header := v_header || '<th class="num" data-w="' || k || '">&minus;'
            || off_label(k) || ' (ms)</th>';
    END LOOP;
    v_header := v_header || '</tr></thead>';
    DBMS_OUTPUT.PUT_LINE('<table id="waits-fg-avg">' || v_header || '<tbody>');

    FOR i IN 1 .. NVL(v_evts.COUNT, 0) LOOP
        v_row := '<tr id="' || anchor_uniq(anchor_id('wa', v_evts(i).event_name), v_evts(i).event_name, v_seen_wa)
            || '" data-imp="' || is_essential('WAIT', v_evts(i).event_name) || '">'
            || '<td>' || DBMS_XMLGEN.CONVERT(v_evts(i).event_name) || '</td>'
            || '<td class="num" data-w="0"' || fmt_num_title(v_evts(i).cur_ms) || '><b>'
            || fmt_num(v_evts(i).cur_ms)
            || '</b></td>'
            || score_cells(v_evts(i).cur_ms,
                           v_evts(i).mu_ms,
                           v_evts(i).sd_ms,
                           v_evts(i).n_ms,
                           NULL, 'WAIT', v_evts(i).event_name,
                           v_evts(i).wait_class)
            || '<td class="trend" data-spark="' || NVL(v_evts(i).spark_ms_vals, '')
            || '" data-spark-title="' || DBMS_XMLGEN.CONVERT(v_evts(i).event_name) || '"></td>';

        FOR k IN 1 .. v_weeks_back LOOP
            v_ms_s := nth_csv(v_evts(i).week_ms_vals, k + 1);
            IF v_ms_s IS NULL OR v_ms_s = '' THEN
                v_row := v_row || '<td class="num" data-w="' || k || '">&mdash;</td>';
            ELSE
                v_ms := TO_NUMBER(v_ms_s, 'FM99999999990D000000',
                                  'NLS_NUMERIC_CHARACTERS=''.,''');
                v_row := v_row || '<td class="num" data-w="' || k || '">'
                      || fmt_num(v_ms) || '</td>';
            END IF;
        END LOOP;
        v_row := v_row || '</tr>';
        DBMS_OUTPUT.PUT_LINE(v_row);
    END LOOP;
    DBMS_OUTPUT.PUT_LINE('</tbody></table>');

    -- ===============================================================
    -- Wait-class rollup: collect once, render two tables
    -- ===============================================================
    WITH
    @@sql/lib/windows_cte.sql
    ,
    wait_targets AS (
        @@~template_dir/wait_event_targets.sql
    ),
    pairs AS (
        SELECT w.week_offset, se.wait_class,
               se.snap_id, se.instance_number,
               se.total_waits, se.time_waited_micro,
               w.begin_snap_id, w.end_snap_id
        FROM   valid_windows w
        JOIN   dba_hist_system_event se
            ON se.dbid = w.dbid
           AND se.snap_id IN (w.begin_snap_id, w.end_snap_id)
           AND se.instance_number = w.instance_number
           AND se.wait_class <> 'Idle'
           -- Honor the template wait filter so the class rollup sums the same
           -- curated events as the per-event tables and section 07's class
           -- findings (F6).  Under comprehensive the '*' sentinel matches all,
           -- so this is byte-identical.
           AND ( EXISTS (SELECT 1 FROM wait_targets WHERE event_name = '*')
                 OR se.event_name IN (SELECT event_name FROM wait_targets) )
    ),
    bounds AS (
        SELECT week_offset, instance_number, wait_class,
               SUM(CASE WHEN snap_id = begin_snap_id THEN total_waits END)       AS beg_waits,
               SUM(CASE WHEN snap_id = end_snap_id   THEN total_waits END)       AS end_waits,
               SUM(CASE WHEN snap_id = begin_snap_id THEN time_waited_micro END) AS beg_us,
               SUM(CASE WHEN snap_id = end_snap_id   THEN time_waited_micro END) AS end_us
        FROM   pairs
        GROUP BY week_offset, instance_number, wait_class
    ),
    class_deltas AS (
        SELECT week_offset, wait_class,
               SUM(NVL(end_waits, 0) - NVL(beg_waits, 0)) AS total_waits,
               SUM(NVL(end_us,    0) - NVL(beg_us,    0)) AS time_waited_us
        FROM   bounds
        GROUP BY week_offset, wait_class
        HAVING SUM(NVL(end_us, 0) - NVL(beg_us, 0)) > 0
    ),
    all_weeks AS (
        SELECT LEVEL - 1 AS week_offset FROM dual CONNECT BY LEVEL <= ~weeks_back + 1
    ),
    classes AS (
        SELECT DISTINCT wait_class FROM class_deltas
    ),
    grid AS (
        SELECT c.wait_class, w.week_offset, cd.time_waited_us, cd.total_waits
        FROM   classes c
        CROSS JOIN all_weeks w
        LEFT JOIN class_deltas cd
               ON cd.wait_class = c.wait_class AND cd.week_offset = w.week_offset
    )
    SELECT wait_class,
           MAX(CASE WHEN week_offset = 0 THEN time_waited_us END) AS cur_us,
           AVG(CASE WHEN week_offset > 0 THEN time_waited_us END)    AS mu_us,
           STDDEV(CASE WHEN week_offset > 0 THEN time_waited_us END) AS sd_us,
           COUNT(CASE WHEN week_offset > 0 AND time_waited_us IS NOT NULL
                      THEN 1 END)                                     AS n_us,
           -- ','||token + SUBSTR: keeps empty slots (LISTAGG drops NULL
           -- measures; see the event query above).
           SUBSTR(LISTAGG(',' || TO_CHAR(time_waited_us/1e6, 'FM99999999990D000000',
                                         'NLS_NUMERIC_CHARACTERS=''.,'''))
               WITHIN GROUP (ORDER BY week_offset ASC), 2) AS week_vals
    BULK COLLECT INTO v_classes
    FROM   grid
    GROUP BY wait_class
    ORDER BY MAX(CASE WHEN week_offset = 0 THEN time_waited_us END) DESC NULLS LAST;

    DBMS_OUTPUT.PUT_LINE('<h3>Wait-class rollup &mdash; time waited (s)</h3>');
    v_header := '<thead><tr><th>Wait class</th><th class="num" data-w="0">Current (s)</th>'
        || band_head;
    FOR k IN 1 .. v_weeks_back LOOP
        v_header := v_header || '<th class="num" data-w="' || k || '">&minus;'
            || off_label(k) || ' (s)</th>';
    END LOOP;
    v_header := v_header || '</tr></thead>';
    DBMS_OUTPUT.PUT_LINE('<table id="waits-fg-class">' || v_header || '<tbody>');

    FOR i IN 1 .. NVL(v_classes.COUNT, 0) LOOP
        v_share := CASE WHEN v_tot_cur_us > 0 THEN v_classes(i).cur_us / v_tot_cur_us END;
        v_row := '<tr id="' || anchor_id('wc', v_classes(i).wait_class) || '">'
            || '<td>' || DBMS_XMLGEN.CONVERT(v_classes(i).wait_class) || '</td>'
            || '<td class="num" data-w="0"' || fmt_num_title(v_classes(i).cur_us/1e6) || '><b>'
            || fmt_num(v_classes(i).cur_us/1e6)
            || '</b></td>'
            || score_cells(v_classes(i).cur_us/1e6,
                           v_classes(i).mu_us/1e6,
                           v_classes(i).sd_us/1e6,
                           v_classes(i).n_us,
                           v_share, 'WAIT',
                           'Wait class: ' || v_classes(i).wait_class,
                           v_classes(i).wait_class);
        FOR k IN 1 .. v_weeks_back LOOP
            v_us_s := nth_csv(v_classes(i).week_vals, k + 1);
            IF v_us_s IS NULL OR v_us_s = '' THEN
                v_row := v_row || '<td class="num" data-w="' || k || '">&mdash;</td>';
            ELSE
                v_us := TO_NUMBER(v_us_s, 'FM99999999990D000000',
                                  'NLS_NUMERIC_CHARACTERS=''.,''');
                v_row := v_row || '<td class="num" data-w="' || k || '">'
                      || fmt_num(v_us) || '</td>';
            END IF;
        END LOOP;
        v_row := v_row || '</tr>';
        DBMS_OUTPUT.PUT_LINE(v_row);
    END LOOP;
    DBMS_OUTPUT.PUT_LINE('</tbody></table>');
    -- the evidence library's row text (Summary view)
    DBMS_OUTPUT.PUT_LINE(lib_ls('waits-fg', CASE WHEN NVL(v_evts.COUNT, 0) = 0 THEN 'no foreground wait events'
        ELSE CASE WHEN v_moved = 0 THEN 'none' ELSE '<b>' || v_moved || '</b>' END
             || ' of ' || v_evts.COUNT || ' event' || CASE WHEN v_evts.COUNT = 1 THEN '' ELSE 's' END
             || ' moved' END)
        || lib_news('waits-fg', v_news) || '</section>');
END;
/

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: 04_waits_fg END -->'); END;
/

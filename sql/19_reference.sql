--
-- 19_reference.sql
-- <section id="about">, shown in EVERY view: the ONE collapsed "About this
-- report" fold holding every method note (sources, formulas, thresholds,
-- caveats) that used to sit under each section heading.  It carries no view
-- class (.vw), so Summary, Timeline and All sections all show it; the rail
-- links to it from its "Reference" group.  Emitted after section 12 and
-- before 17 (17 must stay last).  No cursor, no DML: only DEFINEs already
-- resolved by the driver.  Twin: demo/awrdemo/sections/s19_reference.py
-- (lifts the literal PUT_LINEs).
--

SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: 19_reference BEGIN -->'); END;
/

BEGIN
    -- About this report: every method note, one fold.  Parameter values
    -- come from the driver's DEFINEs.
    DBMS_OUTPUT.PUT_LINE('<section id="about" class="aboutsec"><details class="aboutrep"><summary><span class="lt">About this report</span><span class="ls">Method, sources and thresholds behind every'
        || ' section</span></summary><div class="ab-body"><dl class="notes">');
    DBMS_OUTPUT.PUT_LINE('<dt>Scoring</dt><dd>z = (Current &minus; &mu;) &divide; max(&sigma;, 2% of |&mu;|) over the prior <b>valid</b> windows. |z| &gt; 3 is large, |z| &gt; 2 moderate, else normal &mdash; but only when the'
        || ' move is material: |&Delta;| &ge; 10% and, for wait classes, &ge; 2% of the Current window&rsquo;s wait time (otherwise normal, tagged <i>immaterial</i>). Each metric has its own direction and floors'
        || ' (<code>sql/lib/metric_policy.plsql</code>): a move in the good direction is <b>improved</b>, an informational counter is <b>noted</b> &mdash; neither is highlighted or counted. Twins (the SYSMETRIC'
        || ' rate of a SYSSTAT counter, the CPU half of the CPU/wait ratio) are shown muted and never counted. Fewer than 3 prior values: &Delta; only. |z| beyond &plusmn;99 is capped for display;'
        || ' &sigma;&approx;0 flags a baseline that barely moved. <b>How far to trust a finding:</b> &mu; and &sigma; come from only n prior values, so a metric that did not'
        || ' change still lands outside &plusmn;2&sigma; more often than the 4.6% people expect, and outside &plusmn;3&sigma; more often than 0.3%. For a normally distributed metric the nominal rates'
        || ' (&plusmn;2&sigma; / &plusmn;3&sigma;) are 22% / 12% at n = 3, 17% / 7.5% at 4, 12% / 3.9% at 6, 10% / 2.5% at 8, 8.1% / 1.5% at 12, 6.1% / 0.7% at 26 and 5.3% / 0.5% at 52'
        || ' (two-sided, per metric, before the size floors and the direction rule; a metric that only counts when it rises is about half). With 3 to 5 prior windows read a lone moderate'
        || ' finding as a hint: the verdict then says so, and every finding card names its n (hover it for the two rates).</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Band and &Delta;</dt><dd>The band plots Current in &sigma; from the prior mean on one scale for the whole page (&minus;4 to +8&sigma;). Normal range = &mu; &plusmn; 2&sigma; in the row&rsquo;s'
        || ' own unit. &Delta; vs mean reads &times;n at twice the mean or more, else a percentage.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Windows</dt><dd>One window per step back from <b>~target_end_resolved</b>, ~win_label wide, every ~step_label' || '. A window is skipped (and dropped from every baseline) when a snapshot is missing,'
        || ' the begin and end snapshot are the same, the instance restarted inside it, it straddles a DBID change, or its nearest snapshot is more than 15 minutes off the window edge.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Verdict</dt><dd>One sentence from the first two finding cards (the card that added the most DB time, then DB time when it is flagged): the lead metric and its move, &times;n at twice the mean'
        || ' or more, else a percentage. For DB time, where the extra time went: CPU vs wait from DB CPU against DB time. <b>Likely source</b>: a statement that ran with a new plan in the'
        || ' Current window, else a newcomer in the top SQL by physical reads, else a statement first seen this window, else the segment the extra reads land on. Fixed phrases, no free text.'
        || ' <b>Where the extra DB time went</b>: the DB-time rise split into DB CPU and the foreground wait time of each wait class (<code>time_waited_micro_fg</code>; Current minus prior mean, average active sessions), largest first; solid = behind a finding, hatched = grew but stayed inside its normal range.'
        || ' Like DB time the parts count foreground sessions only, so they roughly add up to the rise: DB time that no wait class records (such as waiting for a CPU) is the unlabelled rest (the rise less the parts&rsquo; net sum, so a part that fell offsets one that rose), and DB time (time model) and the parts (wait interface) are kept apart by Oracle, so they never match to the digit.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Finding cards</dt><dd>One card per metric family of the scoring policy (<code>sql/lib/metric_policy.plsql</code>); families that tell one story share a card:'
        || ' Physical I/O (physical and logical reads, long table scans, User I/O waits), DB time (DB time, the CPU / wait ratio, response time), Network (Network waits, SQL*Net bytes), Commit'
        || ' (Commit waits, commits), Parsing, Writes and redo. A card is led by its loudest large, else moderate, metric of the card&rsquo;s main family.'
        || ' Cards are ordered by the time they added: the rise of the card&rsquo;s time measure (DB time, DB CPU or the foreground wait time of its wait class) above its prior mean, in'
        || ' average active sessions, largest first; cards whose time measure rose by less than 0.01 average active sessions, fell, or that have none follow, large before moderate'
        || ' (the chip still shows a smaller rise). A wait class is scored on all sessions, background included;'
        || ' only the time it added counts foreground sessions, like DB time. The printed z of a band in the Summary view'
        || ' stops at &gt;+10&sigma;; tables show the exact value. Twins are folded under'
        || ' <b>related metrics</b> and never counted. A card may add one rule-based line on what such a change usually means, only when its rule&rsquo;s test held'
        || ' (<code>sql/lib/finding_hints.plsql</code>), and a copyable read-only query bounded like the report: the Current window&rsquo;s snapshots, its valid'
        || ' instances, ASH cut to its start and end.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>DB time strip</dt><dd><code>DBA_HIST_SYSSTAT</code> DB time per compared window, divided by 100 (centiseconds per second = average active sessions); release markers sit'
        || ' on the boundary between the two windows they fall between.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Checked and normal</dt><dd>Every other scored metric: the normal ones, loudest first; <b>moved, too small to matter</b> = past |z| 2 but under the metric&rsquo;s'
        || ' materiality floor, or an informational counter; <b>improved</b> = a material move in the good direction. None of them is counted.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>What changed around it</dt><dd><b>Plan change</b>: a statement that ran in the Current window with a plan other than the prior windows&rsquo; most frequent one'
        || ' (SQL Monitor). Its bars are its elapsed seconds per window from <code>DBA_HIST_SQLSTAT</code>; the step line is the most frequent captured plan per window, carried over windows'
        || ' with no capture; only the SQL Monitor max elapsed is scored. It moves under the Physical I/O card (<b>explains</b>) only when that card&rsquo;s top'
        || ' statement by blocks read changed between the same two plans in <code>DBA_HIST_SQLSTAT</code> (its most executed prior plan, its Current plan reading'
        || ' the most blocks). <b>Configuration</b>: every changed parameter as a step line.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Evidence library</dt><dd>Summary view: every other section as one row with a one-line status and its counts; open a row to read the section in place.'
        || ' Four rows start open only when their status names something that no finding, plan-change card or verdict note already names: Top SQL (the top statement), Foreground waits (the wait classes that moved),'
        || ' Who added the load (the value on the DB time card) and Window similarity (the Baseline check note);'
        || ' they also start open when the report has no finding card; otherwise they start shut and open with a click or a link. All sections shows every section in full.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Activity charts</dt><dd><code>dba_hist_active_sess_history</code> over the full span, one scan, under'
        || ' the verdict in Summary and at the top of the other views: hourly, or the cadence when it is shorter (coarser only past 10000 buckets), by wait class and by wait event (the 14 events with the most samples, ties by name,'
        || ' the rest summed as Other events), plus each compared window&rsquo;s own values (samples &divide; 360 &divide; window hours; overlapping windows each count a shared sample)'
        || ' and a 1-minute series inside the compared windows (samples &divide; 6, each minute once; at most 40000 minutes, the most recent windows first), drawn when zoomed'
        || ' to 6 hours or less.'
        || ' <b>Windows side by side</b> draws each compared window as its own panel from the same data: the 1-minute series where it covers the whole window, else the coarse buckets.'
        || ' ON CPU is <b>CPU</b> in both; Idle excluded. Compared windows shaded. ASH is not scored. Each event carries its wait class from the same scan, so'
        || ' highlighting a class lights its events (and an event its class); a highlighted series is re-stacked from zero on its own y axis, the others faded above it.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Timeline</dt><dd>One column per compared window, one row per metric, from the same values and scoring as the tables: the headline and every flagged load / metric'
        || ' row, flagged wait classes and the top foreground events (both in AAS; an event row is each window&rsquo;s seconds waited divided by that window&rsquo;s snapshot span, as for the classes;'
        || ' its severity, z and &Delta; are the table&rsquo;s), the top segments and datafile by reads, the top statements by elapsed (SQL Monitor rows for a plan change or a DOP'
        || ' downgrade), changed parameters. Statement, segment and file rows are ranked, not scored: a plain ratio against the mean of the prior windows they made the top list in.'
        || ' Needs JavaScript; every number is also in All sections.</dd>');
    IF ~profile_days > 0 THEN
        DBMS_OUTPUT.PUT_LINE('<dt>Day profile</dt><dd>Each hour of the 24 h ending at the report end against the <b>same hour-of-day</b> on the ~profile_days prior days, independent of the report cadence. Per-second rates from'
            || ' <code>DBA_HIST_SYSSTAT</code> snapshot deltas (restart-guarded); an hour covered by less than 30 minutes of snapshots is left blank. Cells are scored like the findings (at least 3 prior values). A'
            || ' stat flagged in 12 or more hours in the same direction is one <b>day-wide shift</b>, not isolated hours. The heatmap shows <b>signed</b> z.</dd>');
    END IF;
    DBMS_OUTPUT.PUT_LINE('<dt>Load profile</dt><dd><code>DBA_HIST_SYSSTAT</code> (end &minus; begin snapshot) &divide; window seconds, summed across instances. <b>Trend</b>: per-window values as bars, oldest to Current, over the shaded normal range.'
        || ' <b>Current</b> cell bar = value &divide; row maximum.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Time model</dt><dd>The second table of Load profile: <code>DBA_HIST_SYS_TIME_MODEL</code> (end &minus; begin snapshot, microseconds) &divide; window seconds'
        || ' = average active sessions, summed across instances. Two trees, as the Oracle Reference draws them: under <b>DB time</b> sit DB CPU, SQL execution, parsing'
        || ' (hard parse inside parse time, failed parses beside it), PL/SQL, Java, connection management, sequence loads and rebinds; <b>background elapsed time</b>'
        || ' (with background CPU and RMAN under it) is <b>outside</b> DB time. A child is contained in its parent, but the children overlap and need not add up'
        || ' to it: never add these rows up or read them as shares of a whole (the &ldquo;% of DB time&rdquo; column is each row on its own). A row that is zero in'
        || ' every window is left out and named under the table. Not scored. The DB time card cites the row (other than DB CPU and SQL execution) whose time rose'
        || ' most, when it rose by at least 0.01 AAS and 5 % of the DB-time rise.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>System metrics</dt><dd><code>DBA_HIST_SYSMETRIC_SUMMARY</code> averaged over each window. Rates and counters: SUM across instances per snapshot, then AVG; ratios and latencies: AVG across'
        || ' instances per snapshot, then AVG. Units per metric name. The last rows, marked "not scored", describe usage (transactions, logged-on users, open cursors, block changes,'
        || ' I/O volume, and any other usage figure the template lists nowhere else): their band is drawn but never scored.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Peaks</dt><dd>Every other number is an average over the window, so a five-minute stall reads as a mild rise. Two peaks sit next to it, neither scored nor counted:'
        || ' <b>Peak (1 min)</b> in System metrics = the largest <code>MAXVAL</code> of <code>DBA_HIST_SYSMETRIC_SUMMARY</code> (the highest 60-second value inside each snapshot interval)'
        || ' over the Current window, against the mean of the valid prior windows&rsquo; own peaks; and the <b>busiest minute</b> of each window from ASH (the DB time card,'
        || ' the window tooltips of the Activity charts) = that minute&rsquo;s samples, all sessions, &divide; 6. ASH keeps one sample every 10 s, so a minute holds six samples per active'
        || ' session and the value moves in steps of 1/6; windows past the 1-minute reach or skipped are left blank. With several instances (RAC, <code>inst_num</code> 0) the ASH minute'
        || ' adds the instances up, but a SYSMETRIC peak is the largest <b>single-instance</b> value (instances need not peak in the same minute), labelled &ldquo;max per instance&rdquo;,'
        || ' so it can be lower than a summed average.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>CPU capacity</dt><dd>Is 8 sessions on CPU a lot? <code>cpu_count</code> (<code>DBA_HIST_PARAMETER</code> at each window&rsquo;s end snapshot, summed over the'
        || ' instances) is the number of CPU <b>threads</b> the instance may use, or the instance-caging limit when Resource Manager caps it: not the host&rsquo;s cores, and not'
        || ' the CPU that other databases, background processes or other software on the same host take (DB CPU counts foreground sessions of this database only).'
        || ' The DB time card says &ldquo;DB CPU x of cpu_count n&rdquo; (CPU-bound at 90 %), the by-wait-class Activity chart draws the Current cpu_count as a dashed line'
        || ' when it lies inside the chart&rsquo;s scale (the scale is never stretched to reach it; above, the header says so).'
        || ' ASH counts a session <i>on CPU</i> while it runs <b>or waits in the run queue</b>; the time model&rsquo;s <code>DB CPU</code> counts only the CPU actually used.'
        || ' So foreground ASH on CPU clearly above DB CPU (the card asks for 10 % and 0.5 sessions more) means sessions were waiting for a CPU. ASH is a sample, one every'
        || ' 10 s, so a small difference either way is noise. Not scored.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Wait events</dt><dd>Foreground: <code>DBA_HIST_SYSTEM_EVENT</code>; background: <code>DBA_HIST_BG_EVENT_SUMMARY</code>. Idle excluded. Top ~top_n events by time waited (s) and by average latency'
        || ' (ms = time waited &divide; total waits); the chart stacks wait-class time per window. When five or more flagged events moved together within a narrow band, the table notes one <b>table-wide'
        || ' shift</b> and demotes large rows to moderate.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Top SQL</dt><dd>Top ~top_n statements per ranking and window from <code>DBA_HIST_SQLSTAT</code> <code>*_DELTA</code> columns; ranked, not scored. The bump chart draws one line per statement'
        || ' across the windows; <b>Break down by</b> re-aggregates by parsing schema, module or action.'
        || ' <b>Biggest change</b>, the first tab, ranks statements by Current-window total elapsed minus the mean over the prior valid windows'
        || ' (a valid window without an AWR row for the statement counts as 0; regressions only; the tab is left out when nothing got slower);'
        || ' the &Delta; next to the Current value compares the two: <i>new</i> when no prior valid window has a row for the statement,'
        || ' <i>from 0</i> when its rows there all show 0 s elapsed.'
        || ' <b>Values: Total | Per execution | Top per execution</b>, on every tab, changes how the Elapsed, CPU, Buffer gets and Physical reads tabs read.'
        || ' <b>Total</b> is the window total as above. <b>Per execution</b> keeps the same statements, order and <b>#</b> ranks (still picked and ordered by the'
        || ' window total) and divides each shown value by the statement&rsquo;s executions in that window (a group&rsquo;s summed value over its summed executions'
        || ' under Break down by; the bump chart follows); a dash is a window where the statement is not in the top ~top_n or completed no execution.'
        || ' <b>Top per execution</b> is a second ranking of its own &mdash; each window&rsquo;s top ~top_n statements by value divided by completed executions'
        || ' in that window (its own <b>#</b> badges, order, chart and Break down by), so it is a different set of statements: one with elapsed time but no'
        || ' completed execution in a window is not ranked in it, and a statement can be in one ranking and not the other. Biggest change and Executions'
        || ' have no per-execution form and Per-exec regression is always per execution; a note on those tabs says so. The choice is remembered in the browser.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Per-SQL detail</dt><dd>The pool&rsquo;s <b>Plans</b>, <b>Executions</b>, <b>Snapshots</b> and <b>First seen</b>, the per-plan table and the chart'
        || ' cover the whole AWR retention, not only the compared windows. The <b>Compared windows</b> table in an opened row covers the report&rsquo;s windows;'
        || ' its prior mean averages the prior valid windows in which AWR kept a row for the statement (the Biggest change tab counts a valid window'
        || ' without a row as 0, so the two can differ). A statement AWR did not capture in a window reads <i>not captured</i>, never 0.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Where the time went</dt><dd>Under the Compared windows table, <b>Per execution: where the time went</b> splits the statement&rsquo;s elapsed time'
        || ' per execution into CPU, I/O wait, concurrency, application (row locks, usually) and cluster wait, from the same <code>DBA_HIST_SQLSTAT</code> rows'
        || ' (<code>CPU_TIME_DELTA</code>, <code>IOWAIT_DELTA</code>, <code>CCWAIT_DELTA</code>, <code>APWAIT_DELTA</code>, <code>CLWAIT_DELTA</code>), plus'
        || ' <b>Other</b> = elapsed beyond the five, never below 0; then the work per execution: rows processed, buffer gets, physical reads and gets per row.'
        || ' The parts are separate timers: they can overlap or leave a remainder, and parallel execution servers&rsquo; time is included. Current per execution'
        || ' is the Current window&rsquo;s total over its executions, the prior mean the prior windows with a row summed, over their executions (the table&rsquo;s'
        || ' prior mean), so the parts add up; with no completed execution in Current the block compares window totals instead. <b>Share of the rise</b> = the'
        || ' part&rsquo;s change over the change of elapsed. <b>Reads as</b> appears only when each run took at least 1.5 times the prior mean, and names the first'
        || ' that holds: gets per run at least 1.5 times with rows per run within 20% and CPU plus I/O wait carrying at least 60% of the rise (works harder for'
        || ' the same result: plan or access path); rows per run at least 1.5 times with gets per row within 20% (more data per call); application, concurrency'
        || ' or cluster wait carrying at least 60%; I/O wait carrying 60% with gets, rows and physical reads per run within 20% (slower reads); I/O wait carrying'
        || ' 60% with gets per run within 20% and physical reads per run at least 1.5 times (a colder cache); else the largest part. Below 1.5 times per run,'
        || ' when the window total rose at least 1.5 times, it says the statement ran more often. A plan-change card&rsquo;s <b>Rows, I/O</b> line gives rows per'
        || ' run and the I/O share of the per-run rise, computed the same way. Ranked evidence, never a finding or a score.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Top SQL ASH</dt><dd>For each statement in the Top SQL pool: ASH samples per bucket split by wait event (top 7 per statement, the rest as <b>Other</b>; <b>CPU</b> = ON CPU). Statements with fewer'
        || ' than 5 samples are placeholders.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>SQL Monitor</dt><dd>Executions persisted by SQL Monitor (<code>DBA_HIST_REPORTS</code>, <code>component_name=&#39;sqlmonitor&#39;</code>), summaries only. Only completed, expensive-enough or'
        || ' parallel executions are persisted, so a statement&rsquo;s absence does not mean it ran fast and row counts are not execution rates. An execution still running at the report end has no row yet. Rows'
        || ' are attributed to a window by execution <i>start</i> time. The table is scored on max elapsed time (rule above); the scatter plots every captured execution.'
        || ' The table lists large, then moderate rows first, each group by Current max elapsed (JavaScript off: by Current max elapsed only).</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Segment and file I/O</dt><dd>Segments: <code>DBA_HIST_SEG_STAT</code> <code>*_DELTA</code> joined to <code>DBA_HIST_SEG_STAT_OBJ</code>; reads and writes in blocks, requests in I/O calls. Files:'
        || ' <code>DBA_HIST_FILESTATXS</code> / <code>DBA_HIST_TEMPSTATXS</code> deltas, blocks scaled to MB by block size; the file-type view is <code>DBA_HIST_IOSTAT_FILETYPE</code> (all database I/O, so its'
        || ' totals differ). Ranked, not scored; the type rollups cover <b>all</b> segments and files.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Parameters</dt><dd>Initialization parameters from <code>dba_hist_parameter</code> whose value differs across the compared windows (value as of each window&rsquo;s end snapshot, lowest container'
        || ' wins in a CDB). Highlighted cells differ from Current; &mdash; = not present at that snapshot; (unset) = present but empty.</dd>');
    -- the visualization sections (20-29)
    DBMS_OUTPUT.PUT_LINE('<dt>Load vs response time</dt><dd>Each dot is one snapshot interval (<code>DBA_HIST_SYSMETRIC_SUMMARY</code>): x = load (user calls, executions or logical reads per second), y ='
        || ' response time (SQL Service Response Time, or DB time divided by that load). The dashed &ldquo;normal for that load&rdquo; curve joins the medians of up to 8 equal-count load bins'
        || ' of every interval outside the Current window; the band is their 25th&ndash;75th percentile. The verdict compares Current with the prior windows on both axes through the'
        || ' report&rsquo;s own rule (z over max(&sigma;, 2% of the mean) plus the policy&rsquo;s materiality floors) and, when both rose, Current&rsquo;s ratio to the curve with the prior'
        || ' windows&rsquo; ratios. It explains; it adds no finding.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Before and after a release</dt><dd>The valid compared windows are split at a release marker (or a window boundary you pick): windows ending at or before it are'
        || ' &ldquo;before&rdquo;, windows starting at or after it are &ldquo;after&rdquo; (Current is always after), a window containing it belongs to neither. Per metric the after mean is'
        || ' compared with the before mean; the band is the before windows&rsquo; mean &plusmn; 2 sd (sd floored at 2% of the mean). Outside the band and past the metric policy&rsquo;s'
        || ' materiality floor = marked worse / better / changed by the policy&rsquo;s direction. Markers exist only in the page, so the split is computed by the page script; JS off shows'
        || ' Current against all prior windows.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Wait latency histograms</dt><dd>From <code>DBA_HIST_EVENT_HISTOGRAM</code>: per compared window, end minus begin per power-of-two latency bucket (a bucket missing in one'
        || ' snapshot never goes negative), summed over instances, valid windows only. For the Current window&rsquo;s top foreground events (the Foreground waits order, at most 8), the'
        || ' Current share of waits per bucket is set against the mean share over prior valid windows with 30 or more waits, with their min&ndash;max. Fixed rules on the count percentiles'
        || ' (one bucket = a factor of two): slow tail = p95 up two or more buckets while the median moves at most one; shifted = median moves two or more; tail gone = p95 down two or more;'
        || ' volume only = shape alike but the count ratio is 2x or more (or 0.5x or less). Fewer than 30 Current waits, or fewer than two qualifying prior windows, is not compared. By time'
        || ' weights each bucket by waits &times; its midpoint (an approximation). Explanatory only: no findings, no severity. Needs SELECT on <code>DBA_HIST_EVENT_HISTOGRAM</code>; without'
        || ' it the section shows a note.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Trend breaks</dt><dd>Every snapshot interval of the span (time-weighted over irregular snapshots; a restart or a missed snapshot is a gap, never 0) of DB time, DB CPU, user calls,'
        || ' executions, logical and physical reads and redo is compared with its normal: the median of the same hour of the week in the other weeks (spans of 21 days or more), else of the'
        || ' same hour of the day on the other days (3 days or more), else of every point before the Current window. Spread = interquartile range / 1.349, at least 2% of the median and the'
        || ' metric&rsquo;s materiality floor from the policy; a point needs 3 same-hour points from 2 other periods (flat: 8). Residuals, clipped to &plusmn;3 spreads, feed a two-sided CUSUM'
        || ' with the textbook slack k = 0.5 and threshold h = 5 (about 465 points between false alarms on clean noise, about 10 points to catch a one-spread shift). At each crossing the scan'
        || ' records a step (onset = where that sum last stood at zero) and restarts from the new level, so a shift on top of an earlier one is dated from its own start. A shift is open when'
        || ' the last run of steps is still away from the normal and the Current window&rsquo;s median residual agrees. A release marker within 6 h of an onset is named beside it. On a span'
        || ' under 3 days the normal is flat, so a daily rhythm can read as a shift; the sentence says which normal it used.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Window similarity</dt><dd>Each canonical metric that reaches its materiality floor in at least one window (twins left out) is scaled per window as (value &minus; median)'
        || ' &divide; spread over the valid windows, spread = 1.4826 &times; MAD floored at 2% of |median| (else 1.2533 &times; the mean absolute deviation; a constant metric is left out).'
        || ' Two windows&rsquo; distance is the mean, over the metrics both have, of min(|a &minus; b|, 5): how many robust spreads apart they are on average, capped so one metric cannot'
        || ' decide alone. A mean absolute difference rather than a correlation, because it reads in the band glyph&rsquo;s unit and a correlation is blind to a uniformly lower window (a'
        || ' holiday). A prior window&rsquo;s distance from the other priors is the median of its distances to them; it is odd above max(median + 3 &times; 1.4826 &times; MAD, 1.5 &times;'
        || ' median) of those distances. Odd windows that are alike each other form a group (a change or an episode, not a single odd window). The what-if re-scores every metric in the'
        || ' browser with the findings&rsquo; own rule against the priors left; with nothing dropped it reproduces the reported buckets exactly.'
        || ' When dropping the windows that stand out would change a metric&rsquo;s bucket (and at least 3 valid priors remain), the verdict carries one &ldquo;Baseline check&rdquo; note with'
        || ' the same numbers: the suggestion that changes the most metrics, and how the finding count would move. It is a note, not a finding: no count, pill or severity changes.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Who added the load</dt><dd>Foreground ASH (<code>DBA_HIST_ACTIVE_SESS_HISTORY</code>, <code>session_type</code> FOREGROUND, on CPU or in a'
        || ' non-idle wait) per valid compared window, broken down by service, module, machine, program, user and, when the samples carry more than one container, PDB.'
        || ' One sample = 10 s; AAS = samples &times; 10 s &divide; the window&rsquo;s length, and a sample in two overlapping windows counts for both, so the total'
        || ' compares with DB time and the verdict&rsquo;s rise. Rise = Current minus the mean of the valid prior windows (a valid window without a sample for a value'
        || ' is 0, a skipped one is left out). Per dimension the 40 values with the most samples are kept and the rest summed as others; the table lists the values'
        || ' whose time rose, the 8 largest rises first, the rest under &ldquo;+ n more&rdquo;. A parallel or job slave&rsquo;s number is folded ((P003) &rarr;'
        || ' (Pnnn)). The sentence names a value that carries at least half of the rise; the DB time card gets a &ldquo;Who&rdquo; row when a module (else a service,'
        || ' machine or user) carries at least 30% of a rise of at least 0.1 AAS, with 3 or more valid prior windows. Service and PDB names need SELECT on'
        || ' <code>DBA_HIST_SERVICE_NAME</code> / <code>DBA_HIST_PDB_INSTANCE</code>; without them they show as a hash / con_id. Evidence, not a finding: nothing'
        || ' here is scored or counted.</dd>');
    DBMS_OUTPUT.PUT_LINE('<dt>Host and memory</dt><dd>Four blocks per compared window, each read on its own so one missing grant or view never hides the others.'
        || ' <b>Host CPU and paging</b> (<code>DBA_HIST_OSSTAT</code>): busy, user, system, nice and I/O-wait time as a share of busy + idle time, Resource Manager CPU wait,'
        || ' bytes paged in / out, load, and the CPUs, cores, sockets and memory of the host (a change across the windows is said as &ldquo;host resized&rdquo;);'
        || ' &ldquo;DB CPU share of host busy&rdquo; is the time model&rsquo;s foreground DB CPU over the host&rsquo;s busy time, the rest being background processes,'
        || ' other databases or software on the host and the OS. <b>Memory</b> (<code>DBA_HIST_MEM_DYNAMIC_COMP</code>, <code>DBA_HIST_PGASTAT</code>,'
        || ' <code>DBA_HIST_MEMORY_RESIZE_OPS</code>): buffer cache, shared and large pool, PGA allocated and in use, PGA over-allocations, and the SGA / PGA grow and'
        || ' shrink operations that started in the Current window. <b>Undo</b> (<code>DBA_HIST_UNDOSTAT</code>): 10-minute rows counted toward every window they'
        || ' overlap; undo blocks and transactions per second, the longest query, ORA-01555 and out-of-space counts, the lowest tuned retention.'
        || ' <b>Temp and PGA by statement</b> (ASH): the peak per window and the Current window&rsquo;s top statements; ASH keeps a 10-second sample of active sessions,'
        || ' so short spills are missed and idle sessions&rsquo; PGA is not counted. Counters (CPU times, paging, over-allocations) are end minus begin of the window;'
        || ' gauges (sizes, load, PGA allocated) are read at its end snapshot; a window counts only when every instance of it is valid. The five views are optional'
        || ' grants: without one, its block says &ldquo;needs SELECT on&rdquo; (any other read error is shown as a note too). The row opens in the Summary when the'
        || ' host is at least 90% busy, pages out 0.01&nbsp;MB/s or more, was resized, the SGA was resized in the Current window or the buffer cache is at least 10% below its prior mean,'
        || ' the PGA over-allocated, or ORA-01555 / undo out-of-space errors occurred. The Physical I/O card gets a &ldquo;Memory&rdquo; row when the buffer cache is'
        || ' at least 10% below its prior mean, the DB time card a &ldquo;Host&rdquo; row when the host is at least 90% busy or paged out 0.01&nbsp;MB/s or more.'
        || ' Evidence, not a finding: nothing here is scored or counted.</dd>');
    DBMS_OUTPUT.PUT_LINE('</dl>');
    DBMS_OUTPUT.PUT_LINE('<p class="ab-meta">Run <code>~run_id</code> &middot; template <code>'
        || DBMS_XMLGEN.CONVERT('~template_name') || '</code> &middot; top_n ~top_n'
        || ' &middot; generated ~generated_at_s by ' || DBMS_XMLGEN.CONVERT('~caller_user')
        || CASE WHEN '~sqlmon_on' = 'N'
                THEN ' &middot; SQL Monitor skipped (<code>sqlmon=N</code>)' END
        || ' &middot; read-only against '
        || '<code>DBA_HIST_*</code>, no scratch schema.</p>');
    DBMS_OUTPUT.PUT_LINE('</div></details></section>');
END;
/

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: 19_reference END -->'); END;
/

--
-- awr_trend.sql -- AWR Timeline Comparison (driver)
-- =====================================================================
--
-- Oracle 19c only (Diagnostic + Tuning Pack licensed). Pure SQL*Plus.
--
-- READ-ONLY against the target database. The script does not create
-- schemas, tables, sequences, packages or any other object, and never
-- issues INSERT / UPDATE / DELETE / COMMIT.  Everything is computed
-- in-flight from the DBA_HIST_* views and the result is emitted as a
-- single self-contained HTML file.  It only needs SELECT access to the
-- AWR views (see README).
--
-- Usage (two modes):
--
--   1. Defaults:
--        sqlplus user/pw@svc @awr_trend.sql
--
--   2. Override via DEFINE before calling:
--        sqlplus user/pw@svc
--        SQL> DEFINE target_end = '2026-04-15 09:00'
--        SQL> DEFINE win_hours  = 2
--        SQL> DEFINE weeks_back = 6
--        SQL> @awr_trend.sql
--
-- Substitution variables (with defaults in sql/defaults.sql):
--   target_end   'AUTO' (prior full hour) or 'YYYY-MM-DD HH24:MI'. If no
--                  snapshot exists within 15 minutes of the requested
--                  instant, it is snapped back to the last snapshot at or
--                  before it (the masthead notes when this happens).
--   win_hours    1
--   weeks_back   4
--   top_n        10
--   inst_num     0 = aggregate across RAC; otherwise the instance number
--   step         1     -- cadence count between comparison windows
--   step_unit    'w'   -- 'h' | 'd' | 'w'  (hours, days, weeks)
--   template     'comprehensive' (default, full lists), 'simple'
--                  (small triage-friendly subset), or 'dev'
--                  (application-developer view: SQL/throughput/contention,
--                  no host/OS/storage-engine internals).  Selects which
--                  directory under sql/lib/templates/<name>/ supplies
--                  the sysstat / sysmetric / wait-event target lists.
--   debug        'Y' (default) or 'N' -- per-section stdout progress markers.
--   marker_file  '' (default) or path to an optional timeline-marker config
--                  file (datetime + label milestones) drawn as vertical
--                  marker lines on the dated charts.  See markers.example.sql.
--   profile_days 0 (default = off) or the number of prior days for the
--                  optional "Day profile" section (16): every hour of the
--                  24 h ending at target_end vs the same hour-of-day on the
--                  N prior days, 1-day cadence regardless of step_unit.
--   sqlmon       'Y' (default) or 'N' -- 'N' skips the SQL Monitor section
--                  (18) and the verdict's SQL Monitor pills (17 R6-R9),
--                  i.e. every DBA_HIST_REPORTS read; it can be slow.
--   design       'classic' (default), 'quiet' or 'dashboard' -- the
--                  report's look (presentation only; see sql/defaults.sql).
--                  classic is byte-identical to the report before the
--                  option; an unknown name aborts the run.
--
-- The cadence between adjacent comparison windows is step*step_unit.
-- Default step=1, step_unit='w' reproduces the original "same hour-of-week,
-- N prior weeks" behaviour.  Examples:
--   step=1 step_unit='h'  -- the last weeks_back+1 consecutive 1-hour windows
--   step=2 step_unit='d'  -- every other day, weeks_back+1 windows total
--   step=3 step_unit='w'  -- every third week, weeks_back+1 windows total
--
-- Output: reports/awr_trend_<DBID>_<YYYYMMDDHH24MI>_run<run_id>.html
--

SET ECHO          OFF
SET VERIFY        OFF
SET FEEDBACK      OFF
SET HEADING       OFF
SET TERMOUT       OFF
SET TRIMSPOOL     ON
SET TRIMOUT       ON
SET PAGESIZE      0
SET LINESIZE      32767
SET LONG          200000
SET LONGCHUNKSIZE 200000
SET NUMWIDTH      20
SET DEFINE        '~'
SET SQLBLANKLINES ON
SET SERVEROUTPUT  ON SIZE UNLIMITED FORMAT WRAPPED

WHENEVER SQLERROR EXIT SQL.SQLCODE
WHENEVER OSERROR  EXIT FAILURE

-- Pin a period decimal separator (and comma group separator) for the whole
-- session.  Numeric values that round-trip through SQL*Plus substitution
-- variables are rendered with a literal '.' (e.g. step_hours via
-- TO_CHAR(1,'FM...0.999999') yields the string '1.') and later re-parsed with
-- a bare TO_NUMBER('~step_hours').  Bare TO_NUMBER uses the *session's*
-- NLS_NUMERIC_CHARACTERS, so on a client whose locale makes ',' the decimal
-- separator (e.g. Czech/German) '.' becomes the group separator and
-- TO_NUMBER('1.') raises ORA-01722 ("invalid number"), aborting the run.
-- Forcing '.,' makes the render and the parse agree regardless of the
-- caller's locale.  ALTER SESSION SET NLS_* writes nothing to the database,
-- so the read-only invariant (and physical-standby safety) is preserved; and
-- it matches the rest of the report, which already forces '.,' on every
-- chart-CSV TO_CHAR.
ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,';
-- Day and month NAMES in English, whatever the client's NLS_LANGUAGE: the
-- window labels, the top bar and the Timeline's JS (which carries English
-- DOW / MON arrays) must agree, and a localized name can be non-ASCII,
-- which a non-UTF-8 SQL*Plus client prints as "?" (the v1.6.0 ASCII
-- rule, lint check 25).  Emitters also pass 'NLS_DATE_LANGUAGE=ENGLISH'
-- to every TO_CHAR that formats a name (lint check 28); this pin covers
-- the resolving SELECT below (dow_name), which stays textually parallel
-- to awr_fleet_extract.sql.
ALTER SESSION SET NLS_DATE_LANGUAGE = ENGLISH;

-- Tool version.  A constant, not a caller-tunable DEFINE (so it lives here,
-- not in sql/defaults.sql).  Bump on release and record it in CHANGELOG.md;
-- it is stamped into the report footer so a circulated HTML file can always
-- be traced back to the build that produced it.
DEFINE awr_version = '1.6.1'

-- The caller MUST have set target_end / win_hours / weeks_back / top_n /
-- inst_num before invoking this driver.  For the canonical defaults, do:
--     @sql/defaults.sql
-- before @awr_trend.sql.  The shell wrapper run_awr_trend.sh does this
-- automatically, so a bare `./run_awr_trend.sh user/pw@svc` works too.
-- We do NOT DEFINE them here to avoid clobbering an explicit caller override.

-- --------------------------------------------------------------------
-- Resolve run_id + database identity + target_end, once, up front.
-- Downstream sections consume these as SQL*Plus substitution variables
-- so we never have to round-trip through a scratch table.
--
--   run_id              17-digit timestamp, unique per invocation
--   dbid                DBID owning the freshest snapshot VISIBLE in the
--                       current container (data-driven; see the `dbo` inline
--                       view below).  Deliberately NOT v$database.dbid: in a
--                       PDB that returns the CDB root's DBID, but the AWR rows
--                       a PDB can see live under the PDB's CON_DBID when
--                       PDB-level AWR is enabled and under the CDB DBID when it
--                       is not -- so the correct DBID can only be discovered
--                       from the data.  Matches v$database.dbid in a non-CDB
--                       and in the CDB root, so existing output is unchanged
--                       there.  Used as dbid for the report path + masthead
--                       label and as the fallback element of dbid_list.
--   dbid_list           comma-separated set of ALL DBIDs owning snapshots
--                       visible in the container (data-driven; see the `dbl`
--                       inline view below).  Every DBA_HIST_* filter uses
--                       `dbid IN (dbid_list)` so AWR that spans a DBID change
--                       (non-CDB -> PDB migration) is continuous.  Equals
--                       {dbid} in a single-DBID database (output unchanged).
--   db_name             v$database.name (trimmed); when connected to a PDB,
--                       suffixed with " / <CON_NAME>" so the report header
--                       identifies the container whose AWR is shown
--   host_name           v$instance.host_name
--   db_version          v$instance.version
--   caller_user         USER
--   generated_at_s      'YYYY-MM-DD HH24:MI:SS TZR'
--   target_end_resolved 'YYYY-MM-DD HH24:MI:SS'   (AUTO -> prior full hour,
--                       then snapped back to the last snapshot at or before
--                       it when the requested instant has no snapshot
--                       within 15 minutes -- see the snp inline view below)
--   target_end_requested 'YYYY-MM-DD HH24:MI:SS'  the literal requested
--                       instant, before any snap-to-snapshot adjustment.
--                       The masthead compares this to target_end_resolved
--                       to decide whether to print a "snapped" note.
--   dow_name            target_end_resolved day-of-week (trimmed)
--   step_hours          numeric cadence between adjacent windows in hours
--                       (= step * 1|24|168 depending on step_unit)
--   period_unit_short   'h' | 'd' | 'w'   used in compact headers like -1w
--   period_unit_long    'hour' | 'day' | 'week'   used in copy / titles
--   period_unit_title   'Hour' | 'Day' | 'Week'   used in <th> headers
--   period_step_label   'h' | 'd' | 'w' when step=1; '<step>h/d/w' otherwise
--   period_axis_fmt     TO_CHAR fmt mask for chart x-axis labels
--                       ('Mon DD' for d/w, 'Mon DD HH24:MI' for h)
--   report_path         reports/awr_trend_<db_name>_<dbid>_<YYYYMMDDHH24MI>_run<run_id>.html
--                       (<db_name> = bare CDB/PDB name, non-alphanumerics -> '_')
--   template_name       lower-cased + trimmed ~template (used in headers)
--   template_dir        sql/lib/templates/<template_name> (path used by
--                       every section's @@~template_dir/<file>.sql include)
--   debug_termout       'ON' if ~debug='Y' (any case), else 'OFF'.  Used
--                       by sql/lib/debug_log.sql to gate per-section
--                       progress markers; see that file for details.
-- --------------------------------------------------------------------
COLUMN run_id              NEW_VALUE run_id              NOPRINT
COLUMN dbid                NEW_VALUE dbid                NOPRINT
-- dbid_list is the comma-separated set of EVERY DBID that owns snapshots
-- visible in the current container (data-driven; see the `dbl` inline view
-- below).  dbid stays the single freshest DBID (used for the report path,
-- the masthead label, and as the always-present fallback element here); but
-- every DBA_HIST_* time-range / point-lookup filter uses `dbid IN (dbid_list)`
-- so AWR history that spans a DBID change -- e.g. a non-CDB migrated into a
-- PDB, where pre-migration snaps live under the old non-CDB DBID and
-- post-migration snaps under the new CON_DBID -- is reported continuously
-- instead of silently truncated at the boundary.  In a DB with a single DBID
-- this resolves to exactly `dbid`, so `dbid IN (dbid_list)` is equivalent
-- to the old `dbid = dbid` and output is unchanged.
COLUMN dbid_list           NEW_VALUE dbid_list           NOPRINT
COLUMN db_name             NEW_VALUE db_name             NOPRINT
COLUMN host_name           NEW_VALUE host_name           NOPRINT
COLUMN db_version          NEW_VALUE db_version          NOPRINT
COLUMN caller_user         NEW_VALUE caller_user         NOPRINT
COLUMN generated_at_s      NEW_VALUE generated_at_s      NOPRINT
COLUMN target_end_resolved NEW_VALUE target_end_resolved NOPRINT
-- target_end_requested is the literal requested instant, BEFORE any
-- snap-to-last-snapshot adjustment (see the snp inline view below). The
-- masthead compares it against target_end_resolved to decide whether to
-- print a "snapped to last snapshot" note.
COLUMN target_end_requested NEW_VALUE target_end_requested NOPRINT
COLUMN dow_name            NEW_VALUE dow_name            NOPRINT
COLUMN step_hours          NEW_VALUE step_hours          NOPRINT
COLUMN period_unit_short   NEW_VALUE period_unit_short   NOPRINT
COLUMN period_unit_long    NEW_VALUE period_unit_long    NOPRINT
COLUMN period_unit_title   NEW_VALUE period_unit_title   NOPRINT
COLUMN period_step_label   NEW_VALUE period_step_label   NOPRINT
COLUMN period_axis_fmt     NEW_VALUE period_axis_fmt     NOPRINT
COLUMN report_path         NEW_VALUE report_path         NOPRINT
COLUMN template_name       NEW_VALUE template_name       NOPRINT
COLUMN template_dir        NEW_VALUE template_dir        NOPRINT
COLUMN debug_termout       NEW_VALUE debug_termout       NOPRINT
-- marker_include is the file @@-included in the prologue to load optional
-- user-defined timeline markers.  Resolved (see the mk inline view below)
-- to the caller's marker_file path, else sql/lib/markers_inline.sql when the
-- file-free markers var is set, else the no-op stub sql/lib/no_markers.sql.
COLUMN marker_include      NEW_VALUE marker_include      NOPRINT
-- sqlmon_on is 'Y' unless ~sqlmon is a falsy form (N / NO / 0 / OFF / FALSE /
-- F); sqlmon_include is the file the section list @@-includes for section
-- 18: sql/18_sqlmon.sql, or the no-op stub sql/lib/no_sqlmon.sql when off.
-- 17_narrative.sql skips its own DBA_HIST_REPORTS scans (R6-R9) on 'N'.
COLUMN sqlmon_on           NEW_VALUE sqlmon_on           NOPRINT
COLUMN sqlmon_include      NEW_VALUE sqlmon_include      NOPRINT
-- design_name is classic / quiet / dashboard (see the dsg inline view);
-- design_head is @@-included right after sql/_style.sql (the design's
-- fonts + stylesheet) and design_tail right before </body> (its script):
-- both the no-op stub sql/lib/no_design.sql for classic.
COLUMN design_name         NEW_VALUE design_name         NOPRINT
COLUMN design_head         NEW_VALUE design_head         NOPRINT
COLUMN design_tail         NEW_VALUE design_tail         NOPRINT
-- dbg_ts is refreshed inside sql/lib/debug_log.sql before each marker.
-- Declaring the COLUMN once here keeps the helper from re-declaring it
-- on every call.  NOPRINT suppresses the value from any visible output
-- (the helper depends on that to stay silent when debug is off).
-- Identifier must NOT start with an underscore (ORA-00911).
COLUMN dbg_ts              NEW_VALUE dbg_ts              NOPRINT
-- Derived labels for compact, unit-aware UI strings. Computed once after
-- step_hours is resolved so every section can reference identical text:
--   win_label       compact width of one comparison window     ("15m" / "1h")
--   step_label      compact cadence between adjacent windows   ("15m" / "1w")
--   (the per-window offset labels are off_label(k), sql/lib/off_label.plsql)
--   bucket_hours    LEAST(step_hours, 1) - bucket width (in hours) for the
--                   ASH stacked-area timeline; 0.25 for 15-min cadences,
--                   1 for hourly+; allows fractional buckets when step<1h.
COLUMN win_label           NEW_VALUE win_label           NOPRINT
COLUMN step_label          NEW_VALUE step_label          NOPRINT
COLUMN bucket_hours        NEW_VALUE bucket_hours        NOPRINT

SELECT
    t.run_id                                                       AS run_id,
    dbo.dbid                                                       AS dbid,
    dbl.dbid_list                                                  AS dbid_list,
    -- Show the CDB/database name, and append the container name when we are
    -- connected to a PDB (CON_ID not in 0=non-CDB, 1=root) so the header makes
    -- it unambiguous that the report reflects the PDB's own AWR, not the root's.
    TRIM(d.name)
        || CASE WHEN TO_NUMBER(SYS_CONTEXT('USERENV','CON_ID')) NOT IN (0,1)
                THEN ' / ' || SYS_CONTEXT('USERENV','CON_NAME')
                ELSE '' END                                        AS db_name,
    i.host_name                                                    AS host_name,
    i.version                                                      AS db_version,
    USER                                                           AS caller_user,
    t.generated_at_s                                               AS generated_at_s,
    TO_CHAR(snp.eff_ts, 'YYYY-MM-DD HH24:MI:SS')                   AS target_end_resolved,
    TRIM(TO_CHAR(snp.eff_ts, 'Day'))                                AS dow_name,
    TO_CHAR(snp.req_ts, 'YYYY-MM-DD HH24:MI:SS')                   AS target_end_requested,
    -- step / step_unit -> step_hours.  step_unit is validated to be one of
    -- 'h','d','w' (case-insensitive); anything else triggers ORA-01722
    -- ("invalid number") on purpose so the run aborts before producing a
    -- nonsense report.
    -- Allow fractional step_hours so step values like 0.25 (15 min) survive
    -- the COLUMN ... NEW_VALUE round-trip; the integer-only mask used to
    -- silently round 0.25 to 0 and collapse all windows onto target_end.
    TO_CHAR(p.step_hours, 'FM99999999990.999999')                  AS step_hours,
    p.period_unit_short                                            AS period_unit_short,
    p.period_unit_long                                             AS period_unit_long,
    INITCAP(p.period_unit_long)                                    AS period_unit_title,
    CASE WHEN p.step_n = 1 THEN p.period_unit_short
         ELSE TO_CHAR(p.step_n) || p.period_unit_short
    END                                                            AS period_step_label,
    CASE WHEN p.period_unit_short = 'h' THEN 'Mon DD HH24:MI'
         ELSE 'Mon DD'
    END                                                            AS period_axis_fmt,
    -- Filename carries a filesystem-safe DB name (non-alphanumerics -> '_',
    -- collapsed) before the DBID so reports are identifiable at a glance.  Uses
    -- the bare CDB/PDB name only (no " / CON_NAME" suffix) to keep it tidy.
    'reports/awr_trend_'
        || REGEXP_REPLACE(TRIM(d.name), '[^A-Za-z0-9]+', '_') || '_'
        || dbo.dbid || '_'
        || TO_CHAR(SYSDATE, 'YYYYMMDDHH24MI')
        || '_run' || t.run_id
        || '.html'                                                 AS report_path,
    tpl.template_name                                              AS template_name,
    tpl.template_dir                                               AS template_dir,
    dbg.debug_termout                                              AS debug_termout,
    mk.marker_include                                              AS marker_include,
    sm.sqlmon_on                                                   AS sqlmon_on,
    CASE sm.sqlmon_on WHEN 'Y' THEN 'sql/18_sqlmon.sql'
                      ELSE 'sql/lib/no_sqlmon.sql' END             AS sqlmon_include,
    dsg.design_name                                                AS design_name,
    CASE dsg.design_name WHEN 'classic' THEN 'sql/lib/no_design.sql'
                         ELSE 'sql/lib/design_head.sql' END        AS design_head,
    CASE dsg.design_name WHEN 'classic' THEN 'sql/lib/no_design.sql'
                         ELSE 'sql/lib/design_tail.sql' END        AS design_tail
FROM v$database d
CROSS JOIN v$instance i
CROSS JOIN (
    -- DBID resolution must be data-driven, NOT v$database.dbid.  In a PDB,
    -- v$database.dbid returns the CDB root's DBID; whether the AWR rows the
    -- current container can see are stored under that DBID or under the PDB's
    -- own CON_DBID depends on whether PDB-level AWR (autoflush) is enabled:
    --   * PDB with local AWR  -> rows live under the PDB's CON_DBID, and the
    --     root's repository is NOT visible inside the PDB.
    --   * PDB without local AWR -> the only DBA_HIST_* rows visible inside the
    --     PDB are the root's, stored under the CDB DBID (== v$database.dbid).
    -- So neither v$database.dbid nor CON_DBID alone is correct in every case.
    -- Resolve to whichever DBID actually has the freshest snapshot visible in
    -- the current container -- that is, by construction, the dataset every
    -- DBA_HIST_* query in this report should trend.  Falls back to CON_DBID
    -- only when AWR is completely empty (brand-new DB) so dbid is never NULL.
    -- In a non-CDB and in the CDB root this picks the same DBID as
    -- v$database.dbid, so existing output is unchanged there.
    SELECT NVL(
             (SELECT dbid FROM (
                  SELECT dbid
                  FROM   dba_hist_snapshot
                  GROUP BY dbid
                  ORDER BY MAX(end_interval_time) DESC
              ) WHERE ROWNUM = 1),
             TO_NUMBER(SYS_CONTEXT('USERENV','CON_DBID'))
           ) AS dbid
    FROM dual
) dbo
CROSS JOIN (
    -- Every DBID that owns snapshots visible in this container, as a comma
    -- list for `dbid IN (dbid_list)`.  DBA_HIST_SNAPSHOT is already
    -- container-scoped (it shows only the current container's AWR rows), so
    -- in a migrated PDB this set is exactly {old non-CDB DBID, new CON_DBID}
    -- and in an ordinary single-DBID database it is a one-element list equal
    -- to dbid.  NVL to CON_DBID keeps the list non-empty (so the generated
    -- `IN (...)` never degenerates to invalid `IN ()`) when AWR is empty.
    SELECT NVL(
             (SELECT LISTAGG(dbid, ',') WITHIN GROUP (ORDER BY dbid)
              FROM   (SELECT DISTINCT dbid FROM dba_hist_snapshot)),
             TO_CHAR(SYS_CONTEXT('USERENV','CON_DBID'))
           ) AS dbid_list
    FROM dual
) dbl
CROSS JOIN (
    -- Snap the requested target_end down to the DB's actual snapshot grid,
    -- once, up front, so a caller-supplied target_end that doesn't land on
    -- a snapshot (e.g. 16:30 against on-the-hour snaps) doesn't make
    -- windows_cte's 15-min edge guard reject every window and render an
    -- empty report. req_ts is the literal requested instant (the original,
    -- unmodified CASE); last_snap_ts is the most recent snapshot at or
    -- before req_ts, with a +5-min allowance that mirrors windows_cte's
    -- one-sided snap-resolution tolerance; eff_ts is what every downstream
    -- section actually sees as target_end_resolved:
    --   - no snapshot at/before req_ts at all  -> eff_ts = req_ts (behave
    --     as today; windows_cte's own guard handles the fallout)
    --   - the last snapshot is within 15 min before req_ts AND a snapshot
    --     exists in [req_ts - 5 min, req_ts + 15 min] (exactly what
    --     windows_cte accepts as the end snapshot) -> keep req_ts verbatim
    --     (byte-identical for every request that already resolved valid
    --     windows)
    --   - the last snapshot is 6-15 min before req_ts and none follows
    --     within 15 min (hourly snaps at :45-:54, or a request made just
    --     before the next snapshot is taken) -> snap back, else windows_cte
    --     would reject every window
    --   - otherwise                            -> snap back to
    --     last_snap_ts, minute precision
    -- No dbid filter is needed: dba_hist_snapshot is container-scoped and
    -- dbid_list above is built from this very same view.
    SELECT
        rs.req_ts                                                  AS req_ts,
        CASE
            WHEN rs.last_snap_ts IS NULL THEN rs.req_ts
            WHEN rs.req_ts - rs.last_snap_ts <= 15/1440
                 AND rs.edge_snaps > 0 THEN rs.req_ts
            ELSE TRUNC(rs.last_snap_ts, 'MI')
        END                                                        AS eff_ts
    FROM (
        SELECT
            req.req_ts                                             AS req_ts,
            (SELECT MAX(CAST(end_interval_time AS DATE))
             FROM   dba_hist_snapshot
             WHERE  CAST(end_interval_time AS DATE) <= req.req_ts + 5/1440)
                                                                    AS last_snap_ts,
            (SELECT COUNT(*)
             FROM   dba_hist_snapshot
             WHERE  CAST(end_interval_time AS DATE) >= req.req_ts - 5/1440
               AND  CAST(end_interval_time AS DATE) <= req.req_ts + 15/1440)
                                                                    AS edge_snaps
        FROM (
            SELECT
                CASE
                    WHEN UPPER('~target_end') IN ('AUTO','NOW','')
                        THEN TRUNC(SYSDATE, 'HH24')
                    ELSE TO_DATE('~target_end', 'YYYY-MM-DD HH24:MI')
                END AS req_ts
            FROM dual
        ) req
    ) rs
) snp
CROSS JOIN (
    SELECT
        TO_CHAR(SYSTIMESTAMP, 'YYYYMMDDHH24MISSFF3')      AS run_id,
        TO_CHAR(SYSTIMESTAMP, 'YYYY-MM-DD HH24:MI:SS TZR') AS generated_at_s
    FROM dual
) t
CROSS JOIN (
    SELECT
        TO_NUMBER('~step') AS step_n,
        LOWER(TRIM('~step_unit')) AS period_unit_short,
        CASE LOWER(TRIM('~step_unit'))
            WHEN 'h' THEN 'hour'
            WHEN 'd' THEN 'day'
            WHEN 'w' THEN 'week'
        END AS period_unit_long,
        TO_NUMBER('~step') *
        CASE LOWER(TRIM('~step_unit'))
            WHEN 'h' THEN 1
            WHEN 'd' THEN 24
            WHEN 'w' THEN 168
            ELSE TO_NUMBER('x')   -- force ORA-01722 on invalid step_unit
        END AS step_hours
    FROM dual
) p
CROSS JOIN (
    -- Validate ~template against the supported whitelist; an unknown
    -- name forces ORA-01722 via TO_NUMBER('x'), aborting the run before
    -- any HTML is spooled.  Same trick used for step_unit above.  To
    -- add a new template, drop a directory under sql/lib/templates/ and
    -- extend the CASE.
    SELECT
        LOWER(TRIM('~template')) AS template_name,
        'sql/lib/templates/' ||
            CASE LOWER(TRIM('~template'))
                WHEN 'comprehensive' THEN 'comprehensive'
                WHEN 'simple'        THEN 'simple'
                WHEN 'dev'           THEN 'dev'
                ELSE TO_CHAR(TO_NUMBER('x'))   -- force ORA-01722 on unknown template
            END
            AS template_dir
    FROM dual
) tpl
CROSS JOIN (
    -- Any case-insensitive truthy form enables debug progress markers.
    -- Falsy / unrecognised values silently disable (no error) so an old
    -- caller that omits the var still works against the new driver.
    SELECT
        CASE WHEN UPPER(TRIM('~debug')) IN ('Y','YES','1','ON','TRUE','T')
             THEN 'ON' ELSE 'OFF' END AS debug_termout
    FROM dual
) dbg
CROSS JOIN (
    -- Resolve which file the prologue @@-includes for optional timeline
    -- markers (datetime + label milestones), so it can always include
    -- exactly one.  Three sources, in priority order:
    --   1. marker_file  -- an on-disk config (one @@sql/lib/marker line per
    --                      milestone); the original, escape-hatch path.
    --   2. markers      -- file-free inline list ("WHEN|LABEL;;...") parsed
    --                      by sql/lib/markers_inline.sql.  Lets a single
    --                      self-contained SQL*Plus session (or
    --                      MARKERS=... run_awr_trend.sh) carry markers with
    --                      nothing on disk.
    --   3. neither      -- the no-op stub sql/lib/no_markers.sql.
    -- TRIM of '' is NULL in Oracle, so an empty/unset var is "absent".
    SELECT
        CASE
            WHEN TRIM('~marker_file') IS NOT NULL
                THEN TRIM('~marker_file')
            WHEN TRIM('~markers') IS NOT NULL
                THEN 'sql/lib/markers_inline.sql'
            ELSE 'sql/lib/no_markers.sql'
        END AS marker_include
    FROM dual
) mk
CROSS JOIN (
    -- SQL Monitor (section 18 + 17's R6-R9) is on unless sqlmon is an
    -- explicit falsy form: its DBA_HIST_REPORTS XML parsing can dominate
    -- the run on a busy DB.  Empty / unrecognised = on (the default).
    SELECT
        CASE WHEN UPPER(TRIM('~sqlmon')) IN ('N','NO','0','OFF','FALSE','F')
             THEN 'N' ELSE 'Y' END AS sqlmon_on
    FROM dual
) sm
CROSS JOIN (
    -- The look of the report.  Empty = classic (an old caller that never set
    -- the var keeps the classic report); a / c are short forms of the two
    -- mock names.  Anything else forces ORA-01722, like an unknown
    -- template, so a typo never silently produces the wrong look.
    SELECT
        CASE LOWER(TRIM('~design'))
            WHEN 'classic'   THEN 'classic'
            WHEN 'quiet'     THEN 'quiet'
            WHEN 'a'         THEN 'quiet'
            WHEN 'dashboard' THEN 'dashboard'
            WHEN 'dash'      THEN 'dashboard'
            WHEN 'c'         THEN 'dashboard'
            ELSE CASE WHEN TRIM('~design') IS NULL THEN 'classic'
                      ELSE TO_CHAR(TO_NUMBER('x')) END   -- unknown design
        END AS design_name
    FROM dual
) dsg;

-- -------------------------------------------------------------------
-- Derived labels (win_label, step_label, bucket_hours)
--
-- A compact, unit-aware label for any value of "hours":
--   < 1h with whole-minute value  -> "Nm"   (e.g. 15m, 30m)
--   multiple of 168               -> "Nw"   (e.g. 1w, 2w)
--   multiple of 24                -> "Nd"   (e.g. 1d, 3d)
--   multiple of 1                 -> "Nh"   (e.g. 1h, 4h)
--   anything else                 -> "X.YYh"  (decimal hours, dot decimal)
--
-- The per-window offset labels ("-1w", "-36h", ...) are NOT a DEFINE: a
-- substitution variable holds at most 240 characters, so a CSV could not
-- grow with weeks_back.  Sections call off_label(k) from
-- sql/lib/off_label.plsql, which applies these same rules to k * step_hours.
-- -------------------------------------------------------------------
WITH FUNCTION fmt_one(h IN NUMBER) RETURN VARCHAR2 IS
BEGIN
    IF h IS NULL THEN
        RETURN '';
    ELSIF h < 1 AND MOD(h * 60, 1) = 0 THEN
        RETURN TO_CHAR(ROUND(h * 60)) || 'm';
    ELSIF MOD(h, 168) = 0 THEN
        RETURN TO_CHAR(ROUND(h / 168)) || 'w';
    ELSIF MOD(h, 24) = 0 THEN
        RETURN TO_CHAR(ROUND(h / 24)) || 'd';
    ELSIF MOD(h, 1) = 0 THEN
        RETURN TO_CHAR(ROUND(h)) || 'h';
    ELSE
        RETURN TO_CHAR(h, 'FM999990.99', 'NLS_NUMERIC_CHARACTERS=''.,''') || 'h';
    END IF;
END;
SELECT
    fmt_one(TO_NUMBER('~win_hours'))                                  AS win_label,
    fmt_one(TO_NUMBER('~step_hours'))                                 AS step_label,
    TO_CHAR(LEAST(TO_NUMBER('~step_hours'), 1),
            'FM99999999990.999999')                                   AS bucket_hours
FROM dual
/

-- When debug is enabled, announce the live database connection -- which
-- database (name + DBID + host) and the schema we authenticated as -- before
-- any HTML is spooled, so the progress log makes it unambiguous WHICH
-- database/schema produced the report.  Gated on ~debug_termout exactly like
-- sql/lib/debug_log.sql, and prefixed with the same [awr_trend HH24:MI:SS.FFF]
-- stamp.  No SPOOL OFF/APPEND dance is needed (unlike debug_log.sql) because
-- the report spool is not open yet, so the silent timestamp SELECT and the
-- PROMPT cannot leak into the HTML.  All identity vars are already resolved
-- above; this writes nothing to the database.
SELECT TO_CHAR(SYSTIMESTAMP, 'HH24:MI:SS.FF3') AS dbg_ts FROM dual;
SET TERMOUT ~debug_termout
PROMPT [awr_trend ~dbg_ts] connected to ~db_name (DBID ~dbid) on host ~host_name as schema ~caller_user
SET TERMOUT OFF

SPOOL ~report_path

-- -------------------------------------------------------------------
-- HTML prologue
-- -------------------------------------------------------------------
BEGIN
    DBMS_OUTPUT.PUT_LINE('<!DOCTYPE html>');
    DBMS_OUTPUT.PUT_LINE('<html lang="en"><head><meta charset="utf-8">');
    DBMS_OUTPUT.PUT_LINE('<meta name="viewport" content="width=device-width, initial-scale=1">');
    DBMS_OUTPUT.PUT_LINE('<title>AWR Timeline Comparison &mdash; run '
        || '~run_id' || '</title>');
END;
/

@@sql/_style.sql
-- The stylesheets of the visualization sections (20-28), before the
-- design's so quiet / dashboard can override them.
@@sql/lib/viz_head.sql
-- The design's fonts + stylesheet (quiet / dashboard); the no-op stub for
-- classic, so a classic report is byte-identical to before the option.
@@~design_head
@@sql/lib/css_navigation.plsql

BEGIN
    DBMS_OUTPUT.PUT_LINE('</head><body>');
    -- ECharts source: the `echarts` var picks where the library loads from.
    -- Empty (the default) keeps the public CDN -- byte-identical to before.
    -- A non-empty value is used verbatim as the <script src>: a URL points at
    -- an internal mirror, while a local file path is left here as the src and
    -- then INLINED into this report by run_awr_trend.sh after generation
    -- (yielding a single, offline-capable, self-contained HTML file).  Either
    -- way `onerror` flips body.no-charts so tables still render if the script
    -- fails to load (TRIM('') is NULL in Oracle, so empty => CDN branch).
    DBMS_OUTPUT.PUT_LINE('<script src="'
        || CASE WHEN TRIM('~echarts') IS NULL
                THEN 'https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js'
                ELSE '~echarts' END
        || '" onerror="document.body.classList.add(''no-charts'')"></script>');
    -- Fallback banner shown (via body.no-charts) only if the script fails to
    -- load.  Keep the CDN-specific wording when `echarts` is empty so the
    -- default output stays byte-identical; use generic wording otherwise so a
    -- mirror/inline run doesn't misleadingly blame cdn.jsdelivr.net.
    DBMS_OUTPUT.PUT_LINE('<div class="cdn-warn">Charts hidden: '
        || CASE WHEN TRIM('~echarts') IS NULL
                THEN 'the ECharts CDN (cdn.jsdelivr.net) could not be reached.'
                ELSE 'the ECharts library could not be loaded.' END
        || ' Tables still show every number.</div>');
    -- Namespace for per-section data handoff from PL/SQL to ECharts init blocks.
    DBMS_OUTPUT.PUT_LINE('<script>window.AWR_DATA = window.AWR_DATA || {};</script>');
END;
/

-- Render-runtime JS shared across sections.  Each file is a standalone
-- BEGIN/END/ block that emits one <script>; loaded in order so later
-- sections can rely on globals defined here.
@@sql/lib/js_wait_colors.plsql
@@sql/lib/js_microstrip.plsql
@@sql/lib/js_navigation.plsql

-- Optional user-defined timeline markers (milestones).  js_markers.plsql
-- inits window.AWR_MARKERS=[] and defines window.AWR_markLine(); the
-- resolved marker_include file then pushes one marker per milestone --
-- from an on-disk marker_file, from the file-free inline markers var
-- (sql/lib/markers_inline.sql), or nothing (the no-op stub).  The dated
-- charts (sections 00/09/10/11) read these at render time.
@@sql/lib/js_markers.plsql
@@~marker_include

-- v1.6.0: the window component's client half (bars, release flags on the
-- window boundaries, hover) and the entity-link unwrap; reads
-- window.AWR_WIN, which 00_params.sql emits.
@@sql/lib/js_wingrid.plsql
-- v1.6.0: the Timeline view's client half (lane sources, pin, tooltip,
-- stacked activity columns, the full-span ASH chart); extends AWR_WG and
-- must run before any section's inline AWR_TL.take() call.
@@sql/lib/js_timeline.plsql

-- -------------------------------------------------------------------
-- Sections.  Each section is compute+render in one anonymous block;
-- none of them write to the database.  Run order matters: the findings
-- (07) read z-score inputs derived from the same AWR views sections
-- 02-04 already rendered, and overview (08) reuses the same change-bucket
-- logic from 07, so they are emitted in this order.
--
-- Each section is preceded by a DEFINE _dbg_msg + @@sql/lib/debug_log.sql
-- pair that prints a one-line progress marker to standard output when
-- ~debug='Y'.  Enabled by default; see sql/defaults.sql / the wrapper
-- usage banner.  The helper file documents the mechanism in detail.
-- -------------------------------------------------------------------
-- Sections are included in VISUAL order (the rail's order: Triage,
-- Workload, SQL, Storage & config) so the DOM order, the keyboard tab
-- order and the screen-reader order all match what the page shows --
-- the stylesheet no longer re-sorts sections with flex order:.  Every
-- section is an independent recompute, so the order is free; 17 must stay
-- last (it relocates itself into the masthead) and 18 precedes it.
DEFINE _dbg_msg = 'section 00 params (header + nav)'
@@sql/lib/debug_log.sql
@@sql/00_params.sql
DEFINE _dbg_msg = 'section 10 db_time_summary (DB time over the full span)'
@@sql/lib/debug_log.sql
@@sql/10_db_time_summary.sql
DEFINE _dbg_msg = 'section 08 overview (hero strip; recomputes z-scores)'
@@sql/lib/debug_log.sql
@@sql/08_overview.sql
DEFINE _dbg_msg = 'section 09 ash_timeline (ASH stacked-area; often the slowest)'
@@sql/lib/debug_log.sql
@@sql/09_ash_timeline.sql
DEFINE _dbg_msg = 'section 07 summary (z-score findings + heatmap)'
@@sql/lib/debug_log.sql
@@sql/07_summary.sql
DEFINE _dbg_msg = 'section 27 instance map'
@@sql/lib/debug_log.sql
@@sql/27_instance_map.sql
DEFINE _dbg_msg = 'section 20 load vs response time'
@@sql/lib/debug_log.sql
@@sql/20_load_response.sql
DEFINE _dbg_msg = 'section 28 before / after release'
@@sql/lib/debug_log.sql
@@sql/28_release_delta.sql
DEFINE _dbg_msg = 'section 29 who added the load (foreground ASH by service / module / machine / program / user)'
@@sql/lib/debug_log.sql
@@sql/29_who.sql
DEFINE _dbg_msg = 'section 01 windows (aligned begin/end snap pairs)'
@@sql/lib/debug_log.sql
@@sql/01_windows.sql
DEFINE _dbg_msg = 'section 26 window similarity'
@@sql/lib/debug_log.sql
@@sql/26_window_similarity.sql
DEFINE _dbg_msg = 'section 16 day_profile (hour-of-day vs N prior days; skipped when profile_days=0)'
@@sql/lib/debug_log.sql
@@sql/16_day_profile.sql
DEFINE _dbg_msg = 'section 25 onset'
@@sql/lib/debug_log.sql
@@sql/25_onset.sql
DEFINE _dbg_msg = 'section 13 utilization (application usage profile)'
@@sql/lib/debug_log.sql
@@sql/13_utilization.sql
DEFINE _dbg_msg = 'section 30 host and memory (OSSTAT, PGASTAT, SGA components, UNDOSTAT, ASH temp / PGA)'
@@sql/lib/debug_log.sql
@@sql/30_host_memory.sql
DEFINE _dbg_msg = 'section 02 load_profile (SYSSTAT deltas)'
@@sql/lib/debug_log.sql
@@sql/02_load_profile.sql
DEFINE _dbg_msg = 'section 03 sysmetric (SYSMETRIC_SUMMARY averages)'
@@sql/lib/debug_log.sql
@@sql/03_sysmetric.sql
DEFINE _dbg_msg = 'section 04 waits_fg (foreground waits)'
@@sql/lib/debug_log.sql
@@sql/04_waits_fg.sql
DEFINE _dbg_msg = 'section 22 wait latency histograms'
@@sql/lib/debug_log.sql
@@sql/22_wait_histogram.sql
DEFINE _dbg_msg = 'section 05 waits_bg (background waits)'
@@sql/lib/debug_log.sql
@@sql/05_waits_bg.sql
DEFINE _dbg_msg = 'section 24 blocking'
@@sql/lib/debug_log.sql
@@sql/24_blocking.sql
DEFINE _dbg_msg = 'section 06 top_sql (Top-N SQL ranked 5 ways + regression)'
@@sql/lib/debug_log.sql
@@sql/06_top_sql.sql
DEFINE _dbg_msg = 'section 21 volume vs unit cost'
@@sql/lib/debug_log.sql
@@sql/21_volume_cost.sql
DEFINE _dbg_msg = 'section 11 top_sql_ash_breakdown (per-SQL ASH; one cursor per pool)'
@@sql/lib/debug_log.sql
@@sql/11_top_sql_ash_breakdown.sql
DEFINE _dbg_msg = 'section 18 sqlmon (SQL Monitor summaries from DBA_HIST_REPORTS; skipped when sqlmon=N)'
@@sql/lib/debug_log.sql
@@~sqlmon_include
DEFINE _dbg_msg = 'section 23 plan shape (ASH plan lines)'
@@sql/lib/debug_log.sql
@@sql/23_plan_flame.sql
DEFINE _dbg_msg = 'section 14 segment_io (top segments by I/O per window)'
@@sql/lib/debug_log.sql
@@sql/14_segment_io.sql
DEFINE _dbg_msg = 'section 15 file_io (per-file and file-type I/O deltas)'
@@sql/lib/debug_log.sql
@@sql/15_file_io.sql
DEFINE _dbg_msg = 'section 12 param_changes (parameters that differ across windows)'
@@sql/lib/debug_log.sql
@@sql/12_param_changes.sql
DEFINE _dbg_msg = 'section 19 reference (Reading the charts guide + About this report; static)'
@@sql/lib/debug_log.sql
@@sql/19_reference.sql
DEFINE _dbg_msg = 'section 17 narrative (cross-section What changed sentences)'
@@sql/lib/debug_log.sql
@@sql/17_narrative.sql
DEFINE _dbg_msg = 'all sections rendered; writing HTML epilogue'
@@sql/lib/debug_log.sql

-- -------------------------------------------------------------------
-- HTML epilogue
-- -------------------------------------------------------------------
BEGIN
    DBMS_OUTPUT.PUT_LINE('</main>');
    DBMS_OUTPUT.PUT_LINE('<footer class="report">');
    DBMS_OUTPUT.PUT_LINE('Generated by awr_trend.sql v' || '~awr_version'
        || ' &mdash; run ' || '~run_id'
        || ' &mdash; read-only against the source database, no scratch schema.');
    DBMS_OUTPUT.PUT_LINE('</footer>');
END;
/
-- The design's script (quiet / dashboard), after every section so its
-- DOMContentLoaded handler runs after the chrome's; nothing for classic.
@@~design_tail
BEGIN
    DBMS_OUTPUT.PUT_LINE('</body></html>');
END;
/

SPOOL OFF

SET TERMOUT  ON
SET FEEDBACK ON
SET HEADING  ON
SET PAGESIZE 14

PROMPT
PROMPT ============================================================
PROMPT  Report written to: ~report_path
PROMPT  Run id: ~run_id
PROMPT  (read-only run -- no database objects created or modified)
PROMPT ============================================================
PROMPT

WHENEVER SQLERROR CONTINUE

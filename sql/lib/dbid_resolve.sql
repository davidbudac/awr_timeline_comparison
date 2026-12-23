-- sql/lib/dbid_resolve.sql
-- Body of ONE inline view (one row) that decides which AWR histories the
-- report reads and which instant it ends at.  Included by both resolving
-- SELECTs, awr_trend.sql and awr_fleet_extract.sql:
--     CROSS JOIN (
--     @@sql/lib/dbid_resolve.sql
--     ) dbr
--
-- Columns:
--   dbid             freshest DBID of the chosen set (file name, top bar)
--   dbid_list        comma list of the chosen DBIDs (every AWR filter)
--   dbid_skipped     comma list of visible DBIDs left out, NULL when none
--   report_dbid_list dbid_list for DBA_HIST_REPORTS (SQL Monitor), see below
--   req_ts, eff_ts   the requested end, and the end snapped to a snapshot
--
-- Consumed substitution variables: dbids, target_end, win_hours, weeks_back,
-- step, step_unit, inst_num.
--
-- Why this reads the data and not v$database.dbid: in a PDB that returns the
-- DBID of the CDB root, while the rows a PDB sees can be filed under its own
-- CON_DBID, under the CDB DBID, or under both.
--
-- More than one DBID can own visible snapshots:
--   * One after the other.  A non-CDB plugged in as a PDB keeps its older
--     snapshots under the old DBID.  Reading all of them makes the history
--     continuous.
--   * At the same time.  A PDB with snapshots of its own also sees those of
--     the CDB root.  The two must not be mixed: a window can begin in one and
--     end in the other (and is then skipped as a DBID change), and time-range
--     sections count the period twice.
--
-- Rule:
--   1. dbids set: exactly the listed DBIDs that own snapshots.  None of them
--      does: abort (ORA-01722), like an unknown template.
--   2. Rank the histories (ranked below) and take the best one.
--   3. Add every other history that does not overlap it.  An overlapping one
--      is left out and named in dbid_skipped.
-- When no two histories overlap, step 3 keeps all of them, so the result is
-- the same as reading every visible DBID.
--
-- Ranking.  The own history of the container (CON_DBID) wins when it is
-- usable: it is fresh, covers the Current window if any history does, and
-- has 3 covered prior windows (the least the scoring needs) or as many as
-- the best other history.  It is preferred because the root history is
-- partial inside a PDB: snapshots, SQL and ASH, but no SYSSTAT, SYSTEM_EVENT
-- or time model rows.  An own history of one or two manual snapshots is not
-- usable, and then the history that covers the most windows wins.
--
-- Coverage uses the snapshot tolerances of windows_cte.sql.  The restart
-- guard is left out: a restart hits every history of the instance alike.
    WITH prm AS (
        SELECT CASE
                   WHEN UPPER('~target_end') IN ('AUTO','NOW','')
                       THEN TRUNC(SYSDATE, 'HH24')
                   ELSE TO_DATE('~target_end', 'YYYY-MM-DD HH24:MI')
               END                                               AS req_ts,
               TO_NUMBER(SYS_CONTEXT('USERENV','CON_DBID'))      AS con_dbid,
               ',' || REPLACE('~dbids', ' ') || ','              AS pin_csv,
               CASE WHEN TRIM('~dbids') IS NULL THEN 0 ELSE 1 END AS pinned,
               ~win_hours / 24                                   AS win_d,
               ~step * CASE LOWER(TRIM('~step_unit'))
                           WHEN 'h' THEN 1/24
                           WHEN 'd' THEN 1
                           WHEN 'w' THEN 7
                       END                                       AS step_d
        FROM   dual
    ),
    -- One row per visible history.  Its range runs from the first to the
    -- last snapshot instant (END_INTERVAL_TIME).  BEGIN_INTERVAL_TIME of a
    -- first snapshot can reach back to the instance start.
    hist AS (
        SELECT s.dbid,
               MIN(CAST(s.end_interval_time AS DATE))            AS first_ts,
               MAX(CAST(s.end_interval_time AS DATE))            AS last_ts,
               COUNT(*)                                          AS n_snaps,
               MAX(CASE WHEN CAST(s.end_interval_time AS DATE) <= p.req_ts + 5/1440
                        THEN CAST(s.end_interval_time AS DATE) END) AS last_snap_ts,
               COUNT(CASE WHEN CAST(s.end_interval_time AS DATE)
                               BETWEEN p.req_ts - 5/1440 AND p.req_ts + 15/1440
                          THEN 1 END)                            AS edge_snaps
        FROM   dba_hist_snapshot s
        CROSS JOIN prm p
        WHERE  p.pinned = 0
           OR  INSTR(p.pin_csv, ',' || s.dbid || ',') > 0
        GROUP BY s.dbid
    ),
    -- The end each history would give on its own (same rule as eff_ts below).
    hist_end AS (
        SELECT h.*,
               CASE
                   WHEN p.req_ts - h.last_snap_ts <= 15/1440
                        AND h.edge_snaps > 0 THEN p.req_ts
                   ELSE TRUNC(h.last_snap_ts, 'MI')
               END                                               AS own_eff_ts
        FROM   hist h
        CROSS JOIN prm p
    ),
    offs AS (
        SELECT LEVEL - 1 AS k FROM dual CONNECT BY LEVEL <= ~weeks_back + 1
    ),
    wins AS (
        SELECT h.dbid, o.k,
               h.own_eff_ts - o.k * p.step_d - p.win_d           AS s_ts,
               h.own_eff_ts - o.k * p.step_d                     AS e_ts
        FROM   hist_end h
        CROSS JOIN offs o
        CROSS JOIN prm p
        WHERE  h.own_eff_ts IS NOT NULL
    ),
    edges AS (
        SELECT w.dbid, w.k,
               MAX(CASE WHEN CAST(s.end_interval_time AS DATE) <= w.s_ts + 5/1440
                        THEN CAST(s.end_interval_time AS DATE) END) AS b_ts,
               MIN(CASE WHEN CAST(s.end_interval_time AS DATE) >= w.e_ts - 5/1440
                        THEN CAST(s.end_interval_time AS DATE) END) AS e_ts
        FROM   wins w
        JOIN   dba_hist_snapshot s
          ON   s.dbid = w.dbid
         AND   CAST(s.end_interval_time AS DATE)
                   BETWEEN w.s_ts - 15/1440 AND w.e_ts + 15/1440
         AND   (~inst_num = 0 OR s.instance_number = ~inst_num)
        GROUP BY w.dbid, w.k
    ),
    cover AS (
        SELECT dbid,
               MAX(CASE WHEN k = 0 THEN 1 ELSE 0 END)            AS cur_ok,
               COUNT(CASE WHEN k > 0 THEN 1 END)                 AS n_prior
        FROM   edges
        WHERE  b_ts < e_ts
        GROUP BY dbid
    ),
    -- Fresh = ends no earlier than the freshest history does, give or take
    -- 2 hours or one window.  Without it a history that stopped weeks ago
    -- would score full coverage of its own last hours.
    fresh AS (
        SELECT h.dbid, h.first_ts, h.last_ts, h.n_snaps,
               CASE WHEN h.own_eff_ts >= MAX(h.own_eff_ts) OVER ()
                                         - GREATEST(2/24, p.win_d)
                    THEN 1 ELSE 0 END                            AS is_fresh,
               NVL(c.cur_ok, 0)                                  AS cur_ok,
               NVL(c.n_prior, 0)                                 AS n_prior,
               CASE WHEN h.dbid = p.con_dbid THEN 1 ELSE 0 END   AS is_own
        FROM   hist_end h
        CROSS JOIN prm p
        LEFT JOIN cover c ON c.dbid = h.dbid
    ),
    best AS (
        SELECT f.*,
               MAX(CASE WHEN is_fresh = 1 THEN cur_ok  ELSE 0 END) OVER () AS best_cur,
               MAX(CASE WHEN is_fresh = 1 THEN n_prior ELSE 0 END) OVER () AS best_prior
        FROM   fresh f
    ),
    ranked AS (
        SELECT b.*,
               ROW_NUMBER() OVER (ORDER BY
                   CASE WHEN is_own = 1 AND is_fresh = 1
                             AND cur_ok >= best_cur
                             AND n_prior >= LEAST(3, best_prior)
                        THEN 0 ELSE 1 END,
                   is_fresh DESC, cur_ok DESC, n_prior DESC,
                   n_snaps DESC, dbid)                           AS rn
        FROM   best b
    ),
    -- keep = 0 when a better-ranked history overlaps this one.  A history
    -- that itself lost to the best one does not push others out.
    picked AS (
        SELECT r.dbid, r.last_ts,
               CASE
                   WHEN p.pinned = 1 THEN 1
                   WHEN EXISTS (
                       SELECT 1
                       FROM   ranked x
                       JOIN   ranked a ON a.rn = 1
                       WHERE  x.rn < r.rn
                         AND  x.first_ts <= r.last_ts
                         AND  r.first_ts <= x.last_ts
                         AND  (x.rn = 1
                               OR x.last_ts < a.first_ts
                               OR x.first_ts > a.last_ts)) THEN 0
                   ELSE 1
               END                                               AS keep
        FROM   ranked r
        CROSS JOIN prm p
    ),
    chosen AS (
        SELECT MAX(CASE WHEN keep = 1 THEN dbid END)
                   KEEP (DENSE_RANK LAST ORDER BY keep, last_ts) AS dbid,
               LISTAGG(CASE WHEN keep = 1 THEN dbid END, ',')
                   WITHIN GROUP (ORDER BY dbid)                  AS dbid_list,
               LISTAGG(CASE WHEN keep = 0 THEN dbid END, ',')
                   WITHIN GROUP (ORDER BY dbid)                  AS dbid_skipped,
               MAX(CASE WHEN keep = 1 AND dbid = (SELECT con_dbid FROM prm)
                        THEN 1 ELSE 0 END)                       AS has_own
        FROM   picked
    ),
    -- target_end snapped to the snapshot grid of the CHOSEN histories, so an
    -- end that does not land on a snapshot does not leave every window
    -- without one.  The request is kept verbatim when the last snapshot is
    -- at most 15 min before it and one exists in [-5 min, +15 min], the range
    -- windows_cte.sql accepts for the end snapshot.  Otherwise it goes back
    -- to that last snapshot.  No snapshot before it at all: keep the request.
    snp AS (
        SELECT MAX(CASE WHEN CAST(s.end_interval_time AS DATE) <= p.req_ts + 5/1440
                        THEN CAST(s.end_interval_time AS DATE) END) AS last_snap_ts,
               COUNT(CASE WHEN CAST(s.end_interval_time AS DATE)
                               BETWEEN p.req_ts - 5/1440 AND p.req_ts + 15/1440
                          THEN 1 END)                            AS edge_snaps
        FROM   dba_hist_snapshot s
        CROSS JOIN prm p
        WHERE  s.dbid IN (SELECT dbid FROM picked WHERE keep = 1)
    )
    SELECT
        -- CON_DBID only when there is no AWR at all, so the generated
        -- IN (...) list is never empty.
        CASE WHEN c.dbid IS NOT NULL THEN c.dbid
             WHEN p.pinned = 1 THEN TO_NUMBER('x')
             ELSE p.con_dbid END                                 AS dbid,
        NVL(c.dbid_list, TO_CHAR(p.con_dbid))                    AS dbid_list,
        c.dbid_skipped                                           AS dbid_skipped,
        -- DBA_HIST_REPORTS files the reports of a PDB under the CDB DBID, and
        -- a PDB sees only its own.  So when the own history is read and the
        -- visible root history is not, SQL Monitor still reads the CDB DBID.
        NVL(c.dbid_list, TO_CHAR(p.con_dbid))
            || CASE WHEN c.has_own = 1
                         AND INSTR(',' || c.dbid_list || ',',
                                   ',' || v.dbid || ',') = 0
                         AND EXISTS (SELECT 1 FROM dba_hist_snapshot s2
                                     WHERE  s2.dbid = v.dbid)
                    THEN ',' || v.dbid END                       AS report_dbid_list,
        p.req_ts                                                 AS req_ts,
        CASE
            WHEN s.last_snap_ts IS NULL THEN p.req_ts
            WHEN p.req_ts - s.last_snap_ts <= 15/1440
                 AND s.edge_snaps > 0 THEN p.req_ts
            ELSE TRUNC(s.last_snap_ts, 'MI')
        END                                                      AS eff_ts
    FROM   prm p
    CROSS JOIN chosen c
    CROSS JOIN snp s
    CROSS JOIN v$database v

--
-- sql/lib/ix_put.plsql
--
-- The writer of the explorer's data parts (sql/explorer/*.sql), included
-- last in the DECLARE section of each block.
--
-- A data part is one <script type="text/plain" class="awr-part"> element
-- holding base64 of gzip of tab-separated text, so 8 weeks of AWR stay
-- small enough to mail.  The text is a list of tables:
--
--     hash + name  TAB column names       a new table
--     = group                             the rows below belong to this group
--                                         (one or more TAB-separated fields)
--     at-sign + di                        ... and to this DBID + instance
--     t  TAB values                       one row; t is a snap_id (or a time)
--                                         and is left empty when it is the
--                                         previous one + 1
--     ! text                              the view could not be read: G = no
--                                         grant, else the error
--
-- An empty value is NULL.  Text is ASCII: any other character, a backslash,
-- a line break and a less-than sign are written as backslash + 4 hex digits
-- (ASCIISTR).
--
-- di numbers a (DBID, instance): 1000 * rank of the DBID + instance number.
--
-- Usage, inside one PL/SQL block:
--     ix_open;
--     ix_tab('name', 'col,col', q'[SELECT grp, di, t, vals FROM ...]');
--     ix_cum('name', 'col,col', 'dba_hist_sysstat', 'v.stat_name', 'v.value', 'v.stat_name IN (..)');
--     ix_close('part');
--
-- Every query can use the CTE ix_s: the snapshots of the loaded history
-- (dbid, instance_number, snap_id, di, rn = 1 for the first of a di,
-- startup_time, begin_interval_time, end_interval_time).
--
-- Consumed substitution variables: dbid, dbid_list, inst_num, ix_from,
-- ix_last_snap.
--
    TYPE ix_txt_t IS TABLE OF VARCHAR2(4000);
    TYPE ix_num_t IS TABLE OF NUMBER;
    TYPE ix_lst_t IS TABLE OF VARCHAR2(100);

    ix_t   CONSTANT VARCHAR2(1) := CHR(9);
    ix_buf VARCHAR2(32767);
    ix_row VARCHAR2(32767);          -- the last few lines, not yet in ix_buf
    ix_z   BLOB;
    ix_h   BINARY_INTEGER;
    ix_tm  VARCHAR2(2000);           -- seconds per table, into the element's data-secs

    FUNCTION ix_esc(p VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN REPLACE(REPLACE(REPLACE(ASCIISTR(p), CHR(10), '\000A'), CHR(13), '\000D'), '<', '\003C');
    END ix_esc;

    PROCEDURE ix_flush IS
    BEGIN
        ix_buf := ix_buf || ix_row;
        ix_row := NULL;
        IF ix_buf IS NOT NULL THEN
            UTL_COMPRESS.LZ_COMPRESS_ADD(ix_h, ix_z, UTL_RAW.CAST_TO_RAW(ix_buf));
            ix_buf := NULL;
        END IF;
    END ix_flush;

    -- Two buffers: adding every short line to a long string copies that
    -- string each time, which took most of the writer's time.
    PROCEDURE ix_line(p VARCHAR2) IS
    BEGIN
        ix_row := ix_row || p || CHR(10);
        IF LENGTH(ix_row) > 400 THEN
            ix_buf := ix_buf || ix_row;
            ix_row := NULL;
            IF LENGTH(ix_buf) > 8000 THEN ix_flush; END IF;
        END IF;
    END ix_line;

    PROCEDURE ix_open IS
    BEGIN
        DBMS_LOB.CREATETEMPORARY(ix_z, TRUE);
        ix_h := UTL_COMPRESS.LZ_COMPRESS_OPEN(ix_z);
        ix_buf := NULL;
        ix_row := NULL;
    END ix_open;

    PROCEDURE ix_close(p_part VARCHAR2) IS
        c_step CONSTANT PLS_INTEGER := 23040;      -- 31,680 characters of base64 a line
        v_pos  PLS_INTEGER := 1;
        v_len  PLS_INTEGER;
    BEGIN
        ix_flush;
        UTL_COMPRESS.LZ_COMPRESS_CLOSE(ix_h, ix_z);
        v_len := DBMS_LOB.GETLENGTH(ix_z);
        DBMS_OUTPUT.PUT_LINE('<script type="text/plain" class="awr-part" id="awr-part-' || p_part
            || '" data-secs="' || LTRIM(ix_tm) || '">');
        WHILE v_pos <= v_len LOOP
            DBMS_OUTPUT.PUT_LINE(TRANSLATE(UTL_RAW.CAST_TO_VARCHAR2(UTL_ENCODE.BASE64_ENCODE(
                DBMS_LOB.SUBSTR(ix_z, c_step, v_pos))), 'A' || CHR(13) || CHR(10), 'A'));
            v_pos := v_pos + c_step;
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('</script>');
        DBMS_LOB.FREETEMPORARY(ix_z);
    END ix_close;

    FUNCTION ix_snaps RETURN VARCHAR2 IS
    BEGIN
        RETURN 'WITH ix_s AS (SELECT /*+ MATERIALIZE */ dbid, instance_number, snap_id, startup_time,'
            || ' begin_interval_time, end_interval_time,'
            || ' DENSE_RANK() OVER (ORDER BY dbid) * 1000 + instance_number AS di,'
            || ' ROW_NUMBER() OVER (PARTITION BY dbid, instance_number ORDER BY snap_id) AS rn'
            || ' FROM dba_hist_snapshot WHERE dbid IN (~dbid_list)'
            || ' AND (~inst_num = 0 OR instance_number = ~inst_num)'
            || ' AND end_interval_time >= TO_TIMESTAMP(''~ix_from'', ''YYYY-MM-DD HH24:MI:SS'')'
            || ' AND (dbid <> ~dbid OR snap_id <= ~ix_last_snap))';
    END ix_snaps;

    -- One table.  p_sql (the text after the WITH ix_s clause) returns group,
    -- di, t, values, in that order of columns and rows.  p_opt: a view the
    -- report can do without; its error is written into the table instead of
    -- ending the run.  p_esc: the values hold text.
    -- p_ids: bound as :ids when given.
    PROCEDURE ix_tab(p_name VARCHAR2, p_cols VARCHAR2, p_sql VARCHAR2,
                     p_opt BOOLEAN DEFAULT FALSE, p_esc BOOLEAN DEFAULT FALSE,
                     p_ids SYS.ODCIVARCHAR2LIST DEFAULT NULL) IS
        c   SYS_REFCURSOR;
        v_g ix_txt_t;
        v_d ix_num_t;
        v_n ix_num_t;
        v_v ix_txt_t;
        l_g VARCHAR2(4000);
        l_d NUMBER;
        l_n NUMBER;
        v_1 BOOLEAN := TRUE;
        v_0 NUMBER := DBMS_UTILITY.GET_TIME;
        v_r PLS_INTEGER := 0;
    BEGIN
        ix_line(CHR(35) || p_name || ix_t || p_cols);
        IF p_ids IS NULL THEN OPEN c FOR ix_snaps || p_sql; ELSE OPEN c FOR ix_snaps || p_sql USING p_ids; END IF;
        LOOP
            FETCH c BULK COLLECT INTO v_g, v_d, v_n, v_v LIMIT 1000;
            FOR j IN 1 .. v_g.COUNT LOOP
                IF v_1 OR NVL(v_g(j), ' ') <> NVL(l_g, ' ') THEN
                    ix_line('=' || ix_esc(v_g(j)));
                    l_g := v_g(j); l_d := NULL; l_n := NULL; v_1 := FALSE;
                END IF;
                IF l_d IS NULL OR v_d(j) <> l_d THEN
                    ix_line(CHR(64) || TO_CHAR(v_d(j)));
                    l_d := v_d(j); l_n := NULL;
                END IF;
                ix_line(CASE WHEN l_n IS NULL OR v_n(j) <> l_n + 1 THEN TO_CHAR(v_n(j)) END || ix_t
                    || CASE WHEN p_esc THEN ix_esc(v_v(j)) ELSE v_v(j) END);
                l_n := v_n(j);
            END LOOP;
            v_r := v_r + v_g.COUNT;
            EXIT WHEN v_g.COUNT < 1000;
        END LOOP;
        CLOSE c;
        ix_tm := ix_tm || ' ' || p_name || ' ' || TO_CHAR((DBMS_UTILITY.GET_TIME - v_0) / 100, 'FM999990.0') || ' s ' || v_r || ' rows,';
    EXCEPTION
        WHEN OTHERS THEN
            IF NOT p_opt THEN RAISE; END IF;
            IF c%ISOPEN THEN CLOSE c; END IF;
            ix_line('!' || CASE WHEN SQLCODE IN (-942, -1031) THEN 'G' ELSE ix_esc(SUBSTRB(SQLERRM, 1, 300)) END);
    END ix_tab;

    -- A view of cumulative counters (since instance startup), written as the
    -- change since the snapshot before.  p_view is aliased v, p_grp and
    -- p_vals (a list, one value column each, summed) are expressions on it.
    -- A row is written when something changed, and also (so the page can tell
    -- "0" from "not there") when the group first shows: with its count since
    -- startup, or without values at the first snapshot of the history.
    PROCEDURE ix_cum(p_name VARCHAR2, p_cols VARCHAR2, p_view VARCHAR2, p_grp VARCHAR2,
                     p_vals ix_lst_t, p_where VARCHAR2, p_opt BOOLEAN DEFAULT FALSE) IS
        v_x VARCHAR2(4000);
        v_l VARCHAR2(4000);
        v_o VARCHAR2(4000);
        v_w VARCHAR2(4000);
    BEGIN
        FOR j IN 1 .. p_vals.COUNT LOOP
            v_x := v_x || ', SUM(NVL(' || p_vals(j) || ', 0)) AS v' || j;
            v_l := v_l || ', LAG(v' || j || ') OVER (PARTITION BY g, di ORDER BY snap_id) AS l' || j;
            v_o := v_o || CASE WHEN j > 1 THEN ' || CHR(9) || ' END
                || 'TO_CHAR(v' || j || ' - CASE WHEN ls = st THEN l' || j || ' ELSE 0 END)';
            v_w := v_w || ' OR v' || j || ' <> l' || j;
        END LOOP;
        ix_tab(p_name, p_cols,
            ', x AS (SELECT s.di, s.snap_id, s.rn, s.startup_time AS st, ' || p_grp || ' AS g' || v_x
            || ' FROM ix_s s JOIN ' || p_view || ' v ON v.dbid = s.dbid AND v.snap_id = s.snap_id'
            || ' AND v.instance_number = s.instance_number WHERE v.dbid IN (~dbid_list) AND ' || p_where
            || ' GROUP BY s.di, s.snap_id, s.rn, s.startup_time, ' || p_grp || '),'
            || ' y AS (SELECT x.*, LAG(st) OVER (PARTITION BY g, di ORDER BY snap_id) AS ls' || v_l || ' FROM x)'
            || ' SELECT g, di, snap_id, CASE WHEN rn > 1 THEN ' || v_o || ' END FROM y'
            || ' WHERE ls IS NULL OR ls <> st' || v_w
            || ' ORDER BY g, di, snap_id', p_opt);
    END ix_cum;

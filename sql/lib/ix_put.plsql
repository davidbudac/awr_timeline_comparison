--
-- sql/lib/ix_put.plsql
--
-- The writer of the explorer's data parts (sql/explorer/*.sql), included
-- last in the DECLARE section of each block.
--
-- A data part is one packed element (sql/lib/pack.plsql) with the id
-- awr-part-<name>.  It holds tables; a table is a list of groups (one or
-- more TAB-separated fields), a group has rows, and a row belongs to a di
-- (1000 * rank of the DBID + instance number) and a t (a snap_id or a time).
-- Numbers go into packed columns, one per table column, because numbers of
-- one kind next to each other pack best; names and texts go into the text.
-- WORLD.read in sql/explorer/src/20_world.js is the reader and gives back
-- every value exactly, demo/awrdemo/pack.py the twin for the demo page.
--
-- Usage, inside one PL/SQL block:
--     ix_open;
--     ix_tab('name', 'col,col:kind', q'[SELECT grp, di, t, vals FROM ...]');
--     ix_cum('name', 'col,col', 'dba_hist_sysstat', 'v.stat_name', 'v.value', 'v.stat_name IN (..)');
--     ix_close('part');
-- or, for rows that do not come from one query, ix_begin / ix_row / ix_end.
--
-- Kinds.  A kind only says how a column is packed.  Most store the
-- difference to a value the reader already knows: a difference goes in as
-- 0, 1, 2, 3, 4 .. for 0, -1, 1, -2, 2 .. (pk_zz).  <k> is the number of
-- another column of the table.  A value that has no such form (a fraction,
-- a number over ix_large) is written as text.
--     (none)  a whole number                "    the same, the page wants text
--     x       text
--     m       YYYY-MM-DD HH24:MI, as minutes less those of the row above
--     d d<k>  less the value (of column k) in the row above
--     z<k>    less column k; z0 = less t
--     e<k>    0 = equal to column k, else the value + 1
--     r<k>    less the value expected from column k at the rate of the last
--             row with the same first column (gets and rows of a plan by its
--             executions)
--     f<k>    a decimal: count of its decimals, then the digits less those
--             of column k
--     p       a decimal: count of decimals + the digits, or one of the forms
--             n / 1024, n / 60 and n * 100 / q that averages and per-minute
--             rates have (ix_dec)
--     c       CPU time: what elapsed, I/O and the other waits leave over
--     s       a plan hash: its number among the statement's rows of sqlp
--     k       an env hash: its row in env
--     h       waits of an event: less the sum of its rows in hist
--     b1 b2   waits / microseconds of the background sessions: less what ev
--             has for all sessions minus the foreground ones
-- After the table name: :a = t is written as it is (default: as the gap to
-- the row above), :v = as the gap in rows of ev for the same event and di,
-- :gr, :ar = the first group field is a SQL_ID, a number of a group of sqli.
--
-- The text of a table: # and a line of TAB-separated fields (name and kind of
-- t, columns, number of groups, number of values written as text, the q list
-- of kind p, error, seconds and rows), the groups, the values written as text
-- (packed column, value), then the x columns, one value a line.  Error: the
-- view could not be read, G = no grant.  Text is ASCII: any other character,
-- a backslash and a line break are backslash + 4 hex digits (ASCIISTR).
--
-- Every query can use the CTE ix_s: the snapshots of the loaded history
-- (dbid, instance_number, snap_id, di, rn = 1 for the first of a di,
-- startup_time, begin_interval_time, end_interval_time).
--
-- Consumed substitution variables: dbid, dbid_list, inst_num, ix_from,
-- ix_last_snap.
--
    TYPE ix_txt_t  IS TABLE OF VARCHAR2(4000);
    TYPE ix_num_t  IS TABLE OF NUMBER;
    TYPE ix_lst_t  IS TABLE OF VARCHAR2(100);
    TYPE ix_nums_t IS TABLE OF NUMBER INDEX BY PLS_INTEGER;
    TYPE ix_map_t  IS TABLE OF NUMBER INDEX BY VARCHAR2(200);
    TYPE ix_pcs_t  IS TABLE OF VARCHAR2(32767) INDEX BY PLS_INTEGER;
    TYPE ix_buf_t  IS RECORD (b VARCHAR2(32767), p ix_pcs_t);
    TYPE ix_col_t  IS RECORD (k VARCHAR2(1), a PLS_INTEGER, c PLS_INTEGER,     -- kind, its <k>, packed column
                              v NUMBER, w BOOLEAN, up NUMBER, s ix_buf_t);     -- value; is the last whole one above needed, it; texts
    TYPE ix_cols_t IS TABLE OF ix_col_t INDEX BY PLS_INTEGER;

    ix_t     CONSTANT VARCHAR2(1) := CHR(9);
    ix_large CONSTANT NUMBER := 1e14;           -- the page counts in doubles

    -- the table being written
    ix_name  VARCHAR2(30);
    ix_kind  VARCHAR2(2);                       -- of t
    ix_spec  VARCHAR2(400);
    ix_c     ix_cols_t;
    ix_1     PLS_INTEGER;                       -- its packed columns: ix_1 + 0 .. 5 = segments of a group,
                                                -- di and rows of a segment, t as it is, as a gap, SQL_ID
    ix_g     VARCHAR2(4000);                    -- group, di and t of the row above
    ix_d     NUMBER;
    ix_l     NUMBER;
    ix_ng    PLS_INTEGER;                       -- groups, segments of the group, rows of the segment, rows
    ix_ns    PLS_INTEGER;
    ix_nr    PLS_INTEGER;
    ix_n     PLS_INTEGER;
    ix_ref   PLS_INTEGER;                       -- the last SQL_ID, as a number of sqli
    ix_names ix_buf_t;
    ix_q     ix_nums_t;                         -- kind p: q -> its place in the list
    ix_ql    VARCHAR2(4000);
    ix_was   ix_map_t;                          -- kind r: first column + column -> last value
    ix_0     NUMBER;

    -- what later tables look up
    ix_ids   ix_map_t;                          -- SQL_ID -> group of sqli
    ix_plan  ix_map_t;                          -- SQL_ID + plan -> row of the statement in sqlp
    ix_env   ix_map_t;                          -- env hash -> row
    ix_ev    ix_map_t;                          -- event + di -> first row in ev
    ix_eh    ix_map_t;                          -- ... and last row
    ix_et    ix_nums_t;                         -- rows of ev: t, waits, background waits and time, hist sum
    ix_en    ix_nums_t;
    ix_e1    ix_nums_t;
    ix_e2    ix_nums_t;
    ix_es    ix_nums_t;
    ix_ec    PLS_INTEGER;                       -- packed column of ev's waits
    ix_ep    PLS_INTEGER;                       -- the place in ev reached, its last row
    ix_ee    PLS_INTEGER;

    @@sql/lib/pack.plsql

    FUNCTION ix_esc(p VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN REPLACE(REPLACE(REPLACE(ASCIISTR(p), CHR(10), '\000A'), CHR(13), '\000D'), CHR(1), '\0001');
    END ix_esc;

    -- long strings are slow to add to: a new piece every 1000 characters
    PROCEDURE ix_put(p_b IN OUT NOCOPY ix_buf_t, p VARCHAR2) IS
    BEGIN
        p_b.b := p_b.b || p;
        IF LENGTHB(p_b.b) > 1000 THEN
            p_b.p(p_b.p.COUNT + 1) := p_b.b;
            p_b.b := NULL;
        END IF;
    END ix_put;

    PROCEDURE ix_print(p_b ix_buf_t) IS
    BEGIN
        FOR j IN 1 .. p_b.p.COUNT LOOP pk_text(p_b.p(j)); END LOOP;
        pk_text(p_b.b);
    END ix_print;

    FUNCTION ix_val(p VARCHAR2) RETURN NUMBER IS
    BEGIN
        RETURN TO_NUMBER(p);
    EXCEPTION
        WHEN VALUE_ERROR THEN RETURN NULL;
    END ix_val;

    -- a count, small enough for the page
    FUNCTION ix_whole(p NUMBER) RETURN BOOLEAN IS
    BEGIN
        RETURN p BETWEEN 0 AND ix_large AND p = TRUNC(p);
    END ix_whole;

    -- an average or a rate as its view rounds it (15 digits) and
    -- 10_counters.sql after it (11 decimals, or 11 digits below 1)
    FUNCTION ix_round(p NUMBER) RETURN NUMBER IS
        d PLS_INTEGER := 11;
        y NUMBER := p;
    BEGIN
        IF p = 0 THEN RETURN 0; END IF;
        IF p < 1 THEN
            WHILE y * 10 <= 1 LOOP y := y * 10; d := d + 1; END LOOP;
        ELSE
            WHILE y >= 10000 LOOP y := y / 10; d := d - 1; END LOOP;
        END IF;
        RETURN ROUND(p, d);
    END ix_round;

    -- Kinds f and p, two packed columns.  The first says what the second is:
    -- 0 .. 15 and 18 .. 31 the digits of a number with 0 .. 15 and 16 .. 29
    -- decimals, 16 = n / 1024, 17 = n / 60, 32 and up = n * 100 / q.  q is
    -- close to 6000: the centiseconds of a minute the view has a rate for.
    PROCEDURE ix_dec(p_c PLS_INTEGER, p VARCHAR2, p_base NUMBER) IS
        v_dp  PLS_INTEGER := CASE WHEN INSTR(p, '.') > 0 THEN LENGTH(p) - INSTR(p, '.') ELSE 0 END;
        v     NUMBER := ix_val(p);
        n     NUMBER;
        a     NUMBER;
        b     NUMBER;
        k     NUMBER;
        r     NUMBER;
        p0    NUMBER := 0;
        q0    NUMBER := 1;
        p1    NUMBER := 1;
        q1    NUMBER := 0;
    BEGIN
        IF v IS NULL OR v_dp > 29 OR INSTR(p, 'E') > 0 OR (v < 0 AND p_base IS NULL) THEN
            pk_exc(p_c, p);
            RETURN;
        END IF;
        n := v * 10 ** v_dp;
        IF p_base IS NOT NULL THEN
            pk_num(p_c, v_dp);
            pk_num(p_c + 1, pk_zz(n - p_base * 10 ** v_dp));
            RETURN;
        END IF;
        IF v_dp > 5 AND v < 1e9 THEN
            IF v * 1024 = TRUNC(v * 1024) THEN
                pk_num(p_c, 16); pk_num(p_c + 1, v * 1024);
                RETURN;
            END IF;
            r := ROUND(v * 60);
            IF ix_round(r / 60) = v THEN
                pk_num(p_c, 17); pk_num(p_c + 1, r);
                RETURN;
            END IF;
            -- the simplest fraction that rounds to v, by its continued fraction
            a := n; b := 100 * 10 ** v_dp;
            WHILE b > 0 LOOP
                k := TRUNC(a / b); r := a - k * b; a := b; b := r;
                r := k * p1 + p0; p0 := p1; p1 := r;
                r := k * q1 + q0; q0 := q1; q1 := r;
                EXIT WHEN q1 > 7000;
                IF p1 > 0 AND ABS(p1 * 100 / q1 - v) < 1e-9 AND ix_round(p1 * 100 / q1) = v THEN
                    k := GREATEST(1, TRUNC((12000 + q1) / (2 * q1)));
                    IF NOT ix_q.EXISTS(q1 * k) AND ix_q.COUNT < 220 THEN
                        ix_ql := ix_ql || CASE WHEN ix_q.COUNT > 0 THEN ',' END || q1 * k;
                        ix_q(q1 * k) := ix_q.COUNT;
                    END IF;
                    IF ix_q.EXISTS(q1 * k) THEN
                        pk_num(p_c, 32 + ix_q(q1 * k)); pk_num(p_c + 1, p1 * k);
                        RETURN;
                    END IF;
                    EXIT;
                END IF;
            END LOOP;
        END IF;
        pk_num(p_c, CASE WHEN v_dp < 16 THEN v_dp ELSE v_dp + 2 END);
        pk_num(p_c + 1, n);
    END ix_dec;

    PROCEDURE ix_open IS
    BEGIN
        pk_open;
        ix_ids.DELETE; ix_plan.DELETE; ix_env.DELETE; ix_ev.DELETE; ix_eh.DELETE;
        ix_et.DELETE; ix_en.DELETE; ix_e1.DELETE; ix_e2.DELETE; ix_es.DELETE;
    END ix_open;

    PROCEDURE ix_close(p_part VARCHAR2) IS
    BEGIN
        -- kind h: the sums are known when hist is written
        FOR r IN 1 .. ix_et.COUNT LOOP
            IF ix_whole(ix_en(r)) OR ix_en(r) IS NULL THEN
                pk_num(ix_ec, CASE WHEN ix_es(r) = 0 THEN ix_en(r) ELSE pk_zz(ix_en(r) - ix_es(r)) END);
            ELSE
                pk_exc(ix_ec, NULL);            -- ix_row has written it
            END IF;
        END LOOP;
        pk_close('awr-part-' || p_part);
    END ix_close;

    PROCEDURE ix_begin(p_name VARCHAR2, p_cols VARCHAR2) IS
        v_s VARCHAR2(400);
        v_c PLS_INTEGER;
        v_0 ix_buf_t;
    BEGIN
        ix_name := SUBSTR(p_name, 1, INSTR(p_name || ':', ':') - 1);
        ix_kind := SUBSTR(p_name, LENGTH(ix_name) + 2);
        ix_spec := p_cols;
        ix_c.DELETE; ix_was.DELETE; ix_q.DELETE; pk_x.DELETE;
        ix_ql := NULL; ix_names := v_0; ix_g := NULL; ix_d := NULL; ix_l := NULL;
        ix_ng := 0; ix_ns := 0; ix_nr := 0; ix_n := 0; ix_ref := 0;
        ix_1 := pk_new;
        FOR j IN 1 .. 5 LOOP v_c := pk_new; END LOOP;
        FOR j IN 1 .. LENGTH(p_cols) - NVL(LENGTH(REPLACE(p_cols, ',')), 0) + 1 LOOP
            v_s := REGEXP_SUBSTR(p_cols, '[^,]+', 1, j);
            v_s := SUBSTR(v_s, INSTR(v_s || ':', ':') + 1);
            ix_c(j).k := NVL(SUBSTR(v_s, 1, 1), 'n');
            ix_c(j).a := TO_NUMBER(SUBSTR(v_s, 2));
            ix_c(j).up := 0;
            IF ix_c(j).k <> 'x' THEN ix_c(j).c := pk_new; END IF;
            IF ix_c(j).k IN ('f', 'p') THEN v_c := pk_new; END IF;
            IF ix_c(j).k = 'h' THEN ix_ec := ix_c(j).c; END IF;
            IF ix_c(j).k IN ('d', 'm') THEN ix_c(NVL(ix_c(j).a, j)).w := TRUE; END IF;
        END LOOP;
    END ix_begin;

    PROCEDURE ix_row(p_g VARCHAR2, p_d NUMBER, p_n NUMBER, p_v VARCHAR2) IS
        n   CONSTANT PLS_INTEGER := ix_c.COUNT;
        g   VARCHAR2(4000);
        s   VARCHAR2(32767);
        p   PLS_INTEGER := 1;
        q   PLS_INTEGER;
        a   PLS_INTEGER;
        x   NUMBER;                 -- the value
        z   NUMBER;                 -- ... packed; NULL = it has no packed form
        r   PLS_INTEGER;            -- its event's row in ev
        k   VARCHAR2(1);
    BEGIN
        IF ix_ng = 0 OR p_g <> ix_g OR (p_g IS NULL AND ix_g IS NOT NULL) OR (p_g IS NOT NULL AND ix_g IS NULL) THEN
            IF ix_ng > 0 THEN pk_num(ix_1, ix_ns); pk_num(ix_1 + 2, ix_nr); END IF;
            ix_ng := ix_ng + 1; ix_ns := 0; ix_d := NULL;
            g := SUBSTR(p_g, 1, INSTR(p_g || ix_t, ix_t) - 1);
            s := p_g;
            IF ix_kind LIKE '_r' THEN
                IF g IS NOT NULL AND ix_ids.EXISTS(g) THEN
                    pk_num(ix_1 + 5, pk_zz(ix_ids(g) - ix_ref) + 1);
                    ix_ref := ix_ids(g);
                    s := SUBSTR(p_g, LENGTH(g) + 1);
                ELSE
                    pk_num(ix_1 + 5, 0);
                END IF;
            ELSIF ix_name = 'sqli' THEN
                ix_ids(g) := ix_ng;
            END IF;
            ix_put(ix_names, ix_esc(s) || CHR(10));
            ix_g := p_g;
        END IF;
        IF ix_d IS NULL OR p_d <> ix_d THEN
            IF ix_d IS NOT NULL THEN pk_num(ix_1 + 2, ix_nr); END IF;
            pk_num(ix_1 + 1, p_d);
            ix_ns := ix_ns + 1; ix_nr := 0; ix_d := p_d; ix_l := NULL;
            ix_was.DELETE;
            IF ix_kind = 'v' OR ix_name = 'ev' THEN
                g := SUBSTR(ix_g, 1, INSTR(ix_g || ix_t, ix_t) - 1) || ix_t || p_d;
                IF ix_name = 'ev' THEN
                    ix_ev(g) := ix_n + 1;
                ELSIF ix_ev.EXISTS(g) THEN
                    ix_ep := ix_ev(g); ix_ee := ix_eh(g);
                ELSE
                    ix_ep := 1; ix_ee := 0;
                END IF;
                ix_l := NULL;
            END IF;
        END IF;

        -- t.  ix_ep is the first row of ev not passed yet
        IF ix_kind LIKE 'a%' THEN
            pk_num(ix_1 + 3, p_n);
        ELSIF ix_kind = 'v' THEN
            q := ix_ep;
            WHILE q <= ix_ee AND ix_et(q) < p_n LOOP q := q + 1; END LOOP;
            IF q <= ix_ee AND ix_et(q) = p_n THEN
                r := q;
                pk_num(ix_1 + 4, q - ix_ep + 1);
                ix_ep := q + 1;
            ELSE
                pk_num(ix_1 + 4, 0);
                pk_num(ix_1 + 3, p_n - NVL(ix_l, 0));
            END IF;
        ELSIF ix_l IS NULL THEN
            pk_num(ix_1 + 3, p_n);
        ELSE
            pk_num(ix_1 + 4, p_n - ix_l);
        END IF;
        ix_l := p_n;

        FOR i IN 1 .. n LOOP
            -- a TAB is one byte, also in the middle of UTF-8
            IF i < n THEN q := INSTRB(p_v, ix_t, p); ELSE q := 0; END IF;
            IF q > 0 THEN s := SUBSTRB(p_v, p, q - p); p := q + 1; ELSE s := SUBSTRB(p_v, p); p := 32767; END IF;
            k := ix_c(i).k;
            IF k = 'x' THEN
                FOR j IN 0 .. CEIL(NVL(LENGTH(s), 0) / 6000) - 1 LOOP
                    ix_put(ix_c(i).s, REPLACE(ix_esc(SUBSTR(s, j * 6000 + 1, 6000)), ix_t, '\0009'));
                END LOOP;
                ix_put(ix_c(i).s, CHR(10));
                CONTINUE;
            END IF;
            x := NULL;
            IF s IS NULL THEN
                IF k <> 'h' THEN pk_num(ix_c(i).c, NULL); END IF;
            ELSIF k = 'n' AND s = '0' THEN
                x := 0;
                pk_num(ix_c(i).c, 0);
            ELSIF k = 'm' THEN
                x := ROUND((TO_DATE(s, 'YYYY-MM-DD HH24:MI') - DATE '1970-01-01') * 1440);
                pk_num(ix_c(i).c, pk_zz(x - ix_c(i).up));
            ELSIF k IN ('f', 'p') THEN
                ix_dec(ix_c(i).c, s, CASE WHEN ix_c(i).a > 0 THEN ix_c(ix_c(i).a).v END);
            ELSE
                x := ix_val(s);
                z := NULL;
                a := ix_c(i).a;
                IF k IN ('n', '"') THEN
                    z := x;
                ELSIF ABS(x) <= ix_large AND x = TRUNC(x) THEN
                    CASE k
                        WHEN 'd' THEN z := pk_zz(x - ix_c(NVL(a, i)).up);
                        WHEN 'z' THEN z := pk_zz(x - CASE WHEN a = 0 THEN p_n ELSE ix_c(a).v END);
                        WHEN 'e' THEN z := CASE WHEN x = ix_c(a).v THEN 0 ELSE x + 1 END;
                        WHEN 'r' THEN
                            z := x;
                            g := ix_c(1).v || ',';
                            IF g <> ',' AND ix_c(a).v > 0 AND ix_was.EXISTS(g || i) AND ix_was.EXISTS(g || a) AND ix_was(g || a) > 0 THEN
                                z := pk_zz(x - TRUNC((ix_was(g || i) * ix_c(a).v + TRUNC(ix_was(g || a) / 2)) / ix_was(g || a)));
                            END IF;
                        WHEN 's' THEN IF ix_plan.EXISTS(ix_g || ' ' || x) THEN z := ix_plan(ix_g || ' ' || x); END IF;
                        WHEN 'k' THEN IF ix_env.EXISTS(x) THEN z := ix_env(x); END IF;
                        WHEN 'b' THEN z := CASE WHEN r IS NULL THEN x ELSE pk_zz(x - CASE a WHEN 1 THEN ix_e1(r) ELSE ix_e2(r) END) END;
                        ELSE NULL;
                    END CASE;
                END IF;
                IF k = 'c' OR (k = 'h' AND ix_whole(x)) THEN
                    NULL;                       -- needs the whole row, the whole part
                ELSIF k = 'h' THEN
                    pk_x(pk_x.COUNT + 1) := ix_c(i).c || ix_t || s;
                ELSIF z >= 0 AND z = TRUNC(z) THEN
                    pk_num(ix_c(i).c, z);
                ELSE
                    pk_exc(ix_c(i).c, s);
                END IF;
            END IF;
            ix_c(i).v := x;
        END LOOP;
        FOR i IN 1 .. n LOOP
            IF ix_c(i).k = 'c' THEN
                x := ix_c(i).v;
                z := pk_zz(ix_c(i - 1).v - ix_c(i + 1).v - ix_c(i + 2).v - ix_c(i + 3).v - ix_c(i + 4).v - x);
                IF x IS NOT NULL AND (z IS NULL OR z <> TRUNC(z)) THEN pk_exc(ix_c(i).c, TO_CHAR(x)); ELSE pk_num(ix_c(i).c, z); END IF;
            ELSIF ix_c(i).k = 'r' AND ix_c(1).v IS NOT NULL THEN
                ix_was(ix_c(1).v || ',' || i) := ix_c(i).v;
                ix_was(ix_c(1).v || ',' || ix_c(i).a) := ix_c(ix_c(i).a).v;
            END IF;
            IF ix_c(i).w AND ABS(ix_c(i).v) <= ix_large AND ix_c(i).v = TRUNC(ix_c(i).v) THEN ix_c(i).up := ix_c(i).v; END IF;
        END LOOP;

        -- what later tables look up
        ix_nr := ix_nr + 1;
        ix_n := ix_n + 1;
        IF ix_name = 'ev' THEN
            ix_et(ix_n) := p_n;
            ix_en(ix_n) := ix_c(1).v;
            ix_e1(ix_n) := NVL(ix_c(1).v - ix_c(3).v, 0);
            ix_e2(ix_n) := NVL(ix_c(2).v - ix_c(4).v, 0);
            ix_es(ix_n) := 0;
            ix_eh(SUBSTR(ix_g, 1, INSTR(ix_g || ix_t, ix_t) - 1) || ix_t || p_d) := ix_n;
        ELSIF ix_name = 'hist' THEN
            IF r IS NOT NULL AND ix_whole(ix_c(1).v) THEN ix_es(r) := ix_es(r) + ix_c(1).v; END IF;
        ELSIF ix_name = 'sqlp' THEN
            ix_plan(ix_g || ' ' || p_n) := ix_nr - 1;
        ELSIF ix_name = 'env' THEN
            ix_env(p_n) := ix_n - 1;
        END IF;
    END ix_row;

    -- p_err: the rows written so far do not count
    PROCEDURE ix_end(p_err VARCHAR2 DEFAULT NULL) IS
        v_0 pk_col_t;
        v_b ix_buf_t;
    BEGIN
        IF p_err IS NOT NULL THEN
            FOR j IN ix_1 .. pk_c.COUNT LOOP pk_c(j) := v_0; END LOOP;
            FOR i IN 1 .. ix_c.COUNT LOOP ix_c(i).s := v_b; END LOOP;
            ix_names := v_b; ix_ql := NULL; pk_x.DELETE; ix_ng := 0; ix_n := 0;
            IF ix_name = 'hist' THEN FOR r IN 1 .. ix_es.COUNT LOOP ix_es(r) := 0; END LOOP; END IF;
        ELSIF ix_ng > 0 THEN
            pk_num(ix_1, ix_ns); pk_num(ix_1 + 2, ix_nr);
        END IF;
        pk_text(CHR(35) || ix_name || ':' || ix_kind || ix_t || ix_spec || ix_t || ix_ng || ix_t || pk_x.COUNT || ix_t || ix_ql || ix_t || p_err
            || ix_t || TO_CHAR((DBMS_UTILITY.GET_TIME - ix_0) / 100, 'FM999990.0') || ' s ' || ix_n || ' rows' || CHR(10));
        ix_print(ix_names);
        FOR j IN 1 .. pk_x.COUNT LOOP pk_text(pk_x(j) || CHR(10)); END LOOP;
        FOR i IN 1 .. ix_c.COUNT LOOP
            IF ix_c(i).k = 'x' THEN ix_print(ix_c(i).s); END IF;
        END LOOP;
        pk_x.DELETE;
    END ix_end;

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
    -- di, t, values (TAB-separated), in that order of columns and rows.
    -- p_opt: a view the report can do without; its error is written into the
    -- table instead of ending the run.  p_ids: bound as :ids when given.
    PROCEDURE ix_tab(p_name VARCHAR2, p_cols VARCHAR2, p_sql VARCHAR2,
                     p_opt BOOLEAN DEFAULT FALSE, p_ids SYS.ODCIVARCHAR2LIST DEFAULT NULL) IS
        c   SYS_REFCURSOR;
        v_g ix_txt_t;
        v_d ix_num_t;
        v_n ix_num_t;
        v_v ix_txt_t;
    BEGIN
        ix_0 := DBMS_UTILITY.GET_TIME;
        ix_begin(p_name, p_cols);
        IF p_ids IS NULL THEN OPEN c FOR ix_snaps || p_sql; ELSE OPEN c FOR ix_snaps || p_sql USING p_ids; END IF;
        LOOP
            FETCH c BULK COLLECT INTO v_g, v_d, v_n, v_v LIMIT 1000;
            FOR j IN 1 .. v_g.COUNT LOOP ix_row(v_g(j), v_d(j), v_n(j), v_v(j)); END LOOP;
            EXIT WHEN v_g.COUNT < 1000;
        END LOOP;
        CLOSE c;
        ix_end;
    EXCEPTION
        WHEN OTHERS THEN
            IF NOT p_opt THEN RAISE; END IF;
            IF c%ISOPEN THEN CLOSE c; END IF;
            ix_end(CASE WHEN SQLCODE IN (-942, -1031) THEN 'G' ELSE ix_esc(SUBSTRB(SQLERRM, 1, 300)) END);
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

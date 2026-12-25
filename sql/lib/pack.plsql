--
-- sql/lib/pack.plsql
--
-- Packs text and columns of whole numbers into one HTML element, about a
-- fifth to a tenth of their size.  Included in the DECLARE section of a
-- block; nothing is stored in the database.  sql/lib/src/js_unpack.js opens
-- the element in the browser and gives back exactly what was put in.
-- demo/awrdemo/pack.py is its twin for the demo pages and the tests.
--
-- Usage, inside one PL/SQL block:
--     pk_open;
--     pk_text('...');                 any number of times, plain ASCII only
--     c := pk_new; pk_num(c, 42);     a column; NULL is kept (pk_exc: a value
--                                     that is no whole number)
--     pk_close('awr-page');           prints the element with this id
--
-- What the element holds, from the inside out:
--   1. the text without its repeats: a stretch of 40 characters or more that
--      was there before is replaced by three numbers in the columns 2 to 4:
--      the characters since the last stretch, how far back it starts (0 = as
--      far as the last one) and its length less 40.  gzip alone only looks
--      back 32 KB.  Of what is left, a number of 4 to 15 digits becomes one
--      CHR(1) and goes to column 1.
--   2. a column: one byte per number, then the rest of the numbers.  The
--      byte holds the count of hex digits less 1 and the first of them, the
--      rest is the other hex digits, two in a byte.  F0 is NULL, 10 a number
--      that is negative, broken or over 64 bits: it is in pk_x as text.
--   3. text, columns and a directory (length of the text before and after
--      step 1, then the two lengths of every column; its own length in the
--      last 8 characters) in one gzip stream.
--   4. that in base 94: 9 bytes are 11 printable characters, without the
--      less-than sign.  Every line ends with a dot, for SQL*Plus cuts
--      trailing blanks.
--
-- The text is ASCII, so SUBSTRB, INSTRB and LENGTHB count the same as SUBSTR
-- and the others; in a database with a character set like AL32UTF8 those read
-- a string from its start each time, which takes ten times as long here.
--
    TYPE pk_txt_t IS TABLE OF VARCHAR2(32767) INDEX BY PLS_INTEGER;
    TYPE pk_col_t IS RECORD (a pk_txt_t, b pk_txt_t, x VARCHAR2(6000), y VARCHAR2(6000));
    TYPE pk_cols_t IS TABLE OF pk_col_t INDEX BY PLS_INTEGER;
    TYPE pk_pos_t IS TABLE OF PLS_INTEGER INDEX BY VARCHAR2(40);

    pk_page CONSTANT PLS_INTEGER := 32000;
    pk_min  CONSTANT PLS_INTEGER := 40;
    pk_c    pk_cols_t;
    pk_t    pk_txt_t;               -- the text, in pages of pk_page characters
    pk_s    VARCHAR2(32767);        -- the page being filled
    pk_r    VARCHAR2(4000);         -- ... and what is not in it yet
    pk_l    VARCHAR2(32767);        -- text without repeats, not yet compressed
    pk_x    pk_txt_t;               -- column number, TAB, a value pk_num has no form for
    pk_z    BLOB;
    pk_h    BINARY_INTEGER;
    pk_n    PLS_INTEGER;            -- bytes of text compressed

    FUNCTION pk_new RETURN PLS_INTEGER IS
        c PLS_INTEGER := pk_c.COUNT + 1;
    BEGIN
        pk_c(c).x := NULL;
        RETURN c;
    END pk_new;

    PROCEDURE pk_open IS
        c PLS_INTEGER;
    BEGIN
        pk_c.DELETE; pk_t.DELETE; pk_x.DELETE;
        pk_s := NULL; pk_r := NULL; pk_l := NULL; pk_n := 0;
        FOR j IN 1 .. 4 LOOP c := pk_new; END LOOP;
    END pk_open;

    -- a value without a packed form: a mark in the column, the value as text
    -- in pk_x, which the caller writes (NULL: it is there already)
    PROCEDURE pk_exc(p_c PLS_INTEGER, p VARCHAR2) IS
    BEGIN
        pk_c(p_c).a(pk_c(p_c).a.COUNT + 1) := pk_c(p_c).x || '10';
        pk_c(p_c).x := NULL;
        IF p IS NOT NULL THEN pk_x(pk_x.COUNT + 1) := p_c || CHR(9) || p; END IF;
    END pk_exc;

    PROCEDURE pk_num(p_c PLS_INTEGER, p_n NUMBER) IS
        h VARCHAR2(20);
    BEGIN
        IF p_n IS NULL THEN
            pk_c(p_c).x := pk_c(p_c).x || 'F0';
        ELSE
            h := TO_CHAR(p_n, 'FMXXXXXXXXXXXXXXXX');
            IF h LIKE '#%' OR p_n <> TRUNC(p_n) THEN
                pk_exc(p_c, TO_CHAR(p_n));
            ELSE
                pk_c(p_c).x := pk_c(p_c).x || SUBSTRB('0123456789ABCDEF', LENGTHB(h), 1) || SUBSTRB(h, 1, 1);
                pk_c(p_c).y := pk_c(p_c).y || SUBSTRB(h, 2);
            END IF;
        END IF;
        -- long strings are slow to add to: a new piece every 1000 characters
        IF LENGTHB(pk_c(p_c).x) > 1000 THEN
            pk_c(p_c).a(pk_c(p_c).a.COUNT + 1) := pk_c(p_c).x;
            pk_c(p_c).x := NULL;
        END IF;
        IF LENGTHB(pk_c(p_c).y) > 1000 THEN
            pk_c(p_c).b(pk_c(p_c).b.COUNT + 1) := pk_c(p_c).y;
            pk_c(p_c).y := NULL;
        END IF;
    END pk_num;

    -- a difference: 0, -1, 1, -2, 2 .. as 0, 1, 2, 3, 4 ..; a fraction has no
    -- such form and stays one
    FUNCTION pk_zz(p NUMBER) RETURN NUMBER IS
    BEGIN
        RETURN CASE WHEN p <> TRUNC(p) THEN 0.5 WHEN p < 0 THEN -2 * p - 1 ELSE 2 * p END;
    END pk_zz;

    -- every page is full but the last, so a position tells its page
    PROCEDURE pk_fill(p VARCHAR2) IS
        n PLS_INTEGER := pk_page - NVL(LENGTHB(pk_s), 0);
    BEGIN
        IF p IS NULL THEN RETURN; END IF;
        pk_s := pk_s || SUBSTRB(p, 1, n);
        IF LENGTHB(p) >= n THEN
            pk_t(pk_t.COUNT + 1) := pk_s;
            pk_s := SUBSTRB(p, n + 1);
        END IF;
    END pk_fill;

    PROCEDURE pk_text(p VARCHAR2) IS
    BEGIN
        IF NVL(LENGTHB(pk_r), 0) + NVL(LENGTHB(p), 0) > 4000 THEN
            pk_fill(pk_r);
            pk_r := NULL;
            IF LENGTHB(p) > 4000 THEN pk_fill(p); RETURN; END IF;
        END IF;
        pk_r := pk_r || p;
    END pk_text;

    PROCEDURE pk_add(p RAW) IS
    BEGIN
        IF p IS NOT NULL THEN UTL_COMPRESS.LZ_COMPRESS_ADD(pk_h, pk_z, p); END IF;
    END pk_add;

    -- pk_l into the gzip stream, its numbers into column 1
    PROCEDURE pk_flush IS
        x VARCHAR2(32767) := TRANSLATE(pk_l, '123456789', '000000000');
        o VARCHAR2(32767);
        u VARCHAR2(32767);
        r VARCHAR2(15);
        a PLS_INTEGER := 1;
        i PLS_INTEGER := 1;
        l PLS_INTEGER;
        z PLS_INTEGER;
    BEGIN
        IF pk_l IS NULL THEN RETURN; END IF;
        LOOP
            i := INSTRB(x, '0000', i);
            EXIT WHEN i = 0;
            r := SUBSTRB(x, i, 15);
            l := LENGTHB(r) - NVL(LENGTHB(LTRIM(r, '0')), 0);
            r := LTRIM(SUBSTRB(pk_l, i, l), '0');
            z := l - NVL(LENGTHB(r), 0);
            IF l - z >= 4 THEN
                u := u || SUBSTRB(pk_l, a, i + z - a) || CHR(1);
                IF LENGTHB(u) > 400 THEN o := o || u; u := NULL; END IF;
                pk_num(1, TO_NUMBER(r));
                a := i + l;
            END IF;
            i := i + l;
        END LOOP;
        o := o || u || SUBSTRB(pk_l, a);
        pk_add(UTL_RAW.CAST_TO_RAW(o));
        pk_n := pk_n + LENGTHB(o);
        pk_l := NULL;
    END pk_flush;

    PROCEDURE pk_keep(p VARCHAR2) IS
    BEGIN
        IF NVL(LENGTHB(pk_l), 0) + NVL(LENGTHB(p), 0) > 32000 THEN pk_flush; END IF;
        pk_l := pk_l || p;
    END pk_keep;

    -- the pages without what was there before.  A match is looked for after
    -- every blank, line break, double quote and opening parenthesis: the
    -- pk_min characters from there are remembered with their place.  It grows
    -- in both directions, but not over the end of a page.
    PROCEDURE pk_squeeze IS
        v_at pk_pos_t;
        s    VARCHAR2(32767);
        t    VARCHAR2(32767);       -- s with a line break for each of the four
        w    VARCHAR2(32767);       -- the page of the match; reading it from pk_t each time is slow
        v_w  PLS_INTEGER := 0;
        k    VARCHAR2(40);
        n    PLS_INTEGER;
        v_0  PLS_INTEGER;           -- characters before this page
        p    PLS_INTEGER;
        v_a  PLS_INTEGER;           -- first character not written yet
        q    PLS_INTEGER;           -- page and place of the match
        o    PLS_INTEGER;
        l    PLS_INTEGER;
        m    PLS_INTEGER;
        b    PLS_INTEGER;
        d    PLS_INTEGER;
        v_d  PLS_INTEGER := 0;
        v_r  PLS_INTEGER := 0;      -- characters since the last match
    BEGIN
        FOR g IN 1 .. pk_t.COUNT LOOP
            s := pk_t(g); n := LENGTHB(s); v_0 := (g - 1) * pk_page;
            t := TRANSLATE(s, ' "(', CHR(10) || CHR(10) || CHR(10));
            p := 1; v_a := 1;
            LOOP
                p := INSTRB(t, CHR(10), p) + 1;
                EXIT WHEN p = 1 OR p + pk_min - 1 > n;
                k := SUBSTRB(s, p, pk_min);
                o := CASE WHEN v_at.EXISTS(k) THEN v_at(k) END;
                v_at(k) := v_0 + p;
                IF o IS NOT NULL THEN
                    d := v_0 + p - o;
                    q := TRUNC((o - 1) / pk_page) + 1;
                    o := o - (q - 1) * pk_page;
                    IF q <> v_w THEN w := pk_t(q); v_w := q; END IF;
                    l := pk_min;
                    m := LEAST(n - p, LENGTHB(w) - o) + 1;
                    WHILE l + 64 <= m AND SUBSTRB(w, o + l, 64) = SUBSTRB(s, p + l, 64) LOOP l := l + 64; END LOOP;
                    WHILE l + 8 <= m AND SUBSTRB(w, o + l, 8) = SUBSTRB(s, p + l, 8) LOOP l := l + 8; END LOOP;
                    WHILE l < m AND SUBSTRB(w, o + l, 1) = SUBSTRB(s, p + l, 1) LOOP l := l + 1; END LOOP;
                    b := 0;
                    WHILE p - b > v_a AND o - b > 1 AND SUBSTRB(w, o - b - 1, 1) = SUBSTRB(s, p - b - 1, 1) LOOP b := b + 1; END LOOP;
                    pk_keep(SUBSTRB(s, v_a, p - b - v_a));
                    pk_num(2, v_r + p - b - v_a);
                    pk_num(3, CASE WHEN d = v_d THEN 0 ELSE d END);
                    pk_num(4, l + b - pk_min);
                    v_r := 0; v_d := d;
                    p := p + l; v_a := p;
                    -- a match may start right behind this one
                    p := GREATEST(p - 1, 1);
                END IF;
            END LOOP;
            IF v_a <= n THEN
                pk_keep(SUBSTRB(s, v_a));
                v_r := v_r + n - v_a + 1;
            END IF;
        END LOOP;
        pk_flush;
    END pk_squeeze;

    PROCEDURE pk_close(p_id VARCHAR2) IS
        c_4   CONSTANT NUMBER := 78074896;          -- 94 ** 4
        c_len CONSTANT PLS_INTEGER := 16380;        -- bytes in a line
        TYPE two_t IS TABLE OF VARCHAR2(2) INDEX BY PLS_INTEGER;
        v_2   two_t;
        v_abc VARCHAR2(94);
        v_dir VARCHAR2(32767);
        v_len PLS_INTEGER;
        v_a   PLS_INTEGER;
        v_b   PLS_INTEGER;
        w     VARCHAR2(32767);
        r     VARCHAR2(1);
        h     VARCHAR2(32767);
        o     VARCHAR2(32767);
        u     VARCHAR2(400);
        v_pos PLS_INTEGER := 1;
        x     NUMBER;
        y     NUMBER;
        a     PLS_INTEGER;
        b     PLS_INTEGER;
        c     PLS_INTEGER;
    BEGIN
        pk_fill(pk_r);
        IF pk_s IS NOT NULL THEN pk_t(pk_t.COUNT + 1) := pk_s; END IF;
        v_len := CASE WHEN pk_t.COUNT > 0 THEN (pk_t.COUNT - 1) * pk_page + LENGTHB(pk_t(pk_t.COUNT)) ELSE 0 END;
        DBMS_LOB.CREATETEMPORARY(pk_z, TRUE);
        pk_h := UTL_COMPRESS.LZ_COMPRESS_OPEN(pk_z, 9);
        pk_squeeze;
        v_dir := v_len || ' ' || pk_n;

        FOR i IN 1 .. pk_c.COUNT LOOP
            pk_c(i).a(pk_c(i).a.COUNT + 1) := pk_c(i).x;
            pk_c(i).b(pk_c(i).b.COUNT + 1) := pk_c(i).y;
            v_a := 0; v_b := 0; r := NULL;
            FOR j IN 1 .. pk_c(i).a.COUNT LOOP
                pk_add(HEXTORAW(pk_c(i).a(j)));
                v_a := v_a + NVL(LENGTHB(pk_c(i).a(j)), 0) / 2;
            END LOOP;
            FOR j IN 1 .. pk_c(i).b.COUNT LOOP
                w := r || pk_c(i).b(j);
                r := NULL;
                IF MOD(LENGTHB(w), 2) = 1 THEN
                    r := SUBSTRB(w, -1);
                    w := SUBSTRB(w, 1, LENGTHB(w) - 1);
                END IF;
                pk_add(HEXTORAW(w));
                v_b := v_b + NVL(LENGTHB(w), 0) / 2;
            END LOOP;
            IF r IS NOT NULL THEN pk_add(HEXTORAW(r || '0')); v_b := v_b + 1; END IF;
            v_dir := v_dir || ' ' || v_a || ' ' || v_b;
        END LOOP;
        pk_add(UTL_RAW.CAST_TO_RAW(v_dir || LPAD(LENGTHB(v_dir), 8, '0')));
        UTL_COMPRESS.LZ_COMPRESS_CLOSE(pk_h, pk_z);

        FOR i IN 32 .. 126 LOOP
            IF i <> 60 THEN v_abc := v_abc || CHR(i); END IF;
        END LOOP;
        FOR i IN 0 .. 93 LOOP
            FOR j IN 0 .. 93 LOOP v_2(i * 94 + j) := SUBSTRB(v_abc, i + 1, 1) || SUBSTRB(v_abc, j + 1, 1); END LOOP;
        END LOOP;
        v_len := DBMS_LOB.GETLENGTH(pk_z);
        DBMS_OUTPUT.PUT_LINE('<script type="text/plain" class="awr-z" id="' || p_id || '" data-n="' || v_len || '">');
        WHILE v_pos <= v_len LOOP
            h := RAWTOHEX(DBMS_LOB.SUBSTR(pk_z, c_len, v_pos));
            h := RPAD(h, CEIL(LENGTHB(h) / 18) * 18, '0');
            o := NULL; u := NULL;
            FOR i IN 0 .. LENGTHB(h) / 18 - 1 LOOP
                -- 3 + 4 + 4 digits
                x := TO_NUMBER(SUBSTRB(h, i * 18 + 1, 18), 'XXXXXXXXXXXXXXXXXX');
                y := TRUNC(x / c_4);
                c := x - y * c_4;
                x := TRUNC(y / c_4);
                b := y - x * c_4;
                a := x;
                u := u || SUBSTRB(v_abc, TRUNC(a / 8836) + 1, 1) || v_2(MOD(a, 8836))
                       || v_2(TRUNC(b / 8836)) || v_2(MOD(b, 8836)) || v_2(TRUNC(c / 8836)) || v_2(MOD(c, 8836));
                IF LENGTHB(u) > 350 THEN o := o || u; u := NULL; END IF;
            END LOOP;
            DBMS_OUTPUT.PUT_LINE(o || u || '.');
            v_pos := v_pos + c_len;
        END LOOP;
        DBMS_OUTPUT.PUT_LINE('</script>');
        DBMS_LOB.FREETEMPORARY(pk_z);
    END pk_close;

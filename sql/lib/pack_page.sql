--
-- sql/lib/pack_page.sql -- print everything written since page_open.sql as
-- one packed element with the id "awr-page" (sql/lib/pack.plsql).
--
-- Characters outside ASCII and the backslash travel as backslash + 4 hex
-- digits (ASCIISTR), so the page shows them right whatever character set the
-- SQL*Plus client runs with.  Trailing blanks go, as SET TRIMSPOOL does it.
--
-- The machine-readable result (script#awr-findings, 07_summary.sql) is
-- printed behind the element once more, as it is: schedulers read it from
-- the file without a browser.  So is the verdict (h1.verdict, 00_params.sql),
-- in a <template> no browser shows: run_awr_trend.sh prints it after a run.
--
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED

DECLARE
    v_lines DBMS_OUTPUT.CHARARR;
    v_n     INTEGER;
    v_line  VARCHAR2(32767);
    TYPE plain_t IS TABLE OF VARCHAR2(32767) INDEX BY PLS_INTEGER;
    v_plain plain_t;
    v_in    BOOLEAN := FALSE;

    @@sql/lib/pack.plsql
BEGIN
    pk_open;
    LOOP
        v_n := 5000;
        DBMS_OUTPUT.GET_LINES(v_lines, v_n);
        FOR i IN 1 .. v_n LOOP
            v_line := RTRIM(v_lines(i));
            v_in := v_in OR v_line LIKE '<script type="application/json" id="awr-findings">%';
            IF v_in THEN
                v_plain(v_plain.COUNT + 1) := v_line;
                v_in := v_line NOT LIKE '%</script>';
            ELSIF v_line LIKE '<h1 class="verdict%' THEN
                v_plain(v_plain.COUNT + 1) := '<template>' || v_line || '</template>';
            END IF;
            FOR j IN 0 .. CEIL(NVL(LENGTH(v_line), 0) / 6000) - 1 LOOP
                pk_text(REPLACE(ASCIISTR(SUBSTR(v_line, j * 6000 + 1, 6000)), CHR(1), '\0001'));
            END LOOP;
            pk_text(CHR(10));
        END LOOP;
        EXIT WHEN v_n < 5000;
    END LOOP;
    pk_close('awr-page');
    FOR i IN 1 .. v_plain.COUNT LOOP DBMS_OUTPUT.PUT_LINE(v_plain(i)); END LOOP;
END;
/

--
-- sql/explorer/page_tidy.sql -- the parts of the explorer page for design
-- tidy: its styles, the wait class colours, the release markers and the footer, each after a line
-- "<!--ix NAME-->" as in page_classic.sql; the page itself is drawn by
-- sql/explorer/tidy.plsql.  Every chart is inline SVG: no ECharts, no other
-- library.  Included by awr_explorer.sql (its ix_page variable), so nested
-- paths start at the project root.
--
BEGIN DBMS_OUTPUT.PUT_LINE('<!--ix head-->'); END;
/
@@sql/lib/css_fonts_plex.plsql
@@sql/lib/css_ix.plsql
@@sql/lib/css_tidy.plsql
BEGIN
    DBMS_OUTPUT.PUT_LINE('<!--ix libs-->');
    DBMS_OUTPUT.PUT_LINE('<script>window.AWR_MARKERS = [];</script>');
END;
/
@@sql/lib/js_wait_colors.plsql
@@~marker_include
BEGIN
    DBMS_OUTPUT.PUT_LINE('<!--ix foot-->');
    DBMS_OUTPUT.PUT_LINE('<footer>Written by awr_explorer.sql ' || '~awr_version'
        || ', run ' || '~run_id'
        || ', read-only against the source database.</footer>');
END;
/

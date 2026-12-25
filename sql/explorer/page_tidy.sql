--
-- sql/explorer/page_tidy.sql -- the parts of the explorer page for design
-- tidy: its styles, the release markers and the footer, each in a <template>
-- that sql/explorer/src/90_page.js puts together; the page itself is drawn by
-- sql/explorer/tidy.plsql.  Every chart is inline SVG: no ECharts, no other
-- library.  Included by awr_explorer.sql (its ix_page variable), so nested
-- paths start at the project root.
--
BEGIN DBMS_OUTPUT.PUT_LINE('<template id="ix-head">'); END;
/
@@sql/lib/css_fonts.plsql
@@sql/lib/css_ix.plsql
@@sql/lib/css_tidy.plsql
BEGIN
    DBMS_OUTPUT.PUT_LINE('</template><template id="ix-libs">');
    DBMS_OUTPUT.PUT_LINE('<script>window.AWR_MARKERS = [];</script>');
END;
/
@@~marker_include
BEGIN
    DBMS_OUTPUT.PUT_LINE('</template><template id="ix-foot">');
    DBMS_OUTPUT.PUT_LINE('<footer>Written by awr_explorer.sql ' || '~awr_version'
        || ', run ' || '~run_id'
        || ', read-only against the source database.</footer></template>');
END;
/

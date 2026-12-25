--
-- sql/lib/page_echarts.sql -- the <script> tag that loads the charts library.
-- Included by sql/lib/page_head.sql (the drivers' page_echarts variable).
--
-- Consumed substitution variables: echarts.
--
BEGIN
    -- ECharts source: the `echarts` var picks where the library loads from.
    -- Empty (the default) is the public CDN.  A non-empty value is used
    -- verbatim as the <script src>: a URL points at an internal mirror, while
    -- a local file path is left here as the src and then packed INTO this
    -- report by run_awr_trend.sh after generation (yielding a single,
    -- offline-capable, self-contained HTML file).  The library stays loaded
    -- when the page is written; without it the page gets body.no-charts, so
    -- the tables still render (TRIM('') is NULL in Oracle, so empty => CDN).
    DBMS_OUTPUT.PUT_LINE('<script src="'
        || CASE WHEN TRIM('~echarts') IS NULL
                THEN 'https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js'
                ELSE '~echarts' END
        || '" onerror="document.body.classList.add(''no-charts'')"></script>');
END;
/

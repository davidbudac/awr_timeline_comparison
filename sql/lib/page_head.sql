--
-- sql/lib/page_head.sql -- the start of a report file, for awr_trend.sql and
-- awr_explorer.sql: the few lines a browser shows until the packed page
-- behind them is open, the charts library and the script that unpacks.
-- Everything printed after this file goes into the page (page_open.sql)
-- until sql/lib/pack_page.sql.
--
-- Consumed substitution variables: run_id, echarts.
--
BEGIN
    DBMS_OUTPUT.PUT_LINE('<!DOCTYPE html>');
    DBMS_OUTPUT.PUT_LINE('<html lang="en"><head><meta charset="utf-8">');
    DBMS_OUTPUT.PUT_LINE('<meta name="viewport" content="width=device-width, initial-scale=1">');
    DBMS_OUTPUT.PUT_LINE('<title>AWR Timeline Comparison &mdash; run ' || '~run_id' || '</title>');
    DBMS_OUTPUT.PUT_LINE('<style>html{color-scheme:light dark} #awr-boot{margin:40vh auto 0;max-width:40em;padding:0 24px;'
        || 'font:15px/1.6 system-ui,sans-serif;text-align:center;opacity:.75}</style>');
    DBMS_OUTPUT.PUT_LINE('</head><body>');
    DBMS_OUTPUT.PUT_LINE('<p id="awr-boot">Opening the report&hellip;</p>');
    DBMS_OUTPUT.PUT_LINE('<noscript><p>This report needs JavaScript.</p></noscript>');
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
@@sql/lib/js_unpack.plsql
@@sql/lib/page_open.sql

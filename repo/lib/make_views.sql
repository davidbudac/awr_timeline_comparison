-- repo/lib/make_views.sql -- a local function, included in the DECLARE part of
-- repo/add_source.sql and repo/reader_views.sql.  It runs with the rights of the
-- DBA: AWRREPO itself may not create anything in another schema.
    -- Grants the reader what its views select from, and creates or replaces
    -- the views.  Returns how many.
    FUNCTION make_views(p_alias VARCHAR2, p_reader VARCHAR2) RETURN PLS_INTEGER IS
        v_views sys.odcivarchar2list := awrrepo.awr_admin.view_names;
    BEGIN
        FOR t IN (SELECT table_name AS n FROM awrrepo.repo_tables UNION ALL
                  SELECT 'SRC_DB' FROM dual UNION ALL SELECT 'SRC_INSTANCE' FROM dual UNION ALL SELECT 'SRC_USERS' FROM dual) LOOP
            EXECUTE IMMEDIATE 'GRANT SELECT ON awrrepo.' || t.n || ' TO ' || p_reader;
        END LOOP;
        FOR i IN 1 .. v_views.COUNT LOOP
            EXECUTE IMMEDIATE 'CREATE OR REPLACE VIEW ' || p_reader || '.' || v_views(i) || ' AS ' || awrrepo.awr_admin.view_text(p_alias, v_views(i));
        END LOOP;
        RETURN v_views.COUNT;
    END make_views;

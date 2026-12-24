-- B-0 spike, step 6.  Read-only check of the segment names of sections 14, 17.
--   sqlplus -S /nolog @repo/spike/06_seg_names.sql <reader connect> <AWRREPO_SPK connect>
-- Fails (exit code 1) when
--   * two containers share a (dbid, ts#, obj#, dataobj#) key in the READER's
--     view: the report would then pick one of the names at random, or
--   * the repository says '** MISSING' where the source has a name.
-- Also lists the names only the repository still has.  Those lines of section
-- 14 rightly differ from a run on the source.
SET VERIFY OFF ECHO OFF FEEDBACK OFF SERVEROUTPUT ON LINESIZE 200
WHENEVER SQLERROR EXIT FAILURE
CONNECT &1
VARIABLE bad NUMBER
DECLARE
    v_types NUMBER;
BEGIN
    SELECT COUNT(*), COUNT(CASE WHEN types > 1 THEN 1 END) INTO :bad, v_types
    FROM  (SELECT COUNT(DISTINCT object_type) AS types FROM dba_hist_seg_stat_obj
           GROUP BY dbid, ts#, obj#, dataobj# HAVING COUNT(*) > 1);
    DBMS_OUTPUT.PUT_LINE('reader: ' || :bad || ' keys with several names, ' || v_types || ' of them of different type');
END;
/
CONNECT &2
SET SERVEROUTPUT ON
DECLARE
    v_stuck PLS_INTEGER := 0;
    v_lost  PLS_INTEGER := 0;
BEGIN
    FOR r IN (SELECT l.obj#, l.object_type, l.owner || '.' || l.object_name AS repo_name, l.object_name AS ln, s.object_name AS sn,
                     (SELECT COUNT(*) FROM dba_hist_seg_stat x WHERE x.dbid = l.dbid AND x.obj# = l.obj#
                         AND x.dataobj# = l.dataobj# AND x.ts# = l.ts# AND x.con_dbid = l.con_dbid) AS n_io
              FROM   dba_hist_seg_stat_obj l
              JOIN   dba_hist_seg_stat_obj@awr_spk_src s
                ON   s.dbid = l.dbid AND s.ts# = l.ts# AND s.obj# = l.obj# AND s.dataobj# = l.dataobj# AND s.con_dbid = l.con_dbid
              WHERE  l.object_name <> s.object_name
              ORDER  BY l.obj#) LOOP
        IF r.ln LIKE '** MISSING%' THEN
            v_stuck := v_stuck + 1;
        ELSIF r.sn LIKE '** MISSING%' THEN
            v_lost := v_lost + 1;
            DBMS_OUTPUT.PUT_LINE('only here: obj# ' || r.obj# || ' ' || r.repo_name || ' ' || r.object_type || ', ' || r.n_io || ' SEG_STAT rows');
        END IF;
    END LOOP;
    DBMS_OUTPUT.PUT_LINE('repository: ' || v_stuck || ' names missing that the source has, ' || v_lost || ' names the source has lost');
    IF :bad + v_stuck > 0 THEN RAISE_APPLICATION_ERROR(-20001, 'segment names are not safe to read'); END IF;
END;
/
EXIT

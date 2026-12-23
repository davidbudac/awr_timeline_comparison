--
-- sql/fleet/07_close.sql
-- Closes this database's detail row: the masked single-DB drill-down command
-- (the deep dive into this same database/window), then closes the
-- detail-grid / detail wrappers and the <td>/<tr> opened across
-- 01_row.sql .. 06_day_profile.sql, then the sentinel comment.
--
-- The sentinel MUST be the very last line spooled to frag_path -- the
-- wrapper's assembler treats its absence (crashed section, ORA- mid-run, OOM,
-- truncated spool) as proof the fragment is incomplete and demotes this
-- database to an error row instead of trusting a partial page.
--
-- fleet_conn_disp is a password-masked display string (e.g. "user/***@svc")
-- built by the wrapper from fleet.conf -- never the raw connect string, so a
-- credential never round-trips through this HTML.
--
-- Also emits __FLEET_DETAIL_LINE__ on its own line next to the drill command,
-- unconditionally -- this section stays ignorant of whether this DB was
-- flagged for a detailed report (same wrapper-owned philosophy as timeline
-- markers).  The assembler substitutes it with '' (no detail requested), a
-- link to the generated single-DB report, or an explanatory failed/skipped
-- note, using the same per-alias detail rc + report file it already knows
-- about from the __FLEET_DETAIL_CHIP__ substitution in 01_row.sql.
--

SET DEFINE '~'
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: fleet_07 BEGIN -->'); END;
/

BEGIN
    -- target_end_resolved carries seconds ('YYYY-MM-DD HH24:MI:SS') but
    -- run_awr_trend.sh's v_target_end validator accepts only minute
    -- precision, so trim to the first 16 chars.  The positional tail
    -- (inst_num=0 + step + step_unit) reproduces the exact same comparison
    -- windows.  When the fleet ran with a Day profile (profile_days > 0) the
    -- tail grows to the 12-slot form (template / debug / marker_file /
    -- profile_days) so the drill reproduces that section too; at 0 the
    -- command is byte-identical to before the feature.
    -- F4: id="drill-<alias>" + a position:relative wrapper give the Copy
    -- button (wired by the delegated handler in js_fleet_charts.plsql) a
    -- selector to grab this block's rendered text from. fleet_alias is
    -- validated to [A-Za-z0-9_.-]{1,30} by the wrapper, so it is already a
    -- safe bare id/selector token; DBMS_XMLGEN.CONVERT is applied anyway for
    -- consistency with every other user-facing string in this file.
    DBMS_OUTPUT.PUT_LINE('<div class="drill-wrap">');
    DBMS_OUTPUT.PUT_LINE('<div class="drill" id="drill-'
        || DBMS_XMLGEN.CONVERT('~fleet_alias') || '">'
        || '<span class="cmt"># drill into this database</span><br>'
        || './run_awr_trend.sh '''
        || DBMS_XMLGEN.CONVERT('~fleet_conn_disp') || ''' '''
        || DBMS_XMLGEN.CONVERT(SUBSTR('~target_end_resolved', 1, 16)) || ''' '
        || '~win_hours' || ' ' || '~weeks_back' || ' ' || '~top_n'
        || ' 0 ' || '~step' || ' ' || DBMS_XMLGEN.CONVERT('~step_unit')
        || CASE WHEN ~profile_days > 0
                THEN ' comprehensive Y '''' ' || '~profile_days' ELSE '' END
        || '</div>');
    DBMS_OUTPUT.PUT_LINE('<button type="button" class="copy-btn" data-copy="#drill-'
        || DBMS_XMLGEN.CONVERT('~fleet_alias') || '">Copy</button>');
    DBMS_OUTPUT.PUT_LINE('</div>');  -- .drill-wrap

    -- Only when the requested target_end had no snapshot within the 15-min
    -- edge guard does the resolving SELECT (in awr_fleet_extract.sql) snap
    -- it back to the last actual snapshot -- flag that adjustment here so
    -- it is never silent (the drill command above already echoes the
    -- snapped instant, since it uses target_end_resolved). Reuses the
    -- existing .detail-link.muted class from sql/fleet/00_fleet_chrome.sql
    -- rather than adding new CSS. When the two match (the common case, and
    -- every run that already worked before this feature), nothing is
    -- emitted and output stays byte-identical to before.
    IF '~target_end_requested' <> '~target_end_resolved' THEN
        DBMS_OUTPUT.PUT_LINE('<div class="detail-link muted">Requested end '
            || DBMS_XMLGEN.CONVERT(SUBSTR('~target_end_requested', 1, 16))
            || ' had no snapshot within 15 min &mdash; snapped to last snapshot '
            || DBMS_XMLGEN.CONVERT(SUBSTR('~target_end_resolved', 1, 16))
            || '</div>');
    END IF;
    -- An overlapping AWR history that sql/lib/dbid_resolve.sql left out.
    IF TRIM('~dbid_skipped') IS NOT NULL THEN
        DBMS_OUTPUT.PUT_LINE('<div class="detail-link muted">This container has AWR histories that overlap in time. This row reads DBID '
            || REPLACE('~dbid_list', ',', ', ') || ', not DBID '
            || REPLACE('~dbid_skipped', ',', ', ') || '.</div>');
    END IF;

    DBMS_OUTPUT.PUT_LINE('__FLEET_DETAIL_LINE__');

    DBMS_OUTPUT.PUT_LINE('</div>');   -- .detail-grid (opened in 01_row.sql)
    DBMS_OUTPUT.PUT_LINE('</div>');   -- .detail (opened in 01_row.sql)
    DBMS_OUTPUT.PUT_LINE('</td></tr>');  -- .detailrow
END;
/

BEGIN DBMS_OUTPUT.PUT_LINE('<!-- AWR-SECTION: fleet_07 END -->'); END;
/

-- Sentinel: the very last spooled line of this fragment. Do not add anything
-- after this block.
BEGIN
    DBMS_OUTPUT.PUT_LINE('<!-- AWR-DB: ' || DBMS_XMLGEN.CONVERT('~fleet_alias') || ' OK -->');
END;
/

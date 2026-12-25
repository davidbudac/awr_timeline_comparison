--
-- sql/lib/page_open.sql -- from here on DBMS_OUTPUT collects the page in the
-- session's memory instead of printing it: SQL*Plus does not fetch the lines
-- while SERVEROUTPUT is off.  sql/lib/pack_page.sql packs and prints them.
--
-- So nothing between the two may SET SERVEROUTPUT (lint.sh check 37).
--
SET SERVEROUTPUT OFF
BEGIN DBMS_OUTPUT.ENABLE(NULL); END;
/

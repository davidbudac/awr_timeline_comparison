-- sql/check/skip.sql
-- Included by main.sql instead of history.sql when DBA_HIST_SNAPSHOT or
-- V$DATABASE is not readable.
SET TERMOUT ON
BEGIN
    DBMS_OUTPUT.PUT_LINE(CHR(10) || 'AWR history');
    DBMS_OUTPUT.PUT_LINE('  ?      Not checked: the grants above come first.');
    DBMS_OUTPUT.PUT_LINE('#status blocked');
END;
/

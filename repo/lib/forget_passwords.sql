-- repo/lib/forget_passwords.sql -- called by add_source.sql, source_user.sql
-- The block that takes the typed passwords over is marked awr_typed_password.
-- Its text would stay in the shared pool (V$SQL) until it ages out; this
-- removes it at once.
DECLARE
    v_mark VARCHAR2(40) := 'awr_typed_' || 'password';
BEGIN
    FOR c IN (SELECT DISTINCT address, hash_value FROM v$sqlarea WHERE INSTR(sql_text, v_mark) > 0) LOOP
        EXECUTE IMMEDIATE 'BEGIN sys.dbms_shared_pool.purge(:1, ''C''); END;' USING RAWTOHEX(c.address) || ',' || c.hash_value;
    END LOOP;
EXCEPTION
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('note: the typed passwords are in V$SQL until that text ages out (' || SQLERRM || ')');
END;
/

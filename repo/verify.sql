-- repo/verify.sql -- compares the repository with a source.
--   sqlplus <dba>@<repository PDB> @repo/verify.sql <alias>
-- Read-only.  Reads the source over its link: row counts per table of the
-- snapshots the source still has, up to the last pull; for names, SQL texts and
-- reports, the keys the repository lacks.  Exit code 1 when a count
-- differs, in either direction, or keys are missing.
SET VERIFY OFF FEEDBACK OFF ECHO OFF SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED LINESIZE 200 DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
EXEC awrrepo.awr_pull.verify('&1')
EXIT

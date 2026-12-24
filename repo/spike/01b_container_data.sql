-- B-0 spike, step 1b.  Run as SYSDBA in the CDB root of the SOURCE.
-- Without this a common user in the root sees only the AWR rows of the root
-- itself: no PDB row of SQLSTAT, ASH, SEG_STAT, PARAMETER, REPORTS ...
WHENEVER SQLERROR EXIT FAILURE
ALTER USER c##awrspk_src SET CONTAINER_DATA = ALL CONTAINER = CURRENT;
EXIT

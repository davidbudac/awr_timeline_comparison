# Security

The toolkit only issues `SELECT`s against `DBA_HIST_*` views (the optional
`side/create_weekly_baselines.sql` is the one script that writes). Connect
strings are masked (`user/***@svc`) in every log and report the wrappers
produce, and the password is never written to the work directory.

To report a vulnerability (for example a way to get a password into a report
or log, or script injection through database names or SQL text in the HTML),
please open a private advisory on GitHub:
<https://github.com/davidbudac/awr_timeline_comparison/security/advisories/new>.
Please do not file a public issue for it.

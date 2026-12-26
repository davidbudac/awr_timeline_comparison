-- repo/lib/ask_alias.sql -- called by repo/drop_source.sql with one argument
ACCEPT awr_again CHAR PROMPT 'This deletes the history of &1.. Type the alias again: '

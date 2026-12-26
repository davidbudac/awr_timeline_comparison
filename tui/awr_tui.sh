#!/usr/bin/env bash
#
# awr_tui.sh -- the AWR control center in a terminal: start fleet, detailed
# and single-database reports, follow their logs, get the finished files.
# See tui/README.md.
#
# Usage:
#   tui/awr_tui.sh [-f <fleet.conf>]
#   tui/awr_tui.sh --help
#
# It starts run_awr_fleet.sh and run_awr_trend.sh and changes nothing in them.
# Runs go on in the background when the terminal is closed.
#
# Bash 4.3+ (run_awr_fleet.sh needs it too) and POSIX tools only: this runs
# on AIX 7.2.  So no GNU flags, no tput (AIX often has no terminfo entry for
# a modern terminal), no mktemp, stat, readlink, setsid, no `sleep 0.5`.
#
if [ -z "${BASH_VERSINFO:-}" ] || [ "${BASH_VERSINFO[0]}" -lt 4 ] ||
   { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -lt 3 ]; }; then
    echo "error: awr_tui.sh needs bash 4.3 or newer (this is ${BASH_VERSION:-not bash})." >&2
    exit 2
fi

TUI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$TUI_DIR")"
DATA="$TUI_DIR/data"
RUNS="$DATA/runs"

# ===========================================================================
# Small helpers
# ===========================================================================

now_epoch() { printf -v "$1" '%(%s)T' -1; }

# civil_minutes <var> YYYYMMDDHHMM -- minutes since a fixed day, for
# differences between two local times without `date -d`.
civil_minutes() {
    local s="$2" y m d
    y=$((10#${s:0:4})); m=$((10#${s:4:2})); d=$((10#${s:6:2}))
    if ((m <= 2)); then y=$((y - 1)); m=$((m + 12)); fi
    printf -v "$1" '%d' $(((365 * y + y / 4 - y / 100 + y / 400 + (153 * (m - 3) + 2) / 5 + d) * 1440 +
        10#${s:8:2} * 60 + 10#${s:10:2}))
}

# ago <var> YYYYMMDDHHMM
ago() {
    local __now __a __b __t
    printf -v __now '%(%Y%m%d%H%M)T' -1
    civil_minutes __a "$2"; civil_minutes __b "$__now"
    __t=$((__b - __a))
    if   ((__t < 0));    then __t="${2:0:4}-${2:4:2}-${2:6:2} ${2:8:2}:${2:10:2}"
    elif ((__t < 1));    then __t='just now'
    elif ((__t < 60));   then __t="$__t min ago"
    elif ((__t < 2880)); then __t="$((__t / 60)) h ago"
    else                      __t="$((__t / 1440)) days ago"
    fi
    printf -v "$1" '%s' "$__t"
}

# fmt_secs <var> <seconds>
fmt_secs() {
    if   (($2 < 60));   then printf -v "$1" '%ds' "$2"
    elif (($2 < 3600)); then printf -v "$1" '%dm %02ds' $(($2 / 60)) $(($2 % 60))
    else                     printf -v "$1" '%dh %02dm' $(($2 / 3600)) $(($2 % 3600 / 60))
    fi
}

# shq <var> <value> -- one shell token for the user's own terminal.  Brackets
# are quoted too: zsh takes the ones of an IPv6 address for a pattern.
shq() {
    if [[ "$2" =~ ^[A-Za-z0-9@%+=:,./_-]+$ ]]; then printf -v "$1" '%s' "$2"
    else printf -v "$1" "'%s'" "${2//\'/\'\\\'\'}"
    fi
}

trim() {
    local __s="$2"
    __s="${__s#"${__s%%[![:space:]]*}"}"
    __s="${__s%"${__s##*[![:space:]]}"}"
    printf -v "$1" '%s' "$__s"
}

# byte_len <var> <value>
byte_len() { local LC_ALL=C; printf -v "$1" '%d' "${#2}"; }

# b64 <var> <text> -- AIX has no base64 command.
b64() {
    local LC_ALL=C
    local __s="$2" __out='' __i __n __a __b __c
    local __t='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    for ((__i = 0; __i < ${#__s}; __i += 3)); do
        __n=$((${#__s} - __i)); __b=0; __c=0
        printf -v __a '%d' "'${__s:__i:1}"
        ((__n > 1)) && printf -v __b '%d' "'${__s:__i+1:1}"
        ((__n > 2)) && printf -v __c '%d' "'${__s:__i+2:1}"
        __a=$((__a & 255)); __b=$((__b & 255)); __c=$((__c & 255))
        __out+="${__t:__a>>2:1}${__t:(__a&3)<<4|__b>>4:1}"
        if ((__n > 1)); then __out+="${__t:(__b&15)<<2|__c>>6:1}"; else __out+='='; fi
        if ((__n > 2)); then __out+="${__t:__c&63:1}"; else __out+='='; fi
    done
    printf -v "$1" '%s' "$__out"
}

# ===========================================================================
# Settings: tui/tui.conf, "name = value" lines, read and never executed
# ===========================================================================

declare -A CFG=([fleet_conf]="$ROOT/fleet.conf" [scp_host]='' [scp_port]='' [local_dir]='~/Downloads' [open_cmd]='open')

load_settings() {
    local file="$TUI_DIR/tui.conf" line key val n=0
    [[ -r "$file" ]] || return 0
    while IFS= read -r line || [[ -n "$line" ]]; do
        n=$((n + 1))
        trim line "${line%$'\r'}"
        [[ -z "$line" || "$line" == '#'* ]] && continue
        trim key "${line%%=*}"; trim val "${line#*=}"
        if [[ "$line" != *=* || -z "$key" || -z "${CFG[$key]+set}" ]]; then
            echo "error: $file line $n: not one of: ${!CFG[*]}" >&2
            return 1
        fi
        CFG[$key]="$val"
    done < "$file"
    [[ "${CFG[fleet_conf]}" == /* ]] || CFG[fleet_conf]="$ROOT/${CFG[fleet_conf]}"
}

# ===========================================================================
# fleet.conf -- the rules of parse_conf in run_awr_fleet.sh
# ===========================================================================

# conf_each <file> <callback> -- callback <alias> <connect> <Y|N> <raw line>
# for each database.  Returns 1 with CONF_ERR set.  The message never holds the
# line: it may contain a password.
conf_each() {
    local file="$1" cb="$2" line alias conn flag n=0 seen=':'
    CONF_ERR=''
    [[ -r "$file" ]] || { CONF_ERR="$file does not exist or is not readable"; return 1; }
    while IFS= read -r line || [[ -n "$line" ]]; do
        n=$((n + 1))
        line="${line%$'\r'}"
        [[ -z "${line//[[:space:]]/}" || "$line" =~ ^[[:space:]]*# ]] && continue
        [[ "$line" == *'|'* ]] || { CONF_ERR="$file line $n: expected alias|connect[|detail]"; return 1; }
        trim alias "${line%%|*}"
        conn="${line#*|}"
        [[ "$alias" =~ ^[A-Za-z0-9_.-]{1,30}$ ]] || { CONF_ERR="$file line $n: invalid alias"; return 1; }
        [[ "$seen" == *":$alias:"* ]] && { CONF_ERR="$file line $n: duplicate alias $alias"; return 1; }
        seen+="$alias:"
        flag=N
        if [[ "$conn" =~ ^(.*)\|[[:space:]]*[Dd][Ee][Tt][Aa][Ii][Ll][[:space:]]*$ ]]; then
            conn="${BASH_REMATCH[1]}"; flag=Y
        fi
        [[ -n "$conn" ]] || { CONF_ERR="$file line $n: empty connect string for $alias"; return 1; }
        "$cb" "$alias" "$conn" "$flag" "$line"
    done < "$file"
}

# The screens know the names only, never a connect string.
_add_db() { DB+=("$1"); DB_FLAG[$1]="$3"; }
load_dbs() {
    DB=(); DB_FLAG=()
    conf_each "${CFG[fleet_conf]}" _add_db || return 1
    ((${#DB[@]})) || { CONF_ERR="${CFG[fleet_conf]} has no databases"; return 1; }
}
declare -a DB=()
declare -A DB_FLAG=()

# ===========================================================================
# Forms: every parameter of the two scripts
# ===========================================================================

# Checks.  check_<name> <value> sets NORM to the value to use, or ERR and
# returns 1.
ERR='' NORM=''
_bad() { ERR="$1"; return 1; }

check_any()    { NORM="$1"; }
check_posint() { NORM="$1"; [[ "$1" =~ ^[1-9][0-9]*$ ]] || _bad 'a positive whole number'; }
check_nonneg() { NORM="$1"; [[ "$1" =~ ^[0-9]+$ ]] || _bad '0 or a positive whole number'; }
check_posdec() {
    NORM="$1"
    [[ "$1" =~ ^([0-9]+|[0-9]*\.[0-9]+|[0-9]+\.[0-9]*)$ && "$1" =~ [1-9] ]] || _bad 'a positive number, e.g. 1 or 0.25'
}
_real_time() {
    [[ "$1" =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})\ ([0-9]{2}):([0-9]{2})$ ]] || return 1
    local y=$((10#${BASH_REMATCH[1]})) m=$((10#${BASH_REMATCH[2]})) d=$((10#${BASH_REMATCH[3]})) last
    ((y >= 1 && 10#${BASH_REMATCH[4]} <= 23 && 10#${BASH_REMATCH[5]} <= 59)) || return 1
    case "$m" in
        1|3|5|7|8|10|12) last=31 ;;
        4|6|9|11) last=30 ;;
        2) last=$((28 + (y % 4 == 0 && y % 100 != 0 || y % 400 == 0))) ;;
        *) return 1 ;;
    esac
    ((d >= 1 && d <= last))
}
check_target_end() {
    NORM="$1"
    [[ "${1,,}" == auto ]] && { NORM=AUTO; return 0; }
    _real_time "$1" || _bad 'AUTO or a real time, YYYY-MM-DD HH:MM'
}
check_history_days() {
    [[ "$1" =~ ^[0-9]{1,4}$ ]] && ((10#$1 >= 1 && 10#$1 <= 3660)) || { _bad 'whole days, 1 to 3660'; return 1; }
    NORM=$((10#$1))
}
check_dbids() {
    NORM="${1// /}"
    [[ -z "$NORM" || "$NORM" =~ ^[0-9]+(,[0-9]+)*$ ]] || _bad 'one DBID or a comma list'
}
# WHEN|LABEL;;WHEN|LABEL.  A value goes into a quoted SQL*Plus DEFINE, hence
# the characters a label may not have.
check_markers() {
    local rest="$1" chunk when label out='' reserved='[\<>&"'\''~]'
    while [[ -n "$rest" ]]; do
        if [[ "$rest" == *';;'* ]]; then chunk="${rest%%;;*}"; rest="${rest#*;;}"; else chunk="$rest"; rest=''; fi
        [[ -z "${chunk//[[:space:]]/}" ]] && continue
        [[ "$chunk" == *'|'* ]] || { _bad "'$chunk' is not WHEN|LABEL"; return 1; }
        trim when "${chunk%%|*}"; trim label "${chunk#*|}"
        _real_time "$when" || { _bad "'$when' is not a real YYYY-MM-DD HH:MM"; return 1; }
        [[ "$label" =~ $reserved ]] && { _bad "a label cannot have any of < > & \" ' ~ \\"; return 1; }
        out+="${out:+;;}$when|$label"
    done
    NORM="$out"
}
_file_path() {  # a path the scripts can use: relative to the project, or absolute
    [[ "$1" =~ ^[A-Za-z0-9_./-]+$ ]] || { _bad 'only letters, digits and _ . / - in a path'; return 1; }
    local p="$1"
    [[ "$p" == /* ]] || p="$ROOT/$p"
    [[ -f "$p" && -r "$p" ]] || _bad "no readable file $p"
}
check_file() { NORM="$1"; [[ -z "$1" ]] || _file_path "$1"; }
# SQL*Plus runs the single report's marker file and adds .sql to a name
# without an extension.
check_sql_file() {
    NORM="$1"
    [[ -z "$1" ]] && return 0
    [[ "${1##*/}" == ?*.?* ]] || { _bad 'the file needs an extension, e.g. .sql'; return 1; }
    _file_path "$1"
}
check_echarts() {
    local url='^([Hh][Tt][Tt][Pp][Ss]?:)?//[A-Za-z0-9][A-Za-z0-9._:/@%+?=,-]*$'
    NORM="$1"
    [[ -z "$1" || "$1" =~ $url ]] || _file_path "$1"
}
check_detail_echarts() {
    [[ "${1,,}" == cdn ]] && { NORM=cdn; return 0; }
    check_echarts "$1"
}
check_databases() {
    local a list out=''
    IFS=', ' read -r -a list <<< "$1"
    for a in "${list[@]}"; do
        [[ -z "$a" ]] && continue
        [[ -n "${DB_FLAG[$a]:-}" ]] || { _bad "$a is not in fleet.conf"; return 1; }
        [[ ",$out," == *",$a,"* ]] || out+="${out:+,}$a"
    done
    NORM="$out"
}

declare -a F_ROWS=()        # a key, or "#Group"
declare -A F_LABEL=() F_OPTS=() F_CHECK=() F_EMPTY=() F_HELP=() F_VAL=() F_DEF=() F_ERR=()
FORM_KIND='' FORM_ALIAS='' FORM_SEL=0 FORM_TOP=0

_group() { F_ROWS+=("#$1"); }
# _text   <key> <label> <default> <check> <text when empty> <help>
# _choice <key> <label> <default> <options, comma list> <text when empty> <help>
_text()   { F_ROWS+=("$1"); F_LABEL[$1]="$2"; F_DEF[$1]="$3"; F_CHECK[$1]="$4"; F_EMPTY[$1]="$5"; F_HELP[$1]="$6"; }
_choice() { F_ROWS+=("$1"); F_LABEL[$1]="$2"; F_DEF[$1]="$3"; F_OPTS[$1]="$4"; F_EMPTY[$1]="$5"; F_HELP[$1]="$6"; }

list_templates() {  # list_templates <var> [fleet]
    local d n out=''
    for d in "$ROOT"/sql/lib/templates/*/; do
        d="${d%/}"; n="${d##*/}"
        [[ "$n" == '*' || "$n" == "${2:-fleet}" ]] && continue
        out+="${out:+,}$n"
    done
    printf -v "$1" '%s' "${out:-comprehensive,dev,simple}"
}

_window_fields() {
    _group 'Window'
    _text target_end 'Window end' AUTO target_end '' 'AUTO = the last full hour, or YYYY-MM-DD HH:MM (24-hour clock)'
    _text win_hours 'Width, hours' 1 posdec '' 'Fractions work: 0.25 = 15 minutes'
    _group 'Compared with'
    _text weeks_back 'Prior windows' 4 posint '' 'How many earlier windows; at least 3 usable ones are needed for a score'
    _text step 'Every' 1 posdec '' 'Distance between two windows, in the unit below'
    _choice step_unit 'Unit' w 'h,d,w' '' 'h = hours, d = days, w = weeks'
}

form_open() {  # form_open single <alias> | form_open fleet <databases> [detail]
    local tpl all_tpl key
    F_ROWS=(); F_LABEL=(); F_OPTS=(); F_CHECK=(); F_EMPTY=(); F_HELP=(); F_VAL=(); F_DEF=(); F_ERR=()
    FORM_KIND="$1"; FORM_ALIAS=''
    list_templates tpl
    if [[ "$1" == single ]]; then
        FORM_ALIAS="$2"
        _choice preset 'Preset' '' 'weeks,hours,days,fast' 'own values' 'Sets window, comparison and SQL Monitor; the rest stays as it is'
        _window_fields
        _group 'Report'
        _choice report 'Report' explorer 'explorer,classic' '' 'explorer = weeks of AWR in the file, compare in the page; classic = this one comparison, scored in the database'
        _text history_days 'History, days' 58 history_days '' 'Explorer only: days of AWR to load, 1 to 3660'
        _choice template 'Template' comprehensive "$tpl" '' 'Which metrics and waits to show'
        _text top_n 'Top N' 10 posint '' 'Rows per ranking (Top SQL, waits)'
        _text inst_num 'RAC instance' 0 nonneg '' '0 = all instances together'
        _text dbids 'DBIDs' '' dbids 'automatic' 'Which AWR history to read, one DBID or a comma list'
        _choice sqlmon 'SQL Monitor' Y 'Y,N' '' 'N skips the section; reading it can take minutes'
        _text profile_days 'Day profile' 0 nonneg '' '0 = off; N scores each of the last 24 hours against the same hour of N prior days'
        _group 'Markers'
        _text markers 'Markers' '' markers 'none' 'YYYY-MM-DD HH:MM|label;;YYYY-MM-DD HH:MM|label'
        _text marker_file 'Marker file' '' sql_file 'none' 'A file like markers.example.sql; wins over the line above'
        _group 'File'
        _choice design 'Look' '' ',tidy,classic,quiet,dashboard' "the report's own" 'tidy is for the explorer report only'
        _text echarts 'ECharts' 'vendor/echarts.min.js' echarts 'public CDN' 'A file goes into the report, which then needs no network; or an http(s) address'
        _choice archive 'Archive' '' ',auto,zip,tgz,tar' 'no' 'Also pack the finished report'
    else
        list_templates all_tpl none
        _group 'Databases'
        _text databases 'Databases' '' databases 'all in fleet.conf' 'Comma list; or mark them with Space in the list of databases'
        _window_fields
        _group 'Report'
        _text top_n 'Top N' 10 posint '' 'Rows per ranking'
        _choice template 'Template' fleet "$all_tpl" '' 'FLEET_TEMPLATE: what the fleet report shows per database'
        _text profile_days 'Day profile' 0 nonneg '' 'FLEET_PROFILE_DAYS: 0 = off; N scores each of the last 24 hours against N prior days'
        _text markers 'Markers' '' markers 'none' 'YYYY-MM-DD HH:MM|label;;YYYY-MM-DD HH:MM|label'
        _text marker_file 'Marker file' '' file 'none' 'MARKER_FILE: one YYYY-MM-DD HH:MM|label per line; wins over the line above'
        _group 'Detailed reports'
        _choice detail 'Make them for' '' ',all,none' 'as in fleet.conf' 'FLEET_DETAIL: a full report per database next to the fleet report'
        _choice detail_template 'Template' comprehensive "$tpl" '' 'FLEET_DETAIL_TEMPLATE'
        _choice detail_design 'Look' classic 'classic,quiet,dashboard' '' 'FLEET_DETAIL_DESIGN'
        _choice detail_sqlmon 'SQL Monitor' Y 'Y,N' '' 'FLEET_DETAIL_SQLMON: N skips the section; reading it can take minutes'
        _text detail_echarts 'ECharts' '' detail_echarts 'inside the file' 'FLEET_DETAIL_ECHARTS: empty, cdn, an http(s) address or a file'
        _text detail_timeout 'Limit, seconds' 3600 nonneg '' 'FLEET_DETAIL_TIMEOUT per database, 0 = none; needs timeout or gtimeout on PATH'
        _group 'Run'
        _text par 'In parallel' 4 posint '' 'FLEET_PAR: databases read at the same time'
        _text timeout 'Limit, seconds' 900 posint '' 'FLEET_TIMEOUT per database; needs timeout or gtimeout on PATH'
        _choice keep_work 'Keep work files' 0 '0,1' '' 'FLEET_KEEP_WORK: 1 keeps reports/fleet_work_<id>/ after a clean run'
        _choice archive 'Archive' '' ',auto,zip,tgz,tar' 'no' 'FLEET_ARCHIVE: also pack the folder of the run'
        F_DEF[databases]="$2"; F_DEF[detail]="${3:-}"
    fi
    for key in "${!F_LABEL[@]}"; do F_VAL[$key]="${F_DEF[$key]}"; done
    [[ "$1" == single ]] && preset_name
    FORM_SEL=0; FORM_TOP=0
    [[ "${F_ROWS[0]}" == '#'* ]] && FORM_SEL=1
    go form
}

# The presets of the web server (SINGLE_PRESETS in server/app/config.py):
# weeks_back, step_unit, sqlmon; the window is always the last full hour.
declare -A PRESET=([weeks]='4 w Y' [hours]='24 h Y' [days]='7 d Y' [fast]='4 w N')
declare -A PRESET_LABEL=([weeks]='Last hour vs 4 prior weeks' [hours]='Last hour vs the 24 hours before'
                         [days]='Same hour, 7 prior days' [fast]='Fast (no SQL Monitor)')

preset_apply() {
    local w u q
    read -r w u q <<< "${PRESET[$1]}"
    F_VAL[target_end]=AUTO; F_VAL[win_hours]=1; F_VAL[step]=1
    F_VAL[weeks_back]="$w"; F_VAL[step_unit]="$u"; F_VAL[sqlmon]="$q"
    unset 'F_ERR[target_end]' 'F_ERR[win_hours]' 'F_ERR[step]' 'F_ERR[weeks_back]'
}
preset_name() {  # which preset the values are, if any
    local p now="${F_VAL[target_end]} ${F_VAL[win_hours]} ${F_VAL[step]}"
    F_VAL[preset]=''
    for p in weeks hours days fast; do
        [[ "$now ${F_VAL[weeks_back]} ${F_VAL[step_unit]} ${F_VAL[sqlmon]}" == "AUTO 1 1 ${PRESET[$p]}" ]] && F_VAL[preset]="$p"
    done
}

form_check() {  # form_check <key> -- validates and normalizes one value
    local key="$1" n
    unset "F_ERR[$key]"
    [[ -n "${F_CHECK[$key]:-}" ]] || return 0
    if [[ "${F_VAL[$key]}" == *[[:cntrl:]]* ]]; then
        F_ERR[$key]='no tabs or control characters'; return 1
    fi
    if ! "check_${F_CHECK[$key]}" "${F_VAL[$key]}"; then F_ERR[$key]="$ERR"; return 1; fi
    byte_len n "$NORM"
    # SQL*Plus drops a longer DEFINE and goes on with the default.
    if [[ "$key" != databases ]] && ((n > 240)); then F_ERR[$key]='longer than 240 bytes, the SQL*Plus limit'; return 1; fi
    F_VAL[$key]="$NORM"
}

form_check_all() {
    local i key first=''
    for i in "${!F_ROWS[@]}"; do
        key="${F_ROWS[i]}"
        [[ "$key" == '#'* ]] && continue
        form_check "$key" || first="${first:-$i}"
    done
    if [[ "$FORM_KIND" == single && "${F_VAL[design]}" == tidy && "${F_VAL[report]}" == classic ]]; then
        F_ERR[design]='tidy is a look of the explorer report only'
        for i in "${!F_ROWS[@]}"; do [[ "${F_ROWS[i]}" == design ]] && first="${first:-$i}"; done
    fi
    [[ -z "$first" ]] && return 0
    FORM_SEL="$first"
    return 1
}

# ===========================================================================
# Runs: tui/data/runs/<id>/
#   req     kind, database, conf path and the parameters; written once
#   state   state, times, exit code, report; replaced as a whole
#   dbs     a fleet run's line per database
#   pid     the worker's process id
#   log     what the script printed
#   conf    the lines of the marked databases, only while such a run lasts
# ===========================================================================

declare -a RUN=()            # ids, newest first
declare -A R=()              # R[<id>.<name>]

read_pairs() {  # read_pairs <file> <id> -- name=value lines into R
    local pair
    [[ -r "$1" ]] || return 1
    while IFS= read -r pair; do [[ "$pair" == ?*=* ]] && R[$2.${pair%%=*}]="${pair#*=}"; done < "$1"
}

# write_state <id> name=value ... -- on top of what is there
write_state() {
    local id="$1" dir="$RUNS/$1" k pair
    local -A s=()
    if [[ -r "$dir/state" ]]; then
        while IFS= read -r pair; do [[ "$pair" == ?*=* ]] && s[${pair%%=*}]="${pair#*=}"; done < "$dir/state"
    fi
    shift
    for pair in "$@"; do s[${pair%%=*}]="${pair#*=}"; done
    for k in "${!s[@]}"; do printf '%s=%s\n' "$k" "${s[$k]}"; done > "$dir/state.$BASHPID" &&
        mv -f "$dir/state.$BASHPID" "$dir/state"
}

# worker_alive <id> -- its process exists and is not another one that got the
# same number after a restart.
worker_alive() {
    local pid='' now
    read -r pid < "$RUNS/$1/pid" 2>/dev/null
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null &&
        [[ "$(ps -p "$pid" -o args= 2>/dev/null)" == *"$1"* ]] && return 0
    # Being started: no number yet, or the new process still shows the command
    # line of this program instead of its own.
    now_epoch now
    ((now - ${R[$1.queued]:-0} < 15))
}

active() { [[ "${R[$1.state]:-}" == queued || "${R[$1.state]:-}" == running ]]; }

# load_runs -- finished runs are read once.  Returns 0 when one has ended
# since the last call.
load_runs() {
    local dir id i now ended=1
    local -a dirs=("$RUNS"/*/)
    RUN=()
    for ((i = ${#dirs[@]} - 1; i >= 0; i--)); do
        dir="${dirs[i]%/}"; id="${dir##*/}"
        [[ -r "$dir/req" ]] || continue
        RUN+=("$id")
        [[ -n "${R[$id.state]:-}" ]] && ! active "$id" && continue
        [[ -n "${R[$id.kind]:-}" ]] || read_pairs "$dir/req" "$id"
        read_pairs "$dir/state" "$id"
        if active "$id" && ! worker_alive "$id"; then
            read_pairs "$dir/state" "$id"  # it may just have ended
            if active "$id"; then
                now_epoch now
                rm -f "$dir/conf"
                write_state "$id" state=failed ended="$now" error='the process is gone (killed, or the host was restarted)'
                read_pairs "$dir/state" "$id"
            fi
        fi
        active "$id" || ended=0
    done
    return "$ended"
}

# run_start -- the values of the form as a new run.  NEW_RUN is its id.
run_start() {
    local id dir key now body='' other old
    body="kind=$FORM_KIND"$'\n'"alias=$FORM_ALIAS"$'\n'"conf_path=${CFG[fleet_conf]}"$'\n'
    for key in "${F_ROWS[@]}"; do
        [[ "$key" == '#'* || "$key" == preset ]] || body+="p.$key=${F_VAL[$key]}"$'\n'
    done
    load_runs
    for other in "${RUN[@]}"; do
        active "$other" || continue
        old="$(cat "$RUNS/$other/req")"$'\n'
        if [[ "$old" == "$body" ]]; then ERR="the same run is already ${R[$other.state]}"; return 1; fi
    done
    printf -v id '%(%Y%m%d%H%M%S)T_%05d%02d' -1 "$$" "$((RUN_SEQ++ % 100))"
    dir="$RUNS/$id"
    now_epoch now
    mkdir "$RUNS/.$id" && printf '%s' "$body" > "$RUNS/.$id/req" &&
        printf 'state=queued\nqueued=%s\n' "$now" > "$RUNS/.$id/state" && : > "$RUNS/.$id/log" &&
        mv "$RUNS/.$id" "$dir" || { ERR="cannot write to $RUNS"; return 1; }
    # Its own process group (set -m) and no SIGHUP: neither Ctrl-C here nor a
    # lost ssh session reaches it.  The short relative path keeps the id within
    # the width ps prints.
    (
        cd "$ROOT" || exit 1
        set -m
        nohup "$BASH" "${TUI_DIR##*/}/awr_tui.sh" --worker "$id" < /dev/null > "$dir/worker.log" 2>&1 &
        printf '%s\n' "$!" > "$dir/pid"
    )
    NEW_RUN="$id"
}
RUN_SEQ=0 NEW_RUN=''

run_stop() {  # the worker stops what it started
    local pid=''
    worker_alive "$1" || return 1
    read -r pid < "$RUNS/$1/pid" 2>/dev/null
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -TERM "$pid" 2>/dev/null
}

# ---- the background side ---------------------------------------------------

# descendants <pid> -- all processes below it, in KIDS.
descendants() {
    local pid ppid known=" $1 " more=1
    local -A parent=()
    KIDS=()
    while read -r pid ppid; do parent[$pid]="$ppid"; done < <(ps -e -o pid= -o ppid=)
    while ((more)); do
        more=0
        for pid in "${!parent[@]}"; do
            if [[ "$known" == *" ${parent[$pid]} "* && "$known" != *" $pid "* ]]; then
                known+="$pid "; KIDS+=("$pid"); more=1
            fi
        done
    done
}

worker_stop() {
    local now i
    trap '' TERM
    if [[ -n "$CHILD" ]]; then
        descendants "$$"
        kill -TERM "${KIDS[@]}" 2>/dev/null
        for i in 1 2 3 4 5; do
            kill -0 "$CHILD" 2>/dev/null || break
            sleep 1
        done
        kill -KILL "${KIDS[@]}" 2>/dev/null
    fi
    rm -f "$RUNS/$ID/conf"
    now_epoch now
    write_state "$ID" state=stopped ended="$now" error='stopped by hand'
    exit 0
}

_find_conn() { [[ "$1" == "$WANT" ]] && CONN="$2"; return 0; }
_copy_line() { [[ ",$WANT," == *",$1,"* ]] && printf '%s\n' "$4"; return 0; }

worker() {
    ID="$1" CHILD=''
    local dir="$RUNS/$1" other wait_for now rc conf line report='' archive='' error='' state n_ok=0 n_err=0 n_det=0
    local ok_re='^([^[:space:]]+)[[:space:]]+OK[[:space:]]+score=.*[[:space:]]detail=([^[:space:]]+)$'
    local err_re='^([^[:space:]]+)[[:space:]]+ERROR[[:space:]]+rc='
    local single_re='^[[:space:]]*Report written to:[[:space:]]+(reports/[A-Za-z0-9._-]+\.html)[[:space:]]*$'
    local fleet_re='^Report:[[:space:]]+(reports/[A-Za-z0-9._/-]+\.html)[[:space:]]*$'
    local archive_re='^Archive:[[:space:]]+(reports/[A-Za-z0-9._-]+)'
    local why_re='(ORA-|SP2-|TNS-|PLS-)[0-9]+|^error:|command not found'
    [[ -r "$dir/req" ]] || exit 2
    cd "$ROOT" || exit 2
    trap worker_stop TERM INT
    trap '' HUP
    p() { printf '%s' "${R[$ID.p.$1]}"; }

    # One run at a time, oldest first: the scripts take the newest file in
    # reports/ for their own, and a fleet run is load enough.
    while :; do
        wait_for=''
        sleep 1
        load_runs
        for other in "${RUN[@]}"; do
            [[ "$other" != "$ID" ]] && active "$other" || continue
            [[ "$other" < "$ID" || "${R[$other.state]}" == running ]] && wait_for="$other"
        done
        [[ -z "$wait_for" ]] && break
    done
    now_epoch now
    write_state "$ID" state=running started="$now"

    WANT="${R[$ID.alias]}"; conf="${R[$ID.conf_path]}"
    if [[ "${R[$ID.kind]}" == single ]]; then
        CONN=''
        conf_each "$conf" _find_conn || error="$CONF_ERR"
        [[ -z "$error" && -z "$CONN" ]] && error="$WANT is no longer in fleet.conf"
        if [[ -z "$error" ]]; then
            MARKERS="$(p markers)" ECHARTS="$(p echarts)" SQLMON="$(p sqlmon)" DESIGN="$(p design)" \
            DBIDS="$(p dbids)" ARCHIVE="$(p archive)" REPORT="$(p report)" HISTORY_DAYS="$(p history_days)" \
            "$BASH" ./run_awr_trend.sh "$CONN" "$(p target_end)" "$(p win_hours)" "$(p weeks_back)" "$(p top_n)" \
                "$(p inst_num)" "$(p step)" "$(p step_unit)" "$(p template)" Y "$(p marker_file)" "$(p profile_days)" \
                < /dev/null > "$dir/log" 2>&1 &
            CHILD=$!
        fi
        CONN=''
    else
        WANT="$(p databases)"
        if [[ -n "$WANT" ]]; then
            ( umask 077; conf_each "$conf" _copy_line > "$dir/conf" )
            conf_each "$conf" : || error="$CONF_ERR"
            [[ -z "$error" && ! -s "$dir/conf" ]] && error='the databases are no longer in fleet.conf'
            conf="$dir/conf"
        fi
        if [[ -z "$error" ]]; then
            unset SQLMON
            MARKERS="$(p markers)" MARKER_FILE="$(p marker_file)" FLEET_PAR="$(p par)" FLEET_TIMEOUT="$(p timeout)" \
            FLEET_TEMPLATE="$(p template)" FLEET_KEEP_WORK="$(p keep_work)" FLEET_QUIET=0 FLEET_DETAIL="$(p detail)" \
            FLEET_DETAIL_TIMEOUT="$(p detail_timeout)" FLEET_DETAIL_TEMPLATE="$(p detail_template)" \
            FLEET_DETAIL_DESIGN="$(p detail_design)" FLEET_DETAIL_SQLMON="$(p detail_sqlmon)" \
            FLEET_DETAIL_ECHARTS="$(p detail_echarts)" FLEET_PROFILE_DAYS="$(p profile_days)" FLEET_ARCHIVE="$(p archive)" \
            "$BASH" ./run_awr_fleet.sh "$conf" "$(p target_end)" "$(p win_hours)" "$(p weeks_back)" "$(p top_n)" \
                "$(p step)" "$(p step_unit)" < /dev/null > "$dir/log" 2>&1 &
            CHILD=$!
        fi
    fi

    rc=2
    if [[ -n "$CHILD" ]]; then wait "$CHILD"; rc=$?; CHILD=''; fi
    rm -f "$dir/conf"

    while IFS= read -r line || [[ -n "$line" ]]; do
        if   [[ "$line" =~ $ok_re ]]; then
            n_ok=$((n_ok + 1)); printf '%s\n' "$line" >&3
            [[ "${BASH_REMATCH[2]}" == ok || "${BASH_REMATCH[2]}" == - ]] || n_det=$((n_det + 1))
        elif [[ "$line" =~ $err_re ]]; then n_err=$((n_err + 1)); printf '%s\n' "$line" >&3
        elif [[ "$line" =~ $single_re || "$line" =~ $fleet_re ]]; then report="${BASH_REMATCH[1]}"
        elif [[ "$line" =~ $archive_re ]]; then archive="${BASH_REMATCH[1]}"
        elif [[ -z "$error" && "$line" =~ $why_re ]]; then trim error "$line"
        fi
    done < "$dir/log" 3> "$dir/dbs"
    [[ -n "$report" && -f "$report" ]] || report=''

    # Exit 4: the report is there, packing it failed.
    state=failed
    if [[ -n "$report" && ( "$rc" -eq 0 || "$rc" -eq 4 ) ]]; then
        state=ok
        if   ((rc == 4));    then state=partial; error='the archive failed, the report is there'
        elif ((n_err));      then state=partial; error=''
        elif ((n_det));      then state=partial; error="$n_det detailed report(s) failed"
        else error=''
        fi
    elif ((rc == 3)); then error='every database failed'
    elif [[ -z "$error" ]]; then
        if ((rc == 0)); then error='the script ended without a report'; else error="the script ended with exit code $rc"; fi
    fi
    now_epoch now
    write_state "$ID" state="$state" ended="$now" rc="$rc" report="$report" archive="$archive" \
        error="$error" n_ok="$n_ok" n_err="$n_err"
}

# ===========================================================================
# Reports: everything in reports/, whoever made it
# ===========================================================================

declare -a REP=()                         # paths, newest first
declare -A REP_TS=() REP_KIND=() REP_DB=() REP_OF_DB=()

load_reports() {
    local f n id line
    local -a rows=()
    local -A alias_of=() made=()
    REP=(); REP_TS=(); REP_KIND=(); REP_DB=(); REP_OF_DB=()
    for id in "${RUN[@]}"; do
        f="${R[$id.report]:-}"
        [[ "${R[$id.kind]}" == single && -n "$f" ]] || continue
        alias_of[$f]="${R[$id.alias]}"
        # The time in the file name is the clock of the database.
        printf -v "made[$f]" '%(%Y%m%d%H%M)T' "${R[$id.started]}"
    done
    for f in "$ROOT"/reports/awr_*.html "$ROOT"/reports/awr_fleet_*/*.html; do
        f="${f#"$ROOT/"}"
        if [[ "$f" =~ ^reports/awr_(trend|explorer)_(.+)_[0-9]+_([0-9]{12})_run[0-9]+\.html$ ]]; then
            REP_KIND[$f]="${BASH_REMATCH[1]/trend/classic}"
            REP_TS[$f]="${made[$f]:-${BASH_REMATCH[3]}}"
            REP_DB[$f]="${alias_of[$f]:-${BASH_REMATCH[2]}}"
        elif [[ "$f" =~ ^reports/awr_fleet_([0-9]{12})_run[0-9]+(/index)?\.html$ ]]; then
            REP_KIND[$f]=fleet; REP_TS[$f]="${BASH_REMATCH[1]}"; REP_DB[$f]=''
        elif [[ "$f" =~ ^reports/awr_fleet_([0-9]{12})_run[0-9]+/detail_(.+)\.html$ ]]; then
            REP_KIND[$f]=detail; REP_TS[$f]="${BASH_REMATCH[1]}"; REP_DB[$f]="${BASH_REMATCH[2]}"
        else
            continue
        fi
        rows+=("${REP_TS[$f]} $f")
    done
    ((${#rows[@]})) || return 0
    while read -r n line; do
        REP+=("$line")
        n="${REP_DB[$line],,}"
        [[ -n "$n" && -z "${REP_OF_DB[$n]:-}" ]] && REP_OF_DB[$n]="$line"
    done < <(printf '%s\n' "${rows[@]}" | sort -r)
}

# The newest fleet result of each database: "3|0 crit 1 warn" or "ERROR|why".
declare -A SCORE=()
load_scores() {
    local id line db ok_re='^([^[:space:]]+)[[:space:]]+OK[[:space:]]+score=([^[:space:]]+)[[:space:]]+crit=([^[:space:]]+)[[:space:]]+warn=([^[:space:]]+)'
    local err_re='^([^[:space:]]+)[[:space:]]+ERROR[[:space:]].*detail=[^[:space:]]+[[:space:]]+(.*)$'
    SCORE=()
    for id in "${RUN[@]}"; do
        [[ "${R[$id.kind]}" == fleet && -s "$RUNS/$id/dbs" ]] || continue
        while IFS= read -r line; do
            if   [[ "$line" =~ $ok_re ]]; then
                db="${BASH_REMATCH[1]}"
                [[ -n "${SCORE[$db]:-}" ]] || SCORE[$db]="${BASH_REMATCH[2]}|${BASH_REMATCH[3]} crit ${BASH_REMATCH[4]} warn"
            elif [[ "$line" =~ $err_re ]]; then
                db="${BASH_REMATCH[1]}"
                [[ -n "${SCORE[$db]:-}" ]] || SCORE[$db]="ERROR|${BASH_REMATCH[2]}"
            fi
        done < "$RUNS/$id/dbs"
    done
}

# scp_line <var> <path below the project> -- the command for the user's own
# machine: fetch the report (a fleet run as its folder) and open it.
scp_line() {
    local __src="$2" __open __host="${CFG[scp_host]}" __port="${CFG[scp_port]}" __cmd=scp __dir="${CFG[local_dir]%/}" __q __o
    local -a __ssh
    read -r -a __ssh <<< "${SSH_CONNECTION:-}"   # client ip, port, server ip, port
    if [[ -z "$__host" ]]; then
        __host="${__ssh[2]:-$(hostname)}"
        [[ "$__host" == *:* ]] && __host="[$__host]"
        __host="$(id -un)@$__host"
        [[ -z "$__port" ]] && __port="${__ssh[3]:-}"
    fi
    [[ -n "$__port" && "$__port" != 22 ]] && __cmd+=" -P $__port"
    __open="${__src##*/}"
    if [[ "$__src" == */index.html ]]; then
        __src="${__src%/index.html}"; __open="${__src##*/}/index.html"; __cmd+=' -r'
    fi
    shq __q "$__host:$ROOT/$__src"
    # A leading ~/ must stay outside the quotes.
    case "$__dir" in
        '~') __o='~/' ;;
        '~/'*) shq __o "${__dir:2}/"; __o="~/$__o" ;;
        *) shq __o "$__dir/" ;;
    esac
    __cmd+=" $__q $__o"
    [[ "$__open" == *.html && -n "${CFG[open_cmd]}" ]] && __cmd+=" && ${CFG[open_cmd]} $__o$__open"
    printf -v "$1" '%s' "$__cmd"
}

# OSC 52: the terminal puts the text on the clipboard of the machine it runs on.
to_clipboard() { local b; b64 b "$1"; printf '\033]52;c;%s\007' "$b"; }

# ===========================================================================
# Terminal
# ===========================================================================

LINES_N=24 COLS_N=80 RESIZED=1 FRAME='' LAST_FRAME='' ROW=0 NOTE='' STTY_OLD='' KEY=''
if [[ -n "${NO_COLOR:-}" ]]; then
    RED='' GREEN='' YELLOW=''
else
    RED=$'\033[31m' GREEN=$'\033[32m' YELLOW=$'\033[33m'
fi
BOLD=$'\033[1m' REV=$'\033[7m' OFF=$'\033[0m' CLEAR=$'\033[K'

term_size() {
    local s a
    RESIZED=0
    s="$(stty size 2>/dev/null)"
    if [[ ! "$s" =~ ^[1-9][0-9]*\ [1-9][0-9]*$ ]]; then
        a="$(stty -a 2>/dev/null)"
        if   [[ "$a" =~ rows\ ([0-9]+)\;\ columns\ ([0-9]+) || "$a" =~ ([0-9]+)\ rows\;\ ([0-9]+)\ columns ]]; then
            s="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"
        fi
    fi
    read -r LINES_N COLS_N <<< "$s"
    ((LINES_N >= 1)) 2>/dev/null || LINES_N="${LINES:-24}"
    ((COLS_N >= 1)) 2>/dev/null || COLS_N="${COLUMNS:-80}"
    ((LINES_N < 10)) && LINES_N=10
    ((COLS_N < 40)) && COLS_N=40
    LAST_FRAME=''
}

term_start() {
    STTY_OLD="$(stty -g)"
    stty -echo -icanon min 1 time 0 susp '^-' 2>/dev/null || stty -echo -icanon min 1 time 0
    printf '\033[?1049h\033[?25l\033[2J'
}
term_end() {
    [[ -n "$STTY_OLD" ]] || return 0
    printf '\033[0m\033[?25h\033[?1049l'
    stty "$STTY_OLD" 2>/dev/null
    STTY_OLD=''
}

# line <text> [style] -- one row, cut to the width.  A style covers the row.
line() {
    local s="${1//[[:cntrl:]]/ }" pad
    ((ROW >= LINES_N)) && return 0
    ((ROW > 0)) && FRAME+=$'\r\n'
    ROW=$((ROW + 1))
    s="${s:0:COLS_N-1}"
    if [[ -n "${2:-}" ]]; then
        if [[ "$2" == *"$REV"* ]]; then printf -v pad '%*s' $((COLS_N - 1 - ${#s})) ''; s+="$pad"; fi
        FRAME+="$2$s$OFF"
    else
        FRAME+="$s"
    fi
    FRAME+="$CLEAR"
}
# wrap_line <text> -- as many rows as it takes
wrap_line() {
    local s="$1" at=0
    while :; do
        line "${s:at:COLS_N-1}"
        at=$((at + COLS_N - 1))
        ((at < ${#s})) || return 0
    done
}
rule() { local s; printf -v s '%*s' $((COLS_N - 1)) ''; line "${s// /-}"; }
fill_to() { while ((ROW < $1)); do line ''; done; }

frame_start() { FRAME=$'\033[H'; ROW=0; }
frame_end() {  # frame_end <keys>
    fill_to $((LINES_N - 2))
    if [[ -n "$NOTE" ]]; then line "$NOTE" "$BOLD"; else line ''; fi
    line "$1"
    [[ "$FRAME" == "$LAST_FRAME" ]] && return 0
    printf '%s' "$FRAME"
    LAST_FRAME="$FRAME"
}

# read_key [seconds] -- KEY is a character or a name (up, enter, esc, ...).
# Returns 1 when nothing came.
read_key() {
    local c rest=''
    KEY=''
    IFS= read -r -s -n 1 -d '' -t "${1:-2}" c || {
        (($? > 128)) || exit 0   # no more input: the terminal is gone
        return 1
    }
    case "$c" in
        $'\r'|$'\n') KEY=enter ;;
        $'\177'|$'\b') KEY=backspace ;;
        $'\025') KEY=clear ;;
        $'\001') KEY=home ;;
        $'\005') KEY=end ;;
        ' ') KEY=space ;;
        $'\t') KEY=tab ;;
        $'\033')
            KEY=esc
            IFS= read -r -s -n 1 -d '' -t 0.05 c || return 0
            [[ "$c" == '[' || "$c" == O ]] || return 0
            while IFS= read -r -s -n 1 -d '' -t 0.05 c; do
                rest+="$c"
                [[ "$c" == [A-Za-z~] ]] && break
            done
            case "$rest" in
                A) KEY=up ;; B) KEY=down ;; C) KEY=right ;; D) KEY=left ;;
                H|1~|7~) KEY=home ;; F|4~|8~) KEY=end ;;
                5~) KEY=pgup ;; 6~) KEY=pgdn ;; 3~) KEY=delete ;;
                Z) KEY=left ;;
                *) KEY=other ;;
            esac ;;
        [[:cntrl:]]) KEY=other ;;
        *) KEY="$c" ;;
    esac
}

# move_sel <selection variable> <count> <page> -- 0 when KEY moved it
move_sel() {
    local -n __s="$1"
    case "$KEY" in
        up|k) __s=$((__s - 1)) ;;
        down|j) __s=$((__s + 1)) ;;
        pgup) __s=$((__s - $3)) ;;
        pgdn) __s=$((__s + $3)) ;;
        home) __s=0 ;;
        end) __s=$(($2 - 1)) ;;
        *) return 1 ;;
    esac
    ((__s >= $2)) && __s=$(($2 - 1))
    ((__s < 0)) && __s=0
    return 0
}

# scroll_to <top variable> <selection> <count> <height>
scroll_to() {
    local -n __t="$1"
    ((__t > $2)) && __t=$2
    ((__t < $2 - $4 + 1)) && __t=$(($2 - $4 + 1))
    ((__t > $3 - $4)) && __t=$(($3 - $4))
    ((__t < 0)) && __t=0
    return 0
}

ask_yes() {  # ask_yes <question>
    NOTE="$1  y / n"
    draw
    NOTE=''
    until read_key 60; do :; done
    [[ "$KEY" == [yY] ]]
}

# ===========================================================================
# Screens
# ===========================================================================

SCREEN=dbs BACK=()
DB_SEL=0 DB_TOP=0 RUN_SEL=0 RUN_TOP=0 REP_SEL=0 REP_TOP=0
REP_ONLY='' REP_TEXT='' SHOWN=()
LOG_ID='' LOG_TOP=0 LOG_FOLLOW=1
FILE='' FILE_CMD='' FILE_CMD2='' FILE_SIZE=''
declare -A MARK=()

go() { BACK+=("$SCREEN"); SCREEN="$1"; NOTE=''; }
go_back() {
    NOTE=''
    ((${#BACK[@]})) || return 0
    SCREEN="${BACK[${#BACK[@]}-1]}"
    unset "BACK[${#BACK[@]}-1]"
}
go_tab() { BACK=(); SCREEN="$1"; NOTE=''; [[ "$1" == runs ]] || load_reports; }

# alias_width <var> <title> <alias> ... -- of a column that holds them all
alias_width() {
    local __a __w=${#2}
    for __a in "${@:3}"; do ((${#__a} > __w)) && __w=${#__a}; done
    printf -v "$1" '%d' "$__w"
}

draw_head() {
    local id n_run=0 n_wait=0 s
    for id in "${RUN[@]}"; do
        case "${R[$id.state]}" in running) n_run=1 ;; queued) n_wait=$((n_wait + 1)) ;; esac
    done
    s="AWR control center   $WHO"
    ((n_run)) && s+='   1 running'
    ((n_wait)) && s+="   $n_wait queued"
    line "$s" "$BOLD"
    s=' 1 Databases   2 Runs   3 Reports '
    case "$SCREEN" in
        dbs) s='[1 Databases]  2 Runs   3 Reports ' ;;
        runs) s=' 1 Databases  [2 Runs]  3 Reports ' ;;
        reports) s=' 1 Databases   2 Runs  [3 Reports]' ;;
    esac
    [[ -n "$NO_SQLPLUS" ]] && s+='   sqlplus is not on PATH: runs will fail'
    line "$s"
    rule
}

draw_dbs() {
    local i db s mark score note rep when h=$((LINES_N - 6)) st w nw
    draw_head
    alias_width w Database "${DB[@]}"
    nw=$((COLS_N - w - 37)); ((nw < 16)) && nw=16; ((nw > 60)) && nw=60
    printf -v s '   %-*s  %-*s %s' "$w" Database $((nw + 6)) 'Fleet score' 'Last report'
    line "$s" "$BOLD"
    if [[ -n "$CONF_ERR" ]]; then
        line ''; line "  $CONF_ERR" "$RED"
        line '  Copy fleet.conf.example to fleet.conf, or start with -f <file>.'
        frame_end 'R read again   2 Runs   3 Reports   q Quit'
        return
    fi
    scroll_to DB_TOP "$DB_SEL" "${#DB[@]}" "$h"
    for ((i = DB_TOP; i < ${#DB[@]} && i < DB_TOP + h; i++)); do
        db="${DB[i]}"; mark=' '; st=''
        [[ -n "${MARK[$db]:-}" ]] && mark='*'
        score='-'; note=''
        if [[ -n "${SCORE[$db]:-}" ]]; then
            score="${SCORE[$db]%%|*}"; note="${SCORE[$db]#*|}"
            [[ "$score" == ERROR ]] && st="$RED"
        fi
        rep="${REP_OF_DB[${db,,}]:-}"; when='-'
        if [[ -n "$rep" ]]; then ago when "${REP_TS[$rep]}"; printf -v when '%-9s%s' "${REP_KIND[$rep]}" "$when"; fi
        printf -v s ' %s %-*s  %-5s %-*.*s %s' "$mark" "$w" "$db" "$score" "$nw" "$nw" "$note" "$when"
        ((i == DB_SEL)) && st+="$REV"
        line "$s" "$st"
    done
    frame_end 'Enter Report  f Fleet run  d Detailed  Space Mark  o Its reports  q Quit'
}

marked() {  # marked <var> -- the marked databases in the order of fleet.conf
    local db out=''
    for db in "${DB[@]}"; do [[ -n "${MARK[$db]:-}" ]] && out+="${out:+,}$db"; done
    printf -v "$1" '%s' "$out"
}

key_dbs() {
    local m
    [[ "$KEY" == R ]] && { load_dbs; load_reports; load_scores; return; }
    ((${#DB[@]})) || return
    move_sel DB_SEL "${#DB[@]}" $((LINES_N - 7)) && return
    local db="${DB[DB_SEL]}"
    case "$KEY" in
        enter) form_open single "$db" ;;
        space)
            if [[ -n "${MARK[$db]:-}" ]]; then unset "MARK[$db]"; else MARK[$db]=1; fi
            ((DB_SEL < ${#DB[@]} - 1)) && DB_SEL=$((DB_SEL + 1)) ;;
        f) marked m; form_open fleet "$m" ;;
        d) marked m; form_open fleet "$m" all ;;
        o) go_tab reports; REP_ONLY="$db"; REP_TEXT=''; REP_SEL=0 ;;
    esac
}

# run_what <var> <id>
run_what() {
    local __s="${R[$2.alias]}" __d="${R[$2.p.databases]:-}"
    if [[ "${R[$2.kind]}" == fleet ]]; then
        __s="fleet"
        [[ "${R[$2.p.detail]}" == all ]] && __s='fleet + detail'
        [[ -n "$__d" ]] && __s+=": $__d"
    else
        __s+=" ${R[$2.p.report]}"
    fi
    printf -v "$1" '%s' "$__s"
}

run_length() {  # run_length <var> <id>
    local __now
    printf -v "$1" '%s' '-'
    [[ -n "${R[$2.started]:-}" ]] || return 0
    now_epoch __now
    fmt_secs "$1" $((${R[$2.ended]:-$__now} - ${R[$2.started]}))
}

run_result() {  # run_result <var> <id>
    local __s="${R[$2.error]:-}"
    if [[ "${R[$2.kind]}" == fleet && "${R[$2.state]}" == partial && -z "$__s" ]]; then
        __s="${R[$2.n_ok]} ok, ${R[$2.n_err]} failed"
    elif [[ "${R[$2.state]}" == ok && "${R[$2.kind]}" == fleet ]]; then
        __s="${R[$2.n_ok]} ok"
    fi
    printf -v "$1" '%s' "$__s"
}

state_style() {
    case "$2" in
        ok) printf -v "$1" '%s' "$GREEN" ;;
        failed) printf -v "$1" '%s' "$RED" ;;
        partial|running) printf -v "$1" '%s' "$YELLOW" ;;
        *) printf -v "$1" '%s' '' ;;
    esac
}

draw_runs() {
    local i id s what len res st h=$((LINES_N - 6)) w=$((COLS_N * 3 / 10))
    draw_head
    printf -v s ' %-12s %-8s %-8s %-*s %s' Started State Length "$w" What Result
    line "$s" "$BOLD"
    ((RUN_SEL >= ${#RUN[@]})) && RUN_SEL=$((${#RUN[@]} ? ${#RUN[@]} - 1 : 0))
    ((${#RUN[@]})) || { line ''; line '  No runs yet. Start one from the list of databases.'; }
    scroll_to RUN_TOP "$RUN_SEL" "${#RUN[@]}" "$h"
    for ((i = RUN_TOP; i < ${#RUN[@]} && i < RUN_TOP + h; i++)); do
        id="${RUN[i]}"
        run_what what "$id"; run_length len "$id"; run_result res "$id"
        printf -v s ' %s-%s %s:%s  %-8s %-8s %-*.*s %s' "${id:4:2}" "${id:6:2}" "${id:8:2}" "${id:10:2}" \
            "${R[$id.state]}" "$len" "$w" "$w" "$what" "$res"
        state_style st "${R[$id.state]}"
        ((i == RUN_SEL)) && st="$REV"
        line "$s" "$st"
    done
    frame_end 'Enter Log   g Get the report   x Stop   q Quit'
}

key_runs() {
    move_sel RUN_SEL "${#RUN[@]}" $((LINES_N - 7)) && return
    ((${#RUN[@]})) || return
    local id="${RUN[RUN_SEL]}"
    case "$KEY" in
        enter) log_open "$id" ;;
        g) file_of_run "$id" ;;
        x) stop_asked "$id" ;;
    esac
}

stop_asked() {
    active "$1" || { NOTE='This run has ended.'; return; }
    local what
    run_what what "$1"
    # The database notices a lost client only at its next call.
    ask_yes "Stop $what? Its query can go on in the database for a while." || return
    if run_stop "$1"; then NOTE='Stopping ...'; else NOTE='This run has ended.'; fi
}

file_of_run() {
    if [[ -n "${R[$1.report]:-}" && -f "$ROOT/${R[$1.report]}" ]]; then file_open "${R[$1.report]}"
    elif active "$1"; then NOTE='Not finished yet.'
    else NOTE='This run has no report.'
    fi
}

log_open() { LOG_ID="$1"; LOG_FOLLOW=1; LOG_TOP=0; go log; }

draw_log() {
    local id="$LOG_ID" what len res st s key h i
    local -a file=() text=()
    draw_head
    run_what what "$id"; run_length len "$id"; run_result res "$id"
    state_style st "${R[$id.state]}"
    line "$what   ${R[$id.state]}   $len${res:+   $res}" "$BOLD$st"
    s="end=${R[$id.p.target_end]}"
    for key in win_hours weeks_back step step_unit; do s+=" $key=${R[$id.p.$key]}"; done
    for key in history_days template top_n inst_num dbids sqlmon profile_days design detail detail_template detail_design \
               detail_sqlmon detail_echarts detail_timeout par timeout keep_work echarts archive markers marker_file; do
        [[ -n "${R[$id.p.$key]:-}" ]] && s+=" $key=${R[$id.p.$key]}"
    done
    wrap_line "$s"
    rule
    h=$((LINES_N - ROW - 2))
    mapfile -t file < "$RUNS/$id/log" 2>/dev/null
    for s in "${file[@]}"; do
        while ((${#s} >= COLS_N)); do text+=("${s:0:COLS_N-1}"); s="    ${s:COLS_N-1}"; done
        text+=("$s")
    done
    if [[ "${R[$id.state]}" == queued ]]; then text=('Waiting for the run before it.'); fi
    LOG_COUNT=${#text[@]} LOG_H=$h
    ((LOG_FOLLOW || LOG_TOP > LOG_COUNT - h)) && LOG_TOP=$((LOG_COUNT - h))
    ((LOG_TOP < 0)) && LOG_TOP=0
    for ((i = LOG_TOP; i < LOG_COUNT && i < LOG_TOP + h; i++)); do line "${text[i]}"; done
    if active "$id"; then s='x Stop   '; else s=''; fi
    [[ -n "${R[$id.report]:-}" ]] && s="Enter Get the report   $s"
    frame_end "${s}Up/Down Scroll   Esc Back"
}

key_log() {
    case "$KEY" in
        up|k) LOG_TOP=$((LOG_TOP - 1)); LOG_FOLLOW=0 ;;
        down|j) LOG_TOP=$((LOG_TOP + 1)) ;;
        pgup) LOG_TOP=$((LOG_TOP - LOG_H)); LOG_FOLLOW=0 ;;
        pgdn) LOG_TOP=$((LOG_TOP + LOG_H)) ;;
        home) LOG_TOP=0; LOG_FOLLOW=0 ;;
        end) LOG_FOLLOW=1 ;;
        enter|g) file_of_run "$LOG_ID" ;;
        x) stop_asked "$LOG_ID" ;;
        esc|q|left) go_back ;;
    esac
    ((LOG_TOP >= LOG_COUNT - LOG_H)) && LOG_FOLLOW=1
    return 0
}

draw_reports() {
    local i f s st when h=$((LINES_N - 6)) text w
    draw_head
    alias_width w Database "${REP_DB[@]}"
    printf -v s ' %-16s %-9s %-*s  %s' Made Kind "$w" Database File
    line "$s" "$BOLD"
    SHOWN=()
    for f in "${REP[@]}"; do
        [[ -n "$REP_ONLY" && "${REP_DB[$f],,}" != "${REP_ONLY,,}" ]] && continue
        text="${REP_DB[$f]} ${REP_KIND[$f]} $f"
        [[ -n "$REP_TEXT" && "${text,,}" != *"${REP_TEXT,,}"* ]] && continue
        SHOWN+=("$f")
    done
    ((REP_SEL >= ${#SHOWN[@]})) && REP_SEL=$((${#SHOWN[@]} ? ${#SHOWN[@]} - 1 : 0))
    ((${#SHOWN[@]})) || { line ''; line '  No reports here.'; }
    scroll_to REP_TOP "$REP_SEL" "${#SHOWN[@]}" "$h"
    for ((i = REP_TOP; i < ${#SHOWN[@]} && i < REP_TOP + h; i++)); do
        f="${SHOWN[i]}"; when="${REP_TS[$f]}"; st=''
        printf -v s ' %s-%s-%s %s:%s %-9s %-*s  %s' "${when:0:4}" "${when:4:2}" "${when:6:2}" "${when:8:2}" "${when:10:2}" \
            "${REP_KIND[$f]}" "$w" "${REP_DB[$f]:--}" "${f#reports/}"
        ((i == REP_SEL)) && st="$REV"
        line "$s" "$st"
    done
    s='Enter Get it   / Find   '
    [[ -n "$REP_ONLY$REP_TEXT" ]] && s+="a All (now: ${REP_ONLY:-}${REP_ONLY:+ }${REP_TEXT})   "
    frame_end "${s}q Quit"
}

key_reports() {
    move_sel REP_SEL "${#SHOWN[@]}" $((LINES_N - 7)) && return
    case "$KEY" in
        enter|g) ((${#SHOWN[@]})) && file_open "${SHOWN[REP_SEL]}" ;;
        a) REP_ONLY=''; REP_TEXT=''; REP_SEL=0 ;;
        /) if edit_text 'Find: ' "$REP_TEXT"; then REP_TEXT="$EDIT"; REP_SEL=0; fi ;;
    esac
}

# ---- one report: how to get it ---------------------------------------------

file_open() {  # file_open <path below the project>
    local size_of="$1" n base ext
    # SQL*Plus writes into the final name, and a run that failed leaves a part.
    if [[ "$(tail -c 200 "$ROOT/$1" 2>/dev/null)" != *'</html>'* ]]; then
        NOTE='Not complete: still being written, or its run failed.'
        return
    fi
    FILE="$1"
    scp_line FILE_CMD "$FILE"
    [[ "$FILE" == */index.html ]] && size_of="${FILE%/index.html}"
    n="$(du -k -s "$ROOT/$size_of" 2>/dev/null)"; n="${n%%[!0-9]*}"
    FILE_SIZE=''
    [[ -n "$n" ]] && printf -v FILE_SIZE '%d.%d MB' $((n / 1024)) $((n % 1024 * 10 / 1024))
    FILE_CMD2=''
    base="${size_of%.html}"
    for ext in zip tar.gz tar; do
        if [[ -f "$ROOT/$base.$ext" ]]; then scp_line FILE_CMD2 "$base.$ext"; break; fi
    done
    go file
    to_clipboard "$FILE_CMD"
    NOTE='Copied, if your terminal allows it.'
}

# A command is longer than the row on purpose: the terminal wraps it, so
# selecting it with the mouse gives one line.
long_line() {
    local rows=$(((${#1} + COLS_N - 1) / COLS_N))
    FRAME+=$'\r\n'"$CLEAR$BOLD$1$OFF$CLEAR"
    ROW=$((ROW + rows))
}

draw_file() {
    draw_head
    line "$ROOT/$FILE"
    line "${FILE_SIZE:+$FILE_SIZE}"
    line ''
    line 'Paste this in a terminal on your own computer:'
    line ''
    long_line "$FILE_CMD"
    line ''
    if [[ -n "$FILE_CMD2" ]]; then
        line 'Or the archive:'
        line ''
        long_line "$FILE_CMD2"
        line ''
    fi
    [[ -z "${CFG[scp_host]}" && -z "${SSH_CONNECTION:-}" ]] &&
        line 'No ssh session found: set scp_host in tui/tui.conf if this address is wrong.' "$YELLOW"
    frame_end "c Copy   ${FILE_CMD2:+a Copy the archive line   }Esc Back"
}

key_file() {
    case "$KEY" in
        c|enter) to_clipboard "$FILE_CMD"; NOTE='Copied, if your terminal allows it.' ;;
        a) [[ -n "$FILE_CMD2" ]] && { to_clipboard "$FILE_CMD2"; NOTE='Archive line copied, if your terminal allows it.'; } ;;
        esc|q|left) go_back ;;
    esac
}

# ---- text entry --------------------------------------------------------------

EDIT='' EDIT_POS=0 EDIT_KEY='' EDIT_ASK=''

# edit_view <var> <width> -- the text around the cursor, cursor in reverse
edit_view() {
    local from=0 s="$EDIT "
    ((EDIT_POS >= $2)) && from=$((EDIT_POS - $2 + 1))
    printf -v "$1" '%s' "${s:from:EDIT_POS-from}$REV${s:EDIT_POS:1}$OFF${s:EDIT_POS+1:$2-(EDIT_POS-from)-1}"
}

# edit_text <question> <text> -- EDIT is the new text; 1 when given up.  An
# empty question edits in place, in the row EDIT_KEY of the form.
edit_text() {
    EDIT="$2" EDIT_POS=${#2} EDIT_ASK="$1"
    while :; do
        draw
        read_key 60 || continue
        case "$KEY" in
            enter) EDIT_ASK=''; EDIT_KEY=''; return 0 ;;
            esc) EDIT_ASK=''; EDIT_KEY=''; return 1 ;;
            left) ((EDIT_POS > 0)) && EDIT_POS=$((EDIT_POS - 1)) ;;
            right) ((EDIT_POS < ${#EDIT})) && EDIT_POS=$((EDIT_POS + 1)) ;;
            home) EDIT_POS=0 ;;
            end) EDIT_POS=${#EDIT} ;;
            clear) EDIT=''; EDIT_POS=0 ;;
            backspace) ((EDIT_POS > 0)) && { EDIT="${EDIT:0:EDIT_POS-1}${EDIT:EDIT_POS}"; EDIT_POS=$((EDIT_POS - 1)); } ;;
            delete) EDIT="${EDIT:0:EDIT_POS}${EDIT:EDIT_POS+1}" ;;
            space) EDIT="${EDIT:0:EDIT_POS} ${EDIT:EDIT_POS}"; EDIT_POS=$((EDIT_POS + 1)) ;;
            ?) EDIT="${EDIT:0:EDIT_POS}$KEY${EDIT:EDIT_POS}"; EDIT_POS=$((EDIT_POS + 1)) ;;
        esac
    done
}

# ---- the form ----------------------------------------------------------------

draw_form() {
    local i key s st v h title
    draw_head
    if [[ "$FORM_KIND" == single ]]; then title="Report of $FORM_ALIAS"; else title='Fleet report'; fi
    h=$((LINES_N - ROW - 5))
    scroll_to FORM_TOP "$FORM_SEL" "${#F_ROWS[@]}" "$h"
    # Show the heading above the first field, too.
    ((FORM_SEL == 1 && FORM_TOP == 1)) && FORM_TOP=0
    ((FORM_TOP > 0)) && title+='   (more above)'
    ((FORM_TOP + h < ${#F_ROWS[@]})) && title+='   (more below)'
    line "$title" "$BOLD"
    for ((i = FORM_TOP; i < ${#F_ROWS[@]} && i < FORM_TOP + h; i++)); do
        key="${F_ROWS[i]}"
        if [[ "$key" == '#'* ]]; then line " ${key:1}" "$BOLD"; continue; fi
        v="${F_VAL[$key]}"
        printf -v s '   %-18s ' "${F_LABEL[$key]}"
        if [[ "$EDIT_KEY" == "$key" ]]; then
            edit_view v $((COLS_N - 1 - ${#s}))
            line "$s"
            FRAME="${FRAME%"$CLEAR"}$v$CLEAR"
            continue
        fi
        [[ "$key" == preset && -n "$v" ]] && v="${PRESET_LABEL[$v]}"
        [[ -z "$v" ]] && v="(${F_EMPTY[$key]})"
        [[ -n "${F_OPTS[$key]:-}" ]] && v="< $v >"
        [[ "${F_VAL[$key]}" != "${F_DEF[$key]}" && "$key" != preset ]] && v+='  *'
        st=''
        if [[ -n "${F_ERR[$key]:-}" ]]; then v+="   needs: ${F_ERR[$key]}"; st="$RED"; fi
        ((i == FORM_SEL)) && st+="$REV"
        line "$s$v" "$st"
    done
    fill_to $((LINES_N - 3))
    key="${F_ROWS[FORM_SEL]}"
    line "   ${F_HELP[$key]:-}"
    if [[ -n "$EDIT_KEY" ]]; then frame_end 'Enter Take it   Esc Leave as it was   Ctrl-U Empty'
    elif [[ -n "${F_OPTS[$key]:-}" ]]; then frame_end 'r Run   Left/Right Change   u Default   Esc Back      * changed'
    else frame_end 'r Run   Enter Edit   u Default   Esc Back      * changed'
    fi
}

form_choose() {  # form_choose <key> <1 or -1> -- the next option
    local key="$1" i n at=0
    local -a opt
    IFS=, read -r -a opt <<< "${F_OPTS[$key]}"
    n=${#opt[@]}
    for i in "${!opt[@]}"; do [[ "${opt[i]}" == "${F_VAL[$key]}" ]] && at=$i; done
    [[ -z "${F_VAL[$key]}" && "$key" == preset && "$2" == 1 ]] && at=-1
    F_VAL[$key]="${opt[(at + $2 + n) % n]}"
    unset "F_ERR[$key]"
    # The look and the report depend on each other: no stale message.
    [[ "$key" == report ]] && unset 'F_ERR[design]'
    [[ "$key" == preset ]] && preset_apply "${F_VAL[preset]}"
}

key_form() {
    local key="${F_ROWS[FORM_SEL]}" old=$FORM_SEL
    if move_sel FORM_SEL "${#F_ROWS[@]}" $((LINES_N - 10)); then
        # Headings are not a place to stop.
        if [[ "${F_ROWS[FORM_SEL]}" == '#'* ]]; then
            if ((FORM_SEL >= old && FORM_SEL < ${#F_ROWS[@]} - 1 || FORM_SEL == 0)); then FORM_SEL=$((FORM_SEL + 1))
            else FORM_SEL=$((FORM_SEL - 1)); fi
        fi
        return
    fi
    case "$KEY" in
        enter|space|left|right|tab)
            if [[ -n "${F_OPTS[$key]:-}" ]]; then
                if [[ "$KEY" == left ]]; then form_choose "$key" -1; else form_choose "$key" 1; fi
            elif [[ "$KEY" == enter ]]; then
                EDIT_KEY="$key"
                if edit_text '' "${F_VAL[$key]}"; then
                    trim "F_VAL[$key]" "$EDIT"
                    # Empty means "the default" where it is no value of its own.
                    [[ -z "${F_VAL[$key]}" && -z "${F_EMPTY[$key]}" ]] && F_VAL[$key]="${F_DEF[$key]}"
                    form_check "$key"
                fi
            fi ;;
        u) F_VAL[$key]="${F_DEF[$key]}"; unset "F_ERR[$key]" ;;
        r)
            if ! form_check_all; then NOTE="Not started: ${#F_ERR[@]} value(s) to correct."
            elif ! run_start; then NOTE="Not started: $ERR."
            else
                MARK=()
                load_runs
                go_tab runs; RUN_SEL=0
                log_open "$NEW_RUN"
            fi
            return ;;
        esc|q) go_back; return ;;
    esac
    [[ "$FORM_KIND" == single ]] && preset_name
}

# ===========================================================================
# Main loop
# ===========================================================================

draw() {
    ((RESIZED)) && term_size
    frame_start
    "draw_$SCREEN"
    if [[ -n "$EDIT_ASK" ]]; then
        local v
        edit_view v $((COLS_N - 2 - ${#EDIT_ASK}))
        printf '\033[%d;1H\033[K%s%s' "$((LINES_N - 1))" "$EDIT_ASK" "$v"
        LAST_FRAME=''
    fi
}

main() {
    local arg
    load_settings || exit 2
    while (($#)); do
        arg="$1"; shift
        case "$arg" in
            -h|--help) sed -n '3,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
            -f)
                [[ -n "${1:-}" ]] || { echo 'error: -f needs a file' >&2; exit 2; }
                CFG[fleet_conf]="$1"; shift
                [[ "${CFG[fleet_conf]}" == /* ]] || CFG[fleet_conf]="$PWD/${CFG[fleet_conf]}" ;;
            *) echo "error: unknown argument '$arg' (see --help)" >&2; exit 2 ;;
        esac
    done
    [[ -t 0 && -t 1 ]] || { echo 'error: awr_tui.sh needs a terminal.' >&2; exit 2; }
    ( umask 077; mkdir -p "$RUNS" ) || exit 2
    chmod 700 "$DATA"

    WHO="$(id -un)@$(hostname)"
    NO_SQLPLUS=''; command -v sqlplus > /dev/null 2>&1 || NO_SQLPLUS=1
    load_dbs; load_runs; load_reports; load_scores

    trap term_end EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM HUP
    trap 'RESIZED=1' WINCH
    term_start
    while :; do
        if load_runs; then load_reports; load_scores; fi
        draw
        read_key 2 || continue
        case "$SCREEN" in
            dbs|runs|reports)
                case "$KEY" in
                    1) go_tab dbs; continue ;;
                    2) go_tab runs; continue ;;
                    3) go_tab reports; REP_ONLY=''; continue ;;
                    q) exit 0 ;;
                esac ;;
        esac
        NOTE=''
        "key_$SCREEN"
    done
}

# Sourced by the tests: functions only.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    if [[ "${1:-}" == --worker ]]; then worker "${2:-}"; else main "$@"; fi
fi

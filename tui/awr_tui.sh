#!/usr/bin/env bash
#
# awr_tui.sh -- the AWR control center in a terminal: start fleet, detailed
# and single-database reports, follow their logs, get the finished files.
# See tui/README.md.
#
# Usage (press ? inside for help):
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

MONTHS=(x Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec)
# day_time <var> YYYYMMDDHHMM -- "today 17:31", "yesterday 17:31", "24 Dec 17:31"
day_time() {
    local __now __a __b __d
    printf -v __now '%(%Y%m%d%H%M)T' -1
    civil_minutes __a "$2"; civil_minutes __b "$__now"
    case $((__b / 1440 - __a / 1440)) in
        0) __d=today ;;
        1) __d=yesterday ;;
        *) if [[ "${2:0:4}" == "${__now:0:4}" ]]; then __d="$((10#${2:6:2})) ${MONTHS[10#${2:4:2}]}"
           else __d="${2:0:4}-${2:4:2}-${2:6:2}"; fi ;;
    esac
    printf -v "$1" '%s %s:%s' "$__d" "${2:8:2}" "${2:10:2}"
}

# count_of <var> <number> <noun> -- "1 day", "4 days"
count_of() { if [[ "$2" == 1 ]]; then printf -v "$1" '1 %s' "$3"; else printf -v "$1" '%s %ss' "$2" "$3"; fi; }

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
    _text win_hours 'Window length, h' 1 posdec '' 'Hours. Fractions work: 0.25 = 15 minutes'
    _group 'Compared with'
    _text weeks_back 'Earlier windows' 4 posint '' 'How many earlier windows; at least 3 usable ones are needed for a score'
    _text step 'One every' 1 posdec '' 'Distance between two windows, in the unit below'
    _choice step_unit 'Unit' w 'h,d,w' '' 'Of the distance above'
}

form_fields() {  # form_fields single | fleet -- the rows and their defaults
    local tpl all_tpl
    F_ROWS=(); F_LABEL=(); F_OPTS=(); F_CHECK=(); F_EMPTY=(); F_HELP=(); F_VAL=(); F_DEF=(); F_ERR=()
    list_templates tpl
    if [[ "$1" == single ]]; then
        _choice preset 'Preset' '' 'weeks,hours,days,fast' 'own values' 'Sets window, comparison and SQL Monitor; the rest stays as it is'
        _window_fields
        _group 'Report'
        _choice report 'Report' explorer 'explorer,classic' '' 'explorer = weeks of AWR, compare in the page; classic = only this comparison'
        _text history_days 'Days of history' 58 history_days '' 'Explorer only: days of AWR to load, 1 to 3660'
        _choice template 'Template' comprehensive "$tpl" '' 'Which metrics and waits to show'
        _text top_n 'Rows per ranking' 10 posint '' 'Top N: how many statements, waits, ... to list'
        _text inst_num 'RAC instance' 0 nonneg '' '0 = all instances together'
        _text dbids 'Database IDs' '' dbids 'automatic' 'DBID: which AWR history to read, one or a comma list'
        _choice sqlmon 'SQL Monitor' Y 'Y,N' '' '"no" skips the section; reading it can take minutes'
        _text profile_days 'Day profile' 0 nonneg '' '0 = off; N scores each of the last 24 hours against the same hour of N prior days'
        _group 'Markers'
        _text markers 'Markers' '' markers 'none' 'YYYY-MM-DD HH:MM|label;;YYYY-MM-DD HH:MM|label'
        _text marker_file 'Marker file' '' sql_file 'none' 'A file like markers.example.sql; wins over the line above'
        _group 'File'
        _choice design 'Look' '' ',tidy,classic,quiet,dashboard' "the report's own" 'tidy is for the explorer report only'
        _text echarts 'Chart library' 'vendor/echarts.min.js' echarts 'public CDN' 'ECharts. A file goes into the report, which then needs no network; or an http(s) address'
        _choice archive 'Pack it, too' '' ',auto,zip,tgz,tar' 'no' 'Also make an archive of the finished report'
    else
        list_templates all_tpl none
        _group 'Databases'
        _text databases 'Databases' '' databases 'all in fleet.conf' 'Comma list; or mark them with Space in the list of databases'
        _window_fields
        _group 'Report'
        _text top_n 'Rows per ranking' 10 posint '' 'Top N: how many statements, waits, ... to list'
        _choice template 'Template' fleet "$all_tpl" '' 'FLEET_TEMPLATE: what the fleet report shows per database'
        _text profile_days 'Day profile' 0 nonneg '' 'FLEET_PROFILE_DAYS: 0 = off; N scores each of the last 24 hours against N prior days'
        _text markers 'Markers' '' markers 'none' 'YYYY-MM-DD HH:MM|label;;YYYY-MM-DD HH:MM|label'
        _text marker_file 'Marker file' '' file 'none' 'MARKER_FILE: one YYYY-MM-DD HH:MM|label per line; wins over the line above'
        _group 'Detailed reports'
        _choice detail 'Detailed reports' '' ',all,none' 'as in fleet.conf' 'FLEET_DETAIL: a full report per database next to the fleet report'
        _choice detail_template 'Detail template' comprehensive "$tpl" '' 'FLEET_DETAIL_TEMPLATE: which metrics and waits to show'
        _choice detail_design 'Detail look' classic 'classic,quiet,dashboard' '' 'FLEET_DETAIL_DESIGN: the look of the detailed reports'
        _choice detail_sqlmon 'Detail SQL Monitor' Y 'Y,N' '' 'FLEET_DETAIL_SQLMON: "no" skips the section; reading it can take minutes'
        _text detail_echarts 'Detail charts' '' detail_echarts 'inside the file' 'FLEET_DETAIL_ECHARTS, the chart library: empty, cdn, an http(s) address or a file'
        _text detail_timeout 'Detail limit, sec' 3600 nonneg '' 'FLEET_DETAIL_TIMEOUT per database, 0 = none; needs timeout or gtimeout on PATH'
        _group 'Run'
        _text par 'At the same time' 4 posint '' 'FLEET_PAR: databases read at the same time'
        _text timeout 'Time limit, sec' 900 posint '' 'FLEET_TIMEOUT per database; needs timeout or gtimeout on PATH'
        _choice keep_work 'Keep work files' 0 '0,1' '' 'FLEET_KEEP_WORK: "yes" keeps reports/fleet_work_<id>/ after a clean run'
        _choice archive 'Pack it, too' '' ',auto,zip,tgz,tar' 'no' 'FLEET_ARCHIVE: also make an archive of the folder of the run'
    fi
}

form_open() {  # form_open single <alias> | form_open fleet <databases> [detail]
    local key
    form_fields "$1"
    FORM_KIND="$1"; FORM_ALIAS=''
    if [[ "$1" == single ]]; then FORM_ALIAS="$2"
    else F_DEF[databases]="$2"; F_DEF[detail]="${3:-}"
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

# show_value <var> <key> <value> -- the value as the screens show it
show_value() {
    local __v="$3"
    case "$2:$3" in
        preset:?*) __v="${PRESET_LABEL[$3]}" ;;
        step_unit:h) __v=hours ;; step_unit:d) __v=days ;; step_unit:w) __v=weeks ;;
        sqlmon:Y|detail_sqlmon:Y|keep_work:1) __v=yes ;;
        sqlmon:N|detail_sqlmon:N|keep_work:0) __v=no ;;
        detail:all) __v='all databases' ;;
        *:) __v="(${F_EMPTY[$2]:-})" ;;
    esac
    printf -v "$1" '%s' "$__v"
}

# say_window <var> <end> <hours> <how many> <step> <unit> -- the comparison as
# a sentence
say_window() {
    local __what __with __n __u
    if   [[ "$2" == AUTO && "$3" == 1 ]]; then __what='The last full hour'
    elif [[ "$2" == AUTO ]]; then __what="The $3 h ending with the last full hour"
    else __what="The $3 h before $2"
    fi
    case "$6" in h) __u=hour ;; d) __u=day ;; *) __u=week ;; esac
    if [[ "$5" != 1 ]]; then
        count_of __n "$4" 'earlier window'
        __with="$__n, one every $5 ${__u}s"
    elif [[ "$6" == h && "$3" == 1 ]]; then
        count_of __n "$4" hour; __with="the $__n before it"
    elif [[ "$6" == h ]]; then
        count_of __n "$4" 'earlier window'; __with="$__n, one every hour"
    elif [[ "$4" == 1 ]]; then __with="the same time one $__u earlier"
    else __with="the same time on each of the $4 ${__u}s before"
         [[ "$6" == w ]] && __with="the same time in each of the $4 weeks before"
    fi
    printf -v "$1" '%s, compared with %s.' "$__what" "$__with"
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
    # lost ssh session reaches it.  AIX ps may cut the command line, and
    # worker_alive looks for the id in it: hence the relative path, and "bash"
    # as the name in place of its full path, which the worker gets in
    # AWR_TUI_BASH.
    (
        cd "$ROOT" || exit 1
        set -m
        ( trap '' HUP
          AWR_TUI_BASH="$BASH" exec -a bash "$BASH" "${TUI_DIR##*/}/awr_tui.sh" --worker "$id" ) \
            < /dev/null > "$dir/worker.log" 2>&1 &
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
    # Started under the name "bash", BASH is the first one on PATH: maybe not ours.
    BASH="${AWR_TUI_BASH:-$BASH}"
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
# Check: run_awr_trend.sh --check for one database, on a screen of its own
# ===========================================================================

CHK_DB='' CHK_PID='' CHK_FILE='' CHK_STATUS='' CHK_ARGS='' CHK_TOP=0 CHK_COUNT=0 CHK_H=0
declare -a CHK_OUT=()

# check_start <database> -- in the background: a database that does not answer
# must not hold the screen.  Its own process group, so Esc ends sqlplus, too.
check_start() {
    local CONN='' WANT="$1"
    check_stop
    CHK_DB="$1"; CHK_OUT=(); CHK_STATUS=''; CHK_ARGS=''; CHK_TOP=0
    if ! conf_each "${CFG[fleet_conf]}" _find_conn; then CHK_OUT=("$CONF_ERR"); return; fi
    [[ -n "$CONN" ]] || { CHK_OUT=("$CHK_DB is no longer in fleet.conf"); return; }
    CHK_FILE="$DATA/check.$$"
    set -m
    ( cd "$ROOT" || exit 1
      MARKERS='' ECHARTS='' SQLMON='' DESIGN='' DBIDS='' ARCHIVE='' REPORT='' HISTORY_DAYS='' CHECK_LINES=1 \
          exec "$BASH" ./run_awr_trend.sh --check "$CONN" ) < /dev/null > "$CHK_FILE" 2>&1 &
    CHK_PID=$!
    set +m
}

# check_poll -- once it has ended: its output into CHK_OUT.
check_poll() {
    local line CONN='' WANT="$CHK_DB"
    [[ -n "$CHK_PID" ]] || return 0
    kill -0 "$CHK_PID" 2>/dev/null && return 0
    wait "$CHK_PID" 2>/dev/null
    CHK_PID=''
    conf_each "${CFG[fleet_conf]}" _find_conn
    while IFS= read -r line || [[ -n "$line" ]]; do
        # The connect string holds a password.
        [[ -z "$CONN" ]] || line="${line//"$CONN"/<connect>}"
        case "$line" in
            '#status '*) CHK_STATUS="${line#'#status '}" ;;
            '#args '*)   CHK_ARGS="${line#'#args '}" ;;
            '') ((${#CHK_OUT[@]})) && CHK_OUT+=('') ;;
            *) CHK_OUT+=("${line//$'\t'/ }") ;;
        esac
    done < "$CHK_FILE"
    rm -f "$CHK_FILE"
}

check_stop() {
    [[ -n "$CHK_PID" ]] || return 0
    kill -TERM -- "-$CHK_PID" 2>/dev/null
    CHK_PID=''
    rm -f "$CHK_FILE"
}

# check_use -- the form of the database with the suggested comparison.
check_use() {
    local win weeks top inst step unit
    go_back
    form_open single "$CHK_DB"
    [[ "$CHK_STATUS" == ready && -n "$CHK_ARGS" ]] || return 0
    read -r win weeks top inst step unit <<< "$CHK_ARGS"
    F_VAL[win_hours]="$win"; F_VAL[weeks_back]="$weeks"; F_VAL[step]="$step"; F_VAL[step_unit]="$unit"
    preset_name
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

# The newest fleet result of each database: "<crit>|<warn>|<score>|<ended>" or
# "ERROR|<why>".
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
                [[ -n "${SCORE[$db]:-}" ]] || SCORE[$db]="${BASH_REMATCH[3]}|${BASH_REMATCH[4]}|${BASH_REMATCH[2]}|${R[$id.ended]:-}"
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
BOLD=$'\033[1m' DIM=$'\033[2m' REV=$'\033[7m' OFF=$'\033[0m' CLEAR=$'\033[K'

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
# A row of parts with their own style:
#   row [1]                      starts it; 1 = the selected one
#   part <text> [style] [width]  the text, cut or filled to the width
#   row_end
ROW_TEXT='' ROW_LEN=0 ROW_SEL=''
row() { ROW_TEXT='' ROW_LEN=0 ROW_SEL=''; [[ -n "${1:-}" ]] && ROW_SEL="$REV"; return 0; }
part() {
    local s="${1//[[:cntrl:]]/ }" st="${2:-}" w="${3:-}" pad
    if [[ -n "$w" ]]; then
        if ((${#s} > w)); then
            if ((w > 6)); then s="${s:0:w-2}.."; else s="${s:0:w}"; fi
        fi
        printf -v pad '%*s' $((w - ${#s})) ''; s+="$pad"
    fi
    s="${s:0:COLS_N-1-ROW_LEN}"
    [[ -n "$s" ]] || return 0
    ROW_LEN=$((ROW_LEN + ${#s}))
    # The selected row is one even bar: colors would tear it to pieces.
    st="${ROW_SEL:-$st}"
    if [[ -n "$st" ]]; then ROW_TEXT+="$st$s$OFF"; else ROW_TEXT+="$s"; fi
}
row_end() {
    ((ROW >= LINES_N)) && return 0
    [[ -n "$ROW_SEL" ]] && part '' '' $((COLS_N - 1 - ROW_LEN))
    ((ROW > 0)) && FRAME+=$'\r\n'
    ROW=$((ROW + 1))
    FRAME+="$ROW_TEXT$CLEAR"
}

# fold_text <array> <text> <indent of the rows after the first> [width] --
# appends rows, broken at a space where there is one
fold_text() {
    local -n __rows="$1"
    local __s="$2" __w="${4:-$((COLS_N - 1))}" __cut
    while ((${#__s} > __w)); do
        __cut="${__s:0:__w+1}"
        __cut="${__cut% *}"
        # Nothing but the indent before the space, or no space at all.
        ((${#__cut} > __w || ${#__cut} <= ${#3} + 10)) && __cut="${__s:0:__w}"
        __rows+=("$__cut")
        __s="${__s:${#__cut}}"
        __s="$3${__s#"${__s%%[! ]*}"}"
    done
    __rows+=("$__s")
}
wrap_line() {  # wrap_line <text> -- as many rows as it takes
    local s
    local -a rows=()
    fold_text rows "$1" ''
    for s in "${rows[@]}"; do line "$s"; done
}
rule() { local s; printf -v s '%*s' $((COLS_N - 1)) ''; line "${s// /-}" "$DIM"; }
fill_to() { while ((ROW < $1)); do line ''; done; }

frame_start() { FRAME=$'\033[H'; ROW=0; }
# frame_end <key> <what it does> ... -- the last two rows.  What does not fit
# is left out, but never the last pair (the way out) nor "? Help".
frame_end() {
    local room n
    local -a k=("$@") tail=()
    if   ((ASKING)); then k=(y Yes n No)
    elif [[ -n "$EDIT_ASK" ]]; then k=(Enter 'Take it' Ctrl-U Empty Esc Cancel)
    fi
    n=${#k[@]}
    tail=("${k[n-2]}" "${k[n-1]}"); unset "k[n-1]" "k[n-2]"
    ((ASKING)) || [[ -n "$EDIT_ASK$EDIT_KEY" || "$SCREEN" == help ]] || tail+=('?' Help)
    fill_to $((LINES_N - 2))
    if [[ -n "$NOTE" ]]; then line "$NOTE" "$BOLD$YELLOW"; else line ''; fi
    room=$((COLS_N - 6))
    for n in "${tail[@]}"; do room=$((room - ${#n})); done
    row
    while ((${#k[@]})); do
        n=$((${#k[0]} + ${#k[1]} + 4))
        ((n <= room)) || break
        room=$((room - n))
        part "${k[0]}" "$BOLD"; part " ${k[1]}   "
        k=("${k[@]:2}")
    done
    part "${tail[0]}" "$BOLD"; part " ${tail[1]}   "
    ((${#tail[@]} > 2)) && { part "${tail[2]}" "$BOLD"; part " ${tail[3]}"; }
    row_end
    [[ "$FRAME" == "$LAST_FRAME" ]] && return 0
    printf '%s' "$FRAME"
    LAST_FRAME="$FRAME"
}
ASKING=0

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
                Z) KEY=backtab ;;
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
    NOTE="$1"; ASKING=1
    draw
    NOTE=''; ASKING=0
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
    local id now='' n_wait=0 s len tab="$SCREEN" i
    for id in "${RUN[@]}"; do
        case "${R[$id.state]}" in running) now="$id" ;; queued) n_wait=$((n_wait + 1)) ;; esac
    done
    row
    part 'AWR control center' "$BOLD"; part "   $WHO   " "$DIM"
    if [[ -n "$now" ]]; then
        run_what s "$now"; run_length len "$now"
        part "Running: $s, $len" "$YELLOW"
    fi
    ((n_wait)) && part "${now:+  }$n_wait waiting" "$YELLOW"
    row_end
    # A screen behind one of the three belongs to it.
    [[ "$tab" == dbs || "$tab" == runs || "$tab" == reports ]] || tab="${BACK[0]:-dbs}"
    row
    i=0
    for s in 'dbs Databases' 'runs Runs' 'reports Reports'; do
        i=$((i + 1))
        if [[ "${s%% *}" == "$tab" ]]; then part "[$i ${s#* }]" "$BOLD"; else part " $i ${s#* } "; fi
        part ' '
    done
    [[ -n "$NO_SQLPLUS" ]] && part '  sqlplus is not on PATH: quit, run . oraenv' "$RED"
    row_end
    rule
}

# busy_with <var> <database> -- what is going on for it, if anything
busy_with() {
    local __id __l
    printf -v "$1" '%s' ''
    for __id in "${RUN[@]}"; do
        active "$__id" || continue
        if [[ "${R[$__id.kind]}" == single ]]; then [[ "${R[$__id.alias]}" == "$2" ]] || continue
        else [[ -z "${R[$__id.p.databases]:-}" || ",${R[$__id.p.databases]}," == *",$2,"* ]] || continue
        fi
        if [[ "${R[$__id.state]}" == queued ]]; then printf -v "$1" 'waiting to run'; continue; fi
        run_length __l "$__id"
        if [[ "${R[$__id.kind]}" == single ]]; then printf -v "$1" 'running, %s' "$__l"
        else printf -v "$1" 'fleet run, %s' "$__l"; fi
        return 0
    done
}

# health <text var> <style var> <database> -- its newest fleet result in words
health() {
    local __c __w __s __e __t __st=''
    IFS='|' read -r __c __w __s __e <<< "${SCORE[$3]:-}"
    if   [[ -z "$__c" ]]; then __t='not checked yet'; __st="$DIM"
    elif [[ "$__c" == ERROR ]]; then __t="failed: ${SCORE[$3]#*|}"; __st="$RED"
    else
        __t=''
        [[ "$__c" == 0 ]] || { __t="$__c critical"; __st="$RED"; }
        if [[ "$__w" != 0 ]]; then
            count_of __w "$__w" warning
            __t+="${__t:+, }$__w"; __st="${__st:-$YELLOW}"
        fi
        [[ -n "$__t" ]] || { __t='nothing unusual'; __st="$GREEN"; }
        __t+=" (score $__s)"
    fi
    printf -v "$1" '%s' "$__t"; printf -v "$2" '%s' "$__st"
}

draw_dbs() {
    local i db s st rep when busy sel h=$((LINES_N - 8)) w nw checked='' n
    local -a list=()
    draw_head
    if [[ -n "$CONF_ERR" ]]; then
        line ''; line "  $CONF_ERR" "$RED"
        line ''; line '  Copy fleet.conf.example to fleet.conf and put one line per database in it:'
        line '      name|connect string'
        line '  Then press R. Another file: start with -f <file>.'
        frame_end R 'Read it again' 2 Runs 3 Reports q Quit
        return
    fi
    alias_width w Database "${DB[@]}"
    nw=$((COLS_N - w - 38)); ((nw < 24)) && nw=24; ((nw > 46)) && nw=46
    for s in "${SCORE[@]}"; do
        s="${s##*|}"
        [[ "$s" =~ ^[0-9]+$ ]] && ((s > ${checked:-0})) && checked="$s"
    done
    if [[ -n "$checked" ]]; then printf -v s '%(%Y%m%d%H%M)T' "$checked"; ago checked "$s"; checked=", $checked"; fi
    row
    part '' '' 6; part Database "$BOLD" $((w + 2)); part "Last fleet check$checked" "$BOLD" $((nw + 2)); part 'Last report' "$BOLD"
    row_end
    scroll_to DB_TOP "$DB_SEL" "${#DB[@]}" "$h"
    for ((i = DB_TOP; i < ${#DB[@]} && i < DB_TOP + h; i++)); do
        db="${DB[i]}"; sel=''
        ((i == DB_SEL)) && sel=1
        row "$sel"
        part "${sel:+>}" '' 2
        if [[ -n "${MARK[$db]:-}" ]]; then part '[x] ' "$BOLD"; else part '[ ] ' "$DIM"; fi
        part "$db" "$BOLD" $((w + 2))
        health s st "$db"
        part "$s" "$st" "$nw"; part '  '
        busy_with busy "$db"
        rep="${REP_OF_DB[${db,,}]:-}"
        if [[ -n "$busy" ]]; then part "$busy" "$YELLOW"
        elif [[ -n "$rep" ]]; then ago when "${REP_TS[$rep]}"; part "$when"; part ", ${REP_KIND[$rep]}" "$DIM"
        else part none "$DIM"
        fi
        row_end
    done
    fill_to $((LINES_N - 3))
    db="${DB[DB_SEL]}"
    marked s
    IFS=, read -r -a list <<< "$s"
    n=${#list[@]}
    if   [[ "${SCORE[$db]:-}" == ERROR* ]]; then line "  $db: ${SCORE[$db]#*|}" "$RED"
    elif ((n)); then line "  Marked: ${s//,/, }.  f and d run for these only."
    elif ((${#RUN[@]} == 0)); then line '  Start here: c tests a database and says what to compare. Enter makes its report.' "$DIM"
    else line ''
    fi
    if ((n)); then s="$n marked"; else s="all ${#DB[@]}"; fi
    frame_end Enter Report f "Fleet, $s" d '+ details' Space Mark c Check o 'Its reports' q Quit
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
        c) go check; check_start "$db" ;;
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
        __s='fleet check'
        [[ "${R[$2.p.detail]}" == all ]] && __s='fleet check with details'
        if [[ -n "$__d" ]]; then __s+=": ${__d//,/, }"; else __s+=', all'; fi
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
    local __s="${R[$2.error]:-}" __st="${R[$2.state]}"
    if [[ "$__st" == running ]]; then run_step __s "$2"
    elif [[ "$__st" == queued ]]; then __s='starts after the run before it'
    elif [[ -n "$__s" ]]; then :
    elif [[ "${R[$2.kind]}" == fleet && "$__st" == partial ]]; then __s="${R[$2.n_ok]} ok, ${R[$2.n_err]} failed"
    elif [[ "${R[$2.kind]}" == fleet && "$__st" == ok ]]; then count_of __s "${R[$2.n_ok]}" database
    fi
    printf -v "$1" '%s' "$__s"
}

# tidy_line <var> <line of a log> -- the time first and no more than a second
# of it: "[awr_trend 17:31:29.467] text" and "[17:31:29] text" are "17:31:29  text"
tidy_line() {
    local __re='^\[(awr_trend )?([0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]+)?\] (.*)$' __s="$2"
    [[ "$__s" =~ $__re ]] && __s="${BASH_REMATCH[2]}  ${BASH_REMATCH[4]}"
    printf -v "$1" '%s' "$__s"
}

# run_step <var> <id> -- what a running script does at the moment
run_step() {
    local __l __last='' __n=0 __all='' __re='^[0-9:]{8}  \[[0-9]+/([0-9]+)\] .*: extract (started|OK|FAILED)'
    while IFS= read -r __l; do
        [[ "$__l" == '['* ]] || continue
        tidy_line __l "$__l"
        __last="${__l:10}"
        if [[ "$__l" =~ $__re ]]; then
            __all="${BASH_REMATCH[1]}"
            [[ "${BASH_REMATCH[2]}" == started ]] || __n=$((__n + 1))
        fi
    done < "$RUNS/$2/log"
    [[ -n "$__all" ]] && ((__n < __all)) && __last="$__n of $__all databases read"
    printf -v "$1" '%s' "${__last:-starting}"
}

# last_length <var> <id> -- how long the newest good run of the same kind took
last_length() {
    local __id __k
    printf -v "$1" '%s' ''
    for __id in "${RUN[@]}"; do
        [[ "$__id" != "$2" && "${R[$__id.state]}" == ok ]] || continue
        for __k in kind alias p.report p.databases p.detail p.sqlmon; do
            [[ "${R[$__id.$__k]:-}" == "${R[$2.$__k]:-}" ]] || continue 2
        done
        run_length "$1" "$__id"
        return 0
    done
}

state_word() {  # state_word <var> <state>
    case "$2" in ok) printf -v "$1" 'done' ;; queued) printf -v "$1" 'waiting' ;; *) printf -v "$1" '%s' "$2" ;; esac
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
    local i id s what len res='' st sel h=$((LINES_N - 8)) w=$(((COLS_N - 42) / 2))
    local -a keys=()
    draw_head
    row
    part '' '' 2; part Started "$BOLD" 17; part State "$BOLD" 9; part Took "$BOLD" 9; part What "$BOLD" $((w + 2)); part Result "$BOLD"
    row_end
    ((RUN_SEL >= ${#RUN[@]})) && RUN_SEL=$((${#RUN[@]} ? ${#RUN[@]} - 1 : 0))
    ((${#RUN[@]})) || { line ''; line '  No runs yet. Press 1 and start one from the list of databases.'; }
    scroll_to RUN_TOP "$RUN_SEL" "${#RUN[@]}" "$h"
    for ((i = RUN_TOP; i < ${#RUN[@]} && i < RUN_TOP + h; i++)); do
        id="${RUN[i]}"; sel=''
        ((i == RUN_SEL)) && sel=1
        row "$sel"
        part "${sel:+>}" '' 2
        day_time s "${id:0:12}"; part "$s" '' 17
        state_style st "${R[$id.state]}"; state_word s "${R[$id.state]}"; part "$s" "$st" 9
        run_length len "$id"; part "$len" '' 9
        run_what what "$id"; part "$what" "$BOLD" "$w"; part '  '
        run_result res "$id"; [[ "${R[$id.state]}" == failed ]] || st=''
        part "$res" "$st"
        row_end
    done
    fill_to $((LINES_N - 3))
    # In full, what the columns may have cut.
    if ((${#RUN[@]})); then
        id="${RUN[RUN_SEL]}"; run_what what "$id"; run_result res "$id"
        line "  $what${res:+ -- $res}" "$DIM"
        [[ -n "${R[$id.report]:-}" ]] && keys+=(g 'Get the report')
        active "$id" && keys+=(x Stop)
        frame_end Enter 'Open the log' "${keys[@]}" q Quit
    else
        frame_end 1 Databases q Quit
    fi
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

# log_open <id> -- LOG_ALL is every parameter, LOG_CHANGED the ones that are
# not the default.  What the sentence above the log says is not in it.
log_open() {
    local key v
    LOG_ID="$1"; LOG_FOLLOW=1; LOG_TOP=0; LOG_CHANGED=''; LOG_ALL=''; LOG_PARAMS=0
    form_fields "${R[$1.kind]}"
    for key in "${F_ROWS[@]}"; do
        [[ "$key" == '#'* || "$key" == preset || -z "${R[$1.p.$key]+set}" ]] && continue
        show_value v "$key" "${R[$1.p.$key]}"
        v="${F_LABEL[$key]}: $v"
        LOG_ALL+="${LOG_ALL:+;  }$v"
        [[ "$key" =~ ^(databases|target_end|win_hours|weeks_back|step|step_unit|report)$ ]] && continue
        [[ "$key" == detail && "${R[$1.p.$key]}" == all ]] && continue
        [[ "${R[$1.p.$key]}" == "${F_DEF[$key]}" ]] || LOG_CHANGED+="${LOG_CHANGED:+;  }$v"
    done
    go log
}
LOG_CHANGED='' LOG_ALL='' LOG_PARAMS=0

draw_log() {
    local id="$LOG_ID" what len res st s h i
    local -a file=() text=() keys=()
    draw_head
    run_what what "$id"; run_length len "$id"; run_result res "$id"
    state_style st "${R[$id.state]}"
    line "$what" "$BOLD"
    case "${R[$id.state]}" in
        queued) s='Waiting. It starts when the run before it has ended.' ;;
        running) last_length s "$id"; s="Running for $len${s:+ (the last one took $s)}: $res" ;;
        ok) s="Done in $len${res:+, $res}. Press Enter to get the report." ;;
        partial) s="Partly done in $len: $res. Press Enter to get the report." ;;
        failed) s="Failed after $len: $res" ;;
        *) s="Stopped by hand after $len." ;;
    esac
    line "$s" "$BOLD$st"
    if ((LOG_PARAMS)); then wrap_line "$LOG_ALL"
    else
        [[ -n "${R[$id.p.target_end]:-}" ]] &&
            { say_window s "${R[$id.p.target_end]}" "${R[$id.p.win_hours]}" "${R[$id.p.weeks_back]}" "${R[$id.p.step]}" "${R[$id.p.step_unit]}"
              wrap_line "$s"; }
        [[ -n "$LOG_CHANGED" ]] && line "Not the default: $LOG_CHANGED"
    fi
    rule
    h=$((LINES_N - ROW - 2))
    mapfile -t file < "$RUNS/$id/log" 2>/dev/null
    for s in "${file[@]}"; do
        tidy_line s "$s"
        if ((${#s} < COLS_N)); then text+=("$s"); else fold_text text "$s" '          '; fi
    done
    LOG_COUNT=${#text[@]} LOG_H=$h
    ((LOG_FOLLOW || LOG_TOP > LOG_COUNT - h)) && LOG_TOP=$((LOG_COUNT - h))
    ((LOG_TOP < 0)) && LOG_TOP=0
    for ((i = LOG_TOP; i < LOG_COUNT && i < LOG_TOP + h; i++)); do
        s="${text[i]}"; st=''
        if   [[ "$s" =~ (ORA|TNS|SP2|PLS)-[0-9]|^error:|FAILED|TIMED\ OUT|[[:space:]]ERROR[[:space:]] ]]; then st="$RED"
        elif [[ "$s" == warning:* ]]; then st="$YELLOW"
        fi
        if [[ -z "$st" && "$s" =~ ^[0-9]{2}:[0-9]{2}:[0-9]{2}\ \  ]]; then
            row; part "${s:0:10}" "$DIM"; part "${s:10}"; row_end
        else line "$s" "$st"
        fi
    done
    [[ -n "${R[$id.report]:-}" ]] && keys+=(Enter 'Get the report')
    active "$id" && keys+=(x Stop)
    if ((LOG_PARAMS)); then s='Hide them'; else s='All parameters'; fi
    ((LOG_COUNT > h)) && keys+=(Up/Down Scroll)
    frame_end "${keys[@]}" p "$s" Esc Back
}

key_log() {
    case "$KEY" in
        up|k) LOG_TOP=$((LOG_TOP - 1)); LOG_FOLLOW=0 ;;
        down|j) LOG_TOP=$((LOG_TOP + 1)) ;;
        pgup) LOG_TOP=$((LOG_TOP - LOG_H)); LOG_FOLLOW=0 ;;
        pgdn) LOG_TOP=$((LOG_TOP + LOG_H)) ;;
        home) LOG_TOP=0; LOG_FOLLOW=0 ;;
        end) LOG_FOLLOW=1 ;;
        p) LOG_PARAMS=$((1 - LOG_PARAMS)) ;;
        enter|g) file_of_run "$LOG_ID" ;;
        x) stop_asked "$LOG_ID" ;;
        esc|q|left) go_back ;;
    esac
    ((LOG_TOP >= LOG_COUNT - LOG_H)) && LOG_FOLLOW=1
    return 0
}

draw_reports() {
    local i f s sel h=$((LINES_N - 8)) text w
    draw_head
    alias_width w Database "${REP_DB[@]}"
    SHOWN=()
    for f in "${REP[@]}"; do
        [[ -n "$REP_ONLY" && "${REP_DB[$f],,}" != "${REP_ONLY,,}" ]] && continue
        text="${REP_DB[$f]} ${REP_KIND[$f]} $f"
        [[ -n "$REP_TEXT" && "${text,,}" != *"${REP_TEXT,,}"* ]] && continue
        SHOWN+=("$f")
    done
    row
    part '' '' 2; part Made "$BOLD" 18; part Database "$BOLD" $((w + 2)); part Kind "$BOLD" 30
    if [[ -n "$REP_ONLY$REP_TEXT" ]]; then
        part "Only: ${REP_ONLY}${REP_ONLY:+${REP_TEXT:+, }}${REP_TEXT:+\"$REP_TEXT\"} (a = all)" "$YELLOW"
    fi
    row_end
    ((REP_SEL >= ${#SHOWN[@]})) && REP_SEL=$((${#SHOWN[@]} ? ${#SHOWN[@]} - 1 : 0))
    if ((${#SHOWN[@]} == 0)); then
        line ''
        if ((${#REP[@]})); then line '  No report matches. Press a to see all.'
        else line '  No reports yet. Press 1 and start one from the list of databases.'; fi
    fi
    scroll_to REP_TOP "$REP_SEL" "${#SHOWN[@]}" "$h"
    for ((i = REP_TOP; i < ${#SHOWN[@]} && i < REP_TOP + h; i++)); do
        f="${SHOWN[i]}"; sel=''
        ((i == REP_SEL)) && sel=1
        row "$sel"
        part "${sel:+>}" '' 2
        day_time s "${REP_TS[$f]}"; part "$s" '' 18
        part "${REP_DB[$f]:-several}" "$BOLD" $((w + 2))
        kind_word s "${REP_KIND[$f]}"; part "$s"
        row_end
    done
    fill_to $((LINES_N - 3))
    if ((${#SHOWN[@]})); then line "  File: ${SHOWN[REP_SEL]}" "$DIM"; else line ''; fi
    if [[ -n "$REP_ONLY$REP_TEXT" ]]; then frame_end Enter 'Get it' / Find a 'Show all' q Quit
    else frame_end Enter 'Get it' / Find q Quit; fi
}

kind_word() {  # kind_word <var> <kind>
    case "$2" in
        fleet) printf -v "$1" 'fleet check' ;;
        detail) printf -v "$1" 'detailed, from a fleet run' ;;
        *) printf -v "$1" '%s report' "$2" ;;
    esac
}

key_reports() {
    move_sel REP_SEL "${#SHOWN[@]}" $((LINES_N - 7)) && return
    case "$KEY" in
        enter|g) ((${#SHOWN[@]})) && file_open "${SHOWN[REP_SEL]}" ;;
        a) REP_ONLY=''; REP_TEXT=''; REP_SEL=0 ;;
        /) if edit_text 'Find: ' "$REP_TEXT"; then REP_TEXT="$EDIT"; REP_SEL=0; fi ;;
    esac
}

# ---- the check of one database ---------------------------------------------

draw_check() {
    local s st h i
    local -a text=() keys=()
    check_poll
    draw_head
    line "Check of $CHK_DB" "$BOLD"
    if [[ -n "$CHK_PID" ]]; then
        line 'Checking the connection, the grants and the AWR history ...' "$YELLOW"
        frame_end Esc 'Give up'
        return
    fi
    case "$CHK_STATUS" in
        ready) line 'Ready. Press Enter: the report form opens with the suggested comparison.' "$GREEN" ;;
        nohistory) line 'Not enough AWR history for a comparison yet.' "$YELLOW" ;;
        blocked) line 'Something is missing: see the red lines.' "$RED" ;;
        *) line 'The check did not finish.' "$RED" ;;
    esac
    rule
    for s in "${CHK_OUT[@]}"; do
        if ((${#s} < COLS_N)); then text+=("$s"); else fold_text text "$s" '         '; fi
    done
    h=$((LINES_N - ROW - 2))
    CHK_COUNT=${#text[@]} CHK_H=$h
    ((CHK_TOP > CHK_COUNT - h)) && CHK_TOP=$((CHK_COUNT - h))
    ((CHK_TOP < 0)) && CHK_TOP=0
    for ((i = CHK_TOP; i < CHK_COUNT && i < CHK_TOP + h; i++)); do
        s="${text[i]}"; st=''
        case "$s" in
            '  ok '*) st="$GREEN" ;;
            '  STOP '*|'  MISSING '*|*ORA-[0-9]*|error:*) st="$RED" ;;
            '  note '*) st="$YELLOW" ;;
        esac
        line "$s" "$st"
    done
    [[ "$CHK_STATUS" == ready ]] && keys+=(Enter 'Report form')
    ((CHK_COUNT > h)) && keys+=(Up/Down Scroll)
    frame_end "${keys[@]}" c 'Check again' Esc Back
}

key_check() {
    case "$KEY" in
        esc|q|left) check_stop; go_back ;;
        c) check_start "$CHK_DB" ;;
        enter) [[ -z "$CHK_PID" && "$CHK_STATUS" == ready ]] && check_use ;;
        up|k) CHK_TOP=$((CHK_TOP - 1)) ;;
        down|j) CHK_TOP=$((CHK_TOP + 1)) ;;
        pgup) CHK_TOP=$((CHK_TOP - CHK_H)) ;;
        pgdn) CHK_TOP=$((CHK_TOP + CHK_H)) ;;
        home) CHK_TOP=0 ;;
        end) CHK_TOP=$CHK_COUNT ;;
    esac
    return 0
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
    NOTE='Copied to your clipboard. Nothing there? Select the line with the mouse.'
}

# A command is longer than the row on purpose: the terminal wraps it, so
# selecting it with the mouse gives one line.
long_line() {
    local rows=$(((${#1} + COLS_N - 1) / COLS_N))
    FRAME+=$'\r\n'"$CLEAR$BOLD$1$OFF$CLEAR"
    ROW=$((ROW + rows))
}

draw_file() {
    local s when="${REP_TS[$FILE]:-}" db="${REP_DB[$FILE]:-}"
    draw_head
    if [[ -n "$when" ]]; then
        kind_word s "${REP_KIND[$FILE]}"; day_time when "$when"
        s="${s^}${db:+ of $db}, made $when"
    else s=Report
    fi
    line "$s${FILE_SIZE:+, $FILE_SIZE}" "$BOLD"
    line "$ROOT/$FILE" "$DIM"
    line ''
    line 'Paste this in a terminal on your own computer:'
    line ''
    long_line "$FILE_CMD"
    line ''
    s="It copies the report to ${CFG[local_dir]}"
    [[ -n "${CFG[open_cmd]}" ]] && s+=' and opens it there'
    line "$s." "$DIM"
    if [[ -n "$FILE_CMD2" ]]; then
        line ''
        line 'Or get the archive:'
        line ''
        long_line "$FILE_CMD2"
    fi
    if [[ -z "${CFG[scp_host]}" && -z "${SSH_CONNECTION:-}" ]]; then
        line ''
        line 'No ssh session found: set scp_host in tui/tui.conf if this address is wrong.' "$YELLOW"
    fi
    if [[ -n "$FILE_CMD2" ]]; then frame_end c 'Copy again' a 'Copy the archive line' Esc Back
    else frame_end c 'Copy again' Esc Back; fi
}

key_file() {
    case "$KEY" in
        c|enter) to_clipboard "$FILE_CMD"; NOTE='Copied to your clipboard. Nothing there? Select the line with the mouse.' ;;
        a) [[ -n "$FILE_CMD2" ]] && { to_clipboard "$FILE_CMD2"; NOTE='Archive line copied. Nothing there? Select it with the mouse.'; } ;;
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
    local i key s st v h title sel small=0 opt
    local -a opts=() help=() said=()
    ((LINES_N < 18)) && small=1
    draw_head
    if [[ "$FORM_KIND" == single ]]; then title="New report of $FORM_ALIAS"; else title='New fleet check'; fi
    h=$((LINES_N - ROW - (small ? 5 : 8)))
    scroll_to FORM_TOP "$FORM_SEL" "${#F_ROWS[@]}" "$h"
    # Show the heading above the first field, too.
    ((FORM_SEL == 1 && FORM_TOP == 1)) && FORM_TOP=0
    row
    part "$title" "$BOLD"
    ((FORM_TOP > 0)) && part "   $FORM_TOP more above" "$DIM"
    i=$((${#F_ROWS[@]} - FORM_TOP - h))
    ((i > 0)) && part "   $i more below" "$DIM"
    row_end
    if ((!small)); then
        if [[ -n "${F_ERR[target_end]:-}${F_ERR[win_hours]:-}${F_ERR[weeks_back]:-}${F_ERR[step]:-}" ]]; then line 'Correct the red values.' "$RED"
        else
            say_window s "${F_VAL[target_end]}" "${F_VAL[win_hours]}" "${F_VAL[weeks_back]}" "${F_VAL[step]}" "${F_VAL[step_unit]}"
            fold_text said "$s" ''
            line "${said[0]}" "$GREEN"
        fi
        line "${said[1]:-}" "$GREEN"
    fi
    for ((i = FORM_TOP; i < ${#F_ROWS[@]} && i < FORM_TOP + h; i++)); do
        key="${F_ROWS[i]}"
        if [[ "$key" == '#'* ]]; then line "${key:1}" "$BOLD"; continue; fi
        sel=''
        ((i == FORM_SEL)) && sel=1
        if [[ "$EDIT_KEY" == "$key" ]]; then
            row; part '>' '' 2; part "${F_LABEL[$key]}" "$BOLD" 20
            edit_view v $((COLS_N - 1 - ROW_LEN))
            row_end
            FRAME="${FRAME%"$CLEAR"}$v$CLEAR"
            continue
        fi
        row "$sel"
        part "${sel:+>}" '' 2
        part "${F_LABEL[$key]}" '' 20
        if [[ "$key" == preset && -z "${F_VAL[$key]}" ]]; then v='(your own values)'; else show_value v "$key" "${F_VAL[$key]}"; fi
        [[ -n "${F_OPTS[$key]:-}" ]] && v="< $v >"
        st=''
        [[ "${F_VAL[$key]}" != "${F_DEF[$key]}" && "$key" != preset ]] && st="$YELLOW"
        [[ -n "${F_ERR[$key]:-}" ]] && st="$RED"
        part "$v" "$st"
        if [[ -n "${F_ERR[$key]:-}" ]]; then part "   needs: ${F_ERR[$key]}" "$RED"
        elif [[ -n "$st" ]]; then show_value v "$key" "${F_DEF[$key]}"; v="${v#(}"; part "   default: ${v%)}" "$DIM"
        fi
        row_end
    done
    fill_to $((LINES_N - (small ? 3 : 4)))
    key="${F_ROWS[FORM_SEL]}"
    fold_text help "  ${F_HELP[$key]:-}" '  '
    line "${help[0]}"
    if ((!small)); then
        row
        if [[ -z "${F_OPTS[$key]:-}" ]]; then part "${help[1]:-}"
        else
            part '  Choices: ' "$DIM"
            IFS=, read -r -a opts <<< "${F_OPTS[$key]}"
            for opt in "${opts[@]}"; do
                show_value v "$key" "$opt"
                if [[ "$opt" == "${F_VAL[$key]}" ]]; then part "[$v]" "$BOLD"; else part " $v "; fi
                part ' '
            done
        fi
        row_end
    fi
    if [[ -n "$EDIT_KEY" ]]; then frame_end Enter 'Take it' Ctrl-U Empty Esc 'Leave as it was'
    elif [[ -n "${F_OPTS[$key]:-}" ]]; then frame_end r 'Run it' Left/Right Change u Default Tab 'Next group' Esc Back
    else frame_end r 'Run it' Enter Edit u Default Tab 'Next group' Esc Back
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
    local key="${F_ROWS[FORM_SEL]}" old=$FORM_SEL i page=$((LINES_N - 12))
    ((page < 3)) && page=3
    if move_sel FORM_SEL "${#F_ROWS[@]}" "$page"; then
        # Headings are not a place to stop.
        if [[ "${F_ROWS[FORM_SEL]}" == '#'* ]]; then
            if ((FORM_SEL >= old && FORM_SEL < ${#F_ROWS[@]} - 1 || FORM_SEL == 0)); then FORM_SEL=$((FORM_SEL + 1))
            else FORM_SEL=$((FORM_SEL - 1)); fi
        fi
        return
    fi
    case "$KEY" in
        tab)  # the first field of the next group
            for ((i = FORM_SEL + 1; i < ${#F_ROWS[@]}; i++)); do
                [[ "${F_ROWS[i]}" == '#'* ]] && { FORM_SEL=$((i + 1)); return; }
            done
            FORM_SEL=0; [[ "${F_ROWS[0]}" == '#'* ]] && FORM_SEL=1
            return ;;
        backtab)  # of this group, or of the one before
            for ((i = FORM_SEL - 2; i >= 0; i--)); do
                [[ "${F_ROWS[i]}" == '#'* ]] && { FORM_SEL=$((i + 1)); return; }
            done
            FORM_SEL=0; [[ "${F_ROWS[0]}" == '#'* ]] && FORM_SEL=1
            return ;;
        enter|space|left|right)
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
            if ! form_check_all; then count_of i "${#F_ERR[@]}" value; NOTE="Not started: $i to correct, in red."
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

# ---- help --------------------------------------------------------------------

_h() { row; part '  '; part "$1" "$BOLD" 14; part "$2"; row_end; }
draw_help() {
    draw_head
    case "${BACK[${#BACK[@]}-1]}" in
        dbs)
            line 'Databases: the start of everything' "$BOLD"
            _h Enter 'A report of the selected database: opens its form, r runs it'
            _h c 'Check it first: connection, grants, AWR history, what to compare'
            _h f 'Fleet check: one page that ranks the databases, worst first'
            _h d 'The same, plus a detailed report of each database'
            _h Space 'Mark a database. f and d then run for the marked ones only'
            _h o 'The reports of the selected database'
            _h R 'Read fleet.conf and reports/ again'
            line ''
            line 'Score: 10 per critical and 3 per warning finding, plus points for new top SQL.'
            line 'Critical and warning: how unusual the hour is against the earlier windows.' ;;
        check)
            line 'Check of one database' "$BOLD"
            _h Enter 'The report form, with the suggested comparison filled in'
            _h c 'Check again'
            _h Esc 'Back; a check that still runs is ended'
            line ''
            line 'The same as run_awr_trend.sh --check. SELECT only.' ;;
        runs)
            line 'Runs: what was started here' "$BOLD"
            _h Enter 'The log, live'
            _h g 'Get the report of a finished run'
            _h x 'Stop a waiting or running one'
            line ''
            line 'One run at a time, the others wait. Runs go on when you quit or lose ssh.'
            line '"partial": the report is there, but a database or a part of it failed.' ;;
        log)
            line 'Log of one run' "$BOLD"
            _h Enter 'Get the report, once it is done'
            _h x 'Stop the run'
            _h p 'Show every parameter of the run'
            _h 'Up / Down' 'Scroll. End follows the log again'
            line ''
            line 'You can leave at any time, the run goes on.' ;;
        reports)
            line 'Reports: every file in reports/, whoever made it' "$BOLD"
            _h Enter 'Get it: shows the line that copies it to your computer'
            _h / 'Find: a part of the database, kind or file name'
            _h a 'Show all again' ;;
        file)
            line 'Get a report' "$BOLD"
            line 'Paste the line in a terminal on your own computer, not here.'
            _h c 'Put it on the clipboard again'
            line ''
            line 'Wrong address, port or folder? Set them in tui/tui.conf, see tui.conf.example.' ;;
        form)
            line 'What to run' "$BOLD"
            _h r 'Run it. The defaults are fine for a first look'
            _h 'Left / Right' 'Change a value in < >'
            _h Enter 'Edit any other value'
            _h u 'Back to the default. Yellow values are not the default'
            _h 'Tab' 'Next group of values, Shift-Tab the one before'
            _h Esc 'Back, nothing is started'
            line ''
            line 'The green sentence says what will be compared.' ;;
    esac
    line ''
    line 'Everywhere' "$BOLD"
    _h '1  2  3' 'Databases, Runs, Reports (on those three also Tab)'
    _h 'Up / Down' 'Move; also j k, Page Up, Page Down, Home, End'
    _h Esc 'Back.  q quits'
    frame_end Esc Back
}
key_help() { [[ "$KEY" == other ]] || go_back; }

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

quit() {
    local id n=0 s
    for id in "${RUN[@]}"; do active "$id" && n=$((n + 1)); done
    term_end
    count_of s "$n" run
    ((n)) && echo "$s still going in the background. Start awr_tui.sh again and press 2 to see it."
    exit 0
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

    trap 'check_stop; term_end' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM HUP
    trap 'RESIZED=1' WINCH
    term_start
    while :; do
        if load_runs; then load_reports; load_scores; fi
        draw
        read_key "${CHK_PID:+0.5}" || continue
        case "$SCREEN" in
            dbs|runs|reports)
                case "$KEY$SCREEN" in
                    tabdbs|backtabreports) KEY=2 ;;
                    tabruns|backtabdbs) KEY=3 ;;
                    tabreports|backtabruns) KEY=1 ;;
                esac
                case "$KEY" in
                    1) go_tab dbs; continue ;;
                    2) go_tab runs; continue ;;
                    3) go_tab reports; REP_ONLY=''; continue ;;
                    q) quit ;;
                esac ;;
        esac
        [[ "$KEY" == '?' && "$SCREEN" != help ]] && { go help; continue; }
        NOTE=''
        "key_$SCREEN"
    done
}

# Sourced by the tests: functions only.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    if [[ "${1:-}" == --worker ]]; then worker "${2:-}"; else main "$@"; fi
fi

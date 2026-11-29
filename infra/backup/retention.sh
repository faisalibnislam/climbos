#!/bin/sh
# Picks which backups to delete under a grandfather-father-son policy.
#
# Reads object keys on stdin, one per line, and prints the keys to DELETE.
# Only keys whose file name looks like climbos-YYYY-MM-DDTHHMMSSZ.dump.age
# are considered; anything else is never printed (so never deleted).
#
# Kept: the newest backup of each of the newest KEEP_DAILY days that have a
# backup, of each of the newest KEEP_WEEKLY weeks (Monday to Sunday, UTC) and
# of each of the newest KEEP_MONTHLY months. A backup kept for any reason is
# kept. Like restic's --keep-daily/--keep-weekly/--keep-monthly, it counts
# periods that have backups, not calendar days, so a run of missed days never
# deletes the last good backups. The newest backup is always kept.
#
#   retention.sh [keep_daily] [keep_weekly] [keep_monthly] < keys
#
# Defaults: 14 daily, 8 weekly, 12 monthly. Plain POSIX sh and awk, so it runs
# the same in the backup image (BusyBox) and on macOS or Linux for the tests.

set -eu

daily=${1:-${BACKUP_KEEP_DAILY:-14}}
weekly=${2:-${BACKUP_KEEP_WEEKLY:-8}}
monthly=${3:-${BACKUP_KEEP_MONTHLY:-12}}

for n in "$daily" "$weekly" "$monthly"; do
  case $n in
    '' | *[!0-9]*) echo "retention.sh: keep counts must be whole numbers" >&2; exit 2 ;;
  esac
done

# Keys sorted newest first: the timestamp in the name sorts as text.
awk '
  {
    key = $0
    sub(/\r$/, "", key)
    base = key
    sub(/.*\//, "", base)
    if (base !~ /^climbos-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.dump\.age$/) next
    print substr(base, 9, 17) "\t" key
  }
' | sort -r -t "$(printf '\t')" -k1,1 | awk -F '\t' -v kd="$daily" -v kw="$weekly" -v km="$monthly" '
  # Days since 1970-01-01 (Howard Hinnant, days_from_civil).
  function days(y, m, d,   era, yoe, doy, doe) {
    if (m <= 2) y -= 1
    era = int(y / 400)
    yoe = y - era * 400
    doy = int((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1
    doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
    return era * 146097 + doe - 719468
  }
  {
    ts = $1; key = $2
    y = substr(ts, 1, 4) + 0; m = substr(ts, 6, 2) + 0; d = substr(ts, 9, 2) + 0
    n = days(y, m, d)
    day = substr(ts, 1, 10)
    week = n - ((n + 3) % 7)       # the Monday of its week (1970-01-01 was a Thursday)
    month = substr(ts, 1, 7)
    keep = (NR == 1)
    if (!(day in seenDay)) { seenDay[day] = 1; if (++nd <= kd) keep = 1 }
    if (!(week in seenWeek)) { seenWeek[week] = 1; if (++nw <= kw) keep = 1 }
    if (!(month in seenMonth)) { seenMonth[month] = 1; if (++nm <= km) keep = 1 }
    if (!keep) print key
  }
'

#!/bin/bash
# Runs as the logged-in user; no sudo, security bypass, or changes to identity/settings.
set -u
pid="$1"
target="$2"
stage="$3"
data="$4"
token="$5"
version="$6"
candidate="$stage/Droply.app"
backup="$stage/previous.app"
receipt="$data/mac-update-health-$token"
result="$data/mac-update-result"
report() { printf '%s\n' "$1" > "$result"; printf '%s %s\n' "$(date)" "$1"; }
reopen_old() { /usr/bin/open -n -a "$target" || true; }
case "$target" in /Applications/Droply.app|"$HOME"/Applications/Droply.app) ;; *) exit 2;; esac
case "$stage" in "$(dirname "$target")"/.droply-update-*) ;; *) exit 2;; esac
[[ "$pid" =~ ^[0-9]+$ && "$token" =~ ^[a-f0-9]{32}$ && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
[[ -d "$candidate" && -d "$target" && ! -L "$target" && ! -e "$backup" ]] || exit 2
for ((i=0; i<120; i++)); do
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  sleep 1
done
if kill -0 "$pid" 2>/dev/null; then report 'Update cancelled: Droply did not close.'; exit 1; fi
# Both renames are on the same filesystem. The old app is retained until startup succeeds.
if ! /bin/mv "$target" "$backup"; then report 'Update failed: cannot replace the installed application.'; reopen_old; exit 1; fi
if ! /bin/mv "$candidate" "$target"; then
  /bin/mv "$backup" "$target" && reopen_old
  report 'Update failed while moving the new app; the previous app is preserved.'
  exit 1
fi
# Launch through LaunchServices so normal macOS security policy applies.
# -W allows us to distinguish an exited app from one that is still starting.
/usr/bin/open -n -W -a "$target" --args "--droply-update-token=$token" &
launcher=$!
for ((i=0; i<90; i++)); do
  if [[ -f "$receipt" ]] && [[ "$(cat "$receipt")" = "$version" ]]; then
    /bin/rm -f "$receipt"
    report "Updated successfully to $version."
    /bin/rm -rf "$stage"
    exit 0
  fi
  if ! kill -0 "$launcher" 2>/dev/null; then
    wait "$launcher" || true
    # Only roll back after LaunchServices reports the new app has exited.
    if /bin/mv "$target" "$candidate" && /bin/mv "$backup" "$target"; then
      report 'Update could not launch; the previous version was restored.'
      reopen_old
    else
      report "Update rollback requires attention; previous app is preserved in $backup."
    fi
    exit 1
  fi
  sleep 1
done
# Never replace a potentially running app. Retain the backup for recovery.
report "Updated app has not confirmed startup; previous version retained in $backup."
exit 1

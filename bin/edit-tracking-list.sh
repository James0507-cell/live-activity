#!/bin/bash
# Edit one comma-separated Live Activity tracking list
# (blockedSites / allowedSites / blockedApps / allowedApps) from a
# terminal prompt. Invoked by the Omarchy menu entries; also usable
# directly: edit-tracking-list.sh blockedSites
set -uo pipefail

key="${1:?usage: edit-tracking-list.sh <blockedSites|allowedSites|blockedApps|allowedApps>}"
case "$key" in
  blockedSites)  hint="hostnames never tracked, e.g. x.com, facebook.com" ;;
  allowedSites)  hint="only these hostnames are tracked when set, e.g. youtube.com" ;;
  blockedApps)   hint="app names never tracked, e.g. Spotify, mpv" ;;
  allowedApps)   hint="only these app names are tracked when set, e.g. Spotify" ;;
  *) echo "unknown list: $key" >&2; exit 2 ;;
esac

current="$(omarchy-bar get james0507.activity "$key" 2>/dev/null || true)"
printf 'Live Activity — %s\n' "$key"
printf 'Hint: %s\n' "$hint"
printf 'Current: %s\n\n' "${current:-<empty>}"
printf 'New value (comma-separated; empty clears; Ctrl-C cancels): '
IFS= read -r value || exit 130

omarchy-bar set james0507.activity "$key" "$value"
printf '\nSaved: %s = %s\nPress Enter to close…' "${value:-<empty>}"
IFS= read -r _ || true

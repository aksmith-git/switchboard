#!/bin/bash
# Runs on the Mac: scripts/deploy.ts uploads a release to ~/Switchboard/releases/<name>, then calls this over SSH:
#   LABEL_PREFIX=<prefix> bash ~/Switchboard/releases/<name>/scripts/mac/install-release.sh <name> [--restart-runner]
# (scripts/deploy.ts --local runs it the same way on the hub itself.)
# It installs the release's packages, points ~/Switchboard/current at it, restarts the coordinator, and restarts the
# runner only when the protocol version changed or --restart-runner is given (restarting the runner ends its running
# Claude processes: their tasks become Interrupted). It keeps the five newest releases and the runner's own.
# The LaunchAgents are <prefix>.coordinator and <prefix>.runner. The prefix comes from LABEL_PREFIX (deploy.json's
# launchdLabelPrefix), else ~/Switchboard/label-prefix (kept from the last install), else dev.switchboard.
set -euo pipefail

NAME="$1"
RESTART_RUNNER="${2:-}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT="$HOME/Switchboard"
NEW="$ROOT/releases/$NAME"
CURRENT="$ROOT/current"
DOMAIN="gui/$(id -u)"
if [ -z "${LABEL_PREFIX:-}" ] && [ -f "$ROOT/label-prefix" ]; then LABEL_PREFIX="$(cat "$ROOT/label-prefix")"; fi
LABEL_PREFIX="${LABEL_PREFIX:-dev.switchboard}"
case "$LABEL_PREFIX" in
  *[!A-Za-z0-9._-]*|"") echo "bad launchd label prefix: $LABEL_PREFIX" >&2; exit 1 ;;
esac
echo "$LABEL_PREFIX" > "$ROOT/label-prefix"
COORDINATOR="$LABEL_PREFIX.coordinator"
RUNNER="$LABEL_PREFIX.runner"

cd "$NEW"
npm ci --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error

protocol() { sed -n 's/^export const PROTOCOL_VERSION = \([0-9][0-9]*\);.*/\1/p' "$1/packages/protocol/src/runner.ts" 2>/dev/null || true; }
OLD=""
if [ -L "$CURRENT" ]; then OLD="$(readlink "$CURRENT")"; fi
NEW_PROTOCOL="$(protocol "$NEW")"
OLD_PROTOCOL=""
if [ -n "$OLD" ]; then OLD_PROTOCOL="$(protocol "$OLD")"; fi

ln -sfn "$NEW" "$CURRENT"
echo "current -> releases/$NAME"

restart() {
  if launchctl print "$DOMAIN/$1" >/dev/null 2>&1; then
    launchctl kickstart -k "$DOMAIN/$1"
    echo "restarted $1"
    return 0
  fi
  echo "$1 is not installed yet: run node ~/Switchboard/current/scripts/mac/install-agents.ts"
  return 1
}

restart "$COORDINATOR" || true
if [ "$RESTART_RUNNER" = "--restart-runner" ] || [ "$NEW_PROTOCOL" != "$OLD_PROTOCOL" ]; then
  if restart "$RUNNER"; then echo "$NAME" > "$ROOT/runner-release"; fi
else
  echo "runner kept (protocol $NEW_PROTOCOL unchanged)"
fi
if [ ! -f "$ROOT/runner-release" ]; then echo "$NAME" > "$ROOT/runner-release"; fi

RUNNER_RELEASE="$(cat "$ROOT/runner-release")"
ls -1t "$ROOT/releases" | tail -n +6 | while read -r old; do
  if [ "$old" != "$NAME" ] && [ "$old" != "$RUNNER_RELEASE" ]; then rm -rf "${ROOT:?}/releases/$old"; echo "removed releases/$old"; fi
done

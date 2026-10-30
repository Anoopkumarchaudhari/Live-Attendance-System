#!/usr/bin/env bash
#
# vision — operate the LiveAttendance deployment on the VPS.
#
# Install on the server (as root):
#   install -m 755 /srv/liveattendance/app/deploy/vision.sh /usr/local/bin/vision
#
# Usage:
#   vision deploy              pull, install, migrate, build, restart, health check
#   vision restart|start|stop  the three app services
#   vision status              units plus a health check
#   vision logs [api|sync|web] follow journal output (all three when no name is given)
#   vision health              print /api/health
#
# deploy runs, in order: git pull --ff-only, a FILTERED pnpm install (API and web
# only, never a mobile app), migrations, stop PostgreSQL to free memory for the
# build, next build, start PostgreSQL, restart services, health check.
#
# Two things the previous helper did not guarantee:
#   - PostgreSQL is started by a trap, so a failed build can never leave it down.
#   - After a failed build the services are NOT restarted. They keep serving the
#     old code from memory; apps/web/.next on disk may be half-written.

set -euo pipefail

APP_DIR=/srv/liveattendance/app
APP_USER=liveattendance
BRANCH=master
SERVICES=(liveattendance-api liveattendance-sync liveattendance-web)
HEALTH_URL=http://127.0.0.1:4000/api/health
BUILD_HEAP_MB=2048

# Only the workspace packages the server runs. The three dots mean "and its
# workspace dependencies", which is what pulls in packages/shared and
# packages/config. "." is the repository root: pnpm migrate needs its pg
# package and pnpm build needs turbo. Anything else under apps/ is skipped.
INSTALL_FILTERS=(--filter . --filter '@liveattendance/api...' --filter '@liveattendance/web...')

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[1;31mxx  %s\033[0m\n' "$*" >&2; exit 1; }

# Everything that touches the checkout runs as the service user, never as root,
# so no file under the app directory ever ends up root-owned.
as_app() { sudo -u "$APP_USER" -H "$@"; }

need_root() { [[ $EUID -eq 0 ]] || die "run as root: sudo vision $*"; }

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}

health() {
  local tries=${1:-1} i out
  for ((i = 1; i <= tries; i++)); do
    if out=$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null); then
      if command -v jq >/dev/null 2>&1; then printf '%s\n' "$out" | jq .; else printf '%s\n' "$out"; fi
      return 0
    fi
    sleep 2
  done
  return 1
}

pg_wait() {
  local i
  for ((i = 1; i <= 30; i++)); do
    if sudo -u postgres pg_isready -q 2>/dev/null; then return 0; fi
    sleep 1
  done
  die "PostgreSQL did not answer within 30 s: systemctl status postgresql"
}

deploy() {
  need_root deploy
  cd "$APP_DIR" || die "$APP_DIR is missing"

  local before after
  before=$(as_app git rev-parse --short HEAD)
  say "Deploying $BRANCH (server is at $before)"

  say "1/7 git pull --ff-only"
  # --ff-only: the server can only move forward to what was pushed. A refusal
  # means somebody edited files on the server; find out what before forcing.
  as_app git pull --ff-only origin "$BRANCH"
  after=$(as_app git rev-parse --short HEAD)
  if [[ $before == "$after" ]]; then warn "no new commits; rebuilding $after anyway"; fi

  say "2/7 pnpm install (API and web only)"
  as_app pnpm install --frozen-lockfile "${INSTALL_FILTERS[@]}"

  say "3/7 migrations"
  # Needs PostgreSQL up, so it runs before the stop below.
  as_app pnpm migrate

  say "4/7 stop PostgreSQL to free memory for the build"
  systemctl stop postgresql
  # From here until the explicit start below, ANY exit brings the database back.
  trap 'systemctl start postgresql' EXIT

  say "5/7 build (Node heap ${BUILD_HEAP_MB} MB)"
  if ! as_app env NODE_OPTIONS="--max-old-space-size=${BUILD_HEAP_MB}" pnpm build; then
    warn "BUILD FAILED. PostgreSQL is being started again; services were NOT restarted."
    warn "They are still serving the previous release from memory."
    warn "Do not restart liveattendance-web by hand: apps/web/.next may be half-written."
    warn "Fix the cause, then run 'vision deploy' again."
    exit 1
  fi

  say "6/7 start PostgreSQL"
  systemctl start postgresql
  trap - EXIT
  pg_wait

  say "7/7 restart services"
  systemctl restart "${SERVICES[@]}"

  say "health"
  health 30 || die "API not healthy after restart. Look with: vision logs api"
  say "Deployed $after (was $before)"
}

status() {
  systemctl --no-pager --lines=0 status postgresql caddy "${SERVICES[@]}" || true
  say "health"
  health 1 || warn "health check failed: $HEALTH_URL"
}

logs() {
  case ${1:-} in
    api|sync|web) journalctl -u "liveattendance-$1" -n 100 -f ;;
    "")           journalctl -u liveattendance-api -u liveattendance-sync -u liveattendance-web -n 100 -f ;;
    *)            die "usage: vision logs [api|sync|web]" ;;
  esac
}

case ${1:-} in
  deploy)  deploy ;;
  restart) need_root restart; systemctl restart "${SERVICES[@]}"; health 15 || warn "API not healthy after restart" ;;
  start)   need_root start;   systemctl start   "${SERVICES[@]}"; health 15 || warn "API not healthy after start" ;;
  stop)    need_root stop;    systemctl stop    "${SERVICES[@]}" ;;
  status)  status ;;
  logs)    logs "${2:-}" ;;
  health)  health 1 || die "API not responding at $HEALTH_URL" ;;
  *)       usage ;;
esac

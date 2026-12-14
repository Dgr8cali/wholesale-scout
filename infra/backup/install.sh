#!/usr/bin/env bash
# Installs the backup timers as user units (no sudo; linger is on). Run on the server after make deploy.
set -euo pipefail
dir="$HOME/.config/systemd/user"
mkdir -p "$dir"
cp "$(dirname "$0")"/systemd/ws-*.{service,timer} "$dir/"
systemctl --user daemon-reload
systemctl --user enable --now ws-backup.timer ws-restore-test.timer
systemctl --user list-timers 'ws-*' --no-pager

#!/usr/bin/env bash
# Give your desktop session read access to the keyboard receivers (see 71-poe2-timeline-keyboard.rules).
# Takes effect immediately, no re-login. Undo: ./install-keyboard-access.sh --remove
set -euo pipefail
RULE=/etc/udev/rules.d/71-poe2-timeline-keyboard.rules
if [[ "${1:-}" == "--remove" ]]; then
  sudo rm -f "$RULE"
else
  sudo install -m 644 "$(dirname "$0")/71-poe2-timeline-keyboard.rules" "$RULE"
fi
sudo udevadm control --reload
sudo udevadm trigger --subsystem-match=input --action=change
sleep 1
for n in /dev/input/event*; do
  name=$(cat "/sys/class/input/$(basename "$n")/device/name" 2>/dev/null || true)
  [[ "$name" == Compx* ]] && { [[ -r "$n" ]] && echo "readable:     $n  $name" || echo "not readable: $n  $name"; }
done

#!/usr/bin/env bash
# Start the PoE2 timeline and open it in the browser.
cd "$(dirname "$0")" || exit 1
( sleep 1.5 && xdg-open "http://127.0.0.1:8642" >/dev/null 2>&1 ) &
exec python3 -I server.py "$@"

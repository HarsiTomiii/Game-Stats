#!/usr/bin/env bash
# Start the MH Wilds timeline and open it in the browser.
cd "$(dirname "$0")" || exit 1
exec python3 -I -u server.py --open "$@"

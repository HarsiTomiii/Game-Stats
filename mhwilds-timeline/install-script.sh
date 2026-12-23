#!/usr/bin/env bash
# Copy the REFramework script into the game (run again after editing it).
#   ./install-script.sh                 install/update the timeline script
#   ./install-script.sh --reframework   also download the latest REFramework nightly and install its dinput8.dll
#   ./install-script.sh --remove        remove the timeline script (REFramework stays; full clean-up and REFramework install also: page → ⚙ Game setup)
GAME="${MHWILDS_DIR:-$HOME/.local/share/Steam/steamapps/common/MonsterHunterWilds}"
cd "$(dirname "$0")" || exit 1
[ -d "$GAME" ] || { echo "Game folder not found: $GAME"; exit 1; }

if [ "$1" = "--remove" ]; then
  rm -f "$GAME/reframework/autorun/mhwilds_timeline.lua" && echo "Script removed. Logged events stay in $GAME/reframework/data/mhwilds_timeline."
  exit 0
fi

if [ "$1" = "--reframework" ]; then
  if pgrep -f MonsterHunterWilds.exe >/dev/null; then echo "Close the game first."; exit 1; fi
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  # official nightly (one DLL for every RE Engine game); only dinput8.dll goes into the game folder
  curl -fsSL --retry 2 -o "$tmp/REFramework.zip" \
    "https://github.com/praydog/REFramework-nightly/releases/latest/download/REFramework.zip" || { echo "Download failed."; exit 1; }
  unzip -q -o -j "$tmp/REFramework.zip" dinput8.dll reframework_revision.txt -d "$tmp/x" || { echo "Zip has no dinput8.dll?"; exit 1; }
  cp "$tmp/x/dinput8.dll" "$GAME/dinput8.dll" && echo "REFramework $(cat "$tmp/x/reframework_revision.txt" 2>/dev/null | cut -c1-8) installed: $GAME/dinput8.dll"
fi

[ -f "$GAME/dinput8.dll" ] || echo "Note: REFramework (dinput8.dll) is not in the game folder; run with --reframework to install it."
mkdir -p "$GAME/reframework/autorun"
cp reframework/autorun/mhwilds_timeline.lua "$GAME/reframework/autorun/" && echo "Script installed into $GAME/reframework/autorun/"

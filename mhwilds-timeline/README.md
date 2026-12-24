# MH Wilds live dashboard

A local web page that follows Monster Hunter Wilds while you play: hunter and lifetime stats, the
quest in progress, charts you can open fullscreen and two timelines. Same idea as the PoE2 timeline,
but MH Wilds writes no log, so a small REFramework script inside the game records the events.

## Setup (once)

1. REFramework: `dinput8.dll` from the official nightly (`REFramework.zip`, praydog/REFramework-nightly)
   sits next to `MonsterHunterWilds.exe`. Only that one file; nothing else from the zip.
2. Linux: usually no launch option needed. proton-cachyos (11.0) loads a `dinput8.dll` from the game folder
   by default (checked 22/12/2026: no override set, REFramework loaded). Older Proton versions
   needed `WINEDLLOVERRIDES="dinput8=n,b" %command%`; add it only if the REFramework menu (Insert)
   does not show up after switching Proton.

3. Script: `./install-script.sh` copies `reframework/autorun/mhwilds_timeline.lua` into the game.
   Run it again after changing the script. `./install-script.sh --reframework` also downloads the latest
   REFramework nightly and installs only its `dinput8.dll` (to reinstall after a clean-up).
4. Start the page: `./run.sh` (opens http://127.0.0.1:8643). `--host 0.0.0.0` to reach it from
   another device on the home network.
   **⏻ Quit** (top right of the hunter panel) stops the server. The game and the script keep
   running; hunts are still written to the event file and appear when you start the server again.

Start automatically at login (optional):

    cp mhwilds-timeline.service ~/.config/systemd/user/
    systemctl --user enable --now mhwilds-timeline

In game, the REFramework menu (Insert) → Script Generated UI → **MH Wilds Timeline** shows what the
script sees this launch: damage, kills, carts, distance, which hooks loaded, errors, last events.
There is also a switch to pause logging.

## Windows version

Same code on both systems. `python3 build_windows.py` makes `dist/MH-Wilds-Timeline-Windows.zip`: unzip it on a
Windows PC and start `Start MH Wilds Timeline.bat` (guide inside: `READ ME FIRST.txt`). Python's official portable
build is in the zip, nothing gets installed. Not in it: recorded hunts, the monster database (downloaded at the first
start), game art and locale maps. `--with-art` adds what you have of the last three, for your own PCs only. The game is found through Steam's registry entry and `libraryfolders.vdf`, or set
`MHWILDS_DIR`. The setup panel leaves out the Proton parts there. Build again after changing anything.
To take your hunts along, copy the `events-*.jsonl` files to the same two places on the other PC: `data/events` here to
`data\events` there, and `reframework/data/mhwilds_timeline` in the game folder to the same folder there. Do not mix the
two: the files can have the same name.

## Game setup panel (⚙ on the page)

Shows whether REFramework and the script are installed and when REFramework last loaded. It also
shows which Proton runs the game, the current Steam launch options (read only, never changed) and
whether a launch option is needed. The answer comes from the last launch: if REFramework loaded with
this Proton and no option set, none is needed. After a Proton switch it says "maybe needed" until
REFramework has loaded once with the new one.

- **Install / Update REFramework** (only while the game is closed): downloads the latest official nightly
  (`REFramework.zip`, praydog/REFramework-nightly), puts only its `dinput8.dll` into the game folder and
  installs the timeline script. Same as `./install-script.sh --reframework`.
- **Install / Update / Remove timeline script**: takes effect at the next game start.
- **Remove REFramework** (only while the game is closed): first moves the recorded hunts to
  `data/events` (the page keeps showing them), then deletes every REFramework file in the game folder:
  `dinput8.dll`, `reframework/`, `_storage_/` (copies of the game's own DLLs that REFramework makes at
  first start, about 300 MB), `re2_fw_config.txt`, `ref_ui.ini`, `re2_framework_log*.txt` (incl. the
  `.prev.txt` of the launch before), `reframework_*.txt` and `reframework_crash.dmp`. It then checks that nothing is left. The game
  is unmodded afterwards; Steam's "Verify integrity" is not needed. A dinput8 launch option stays (clear it in Steam).
- **Reset shader caches** (only while the game is closed): deletes `shader.cache` (the game's) and
  `vkd3d-proton.cache` (Proton's DirectX 12 pipeline cache) next to the exe. Not REFramework files; for
  when the game hangs or crashes at start even without mods. The next start compiles shaders again for a
  few minutes.

If `./run.sh` is started while the server already runs (e.g. from login), it only opens the page.

Launch options, set in Steam → Monster Hunter Wilds → Properties:
- none: enough with proton-cachyos (it loads the game folder's `dinput8.dll` itself).
- `WINEDLLOVERRIDES="dinput8=n,b" %command%`: only if REFramework stops loading, e.g. after switching
  to Valve's Proton or an older GE build. The Insert menu is then missing and the page says
  "game open · script silent".
- `WINEDLLOVERRIDES="dinput8=b" %command%`: play without mods (Wine's own dinput8 only), clear it
  afterwards.

## What is recorded

| Stat | How the script gets it |
|---|---|
| Damage dealt | each hit's final damage as the hit numbers show it, per monster |
| Damage taken | drops in your health (so poison and blights count too), with the monster that hit you last |
| Quests | quest start, clear and fail hooks; a quest that ends without either counts as abandoned/returned |
| Large monsters | slain or captured, if you hit it in the last 5 minutes or it fell during your quest |
| Small monsters | killed within a minute of your last hit on it |
| Carts | your health reaching 0 or the faint action |
| Distance | your position 4× a second, flat distance, split on foot / on your Seikret; jumps over 60 m (fast travel, loading) are ignored |
| Hunter | name, Hunter Rank, weapon type, location |
| Monster size | size (percent of base) and crown of each large monster you slay or capture |
| Hunt log | the game's field guide records from the save: hunted, slain, captured, smallest/largest size |
| Loot | every item that enters your pouch or item box, with its name and count. Moving items between pouch and box is not counted (gains are netted against the same item leaving the other side within 5 s), and neither is restocking from an item loadout (an item never counts for more than pouch + box really grew) |
| Where you are | position 4× a second, added up as seconds per 4 m square and locale (base camp / quest / exploring), written every 30 s; standing still over 2 minutes is not counted (script 0.5.0+) |
| Endemic life and fish | the game's own catch counts from the save, checked every 20 s; every increase becomes a "Caught" / "Fished" row (script 0.5.0+) |

Loot sources: **Quest rewards** = items that land in the item box within 15 s of the first reward after a
quest clear; **Town & camp** = gained while in a base camp, Suja or the Grand Hub (shop purchases,
crafting, trades, facility deliveries); **Gathered / carved** = everything else (gathering, carving,
capture rewards, picked-up items). Combining items in the field counts the result as gathered.

Events go to `<game>/reframework/data/mhwilds_timeline/events-YYYY-MM.jsonl`, one JSON object per
line. Damage, damage taken and distance are written as 5–10 second totals, not per hit. The server
reads those files; nothing else is stored. The script only reads from the game and changes nothing.

## On the page

- **Hunter** (left): Hunter Rank, weapon, lifetime tiles (played time, quests, large monsters,
  damage dealt and taken, carts, distance, biggest hit, small monsters) and every large monster with
  slain / captured counts and your fastest clear.
- **Live** (right): the quest in progress with timer, damage, DPS, carts, health and damage per
  target; between quests the session so far.
- **Loot**: the live panel lists the items of the quest in progress (or of the session); the lifetime
  tiles show items looted, quest rewards and your most looted item. Charts **Items looted** (top items
  per range, split by source) and **Loot per quest** (picked up during the quest + rewards). The Hunts
  timeline gets a **Quest rewards** row per quest and the item count on each quest header.
- **Charts**: session overview (damage dealt and taken per minute, quests shaded green/red, kills,
  captures and carts), damage and DPS per quest, quest results, large monsters hunted, damage by
  monster, clear times per monster, distance per day (on foot vs Seikret), damage taken and carts per
  quest, playtime per day and when you hunt. **⤢** opens one fullscreen with zoom, a data table and
  image export; the overview there has a session picker and a table of every quest (click to zoom).
- **Timelines**: Hunts (departures, results, kills, carts, heavy hits taken, biggest-hit records,
  grouped per quest) and Field & system (locations, Hunter Rank ups, weapon swaps, game starts,
  script errors).

Played time counts minutes with movement, combat or a quest event, so menus and AFK are left out.

## Monster Field Guide (second page, Q / E or the tabs at the top)

A field guide in the spirit of the in-game one, with your own records added. Left: every large monster,
grouped by class (Unknown until you have met it, like in the game), with your hunt count and crowns.
Variants (Alpha, Tempered, Frenzied...) count towards their base monster, like in the game's own hunt log; the
kill history names the variant. Charts and the timeline keep the variant's name.

Quests with a monster as target: read from the game since script 0.5.1. For older quests the target is the
large monster whose kill ended the quest, so only cleared ones count and a second target is missing.

Right, per monster: class, variants, Hunted / Slain / Captured, largest and smallest size (percent of
the base size and cm), fastest clear and last hunt, then six tabs (← → to switch, ↑ ↓ to change monster):

- **Behavior**: ecology text, features, hunting tips, habitats, base health.
- **Weaknesses**: element stars (from the best element hitzone; the listed weakness is highlighted),
  status ailments, items/effects that work or not, and a weak-point table per part (sever/blunt/ranged
  stars, element values, breakable parts).
- **Equipment**: the best fit for this monster, left from what you own, right from everything craftable (low rank
  or whole game), for the weapon type you pick. Weapons are ranked by raw × sharpness × affinity plus element
  against the three best parts, with a small bonus for status and matching ammo; armor by defense, resistance to
  the monster's blights and useful skills (offence, plus Earplugs, Windproof, Tremor and status resistances if the
  monster has such attacks). Each weapon shows its estimated damage per hit split into
  attack, element and status/ammo bonus. These are estimates: typical motion values per weapon type; no set bonuses, weapon
  skills, charms, decorations or armor upgrade levels. ★ Target puts a piece on the Smithy farm list.
- **Materials**: low and high rank drop table (carves, target rewards, breaks, wounds with chances) and how
  many of each you got from this monster.
- **Hunting Log**: crowns (mini/silver/gold with the size limits), kills per week, and every kill the
  dashboard recorded: when, slain or captured, quest, clear time, weapon, locale, size and crown.
- **My Loot**: everything credited to this monster, carved/broken vs rewards, and how many of its known
  materials you have.

Where the numbers come from:
- **Hunted / captured / size records**: the game's own save, read by the script (0.3.0+) every minute and
  written when it changes (`huntlog`). These include hunts from before the dashboard, without dates.
- **Kills with date, size and crown, loot**: this dashboard's own records. Items are credited to a monster
  when the item name contains it, when they are rewards of a quest with only that monster, or when they
  are picked up within 90 s after you killed it (and that monster can drop them).
- **Facts, weaknesses, parts and drop rates**: the open database [wilds.mhdb.io](https://docs.wilds.mhdb.io/)
  (data: LartTyler/mhdb-wilds-data), stored in `data/mhdb-monsters.json`. ⚙ Game setup → **Update monster
  data** fetches it again (after a game update adds monsters).

**Small monsters**: the switch above the list changes to the small monster guide (21 kinds, kills per kind
from the dashboard and, with script 0.3.1+, the game's own counts; behaviour, weak points, materials).

In the monster header, **⤢ View image** (or a click on the picture) shows the official art large. Until you
have hunted a monster (killed, for small ones) its picture, icon and tile stay a shadow, so nothing is spoiled.

## Endemic Life (third page)

Switch between **Endemic life** (70 creatures) and **Fishing** (20 fish, whoppers first). Per creature: how often you
caught it (from the save, so catches from before the dashboard count too), season, time of day, best bait, the item it
gives with how many you have and its uses, the game's notes, spawn points on the map where the game data has them,
and your catches with date and locale. ◆ = rare. Not caught yet = shadow. Creatures you only use in the field have no
catch count. Data: `data/life.json`; "—" means nobody documented it.

## Heat Map (fifth page)

Where you spend your time, per locale: brighter = longer. Filter by quests / exploring / everything and by session,
today, 7 days or all; zoom with the wheel, drag to move, hover for the time. Markers: camps, kills, captures and
carts. On the right the time per locale (works for all recorded sessions) and per numbered area. Positions exist only from
script 0.5.0 on. The maps in `web/assets/maps` are drawn by `build_maps.py` (needs numpy + Pillow; only to rebuild them).

## Smithy (fourth page)

Helps pick the next upgrade to farm for. Needs in-game script 0.4.0, which writes a `gear` record when it
changes: worn weapon and armour (live character), item box + pouch counts, owned weapons/armour (equipment
box) and zenny. Without it the page estimates your materials from the loot the dashboard logged.

- **Loadout**: what you wear, with attack/defense and skills (weapons and armour from wilds.mhdb.io).
- **Next weapon** (weapon type from the game, can be changed): every weapon you can upgrade to from what you
  own, or forge, within 4 steps and at most 2 rarities above your best. Each card: attack (+gain), element,
  slots, the steps, every material with have/need, completion and zenny. Ranked by ready to craft, how much
  you already have, whether the missing materials come from monsters you have hunted (or can be gathered),
  the attack gain, and fewer steps. "needs X (not hunted yet)" marks locked paths.
- **Armor upgrades**: per slot the 3 pieces with more defense than yours, closest to craftable first (low
  rank only until you own high rank gear or reach HR 10).
- **Farm list**: the missing materials of your targets (★ Target on any suggestion; without pins the best
  weapon and two armour upgrades), grouped by the monster to hunt (one you already hunt first) with an
  estimated number of hunts (3 carves + one reward slot from the drop chances), and what to gather/mine.

## Look and game art

The site is styled after the game's menus: dark translucent panels, sand lines, amber selection, spaced
capitals (fonts Fira Sans, Fira Sans Condensed, Noto Serif, SIL Open Font License, in `web/vendor/fonts`).
On top of that, `./fetch_assets.py` (or ⚙ Game setup → **Download game art**) downloads game art into
`web/assets` (about 60 MB) for this local page only:

| What | From |
|---|---|
| monster icons (the game's own, 512 px) | names/ids from mhwilds.kiranico.com; images from github.com/preschian/mhwilds-companion (extracted from the game), else Kiranico |
| monster renders for the field guide header (24 monsters) | the official site monsterhunter.com/wilds, monster page |
| panel corners, dividers, glowing node bullets, sigils, textures | the official site's stylesheet images |
| element and status icons, item glyphs (tinted per item colour like in game) | github.com/preschian/mhwilds-companion |
| creature icons, area numbers, camps, spawn points, 3D map for the Heat Map | github.com/preschian/mhwilds-companion, github.com/c-ola/wildsmap |
| small monster data and item icon ids | github.com/LartTyler/mhdb-wilds-data (raw files behind wilds.mhdb.io) |

The art belongs to Capcom; keep it on this PC. Without the folder the page falls back to its own drawn
icons and plain frames. `web/assets/manifest.json` lists what was found; run the script again after game
updates (`--force` downloads everything again).

## Limits

- Game updates can rename what the script hooks. The broken stat then stays empty and the page shows
  a "Script error" row; the rest keeps working. Newer REFramework builds usually follow game updates
  within days.
- Damage dealt comes from the hit-number hook. If damage numbers are switched off in the game options
  it may not fire.
- In multiplayer only your own damage, carts and distance count.
- Only time with the script running is recorded; your hunts before 22/12/2026 are not.

## Sources

Hook and type names come from open-source REFramework scripts for MH Wilds (MyHuntReport,
MHOVERLAY, MHWilds Discord Rich Presence, HudController, MHWs-MIGGA, Ascendance Backport).
Season and time of day of endemic life: Game8 and a Steam fishing guide. Monster attacks (`data/monster-extra.json`): github.com/preschian/mhwilds-companion.
[Apache ECharts](https://echarts.apache.org/) (Apache-2.0) is vendored in `web/vendor`.

# Images

## Overview
General statistics and timeline
<img width="1425" height="2413" alt="image" src="https://github.com/user-attachments/assets/54b56959-0c9a-4a71-9989-7206db8f5234" />

## Monster Field Guide
Almost the same as ingame, general info and tracking
<img width="1425" height="2413" alt="image" src="https://github.com/user-attachments/assets/52c820ce-b6b1-49cc-9364-a7672ec25293" />
Equipment - Showing what weapon and armor would go best against the monster and what would be the best to craft
<img width="964" height="1741" alt="image" src="https://github.com/user-attachments/assets/b5a0f22d-c627-4dce-856c-582718f10d1a" />
Hunting Log - What and when killed, how long it took, what size
<img width="964" height="1741" alt="image" src="https://github.com/user-attachments/assets/929697d9-6f7e-4b0c-a330-f1a9fde0f086" />
My Loot - What you looted from the monster, how many etc.
<img width="964" height="1741" alt="image" src="https://github.com/user-attachments/assets/72e874c9-e91e-4afd-8988-c32412635daa" />

## Endemic Life
Where to find them, how many you found, how many you killed
<img width="1425" height="2413" alt="image" src="https://github.com/user-attachments/assets/1a12c8be-0f9d-4d72-a06c-77c0536488ec" />

## Smithy
What would be the next best item to craft, what monster to hunt for it, how much material you are missing.
<img width="1425" height="2413" alt="image" src="https://github.com/user-attachments/assets/071eac8c-3dae-4381-90d0-4fd9528acdcc" />

## Heat Map
Where you've been, how much.
<img width="1425" height="2413" alt="image" src="https://github.com/user-attachments/assets/2b8ff088-8dd1-4e71-94b2-7f94ce2b91e1" />




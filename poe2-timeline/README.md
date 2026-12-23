# PoE2 live dashboard

A local web page that follows Path of Exile 2 while you play: a character preview, charts you
can open fullscreen, and two compact timelines (game events, chat and system). It needs only
Python 3 (standard library). Linux only (game through Steam and Proton); the game is found through Steam's
library list, or set `POE2_LIBRARY` to the Steam library folder that has it.

## Start

    ./run.sh                 # starts the server and opens http://127.0.0.1:8642
    python3 server.py --help # options: --host, --port, --log, --no-input …

To reach it from a phone or another PC, start it with `--host 0.0.0.0`. The page shows your
whispers and party chat, so only do that on your home network.

Start automatically at login (optional; change the paths in the file if the folder is not `~/game-stats`):

    mkdir -p ~/.config/systemd/user
    cp poe2-timeline.service ~/.config/systemd/user/
    systemctl --user enable --now poe2-timeline

## What is on the page

- **Character and lifetime stats** (top left): portrait, level and class from the log, then totals
  over every session in the log: time played, sessions, levels gained, deaths, areas entered, the
  game's monster kill counter (last `/kills`), skill uses, average APM and mouse travel (the last
  three only since input counting started). Below that, each of your characters with time played,
  deaths and when you last played it. Hover a tile for what it counts.
- **Live panel**: current area, area level and boss, session tiles, a skill bar with uses per
  slot this session, and the latest events.
- **Session overview** (full width, top of the charts): actions per minute across the whole session
  with level ups (gold diamonds with the new level), ascendancy points (purple pins), deaths (red ✕
  and dashed line), monster kill counts (orange triangles, see below) and alt-tabbed or idle stretches (shaded), above a strip of every area in order
  (teal = town or hideout, red underline = you died there). Hover for area, level and what happened
  that minute. **⤢** adds zoom and a switch: **This session** (with a table of every area: time
  spent, level, inputs and events) or **All sessions**, every session on one chart end to end with
  the breaks between them cut out. Drag the slider to scrub through them; the actions/min scale fits
  what is in view. The table below lists every session; click one to zoom to it.
- **Charts**: skill usage, skill usage over time, actions per minute, level progress, time per
  area, deaths, time per level, playtime per day and when you play. **⤢** opens a chart
  fullscreen with zoom, a data table, image export and extra detail (all deaths with likely
  cause, per-area table, per-slot table).
- **Timelines**: Game (areas, level ups, deaths, passives, rewards, trades, crafting, kill counts) and
  Chat & system (whispers, party, guild, NPC lines, system messages, logins, alt-tabs). Both
  have type filters, a range and search.

## Skill usage

The game's config file holds your key bindings (it uses the WASD set when that input mode is
on). Each press of a bound key counts as a use of that skill slot. Use **Name skills** under
the skill usage chart to put the skill name on each slot; names that match a PoE2 skill gem get
its icon.

Counting reads `/dev/input`. Devices your account can read are counted (many gaming mice work out of the
box). The keyboard needs a udev rule. The one here is for Compx 2.4G receivers: put your own keyboard's
vendor and product id (`lsusb`) into `71-poe2-timeline-keyboard.rules` first. Then run `./install-keyboard-access.sh` once (asks for your sudo
password). It installs `71-poe2-timeline-keyboard.rules`, which gives the logged-in desktop session
read access to the two Compx 2.4G receivers only, the same way the mouse is already readable. It
applies immediately and the server picks it up within 10 seconds. Any program you run can then
read that keyboard, so weigh that first. Undo with `./install-keyboard-access.sh --remove`.

It counts only while the game window has focus and keeps totals per key and per minute, never
the order of presses, so nothing you type can be reconstructed. Totals live in
`data/input_stats.json`. Turn it off with `--no-input`.

## Home Assistant light effects

When `data/settings.json` has `"ha_webhook"` (or `--ha-webhook URL` is given), the server posts
new events to that Home Assistant webhook: `level_up`, `death` (your own character only) and
`resurrect` (the next area load after a death, or the game closing). In Home Assistant the automation
you make for that webhook decides what the lights do, for example gold for 2 seconds on a level up and red
while you are dead. The webhook address works like a password: keep `data/settings.json` private. Only events that happen while the server runs are sent, never history.
The footer shows the last event sent and whether HA accepted it.

## Other players

The log announces level-ups (and deaths) of party members and players nearby in exactly the same
format as your own: ": Name (Class) is now level N". The server treats a name as yours when it is
the first one seen or one already known as yours. A new name counts only if it shows up after a
game launch or login (a character switch) and you then allocate a passive point within 15 minutes.
Anyone else's level-ups and deaths are left off the page entirely. They never become the current
character and never flash the HA lights.

## Character filter

The **Character** dropdown at the top (or a click on a name in the Characters list) shows one
character only: lifetime stats, charts, timelines and the session overview then use that
character's sessions, and "this session" means its latest one. The live panel always shows the
session you are in. A session belongs to the character that levelled up in it, or else to the last
character that did, so short sessions without a level-up can land on the wrong one. Inputs (skill
usage, APM) are counted per day, not per character: for "today", "7 days" and "all" they stay
totals over all characters.

## Deaths: what killed you

`Client.txt` only says that you died, never by what. The page shows hints instead:
"Likely" when the log names a monster in the 30 seconds before the death (or just after),
otherwise "Possibly the area boss" from the area's boss list. Treat both as hints.

## Monster kills

The game does not log kills by itself. Type `/kills` in the game chat: the reply ("You have
killed 18,506 monsters.") lands in `Client.txt` and becomes a reading on the timeline, in the
session overview and in the **Monster kills** tile (kills gained since the previous reading;
alt-tabbed time moved into the Played tile's hover). Type it at the start and end of a session,
or whenever you want a checkpoint. A reading lower than the one before (e.g. another
character) starts a new count. The dashboard never types it for you.

## Sources

| Source | Used for |
|---|---|
| `Path of Exile 2/logs/Client.txt` | sessions, areas, levels, deaths, passives, chat, alt-tabs |
| `poe2_production_Config.ini` (Proton prefix) | key bindings, loot filter, gateway |
| `/proc`, `/dev/input` | is the game running; key and click counts |
| `data/history.sqlite3` (written by the server) | actions per minute and per-area inputs of every session, kept from 13/12/2026 on |
| [RePoE PoE2 export](https://repoe-fork.github.io/poe2/) | item, unique and gem icons; area names, acts and bosses (cached in `data/repoe`, `data/art`) |
| [poe2wiki](https://www.poe2wiki.net/) | ascendancy portraits (cached in `data/art/portraits`) |
| [Apache ECharts](https://echarts.apache.org/) (Apache-2.0) | charts, vendored in `web/vendor` |
| Fontin by Jos Buivenga ([exljbris](https://www.exljbris.com/fontin.html)) | the PoE-style typeface |

The Fontin license allows free use but not redistribution, so the font is not in the repository; the page uses
a normal serif font without it. For the PoE look, download it from exljbris and put `Fontin-Regular.ttf`,
`Fontin-Bold.ttf` and `Fontin-SmallCaps.ttf` into `web/fonts`. Game art belongs to Grinding Gear Games; it is fetched and cached for this local page only.

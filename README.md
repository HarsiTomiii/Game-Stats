# Game Stats

Local dashboards that follow a game while you play and show your stats in the browser. Everything runs
and stays on your own PC: no account, no upload. Python 3 only, no packages to install.

| Dashboard | Game | Works on |
|---|---|---|
| [mhwilds-timeline](mhwilds-timeline/) | Monster Hunter Wilds (Steam) | Windows, Linux |
| [poe2-timeline](poe2-timeline/) | Path of Exile 2 (Steam) | Linux |

## Monster Hunter Wilds

Damage, kills, carts, loot and quests live, a field guide with your own hunting log, weapon and armour
suggestions per monster, endemic life and a heat map of where you have been.

**It needs a mod.** Wilds writes no log, so a small script records the events through
[REFramework](https://github.com/praydog/REFramework), the mod loader most Wilds mods use. The script only
reads from the game and changes nothing. Mods are at your own risk; the page can remove everything again.

**Windows:** download [MH-Wilds-Timeline-Windows.zip](https://github.com/HarsiTomiii/Game-Stats/releases/latest/download/MH-Wilds-Timeline-Windows.zip)
(all versions: [Releases](https://github.com/HarsiTomiii/Game-Stats/releases)), unzip it, start
`Start MH Wilds Timeline.bat` and follow `READ ME FIRST.txt`. Python is included.

**Linux:**

    git clone https://github.com/HarsiTomiii/Game-Stats.git ~/game-stats
    cd ~/game-stats/mhwilds-timeline
    ./run.sh

Then, with the game closed, on the page: **⚙ Game setup** → **Install REFramework**, and **Download game art**
for the pictures. More in its [README](mhwilds-timeline/README.md).

The heat map shows your tracks and area numbers without a drawn map behind them. To draw the maps yourself:
`pip install numpy pillow`, then `python3 build_maps.py` in `mhwilds-timeline`.

## Path of Exile 2

Reads the game's own log file, no mod. Sessions, areas, levels, deaths, skill usage and chat.

    cd ~/game-stats/poe2-timeline
    ./run.sh

More in its [README](poe2-timeline/README.md).

## Privacy

The pages are only reachable from your own PC (`127.0.0.1`) unless you start them with `--host 0.0.0.0`. Your
data is in each tool's `data` folder and, for Wilds, in the game folder. The tools go online only to download
game data, art and REFramework, and PoE2 to import a build you paste as a link.

## Credits

- Monster, weapon and armour data: [wilds.mhdb.io](https://wilds.mhdb.io) / [mhdb-wilds-data](https://github.com/LartTyler/mhdb-wilds-data) (GPL-3.0, downloaded at the first start, not included)
- Item icons, monster attacks: [mhwilds-companion](https://github.com/preschian/mhwilds-companion); monster icons: [kiranico](https://mhwilds.kiranico.com)
- Map positions: [wildsmap](https://github.com/c-ola/wildsmap); quest target reads: [HunterPie_Analytics](https://github.com/Diegoeyza/HunterPie_Analytics)
- PoE2 data: [RePoE](https://repoe-fork.github.io/poe2/), [poe2wiki](https://www.poe2wiki.net/)
- Charts: [Apache ECharts](https://echarts.apache.org/) (Apache-2.0). Fonts: Fira Sans, Noto Serif (OFL)

## Licence

The code is under the [MIT licence](LICENSE). Not covered by it: the bundled fonts and ECharts (own licences, see
above), and game names, texts and data (`mhwilds-timeline/data`, `maps.json`), which belong to their owners.

Fan project, not connected to Capcom or Grinding Gear Games. Game names, texts and art belong to them.

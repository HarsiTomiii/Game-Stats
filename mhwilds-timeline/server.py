#!/usr/bin/env python3
"""MH Wilds live timeline: follows the event files written by the REFramework script
reframework/autorun/mhwilds_timeline.lua and serves a dashboard that refreshes itself.

Standard library only, Linux and Windows. Run:  python3 server.py   then open http://127.0.0.1:8643
"""
import argparse
import errno
import glob
import json
import os
import re
import shutil
import signal
import threading
import time
import urllib.request
import webbrowser
import zipfile
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
WINDOWS = os.name == "nt"
APP_ID = "2246340"
GAME_EXE = "MonsterHunterWilds.exe"


def parse_vdf(text):
    """Steam's KeyValues text format -> nested dicts (keys as written)."""
    tokens = re.findall(r'"((?:[^"\\]|\\.)*)"|([{}])', text)
    it = iter(tokens)

    def block():
        obj, key = {}, None
        for val, brace in it:
            if brace == "{":
                obj[key] = block()
                key = None
            elif brace == "}":
                return obj
            elif key is None:
                key = val
            else:
                obj[key] = val.replace("\\\\", "\\")   # Windows paths are stored with double backslashes
                key = None
        return obj
    return block()


def vget(d, *path):
    """Case-insensitive nested lookup in parsed VDF."""
    for k in path:
        if not isinstance(d, dict):
            return None
        d = next((v for kk, v in d.items() if kk.lower() == k.lower()), None)
    return d


def read_text(path, limit=None):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read(limit) if limit else fh.read()
    except OSError:
        return None


def find_steam():
    """Steam's own folder: from the registry on Windows, the usual place on Linux."""
    if not WINDOWS:
        dirs = [os.path.expanduser(p) for p in ("~/.local/share/Steam", "~/.steam/steam", "~/.var/app/com.valvesoftware.Steam/.local/share/Steam")]
        return next((d for d in dirs if os.path.isdir(os.path.join(d, "steamapps"))), dirs[0])
    import winreg
    for root, key, name in ((winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
                            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath")):
        try:
            with winreg.OpenKey(root, key) as k:
                path = winreg.QueryValueEx(k, name)[0]
        except OSError:
            continue
        if path and os.path.isdir(path):
            return os.path.normpath(path)
    return r"C:\Program Files (x86)\Steam"


def find_game():
    """Game folder: MHWILDS_DIR, else the first Steam library on this PC that has the game."""
    if os.environ.get("MHWILDS_DIR"):
        return os.path.normpath(os.path.expanduser(os.environ["MHWILDS_DIR"].strip().strip('"')))
    libs = [STEAM_DIR]
    folders = vget(parse_vdf(read_text(os.path.join(STEAM_DIR, "steamapps", "libraryfolders.vdf")) or ""), "libraryfolders") or {}
    libs += [v["path"] for v in folders.values() if isinstance(v, dict) and v.get("path")]
    dirs = [os.path.normpath(os.path.join(x, "steamapps", "common", "MonsterHunterWilds")) for x in libs]
    return next((d for d in dirs if os.path.isfile(os.path.join(d, GAME_EXE))), dirs[0])


STEAM_DIR = find_steam()
GAME_DIR = find_game()
EVENTS_DIR = os.path.join(GAME_DIR, "reframework", "data", "mhwilds_timeline")
DATA_DIR = os.path.join(HERE, "data")
ARCHIVE_DIR = os.path.join(DATA_DIR, "events")   # event files moved out of the game on clean-up
SESSION_GAP = 15 * 60      # seconds without any event (heartbeat every 30 s) = new session
LIVE_GAP = 90              # last event younger than this while the game runs = live
LOOT_SRC = ("field", "reward", "town")   # order of the per-minute loot counts [field, reward, town]
REWARD_WINDOW = 900        # rewards (item box gains after a clear) belong to the quest that ended up to 15 min before
CARVE_WINDOW = 90          # items picked up this long after a large kill (outside town) are credited to that monster
HURT_SHARE = 0.30          # a hit taken of at least 30 % of max health shows on the timeline

STAGE_NAMES = {"ST101": "Windward Plains", "ST102": "Scarlet Forest", "ST103": "Oilwell Basin", "ST104": "Iceshard Cliffs", "ST105": "Ruins of Wyveria"}

# Fallback names when the script could not read the game's own text (English).
EM_NAMES = {}   # verified em ids only; the script normally sends the game's own name


def em_name(code, fallback=None):
    if not code:
        return fallback or "Unknown"
    key = str(code).upper()[:9]
    return fallback or EM_NAMES.get(key) or key


def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh)
    os.replace(tmp, path)


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(t))


_run_cache = {"t": 0.0, "v": False}
PRETEND_RUNNING = False   # --pretend-running (testing with fake event files)


def windows_process_names():
    """Names of all running programs (Windows, through the Toolhelp API)."""
    import ctypes
    from ctypes import wintypes

    class Entry(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", wintypes.WCHAR * 260)]
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    snap = k.CreateToolhelp32Snapshot(2, 0)   # TH32CS_SNAPPROCESS
    if snap in (None, ctypes.c_void_p(-1).value):
        return []
    names, e = [], Entry()
    e.dwSize = ctypes.sizeof(Entry)
    try:
        more = k.Process32FirstW(snap, ctypes.byref(e))
        while more:
            names.append(e.szExeFile)
            more = k.Process32NextW(snap, ctypes.byref(e))
    finally:
        k.CloseHandle(snap)
    return names


def game_running():
    if PRETEND_RUNNING:
        return True
    now = time.time()
    if now - _run_cache["t"] < 3:
        return _run_cache["v"]
    found = WINDOWS and any(n.lower() == GAME_EXE.lower() for n in windows_process_names())
    for pid in [] if WINDOWS else os.listdir("/proc"):
        if not pid.isdigit():
            continue
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                exe = fh.read().split(b"\0", 1)[0]
        except OSError:
            continue
        if exe.endswith(b"MonsterHunterWilds.exe"):
            found = True
            break
    _run_cache.update(t=now, v=found)
    return found


# ============================================================== field guide data
# Monster facts from the open MH Wilds database (wilds.mhdb.io, data from LartTyler/mhdb-wilds-data), stored in
# data/mhdb-monsters.json (refresh: Game setup or curl https://wilds.mhdb.io/en/monsters). Trimmed for the page.
MHDB_PATH = os.path.join(DATA_DIR, "mhdb-monsters.json")
MHDB_URL = "https://wilds.mhdb.io/en/monsters"
RAW_MONSTERS = os.path.join(DATA_DIR, "mhdb-raw-monsters.json")   # incl. small monsters (fetch_assets.py)
RAW_ITEMS = os.path.join(DATA_DIR, "mhdb-raw-item.json")
ASSET_MANIFEST = os.path.join(HERE, "web", "assets", "manifest.json")


def _en(v):
    return " ".join(str((v or {}).get("en") or "").split()) if isinstance(v, dict) else (v or "")


def load_guide():
    raw = load_json(MHDB_PATH, [])
    items = {}   # item game id -> raw item, and name -> raw item (icon id + colour for the game's glyphs)
    for it in load_json(RAW_ITEMS, []) or []:
        if isinstance(it, dict):
            items[it.get("game_id")] = it
            items[_en(it.get("names"))] = it
    out = []
    for m in raw if isinstance(raw, list) else []:
        def what(w):
            return w.get("element") or w.get("status") or w.get("effect")
        parts = [{"name": p.get("name"), "health": p.get("health"), **(p.get("multipliers") or {})} for p in m.get("parts") or []]
        rewards = []
        for r in m.get("rewards") or []:
            it = r.get("item") or {}
            icon = it.get("icon") or {}
            rewards.append({"item": it.get("name"), "rarity": it.get("rarity"), "icon": icon.get("kind"), "color": icon.get("color"), "iconId": icon.get("id"),
                            "desc": it.get("description"), "conds": [{"kind": c.get("kind"), "rank": c.get("rank"), "chance": c.get("chance"),
                                                                       "qty": c.get("quantity"), "part": c.get("part")} for c in r.get("conditions") or []]})
        out.append({
            "name": m.get("name"), "fixed": m.get("gameId"), "species": m.get("species"), "description": m.get("description"),
            "features": m.get("features"), "tips": m.get("tips"), "health": m.get("baseHealth"), "size": m.get("size"),
            "weak": [{"kind": w.get("kind"), "what": what(w), "level": w.get("level"), "cond": w.get("condition")} for w in m.get("weaknesses") or []],
            "resist": [{"kind": w.get("kind"), "what": what(w), "cond": w.get("condition")} for w in m.get("resistances") or []],
            "elements": m.get("elements") or [], "ailments": [a.get("name") if isinstance(a, dict) else a for a in m.get("ailments") or []],
            "locations": [x.get("name") for x in m.get("locations") or []], "variants": [v.get("name") for v in m.get("variants") or []],
            "parts": parts, "rewards": rewards, "small": False,
        })
    # small monsters: only in the raw database files
    stages = {}
    for m in raw if isinstance(raw, list) else []:
        for x in m.get("locations") or []:
            stages[x.get("gameId")] = x.get("name")
    for m in load_json(RAW_MONSTERS, []) or []:
        if not isinstance(m, dict) or m.get("kind") != "small":
            continue
        rewards = {}
        for c in m.get("rewards") or []:
            it = items.get(c.get("item_id")) or {}
            name = _en(it.get("names")) or f"Item {c.get('item_id')}"
            rw = rewards.setdefault(name, {"item": name, "rarity": it.get("rarity"), "icon": it.get("icon"), "color": it.get("icon_color"),
                                           "iconId": it.get("icon_id"), "desc": _en(it.get("descriptions")), "conds": []})
            rw["conds"].append({"kind": c.get("kind"), "rank": c.get("rank"), "chance": c.get("chance"), "qty": c.get("amount"), "part": c.get("part")})
        out.append({
            "name": _en(m.get("names")), "fixed": m.get("game_id"), "species": m.get("species"), "description": _en(m.get("descriptions")),
            "features": _en(m.get("features")), "tips": _en(m.get("tips")), "health": m.get("base_health"), "size": None,
            "weak": [], "resist": [], "elements": [], "ailments": [], "variants": [],
            "locations": [stages.get(x) for x in m.get("locations") or [] if stages.get(x)],
            "parts": [{"name": p.get("part"), "health": p.get("base_health"), **(p.get("multipliers") or {})} for p in m.get("parts") or []],
            "rewards": list(rewards.values()), "small": True,
        })
    drops = {}   # item name -> set of (large) monster names that drop it
    for m in out:
        if m["small"]:
            continue
        for r in m["rewards"]:
            drops.setdefault(r["item"], set()).add(m["name"])
    return out, drops


GUIDE, DROPS = load_guide()
VARIANT_PREFIXES = ("alpha ", "tempered ", "arch-tempered ", "frenzied ")
# Story names: what the game calls a monster until the Guild has identified it (first hunt in the main story).
STORY_NAMES = {"the black flame": "Nu Udra", "the white wraith": "Arkveld"}


def species_name(name):
    """Field guide entry a game name belongs to: the game calls a pack leader "Alpha Doshaguma", the guide (and the
    game's own hunt log) files it under "Doshaguma". Names the guide does not know stay as they are."""
    low = str(name or "").lower()
    names = {g["name"].lower(): g["name"] for g in GUIDE if g["name"]}
    if low in names:
        return names[low]
    if low in STORY_NAMES:
        return STORY_NAMES[low]
    for g in GUIDE:
        if any(low == str(v or "").lower() for v in g["variants"]):
            return g["name"]
    for p in VARIANT_PREFIXES:
        if low.startswith(p) and low[len(p):] in names:
            return names[low[len(p):]]
    return name


HIDDEN = "[???]"   # the game's item names for a monster it has not identified yet: "[???] Claw"


def load_item_names():
    return {it.get("game_id"): _en(it.get("names")) for it in load_json(RAW_ITEMS, []) or [] if isinstance(it, dict)}


ITEM_NAMES = load_item_names()


def item_name(name, iid):
    """Real name of a hidden monster material. The database numbers items one higher than the game; that only drifts
    for late event items, so just monster drops are looked up."""
    real = ITEM_NAMES.get(iid + 1) if HIDDEN in name and isinstance(iid, int) else None
    return real if real in DROPS else name


# Creatures (endemic life + fish) for the Endemic Life page, and what each large monster attacks with (Equipment tab).
LIFE_PATH = os.path.join(DATA_DIR, "life.json")
EXTRA_PATH = os.path.join(DATA_DIR, "monster-extra.json")


def load_camps():
    """Locale name -> camps with world positions (from the monster database's locations)."""
    out = {}
    for m in load_json(MHDB_PATH, []) or []:
        for loc in (m.get("locations") or []) if isinstance(m, dict) else []:
            if loc.get("name") in out:
                continue
            out[loc.get("name")] = [{"name": c.get("name"), "risk": c.get("risk"), "x": round(c["position"]["x"], 1), "z": round(c["position"]["z"], 1)}
                                    for c in loc.get("camps") or [] if c.get("position")]
    return out


CAMPS = load_camps()


# ============================================================== smithy data
# Weapons and armour with crafting/upgrade materials from wilds.mhdb.io (data/mhdb-weapons.json, mhdb-armor.json).
WEAPONS_PATH = os.path.join(DATA_DIR, "mhdb-weapons.json")
ARMOR_PATH = os.path.join(DATA_DIR, "mhdb-armor.json")


def _mats(lst):
    out = []
    for m in lst or []:
        it = m.get("item") or {}
        icon = it.get("icon") or {}
        out.append({"item": it.get("name"), "qty": m.get("quantity"), "iconId": icon.get("id"), "color": icon.get("color"), "rarity": it.get("rarity"),
                    "icon": icon.get("kind")})
    return out


def load_smithy():
    weapons, armor = [], []
    for w in load_json(WEAPONS_PATH, []) or []:
        if not isinstance(w, dict):
            continue
        c = w.get("crafting") or {}
        weapons.append({
            "id": w.get("id"), "name": w.get("name"), "kind": w.get("kind"), "rarity": w.get("rarity"),
            "attack": (w.get("damage") or {}).get("display"), "raw": (w.get("damage") or {}).get("raw"), "affinity": w.get("affinity"),
            "element": [{"kind": x.get("kind"), "element": x.get("element") or x.get("status"), "value": (x.get("damage") or {}).get("display"), "raw": (x.get("damage") or {}).get("raw")}
                        for x in w.get("specials") or []],
            "slots": w.get("slots") or [], "defense": w.get("defenseBonus"), "series": (w.get("series") or {}).get("name"),
            "skills": [f"{(x.get('skill') or {}).get('name')} {x.get('level')}" for x in w.get("skills") or []],
            "ammo": sorted({x.get("kind") for x in w.get("ammo") or [] if x.get("kind")}),
            "sharp": w.get("sharpness"), "craftable": c.get("craftable"), "previous": (c.get("previous") or {}).get("name"),
            "branches": [b.get("name") for b in c.get("branches") or []], "craft": _mats(c.get("craftingMaterials")),
            "craftZ": c.get("craftingZennyCost"), "upgrade": _mats(c.get("upgradeMaterials")), "upgradeZ": c.get("upgradeZennyCost"),
        })
    for a in load_json(ARMOR_PATH, []) or []:
        if not isinstance(a, dict):
            continue
        c = a.get("crafting") or {}
        armor.append({
            "id": a.get("id"), "name": a.get("name"), "kind": a.get("kind"), "rank": a.get("rank"), "rarity": a.get("rarity"),
            "defense": (a.get("defense") or {}).get("base"), "defenseMax": (a.get("defense") or {}).get("max"), "res": a.get("resistances"),
            "skills": [f"{(x.get('skill') or {}).get('name')} {x.get('level')}" for x in a.get("skills") or []],
            "sk": [[(x.get("skill") or {}).get("name"), x.get("level"), (x.get("skill") or {}).get("kind")] for x in a.get("skills") or []],
            "slots": a.get("slots") or [], "set": (a.get("armorSet") or {}).get("name"), "craft": _mats(c.get("materials")), "craftZ": c.get("zennyCost"),
        })
    return weapons, armor


WEAPONS, ARMOR = load_smithy()


def load_life():
    """data/life.json + what the material each creature gives is used for (weapons, armour)."""
    out = load_json(LIFE_PATH, []) or []
    for c in out:
        g = c.get("gives")
        c["uses"] = [] if not g else [x["name"] for lst in (WEAPONS, ARMOR) for x in lst
                                      if any(m["item"] == g for m in x.get("craft", []) + x.get("upgrade", []))][:12]
    return out


LIFE = load_life()
LIFE_BY_EM = {em: c for c in LIFE for em in c.get("ems") or []}


# ============================================================== event model
class Timeline:
    """Raw script records -> timeline events, per-minute totals and per-hunt summaries.

    Raw records (one JSON object per line, written by the Lua script):
      boot, hb, hunter, stage, quest_start, quest_end, dealt, taken, cart, kill, move, err
    High-volume records (dealt, taken, move) become per-minute totals and hunt totals,
    not timeline rows.
    """

    def __init__(self, events_dir, archive_dir=None):
        self.dir = events_dir
        self.dirs = [d for d in (archive_dir, events_dir) if d]   # archive first: older events
        self.lock = threading.RLock()
        self.epoch = int(time.time())
        self._reset()

    def _reset(self):
        self.files = {}          # path -> {"offset", "partial"}
        self.events = []         # ids are 1..n, so events[since:] = everything after `since`
        self.session = 0
        self.last_t = None
        self.ver = 0             # bumped on every change to minutes/hunts
        self.minutes = {}        # (session, minute epoch) -> bucket dict
        self.sessions = {}       # id -> {"id", "start", "end", "active": set of minute epochs, "hunter"}
        self.hunts = []          # hunt dicts; index + 1 = hunt id
        self.hunt = None         # hunt in progress
        self.field = None        # kills/damage outside a quest are grouped per session
        self.state = {"hunter": None, "hr": None, "weapon": None, "stage": None, "stageName": None, "base": False,
                      "hp": None, "hpMax": None, "lastRecord": None, "scriptVersion": None, "errors": 0}
        self.best_hit = 0
        self.lifetime = {"dealt": 0, "taken": 0, "hits": 0, "hitsTaken": 0, "foot": 0.0, "mount": 0.0,
                         "carts": 0, "slain": 0, "captured": 0, "small": 0, "quests": 0, "cleared": 0,
                         "failed": 0, "bestHit": 0, "loot": 0}
        self.monsters = {}       # name -> {"slain", "captured", "best", "dealt"}
        self.loot = {}           # item name -> {"id", "n", "field", "reward", "town"}
        self.last_kill = None    # (monster name, time) of the last large kill: carves follow it
        self.huntlog = None      # latest hunt log from the game's save {"ts", "monsters": [...]}
        self.life = None         # latest endemic life + fish counts from the save {"ts", "counts": {name: n}}
        self.catches = []        # catches seen while the dashboard logs: {"ts", "name", "kind", "n", "total", "stage"}
        self.heat = {}           # (session, day, stage code) -> {(ix, iz): [base s, quest s, field s, height * s]}
        self.loc_time = {}       # (session, day, locale name) -> [base min, quest min, field min]
        self.marks = []          # kills and carts with a position
        self.hidden = {}         # hidden item name -> real name, learned from loot (the box has names only)
        self.gear = None         # latest gear record (worn gear, item box, owned gear, zenny)
        self.armor_levels = {}   # armour piece -> upgrade level when last worn (the script reads levels of worn pieces only)
        self.last_quest = None   # (hunt, end time) of the quest that ended last: rewards come after it
        self.rewards_ev = None   # (event, time) of the open quest-rewards row
        self.changed = []        # events changed after they were sent (reward rows that grew)

    # ---------- output helpers
    def _emit(self, t, etype, **data):
        ev = {"id": len(self.events) + 1, "ts": iso(t), "type": etype, "session": self.session}
        ev.update(data)
        self.events.append(ev)
        return ev

    def _bucket(self, t):
        m = int(t // 60 * 60)
        key = (self.session, m)
        b = self.minutes.get(key)
        if not b:
            b = self.minutes[key] = {"s": self.session, "m": m, "dealt": 0, "taken": 0, "hits": 0,
                                     "foot": 0.0, "mount": 0.0, "ver": 0}
        b["ver"] = self.ver
        return b

    def _touch_hunt(self, h):
        if h:
            h["ver"] = self.ver

    def _group(self, t):
        """Hunt in progress, else the field group of this session (created on first use)."""
        if self.hunt:
            return self.hunt
        if not self.field or self.field["session"] != self.session:
            self.field = self._new_hunt(t, None, "Field", kind="field")
        return self.field

    def _new_hunt(self, t, qid, name, kind="quest", targets=None):
        h = {"id": len(self.hunts) + 1, "session": self.session, "kind": kind, "quest": qid, "name": name,
             "start": iso(t), "end": iso(t), "result": None, "stage": self.state["stageName"],
             "weapon": self.state["weapon"], "targets": targets or [], "dealt": 0, "taken": 0, "hits": 0,
             "hitsTaken": 0, "maxHit": 0, "carts": 0, "kills": [], "foot": 0.0, "mount": 0.0,
             "byTarget": {}, "ver": self.ver}
        self.hunts.append(h)
        return h

    def _close_hunt(self, t, result):
        h, self.hunt = self.hunt, None
        if not h:
            return None
        h["end"] = iso(t)
        h["result"] = result
        if not h["targets"] and result == "clear" and h["kills"]:   # script before 0.5.1 had no targets: the kill that ended the quest
            h["targets"] = [h["kills"][-1]["name"]]
        h["secs"] = round(t - time.mktime(time.strptime(h["start"], "%Y-%m-%dT%H:%M:%S")))
        self._touch_hunt(h)
        return h

    # ---------- raw record -> model
    def _record(self, r):
        t = float(r.get("t") or 0)
        e = r.get("e")
        if not t or not e:
            return
        new_session = self.last_t is None or t - self.last_t > SESSION_GAP or (e == "boot" and t - self.last_t > 120)
        if new_session:
            if self.hunt:            # game closed mid-hunt
                self._close_hunt(self.last_t, "closed")
            self.session += 1
            self.sessions[self.session] = {"id": self.session, "start": t, "end": t, "active": set()}
            self._emit(t, "launch", v=r.get("v"))
        self.last_t = max(t, self.last_t or t)
        self.ver += 1
        S, L = self.state, self.lifetime
        ses = self.sessions[self.session]
        ses["end"] = max(ses["end"], t)
        if e not in ("boot", "hb", "err", "diag", "lootdbg", "huntlog", "gear", "pos", "life", "lifedbg"):   # heartbeats only say the game is open, not that you play
            minute = int(t // 60 * 60)
            if minute not in ses["active"]:
                ses["active"].add(minute)
                if S["stageName"]:
                    row = self.loc_time.setdefault((self.session, iso(t)[:10], S["stageName"]), [0, 0, 0])
                    row[0 if S["base"] else 1 if self.hunt else 2] += 1
        ses["hunter"] = S["hunter"]

        if e == "gear":
            self.gear = dict(r, ts=iso(t))
            self.gear.pop("e", None)
            self.gear.pop("t", None)
            self._unhide_gear()
            for a in r.get("armor") or []:
                if isinstance(a, dict) and a.get("name") and a.get("level"):
                    self.armor_levels[a["name"]] = a["level"]
            self.gear["armorLevels"] = dict(self.armor_levels)
            return
        if e == "pos":
            cells = self.heat.setdefault((self.session, iso(t)[:10], str(r.get("st"))), {})
            i = {"b": 0, "q": 1}.get(r.get("m"), 2)
            for c in r.get("c") or []:
                if isinstance(c, list) and len(c) >= 3:
                    cell = cells.setdefault((int(c[0]), int(c[1])), [0.0, 0.0, 0.0, 0.0])
                    cell[i] += c[2]
                    cell[3] += c[2] * (c[3] if len(c) > 3 else 0)
            return
        if e == "life":
            self._life(t, r)
            return
        if e == "huntlog":
            if isinstance(r.get("monsters"), list):
                self.huntlog = {"ts": iso(t), "monsters": r["monsters"]}
            return
        if e in ("boot", "hb", "diag", "lootdbg", "lifedbg"):   # lootdbg: raw item changes for checking; diag: which game reads work, for debugging (kept in the file only)
            if r.get("v"):
                S["scriptVersion"] = r["v"]
            return
        if e == "hunter":
            name, hr, weapon = r.get("name"), r.get("hr"), r.get("weapon")
            if weapon == "INVALID":   # loading screen (script 0.1.0)
                weapon = None
            if name and name != S["hunter"]:
                if S["hunter"]:
                    self._emit(t, "hunter", name=name, prev=S["hunter"])
                S["hunter"] = name
            if hr and S["hr"] and hr > S["hr"]:
                self._emit(t, "hr", hr=hr, prev=S["hr"])
            if hr:
                S["hr"] = hr
            if weapon and weapon != S["weapon"]:
                if S["weapon"]:
                    self._emit(t, "weapon", weapon=weapon, prev=S["weapon"])
                S["weapon"] = weapon
            if r.get("hpMax"):
                S["hpMax"] = r["hpMax"]
            return
        if e == "stage":
            name = r.get("name") or r.get("id")
            if name and not name.strip("?"):   # the game shows ????? until the locale is discovered
                name = STAGE_NAMES.get(r.get("id")) or name
            if not name or name == "INVALID" or r.get("id") == "INVALID":   # loading screen (script 0.1.0)
                return
            S["base"] = bool(r.get("base"))
            if name != S["stageName"]:
                S["stage"], S["stageName"] = r.get("id"), name
                self._emit(t, "stage", stage=r.get("id"), name=name, base=bool(r.get("base")))
            return
        if e == "quest_start":
            if self.hunt:
                self._close_hunt(t, "replaced")
            name = r.get("name") or r.get("id") or "Quest"
            targets = self._targets(r)
            self.hunt = self._new_hunt(t, r.get("id"), name, kind=r.get("kind") or "quest", targets=targets)
            self._emit(t, "quest_start", hunt=self.hunt["id"], name=name, kind=self.hunt["kind"], targets=targets)
            return
        if e == "targets":          # the target monsters loaded after departure: exact names, or one more target
            if self.hunt and r.get("targets"):
                self.hunt["targets"] = self._targets(r)
                self._touch_hunt(self.hunt)
            return
        if e == "quest_end":
            result = r.get("result") or "end"
            h = self._close_hunt(t, result)
            if h:
                self.last_quest = (h, t)
                L["quests"] += 1
                L["cleared"] += result == "clear"
                L["failed"] += result == "fail"
                self._emit(t, "quest_end", hunt=h["id"], name=h["name"], result=result, secs=h["secs"],
                           dealt=h["dealt"], taken=h["taken"], carts=h["carts"], kills=len(h["kills"]))
            return
        if e == "dealt":
            amt = float(r.get("sum") or 0)
            n = int(r.get("n") or 1)
            mx = float(r.get("max") or amt)
            target = em_name(r.get("em"), r.get("to"))
            b = self._bucket(t)
            b["dealt"] += amt
            b["hits"] += n
            g = self._group(t)
            g["dealt"] += amt
            g["hits"] += n
            g["maxHit"] = max(g["maxHit"], mx)
            g["byTarget"][target] = g["byTarget"].get(target, 0) + amt
            g["end"] = iso(t)
            self._touch_hunt(g)
            L["dealt"] += amt
            L["hits"] += n
            mon = self._mon(target)
            mon["dealt"] += amt
            if r.get("large"):
                mon["large"] = True
            if mx > L["bestHit"]:
                prev, L["bestHit"] = L["bestHit"], mx
                if prev:   # the very first hit is not a record worth a row
                    S["lastRecord"] = self._emit(t, "record", amount=round(mx), prev=round(prev), to=target)["id"]
            return
        if e == "taken":
            amt = float(r.get("sum") or 0)
            n = int(r.get("n") or 1)
            mx = float(r.get("max") or amt)
            src = em_name(r.get("em"), r.get("from")) if (r.get("em") or r.get("from")) else None
            b = self._bucket(t)
            b["taken"] += amt
            g = self._group(t)
            g["taken"] += amt
            g["hitsTaken"] += n
            g["end"] = iso(t)
            self._touch_hunt(g)
            L["taken"] += amt
            L["hitsTaken"] += n
            hp_max = r.get("hpMax") or S["hpMax"]
            if r.get("hp") is not None:
                S["hp"] = r["hp"]
            if hp_max:
                S["hpMax"] = hp_max
                if mx >= HURT_SHARE * hp_max:
                    self._emit(t, "hurt", amount=round(mx), share=round(mx / hp_max, 2), src=src)
            return
        if e == "move":
            foot, mount = float(r.get("foot") or 0), float(r.get("mount") or 0)
            b = self._bucket(t)
            b["foot"] += foot
            b["mount"] += mount
            g = self.hunt
            if g:
                g["foot"] += foot
                g["mount"] += mount
                self._touch_hunt(g)
            L["foot"] += foot
            L["mount"] += mount
            return
        if e == "cart":
            g = self._group(t)
            g["carts"] += 1
            self._touch_hunt(g)
            L["carts"] += 1
            self._mark(t, r, "cart", "Cart")
            self._emit(t, "cart", hunt=g["id"], n=g["carts"], src=em_name(r.get("em"), r.get("from")) if (r.get("em") or r.get("from")) else None)
            return
        if e == "kill":
            name = em_name(r.get("em"), r.get("name"))
            how = "capture" if r.get("how") == "capture" else "slay"
            large = r.get("large", True)
            if not large:
                L["small"] += 1
                b = self._bucket(t)
                b["small"] = b.get("small", 0) + 1
                m = self._mon(name)
                m["slain"] += 1
                m["firstTs"] = m.get("firstTs") or iso(t)
                m["lastTs"] = iso(t)
                return
            g = self._group(t)
            g["kills"].append({"name": name, "how": how, "ts": iso(t)})
            self._touch_hunt(g)
            L["captured" if how == "capture" else "slain"] += 1
            mon = self._mon(name)
            mon["large"] = True
            mon["captured" if how == "capture" else "slain"] += 1
            mon["kills"].append({"ts": iso(t), "how": how, "hunt": g["id"], "quest": g["name"] if g["kind"] != "field" else None,
                                 "stage": S["stageName"], "weapon": S["weapon"], "size": r.get("size"), "crown": r.get("crown"),
                                 "variant": name if species_name(name) != name else None})
            self.last_kill = (species_name(name), t)
            self._mark(t, r, how, name)
            self._emit(t, "kill", name=name, how=how, hunt=g["id"], crown=r.get("crown"))
            return
        if e == "loot":
            n = int(r.get("n") or 0)
            if n <= 0:
                return
            name = str(r.get("name") or f"Item {r.get('id')}")[:80]
            real = item_name(name, r.get("id"))
            if real != name and self.hidden.get(name) != real:
                self.hidden[name] = real
                self._unhide_gear()   # the box may have been logged just before
            name = real
            src = r.get("src") if r.get("src") in LOOT_SRC else "field"
            b = self._bucket(t)
            b.setdefault("loot", {}).setdefault(name, [0, 0, 0])[LOOT_SRC.index(src)] += n
            L["loot"] += n
            it = self.loot.setdefault(name, {"id": r.get("id"), "n": 0, "field": 0, "reward": 0, "town": 0})
            it["n"] += n
            it[src] += n
            mname = self._loot_monster(t, name, src)
            if mname:
                m = self._mon(mname)
                ml = m["loot"].setdefault(name, {"n": 0, "field": 0, "reward": 0, "town": 0})
                ml["n"] += n
                ml[src] += n
                m["lootN"] += n
            g = self.hunt
            if src == "reward":
                lq = self.last_quest
                g = lq[0] if lq and t - lq[1] <= REWARD_WINDOW and lq[0]["session"] == self.session else None
            if g:
                g.setdefault("loot", {})
                g["loot"][name] = g["loot"].get(name, 0) + n
                g["lootN"] = g.get("lootN", 0) + n
                ls = g.setdefault("lootSrc", {"field": 0, "reward": 0, "town": 0})
                ls[src] += n
                self._touch_hunt(g)
            if src == "reward":
                re_ev = self.rewards_ev
                if re_ev and t - re_ev[1] <= 60 and re_ev[0]["hunt"] == (g and g["id"]):
                    ev = re_ev[0]
                    ev["items"][name] = ev["items"].get(name, 0) + n
                    ev["n"] += n
                    self.rewards_ev = (ev, t)
                    ev["rev"] = self.ver   # changed in place: clients re-read it via "changed"
                    if ev not in self.changed:
                        self.changed = (self.changed + [ev])[-50:]
                else:
                    ev = self._emit(t, "rewards", hunt=g and g["id"], name=g and g["name"], items={name: n}, n=n)
                    self.rewards_ev = (ev, t)
            return
        if e == "err":
            S["errors"] += 1
            self._emit(t, "err", msg=str(r.get("msg", ""))[:300])
            return

    def _mark(self, t, r, kind, name):
        if r.get("st") and isinstance(r.get("x"), (int, float)) and isinstance(r.get("z"), (int, float)):
            self.marks.append({"t": t, "ts": iso(t), "session": self.session, "st": r["st"], "kind": kind, "name": name, "x": r["x"], "z": r["z"]})

    def _life(self, t, r):
        """Catch counts from the save. The first record is the starting point; later differences are catches."""
        lst = r.get("list") if isinstance(r.get("list"), list) else []   # Lua writes an empty list as {} or null
        counts, kinds = {}, {}
        for x in lst:
            c = LIFE_BY_EM.get(x.get("em"))
            name = c["name"] if c else x.get("name") or x.get("em")
            counts[name] = counts.get(name, 0) + int(x.get("n") or 0)   # two ids can be the same creature
            kinds[name] = c["kind"] if c else "fish" if x.get("src") == "fish" else "net"
        if self.life:
            for name, n in counts.items():
                before = self.life["counts"].get(name, 0)
                if n > before:
                    self.catches.append({"ts": iso(t), "name": name, "kind": kinds[name], "n": n - before, "total": n, "stage": self.state["stageName"]})
                    self._emit(t, "catch", name=name, kind=kinds[name], n=n - before, total=n, first=before == 0)
        self.life = {"ts": iso(t), "counts": counts, "kinds": kinds}

    def heatmap(self, scope):
        """Time per place for a range: session (latest), today, week, all."""
        now = time.time()
        since = {"today": iso(now)[:10], "week": iso(now - 6 * 86400)[:10]}.get(scope, "")

        def ok(session, day):
            return session == self.session if scope == "session" else day >= since
        stages = {}
        for (ses, day, st), cells in self.heat.items():
            if ok(ses, day):
                agg = stages.setdefault(st, {})
                for k, v in cells.items():
                    a = agg.setdefault(k, [0.0, 0.0, 0.0, 0.0])
                    for i in range(4):
                        a[i] += v[i]
        locs = {}
        for (ses, day, name), v in self.loc_time.items():
            if ok(ses, day):
                a = locs.setdefault(name, [0, 0, 0])
                for i in range(3):
                    a[i] += v[i]
        return {"scope": scope, "cell": 4,
                "stages": {st: [[k[0], k[1], round(v[0], 1), round(v[1], 1), round(v[2], 1), round(v[3] / (sum(v[:3]) or 1))] for k, v in c.items()]
                           for st, c in stages.items()},
                "locales": [{"name": n, "base": v[0], "quest": v[1], "field": v[2]} for n, v in sorted(locs.items(), key=lambda x: -sum(x[1]))],
                "marks": [m for m in self.marks if ok(m["session"], m["ts"][:10])],
                "current": self.state["stage"], "any": bool(self.heat), "ver": self.ver}

    def _unhide_gear(self):
        """Real names for hidden materials in the latest item box and pouch."""
        for k in ("box", "pouch"):
            src = (self.gear or {}).get(k)
            if isinstance(src, dict) and any(n in self.hidden for n in src):
                out = {}
                for n, v in src.items():
                    n = self.hidden.get(n, n)
                    out[n] = out.get(n, 0) + v
                self.gear[k] = out

    def _mon(self, name):
        """Monster record: our own counts, kill history and the loot credited to it (field guide).
        Variants (Alpha, Tempered...) share the record of their species."""
        name = species_name(name)
        return self.monsters.setdefault(name, {"slain": 0, "captured": 0, "best": None, "dealt": 0, "large": False,
                                               "kills": [], "quests": 0, "loot": {}, "lootN": 0})

    @staticmethod
    def _targets(r):
        return [em_name(x.get("em"), x.get("name")) if isinstance(x, dict) else str(x) for x in r.get("targets") or []]

    def _loot_monster(self, t, item, src):
        """Which large monster an item came from, or None: its name names the monster (longest match), quest
        rewards of a quest with one large monster, or a pick-up right after a large kill (carving)."""
        low = item.lower()
        best = None
        names = {n for n, m in self.monsters.items() if m["large"]} | {g["name"] for g in GUIDE}
        for name in names:
            if name.lower() in low and (best is None or len(name) > len(best)):
                best = name
        if best:
            return best
        droppers = DROPS.get(item)
        if src == "reward" and self.last_quest:
            h = self.last_quest[0]
            kills = {species_name(k["name"]) for k in h["kills"]} or ({h["targets"][0]} if len(h["targets"]) == 1 else set())
            return next(iter(kills)) if len(kills) == 1 else None
        if src == "field" and self.last_kill and t - self.last_kill[1] <= CARVE_WINDOW:
            # carve/capture reward: only items that monster can drop. After a quest the box also gets supplies (Potion,
            # Ration...), which no monster drops. A monster the guide does not know gets everything.
            if self.last_kill[0] in (droppers or ()) or not any(g["name"] == self.last_kill[0] for g in GUIDE):
                return self.last_kill[0]
        return None

    def _finish_monster_bests(self):
        """Per monster: quests with it as target, and the fastest clear (cleared quests with exactly one large kill)."""
        for m in self.monsters.values():
            m["best"], m["quests"] = None, 0
        big = {g["name"] for g in GUIDE if not g["small"]}   # quests can have small monsters (Piragill...) as target too
        for h in self.hunts:
            for name in {species_name(x) for x in h["targets"]}:
                m = self._mon(name)
                m["large"] = m["large"] or name in big
                m["quests"] += 1
            if h["result"] == "clear" and h.get("secs") and len(h["kills"]) == 1:
                m = self.monsters.get(species_name(h["kills"][0]["name"]))
                if m and (m["best"] is None or h["secs"] < m["best"]):
                    m["best"] = h["secs"]

    def rebuild(self):
        """Re-read everything (after event files were moved), clients reload via the new epoch."""
        with self.lock:
            self.epoch = int(time.time())
            self._reset()
            self.poll()

    def poll(self):
        paths = []
        for i, d in enumerate(self.dirs):
            paths += [(os.path.basename(p), i, p) for p in glob.glob(os.path.join(d, "events-*.jsonl"))]
        paths = [p for _, _, p in sorted(paths)]   # by month, archive before the game's own file
        with self.lock:
            if any(p in self.files and os.path.getsize(p) < self.files[p]["offset"] for p in paths):
                self.epoch = int(time.time())   # a file shrank (replaced): rebuild from scratch
                self._reset()
            changed = False
            for p in paths:
                f = self.files.setdefault(p, {"offset": 0, "partial": b""})
                try:
                    size = os.path.getsize(p)
                except OSError:
                    continue
                if size == f["offset"]:
                    continue
                with open(p, "rb") as fh:
                    fh.seek(f["offset"])
                    chunk = fh.read(size - f["offset"])
                f["offset"] = size
                lines = (f["partial"] + chunk).split(b"\n")
                f["partial"] = lines.pop()
                for raw in lines:
                    raw = raw.strip()
                    if not raw:
                        continue
                    try:
                        rec = json.loads(raw)
                    except ValueError:
                        continue
                    if isinstance(rec, dict):
                        self._record(rec)
                        changed = True
            if changed:
                self._finish_monster_bests()

    def live(self):
        return bool(self.last_t and time.time() - self.last_t < LIVE_GAP and game_running())


# ============================================================ game setup
# Files REFramework puts in (or makes in) the game folder, as glob patterns (top level only). _storage_ holds
# byte-identical copies of the game's own DLLs that REFramework makes at first start. reframework/ is removed
# after our event data is moved to data/events. re2_framework_log.prev.txt = the log of the launch before
# (REFramework renames the old log at every start).
RF_FILES = ["dinput8.dll", "dinput8.dll.tmp", "re2_fw_config.txt", "re2_framework_log*.txt", "ref_ui.ini",
            "reframework_*.txt", "reframework*.log", "reframework_crash*.dmp", "imgui.ini"]
RF_DIRS = ["reframework", "_storage_"]
# Caches the game (shader.cache) and vkd3d-proton (DirectX 12 -> Vulkan) write next to the exe. Not
# REFramework's; deleting them is safe, the next start rebuilds them (the game compiles shaders again, which
# takes a few minutes and can look like a hang on the title screen).
CACHE_FILES = ["shader.cache", "vkd3d-proton.cache", "vkd3d-proton.cache.write"]
RF_ZIP_URL = "https://github.com/praydog/REFramework-nightly/releases/latest/download/REFramework.zip"
SCRIPT_NAME = "mhwilds_timeline.lua"
SETUP_PATH = os.path.join(DATA_DIR, "setup.json")


def steam_launch_options():
    """Launch options of MH Wilds for every Steam account on this PC (read only)."""
    out = []
    for f in glob.glob(os.path.join(STEAM_DIR, "userdata", "*", "config", "localconfig.vdf")):
        text = read_text(f)
        if text is None:
            continue
        app = vget(parse_vdf(text), "UserLocalConfigStore", "Software", "Valve", "Steam", "apps", APP_ID)
        if isinstance(app, dict):
            out.append((app.get("LaunchOptions") or "").strip())
    return out


def proton_tool():
    """Compatibility tool Steam uses for MH Wilds: its own mapping, else the global default."""
    text = read_text(os.path.join(STEAM_DIR, "config", "config.vdf"))
    if text is None:
        return None, None
    mapping = vget(parse_vdf(text), "InstallConfigStore", "Software", "Valve", "Steam", "CompatToolMapping") or {}
    name, default = None, False
    for key in (APP_ID, "0"):
        entry = mapping.get(key)
        if isinstance(entry, dict) and entry.get("name"):
            name, default = entry["name"], key == "0"
            break
    version = None
    for base in (os.path.join(STEAM_DIR, "compatibilitytools.d"), "/usr/share/steam/compatibilitytools.d"):
        v = read_text(os.path.join(base, name or "-", "version"), 200)
        if v:
            version = v.strip().split()[-1]
            break
    return name, {"default": default, "version": version}


def ddmm_hm(iso_ts):
    return f"{iso_ts[8:10]}/{iso_ts[5:7]} {iso_ts[11:16]}" if iso_ts else "?"


def size_of(path):
    if os.path.isfile(path):
        return os.path.getsize(path)
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def script_version(path):
    m = re.search(r'local VERSION = "([^"]+)"', read_text(path, 4000) or "")
    return m.group(1) if m else None


def rf_remnants():
    """REFramework files and folders present in the game folder (top level)."""
    out = []
    for pat in RF_FILES + RF_DIRS:
        for p in sorted(glob.glob(os.path.join(GAME_DIR, pat))):
            if p not in out and os.path.dirname(p) == GAME_DIR:
                out.append(p)
    return out


def cache_files():
    return [os.path.join(GAME_DIR, f) for f in CACHE_FILES if os.path.isfile(os.path.join(GAME_DIR, f))]


def install_reframework():
    """Download the latest official REFramework nightly; put only its dinput8.dll into the game folder."""
    req = urllib.request.Request(RF_ZIP_URL, headers={"User-Agent": "mhwilds-timeline"})
    tmp = os.path.join(DATA_DIR, "REFramework.zip.part")
    os.makedirs(DATA_DIR, exist_ok=True)
    try:
        with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as fh:
            shutil.copyfileobj(r, fh)
        with zipfile.ZipFile(tmp) as z:
            names = {n.lower(): n for n in z.namelist()}
            if "dinput8.dll" not in names:
                raise OSError("the downloaded REFramework.zip has no dinput8.dll at its top level")
            dll = z.read(names["dinput8.dll"])
            rev = z.read(names["reframework_revision.txt"]).decode(errors="replace").strip() \
                if "reframework_revision.txt" in names else ""
    except zipfile.BadZipFile:
        raise OSError("download is not a zip file (GitHub down or rate limited?)")
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    if not dll.startswith(b"MZ") or len(dll) < 1_000_000:
        raise OSError("dinput8.dll in the zip does not look like a Windows DLL")
    dst = os.path.join(GAME_DIR, "dinput8.dll")
    with open(dst + ".tmp", "wb") as fh:
        fh.write(dll)
    os.replace(dst + ".tmp", dst)
    m = re.search(r"[0-9a-f]{7,40}", rev)
    return (m.group(0)[:8] if m else "nightly"), len(dll)


def setup_status():
    g = GAME_DIR
    dll = os.path.join(g, "dinput8.dll")
    log = os.path.join(g, "re2_framework_log.txt")
    head = read_text(log, 400) or ""
    m = re.match(r"\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)", head)
    loaded_at = m.group(1).replace(" ", "T") if m else None
    rev = re.search(r"REFramework \[v([^\]]+)\]", read_text(os.path.join(g, "ref_ui.ini"), 2000) or "")
    installed_script = os.path.join(g, "reframework", "autorun", SCRIPT_NAME)
    tool, tool_info = proton_tool()
    opts = steam_launch_options()
    opt = opts[0] if opts else ""
    has_dll = os.path.exists(dll)
    dll_mtime = iso(os.path.getmtime(dll)) if has_dll else None
    loaded_since_install = bool(has_dll and loaded_at and loaded_at >= dll_mtime[:16])

    # remember the Proton tool REFramework last loaded with (and whether a dinput8 override was set)
    saved = load_json(SETUP_PATH, {})
    if loaded_since_install and (saved.get("loadedAt") or "") < loaded_at:
        saved = {"loadedAt": loaded_at, "tool": tool, "toolVersion": (tool_info or {}).get("version"),
                 "override": "dinput8" in opt}
        save_json(SETUP_PATH, saved)

    o = opt.replace(" ", "")
    if re.search(r"dinput8(\.dll)?=b(?!,)", o) or re.search(r"dinput8(\.dll)?=(\W|$)", o):
        verdict, level = "REFramework is switched off by the launch option (Wine's own dinput8 is forced). Clear the launch option to turn it back on.", "off"
    elif not has_dll:
        verdict, level = "REFramework is not installed, so no launch option is needed.", "none"
    elif "dinput8" in o:
        verdict, level = "A dinput8 launch option is set. It is harmless; with the current Proton it may not be needed (see below).", "set"
    elif saved.get("loadedAt") and saved.get("tool") == tool and not saved.get("override"):
        verdict, level = (f"Not needed: {tool} loaded REFramework without it "
                          f"(last time {ddmm_hm(saved['loadedAt'])}).", "ok")
    elif saved.get("loadedAt") and saved.get("tool") != tool:
        verdict, level = (f"Maybe needed: the game now uses {tool}, but REFramework last loaded with {saved.get('tool')}. "
                          "Start the game; if the REFramework menu (Insert) does not appear, add the launch option below.", "warn")
    else:
        verdict, level = ("Not known yet: start the game once. If the REFramework menu (Insert) appears, "
                          "no launch option is needed.", "unknown")

    files = [{"name": os.path.basename(p) + ("/" if os.path.isdir(p) else ""), "bytes": size_of(p)} for p in rf_remnants()]
    caches = [{"name": os.path.basename(p), "bytes": size_of(p)} for p in cache_files()]
    events_game = sorted(os.path.basename(p) for p in glob.glob(os.path.join(EVENTS_DIR, "events-*.jsonl")))
    events_arch = sorted(os.path.basename(p) for p in glob.glob(os.path.join(ARCHIVE_DIR, "events-*.jsonl")))
    return {
        "gameDir": g, "projectDir": HERE, "platform": "windows" if WINDOWS else "linux", "running": game_running(), "gameFound": os.path.isfile(os.path.join(g, "MonsterHunterWilds.exe")),
        "reframework": {"installed": has_dll, "installedAt": dll_mtime, "version": rev.group(1) if rev else None,
                        "lastLoaded": loaded_at, "loadedSinceInstall": loaded_since_install},
        "script": {"installed": os.path.exists(installed_script), "version": script_version(installed_script),
                   "projectVersion": script_version(os.path.join(HERE, "reframework", "autorun", SCRIPT_NAME))},
        "proton": {"tool": tool, **(tool_info or {})},
        "launchOptions": opt, "launchAccounts": len(opts),
        "verdict": verdict, "level": level, "lastGood": saved or None,
        "guide": {"monsters": len(GUIDE), "updated": iso(os.path.getmtime(MHDB_PATH)) if os.path.exists(MHDB_PATH) else None},
        "files": files, "caches": caches, "events": {"game": events_game, "archive": events_arch, "archiveDir": ARCHIVE_DIR},
    }


def archive_events():
    """Move the script's event files out of the game folder into data/events (append if the month exists)."""
    moved = []
    os.makedirs(ARCHIVE_DIR, exist_ok=True)
    for src in sorted(glob.glob(os.path.join(EVENTS_DIR, "events-*.jsonl"))):
        dst = os.path.join(ARCHIVE_DIR, os.path.basename(src))
        with open(src, "rb") as fh:
            data = fh.read()
        if data and not data.endswith(b"\n"):
            data += b"\n"
        with open(dst, "ab") as fh:
            fh.write(data)
        os.remove(src)
        moved.append(os.path.basename(src))
    return moved


def fetch_module():
    import importlib.util   # loaded by path: python -I does not put this folder on sys.path
    spec = importlib.util.spec_from_file_location("fetch_assets", os.path.join(HERE, "fetch_assets.py"))
    fa = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fa)
    return fa


def reload_data():
    """Use the database files again after a download."""
    global GUIDE, DROPS, ITEM_NAMES, WEAPONS, ARMOR, LIFE, LIFE_BY_EM, CAMPS
    GUIDE, DROPS = load_guide()
    ITEM_NAMES = load_item_names()
    WEAPONS, ARMOR = load_smithy()
    LIFE = load_life()
    LIFE_BY_EM = {em: c for c in LIFE for em in c.get("ems") or []}
    CAMPS = load_camps()


def first_start():
    """The monster database is not part of the program: download it when it is missing."""
    fa = fetch_module()
    if all(os.path.exists(p) for p, _ in fa.data_files()):
        return
    print("First start: downloading the monster database (about 10 MB)...")
    problems = fa.fetch_data()
    reload_data()
    print("Done." if not problems else "Not complete, the field guide stays limited. Try again: Game setup -> Download game art.\n  " + "\n  ".join(problems))


def setup_action(action, tl):
    g = GAME_DIR
    autorun = os.path.join(g, "reframework", "autorun")
    if action == "install-script":
        os.makedirs(autorun, exist_ok=True)
        shutil.copy2(os.path.join(HERE, "reframework", "autorun", SCRIPT_NAME), os.path.join(autorun, SCRIPT_NAME))
        return {"ok": True, "done": [f"Installed {SCRIPT_NAME} (takes effect at the next game start)"]}
    if action == "remove-script":
        p = os.path.join(autorun, SCRIPT_NAME)
        if os.path.exists(p):
            os.remove(p)
        return {"ok": True, "done": [f"Removed {SCRIPT_NAME}; REFramework itself stays (takes effect at the next game start)"]}
    if action == "fetch-assets":
        summary, problems = fetch_module().run()
        reload_data()
        return {"ok": True, "done": ["Downloaded: " + summary] + problems[:8]}
    if action == "update-guide":
        req = urllib.request.Request(MHDB_URL, headers={"User-Agent": "mhwilds-timeline"})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = json.loads(r.read())
        if not isinstance(data, list) or not data or not all(isinstance(m, dict) and m.get("name") for m in data):
            return {"ok": False, "error": "unexpected answer from wilds.mhdb.io"}
        save_json(MHDB_PATH, data)
        for url, path in (("https://wilds.mhdb.io/en/weapons", WEAPONS_PATH), ("https://wilds.mhdb.io/en/armor", ARMOR_PATH)):
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "mhwilds-timeline"}), timeout=90) as r:
                d = json.loads(r.read())
            if isinstance(d, list) and d:
                save_json(path, d)
        reload_data()
        return {"ok": True, "done": [f"Monster data updated: {len(GUIDE)} monsters, {len(WEAPONS)} weapons, {len(ARMOR)} armour pieces from wilds.mhdb.io"]}
    if action in ("install-reframework", "remove-reframework", "reset-caches"):
        if game_running():
            return {"ok": False, "error": "Close the game first (also wait until Steam shows it as stopped)."}
        if not os.path.isfile(os.path.join(g, "MonsterHunterWilds.exe")):
            return {"ok": False, "error": f"Game not found in {g}"}
    if action == "install-reframework":
        had = os.path.exists(os.path.join(g, "dinput8.dll"))
        rev, size = install_reframework()
        os.makedirs(autorun, exist_ok=True)
        shutil.copy2(os.path.join(HERE, "reframework", "autorun", SCRIPT_NAME), os.path.join(autorun, SCRIPT_NAME))
        return {"ok": True, "done": [f"{'Updated' if had else 'Installed'} REFramework {rev} (dinput8.dll, {size // 1000} kB) from the official nightly",
                                     f"Installed {SCRIPT_NAME} {script_version(os.path.join(autorun, SCRIPT_NAME)) or ''}".rstrip(),
                                     "Start the game: the first start with REFramework takes longer (it copies the game's DLLs into _storage_)."]}
    if action == "remove-reframework":
        done = []
        moved = archive_events()
        if moved:
            done.append(f"Moved recorded hunts ({', '.join(moved)}) to {ARCHIVE_DIR}")
        root = os.path.realpath(g) + os.sep
        for p in rf_remnants():
            name = os.path.basename(p)
            if not os.path.realpath(p).startswith(root):
                done.append(f"Skipped {name} (points outside the game folder)")
            elif os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p)
                done.append(f"Deleted {name}/")
            else:
                os.remove(p)
                done.append(f"Deleted {name}")
        tl.rebuild()
        left = [os.path.basename(p) for p in rf_remnants()]
        if left:
            return {"ok": False, "error": "Still there: " + ", ".join(left), "done": done}
        done.append("No REFramework files left in the game folder")
        return {"ok": True, "done": done}
    if action == "reset-caches":
        done = []
        for p in cache_files():
            os.remove(p)
            done.append(f"Deleted {os.path.basename(p)}")
        if done:
            done.append("The next start compiles shaders again; give the title screen a few minutes.")
        return {"ok": True, "done": done or ["No caches to delete"]}
    return {"ok": False, "error": "unknown action"}


# ==================================================================== server
def make_handler(tl, web_dir):
    class Handler(SimpleHTTPRequestHandler):
        # fixed types: on Windows Python asks the registry, where another program may have made .js text/plain
        extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                          ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
                          ".jpg": "image/jpeg", ".woff2": "font/woff2"}

        def __init__(self, *a, **kw):
            super().__init__(*a, directory=web_dir, **kw)

        def log_message(self, *a):
            pass

        def _json(self, obj, code=200):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def end_headers(self):
            if not self.path.startswith("/api/"):
                self.send_header("Cache-Control", "no-cache")
            super().end_headers()

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/api/events":
                return self._events(parse_qs(u.query))
            if u.path == "/api/setup":
                return self._json(setup_status())
            if u.path == "/api/smithy":
                kind = (parse_qs(u.query).get("kind") or [""])[0]
                with tl.lock:
                    return self._json({"weapons": [w for w in WEAPONS if not kind or w["kind"] == kind], "armor": ARMOR,
                                       "gear": tl.gear, "loot": tl.loot, "hunter": {"weapon": tl.state.get("weapon"), "hr": tl.state.get("hr")}})
            if u.path == "/api/life":
                with tl.lock:
                    return self._json({"life": LIFE, "caught": tl.life, "catches": tl.catches, "box": {k: (tl.gear or {}).get(k) or {} for k in ("box", "pouch")}})
            if u.path == "/api/heat":
                with tl.lock:
                    return self._json(dict(tl.heatmap((parse_qs(u.query).get("scope") or ["all"])[0]), camps=CAMPS))
            if u.path == "/api/guide":
                with tl.lock:
                    return self._json({"guide": GUIDE, "extra": load_json(EXTRA_PATH, {}), "huntlog": tl.huntlog, "source": "wilds.mhdb.io",
                                       "assets": load_json(ASSET_MANIFEST, {}),
                                       "updated": iso(os.path.getmtime(MHDB_PATH)) if os.path.exists(MHDB_PATH) else None})
            return super().do_GET()

        def do_POST(self):
            path = urlparse(self.path).path
            # custom header: a browser only sends it from this page itself (other sites would need CORS)
            if self.headers.get("X-MHW") != "1":
                return self._json({"error": "forbidden"}, 403)
            if path == "/api/quit":
                self._json({"ok": True})
                print("Quit requested from the page; shutting down.")
                threading.Timer(0.3, lambda: os._exit(0)).start()
                return
            if path == "/api/setup":
                length = int(self.headers.get("Content-Length") or 0)
                try:
                    body = json.loads(self.rfile.read(min(length, 10000)) or b"{}")
                except ValueError:
                    return self._json({"error": "bad json"}, 400)
                try:
                    res = setup_action(str(body.get("action")), tl)
                except (OSError, ValueError) as e:
                    res = {"ok": False, "error": str(e)}
                print("Setup", body.get("action"), "->", res)
                return self._json(res, 200 if res.get("ok") else 409)
            return self._json({"error": "not found"}, 404)

        def _events(self, q):
            since = int(q.get("since", ["0"])[0] or 0)
            epoch = int(q.get("epoch", ["0"])[0] or 0)
            ver = int(q.get("ver", ["-1"])[0] or -1)
            with tl.lock:
                reset = epoch != tl.epoch
                if reset:
                    since, ver = 0, -1
                payload = {
                    "epoch": tl.epoch, "reset": reset, "ver": tl.ver,
                    "events": tl.events[since:],
                    "minutes": [b for b in tl.minutes.values() if b["ver"] > ver],
                    "hunts": [h for h in tl.hunts if h["ver"] > ver],
                    "huntLive": tl.hunt["id"] if tl.hunt else None,
                    "lifetime": dict(tl.lifetime),
                    "monsters": tl.monsters,
                    "loot": tl.loot,
                    "changed": [] if reset else [x for x in tl.changed if x.get("rev", 0) > ver and x["id"] <= since],
                    "sessions": [{"id": x["id"], "start": iso(x["start"]), "end": iso(x["end"]), "hunter": x.get("hunter"),
                                  "active": sorted(x["active"])} for x in tl.sessions.values()],
                    "state": dict(tl.state, running=game_running(), live=tl.live(),
                                  lastEvent=iso(tl.last_t) if tl.last_t else None, session=tl.session,
                                  serverTime=iso(time.time()), eventsDir=tl.dir,
                                  scriptInstalled=os.path.exists(os.path.join(GAME_DIR, "reframework", "autorun", "mhwilds_timeline.lua")),
                                  reframework=os.path.exists(os.path.join(GAME_DIR, "dinput8.dll")), projectDir=HERE,
                                  huntlogTs=(tl.huntlog or {}).get("ts"),
                                  platform="windows" if WINDOWS else "linux"),
                }
                body = json.loads(json.dumps(payload))
            self._json(body)

    return Handler


class Server(ThreadingHTTPServer):
    # Windows: "reuse address" would let a second copy share the port with the first one
    allow_reuse_address = not WINDOWS


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--host", default="127.0.0.1", help="0.0.0.0 makes it reachable from other devices")
    ap.add_argument("--port", type=int, default=8643)
    ap.add_argument("--events", default=EVENTS_DIR, help="folder with the script's events-*.jsonl files")
    ap.add_argument("--interval", type=float, default=1.0, help="poll interval in seconds")
    ap.add_argument("--open", action="store_true", help="open the page in the browser")
    ap.add_argument("--pretend-running", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()
    global PRETEND_RUNNING
    PRETEND_RUNNING = args.pretend_running

    first_start()
    tl = Timeline(args.events, ARCHIVE_DIR if args.events == EVENTS_DIR else None)
    t0 = time.time()
    tl.poll()
    print(f"Read {len(tl.events)} events, {len(tl.hunts)} hunts from {args.events} in {time.time() - t0:.2f}s")

    def follow():
        while True:
            time.sleep(args.interval)
            try:
                tl.poll()
            except Exception as e:  # keep following even if one read fails
                print("poll error:", e)

    threading.Thread(target=follow, daemon=True).start()
    url = f"http://127.0.0.1:{args.port}"
    signal.signal(signal.SIGTERM, lambda *_: os._exit(0))
    try:
        srv = Server((args.host, args.port), make_handler(tl, os.path.join(HERE, "web")))
    except OSError as e:
        if e.errno == errno.EADDRINUSE:   # the dashboard is already running (e.g. started at login); run.sh still opens the page
            print(f"Port {args.port} is in use: the timeline server is already running. Opening the page is enough.")
            if args.open:
                webbrowser.open(url)
            return
        if WINDOWS and e.errno == errno.EACCES:   # port range reserved by Windows (Hyper-V, WSL)
            raise SystemExit(f"Windows does not allow port {args.port}. Start with another one, for example: --port 8765")
        raise
    print(f"Timeline at http://{args.host}:{args.port}")
    if args.open:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

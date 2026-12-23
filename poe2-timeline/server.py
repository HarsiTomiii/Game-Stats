#!/usr/bin/env python3
"""PoE2 live timeline: follows the game's Client.txt, config, input devices and an imported
Path of Building code, and serves a dashboard that refreshes itself.

Standard library only. Run:  python3 server.py   then open http://127.0.0.1:8642
"""
import argparse
import base64
import json
import os
import re
import select
import signal
import sqlite3
import struct
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zlib
from collections import deque
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(HERE, "data")
APP_ID = "2694490"


def find_library():
    """Steam library folder that has PoE2 installed (POE2_LIBRARY overrides), else Steam's own folder."""
    if os.environ.get("POE2_LIBRARY"):
        return os.path.expanduser(os.environ["POE2_LIBRARY"])
    roots = [os.path.expanduser(p) for p in ("~/.local/share/Steam", "~/.steam/steam", "~/.var/app/com.valvesoftware.Steam/.local/share/Steam")]
    libs = []
    for root in roots:
        try:
            with open(os.path.join(root, "steamapps", "libraryfolders.vdf"), encoding="utf-8", errors="replace") as fh:
                libs += [root] + re.findall(r'"path"\s+"([^"]+)"', fh.read())
        except OSError:
            pass
    for lib in libs:
        if os.path.exists(os.path.join(lib, "steamapps", f"appmanifest_{APP_ID}.acf")):
            return lib
    return libs[0] if libs else roots[0]


LIBRARY = find_library()
GAME_DIR = os.path.join(LIBRARY, "steamapps", "common", "Path of Exile 2")
PREFIX_DOCS = os.path.join(LIBRARY, "steamapps", "compatdata", APP_ID, "pfx", "drive_c",
                           "users", "steamuser", "Documents", "My Games", "Path of Exile 2")
REPOE = "https://repoe-fork.github.io/poe2/"
WIKI_API = "https://www.poe2wiki.net/api.php"
UA = "poe2-timeline-local/1.0 (personal stats page)"


def http_get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(obj, fh)
    os.replace(tmp, path)


def load_json(path, default):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


# ============================================================ game data (RePoE)
class GameData:
    """Item/gem/area lookups from the community RePoE export, cached in data/repoe."""

    FILES = ("base_items", "uniques", "skill_gems", "world_areas")

    def __init__(self):
        self.dir = os.path.join(DATA_DIR, "repoe")
        self.ready = False
        self.bases, self.uniques, self.gems, self.areas = {}, {}, {}, {}
        self.base_names = []
        self.skill_ids = {}      # "ShadowAssaultPlayer" -> "Shadow Assault"
        self.skill_list = []     # active + spirit gems for the naming dialog

    def load(self):
        os.makedirs(self.dir, exist_ok=True)
        raw = {}
        for name in self.FILES:
            path = os.path.join(self.dir, name + ".json")
            stale = not os.path.exists(path) or time.time() - os.path.getmtime(path) > 7 * 86400
            if stale:
                try:
                    data = http_get(f"{REPOE}{name}.min.json", timeout=120)
                    json.loads(data)
                    with open(path, "wb") as fh:
                        fh.write(data)
                except Exception as e:
                    print(f"RePoE {name}: download failed ({e}); using cache if any")
            raw[name] = load_json(path, {})
        for v in raw["base_items"].values():
            vi = v.get("visual_identity") or {}
            if v.get("name") and vi.get("dds_file") and v.get("release_state") != "unreleased":
                self.bases.setdefault(v["name"], {"icon": vi["dds_file"], "cls": v.get("item_class")})
        for v in raw["uniques"].values():
            vi = v.get("visual_identity") or {}
            if v.get("name") and vi.get("dds_file"):
                self.uniques.setdefault(v["name"], vi["dds_file"])
        for v in raw["skill_gems"].values():
            bi = v.get("base_item") or {}
            if bi.get("display_name") and v.get("icon_dds_file"):
                self.gems.setdefault(bi["display_name"].lower(), {"icon": v["icon_dds_file"], "type": v.get("gem_type")})
            if bi.get("display_name") and v.get("gem_type") in ("active", "spirit") and bi.get("release_state") != "unreleased":
                for sid in v.get("grants_skills") or []:
                    self.skill_ids.setdefault(sid, bi["display_name"])
                if v.get("icon_dds_file"):
                    self.skill_list.append({"name": bi["display_name"], "icon": self.art(v["icon_dds_file"]), "type": v["gem_type"]})
        self.skill_list = sorted({g["name"]: g for g in self.skill_list}.values(), key=lambda g: g["name"])
        for k, v in raw["world_areas"].items():
            self.areas[v.get("id", k)] = {"name": v.get("name"), "act": v.get("act"), "town": v.get("is_town"),
                                          "bosses": [monster_name(b) for b in v.get("bosses") or []]}
        self.base_names = sorted(self.bases, key=len, reverse=True)
        self.ready = True
        print(f"Game data: {len(self.bases)} bases, {len(self.uniques)} uniques, {len(self.gems)} gems, {len(self.areas)} areas")

    @staticmethod
    def art(dds):
        return "/art/" + re.sub(r"\.dds$", ".webp", dds) if dds else None

    def item_icon(self, rarity, name, base):
        if rarity == "UNIQUE" and name in self.uniques:
            return self.art(self.uniques[name])
        for candidate in (base, name):
            if candidate in self.bases:
                return self.art(self.bases[candidate]["icon"])
        text = f"{name} {base}"
        for b in self.base_names:            # magic items: "Glinting Leather Vest of the Fox"
            if b in text:
                return self.art(self.bases[b]["icon"])
        return None

    def gem(self, name):
        g = self.gems.get((name or "").lower())
        return (self.art(g["icon"]), g["type"]) if g else (None, None)


def monster_name(path):
    """'Metadata/Monsters/Quadrilla/QuadrillaBoss' -> 'Quadrilla Boss'."""
    last = path.rstrip("_/").split("/")[-1]
    last = re.sub(r"(Superunique|_?\d+[A-Za-z]?)$", "", last)
    return re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", last).strip()


GAME = GameData()

# ============================================================ HA light effects
class HaNotifier:
    """Posts {"event": level_up|death|resurrect, ...} to a Home Assistant webhook (local only)."""

    def __init__(self, url):
        self.url = url
        self.dead = False
        self.last = None   # {"event", "ts", "ok", "error"}

    def send(self, event, **data):
        if not self.url:
            return
        body = json.dumps({"event": event, **data}).encode()

        def post():
            rec = {"event": event, "ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "ok": False}
            try:
                req = urllib.request.Request(self.url, data=body, method="POST",
                                             headers={"Content-Type": "application/json", "User-Agent": UA})
                with urllib.request.urlopen(req, timeout=5) as r:
                    rec["ok"] = 200 <= r.status < 300
            except Exception as e:
                rec["error"] = str(e)[:120]
            self.last = rec
            print(f"HA webhook {event}: {'ok' if rec['ok'] else rec.get('error')}")
        threading.Thread(target=post, daemon=True).start()

    def on_event(self, ev, tl):
        t = ev["type"]
        if t == "level" and not ev.get("other"):
            self.send("level_up", character=ev["char"], level=ev["level"])
        elif t == "death" and (tl.current_char is None or ev["char"] == tl.current_char):
            self.dead = True
            self.send("death", character=ev["char"], area=(tl.current_area or {}).get("name"))
        elif t in ("zone", "launch") and self.dead:
            self.dead = False
            self.send("resurrect", area=ev.get("name"))

    def check_closed(self):
        if self.dead and not game_running():
            self.dead = False
            self.send("resurrect", reason="game closed")


# ================================================================ log parsing
LINE_RE = re.compile(r"^(\d{4})/(\d\d)/(\d\d) (\d\d:\d\d:\d\d) (?:\d+ [0-9a-f]+ \[\w+ Client \d+\] )?(.*)$")
OPEN_RE = re.compile(r"^\*{5} LOG FILE OPENING \*{5}$")
GEN_RE = re.compile(r'^Generating level (\d+) area "([^"]+)"')
LOAD_RE = re.compile(r"^\[LOADING SCREEN\] \((.*)\) Duration = ([\d.]+) seconds")
SCENE_RE = re.compile(r"^\[SCENE\] Set Source \[(.*)\]$")
LEVEL_RE = re.compile(r"^: (\S+) \(([^)]+)\) is now level (\d+)$")
SLAIN_RE = re.compile(r"^: (\S+) has been slain\.$")
PASSIVE_RE = re.compile(r"^Successfully allocated passive skill id: ([^,]+), name: (.*)$")
UNALLOC_RE = re.compile(r"^Successfully unallocated passive skill id: ([^,]+), name: (.*)$")
KILLS_RE = re.compile(r"^: You have killed ([\d,.\s]+) monsters?\.?$")   # reply to the /kills chat command
POINTS_RE = re.compile(r"^: You have received (.+?Points?)\.?$")
LOGIN_RE = re.compile(r"^Async connecting to (\S+)")
FOCUS_RE = re.compile(r"^\[WINDOW\] (Lost|Gained) focus")
WHISPER_RE = re.compile(r"^@(From|To) ([^:]+): (.*)$")
PARTY_RE = re.compile(r"^([%&])([^:]+): (.*)$")
SYSTEM_RE = re.compile(r"^: (.+)$")
NPC_RE = re.compile(r"^([A-Z][A-Za-z ,'\-<>{}/]{1,48}): (.+)$")
MONSTER_RE = re.compile(r"Metadata/Monsters/([A-Za-z0-9_/]+)")
PLAYER_SKILL_RE = re.compile(r"\b([A-Z][A-Za-z]+Player)\b")
NOT_ENEMY = re.compile(r"Clone|Companion|/NPC/|Minion|Totem|Decoy|Illusion|Shade|Friend|Ally", re.I)
NPC_EXCLUDE = ("Tile hash", "Doodad hash", "Connecting to instance server", "Enumerated",
               "Freeze actions", "Successfully", "Client-Safe", "Connect time", "Got Instance",
               "User agent", "Loaded", "Init", "Min Image", "SwapChain", "Skill ", "Attempted",
               "No NPC", "Failed to", "Atlas input")
TAG_RE = re.compile(r"<[^>]*>|[{}]")
TOWN_HINTS = ("town", "Hideout", "IncursionHub")
CLUE_BEFORE, CLUE_AFTER, VOICE_BEFORE = 30, 3, 60


def act_of(area_id):
    if re.match(r"^P\d", area_id):
        return "Interlude"
    a = GAME.areas.get(area_id)
    if a and a.get("act"):
        return "Endgame" if a["act"] >= 10 else f"Act {a['act']}"
    m = re.match(r"^G(\d)_", area_id)
    if m:
        return f"Act {m.group(1)}"
    if area_id.startswith("Map") or "Endgame" in area_id:
        return "Endgame"
    return ""


def to_epoch(ts):
    return time.mktime(time.strptime(ts, "%Y-%m-%dT%H:%M:%S"))


class Timeline:
    """Parsed events from Client.txt, followed as the file grows."""

    def __init__(self, log_path):
        self.log_path = log_path
        self.lock = threading.RLock()
        self.epoch = int(time.time())
        self.listener = None      # called for events parsed after start-up (not history)
        self._reset()

    def _reset(self):
        self.events = []          # ids are 1..n, so events[since:] = everything after `since`
        self.offset = 0
        self.partial = b""
        self.session = 0
        self.pending_zone = None
        self.focus = None
        self.last_line_ts = None
        self.chars = {}           # own characters only: name -> {"cls", "level"}
        self.current_char = None
        self.own = set()          # names confirmed as the player's own characters
        self.switch_ok = True     # a launch or login since the last own level-up: a new character is possible
        self.pending_level = None # level-up of an unknown name, waiting for a passive allocation to confirm it
        self.changed = {}         # event id -> time it was changed after being emitted (sent to clients again)
        self.current_zone_id = None
        self.current_area = None
        self.monsters = deque(maxlen=80)   # (epoch, name) mentions for death clues
        self.voices = deque(maxlen=40)     # (epoch, speaker) NPC lines outside towns
        self.open_deaths = []              # deaths still collecting clues for CLUE_AFTER seconds
        self.seen_skills = {}              # gem name -> {"count", "last"} from skill ids in the log
        self.last_kills = None             # previous /kills reading: {"total", "ts", "session"}

    def _emit(self, ts, etype, **data):
        ev = {"id": len(self.events) + 1, "ts": ts, "type": etype, "session": self.session}
        ev.update(data)
        self.events.append(ev)
        if self.listener:
            try:
                self.listener(ev, self)
            except Exception as e:
                print("listener error:", e)
        return ev

    def _own_level(self, name, cls, level):
        self.own.add(name)
        self.chars[name] = {"cls": cls, "level": level}
        self.current_char = name
        self.switch_ok = False
        self.pending_level = None

    def _confirm_pending(self, now):
        ev, self.pending_level = self.pending_level, None
        if now - to_epoch(ev["ts"]) > 900:
            return
        self._own_level(ev["char"], ev["cls"], ev["level"])
        for e in self.events[ev["id"] - 1:]:      # its level-up and any death since then were marked as someone else's
            if e.get("other") and e.get("char") == ev["char"]:
                del e["other"]
                self.changed[e["id"]] = time.time()

    def _flush_zone(self, name=None, load=None):
        z, self.pending_zone = self.pending_zone, None
        if not z:
            return
        area_id = z["area"]
        info = GAME.areas.get(area_id) or {}
        town = info.get("town") if info.get("town") is not None else any(h in area_id for h in TOWN_HINTS)
        ev = self._emit(z["ts"], "zone", area=area_id, name=name or z.get("scene") or info.get("name") or area_id,
                        areaLevel=z["level"], act=act_of(area_id), town=bool(town), load=load,
                        bosses=info.get("bosses") or [])
        self.current_zone_id = ev["id"]
        self.current_area = ev
        self.monsters.clear()
        self.voices.clear()

    def _death_clues(self, ev, now):
        before = sorted({n for t, n in self.monsters if now - CLUE_BEFORE <= t <= now})
        voices = sorted({n for t, n in self.voices if now - VOICE_BEFORE <= t <= now})
        z = self.current_area or {}
        ev["killer"] = {"monsters": before, "voices": voices, "bosses": list(z.get("bosses") or []),
                        "area": z.get("name"), "areaLevel": z.get("areaLevel")}

    def _parse_line(self, raw):
        m = LINE_RE.match(raw)
        if not m:
            return
        y, mo, d, hms, msg = m.groups()
        ts = f"{y}-{mo}-{d}T{hms}"
        self.last_line_ts = ts
        msg = msg.rstrip()
        now = to_epoch(ts)

        # monster mentions anywhere (warnings included) are the only hint of what is around you
        if "Metadata/Monsters/" in msg:
            for path in MONSTER_RE.findall(msg):
                if not NOT_ENEMY.search(path):
                    name = monster_name(path)
                    self.monsters.append((now, name))
                    for dev in self.open_deaths:
                        if name not in dev["killer"]["monsters"]:
                            dev["killer"]["monsters"].append(name)
        if self.open_deaths:
            self.open_deaths = [d for d in self.open_deaths if now - to_epoch(d["ts"]) <= CLUE_AFTER]
        if "Player" in msg:
            for sid in PLAYER_SKILL_RE.findall(msg):
                name = GAME.skill_ids.get(sid)
                if name:
                    s = self.seen_skills.setdefault(name, {"count": 0, "last": ts})
                    s["count"] += 1
                    s["last"] = ts

        if OPEN_RE.match(msg):
            self._flush_zone()
            self.session += 1
            self.focus = None
            self.current_zone_id = None
            self.current_area = None
            self.switch_ok = True
            self._emit(ts, "launch")
            return
        if g := GEN_RE.match(msg):
            self._flush_zone()
            self.pending_zone = {"ts": ts, "level": int(g.group(1)), "area": g.group(2)}
            return
        if s := SCENE_RE.match(msg):
            name = s.group(1)
            if self.pending_zone and name not in ("(null)", "(unknown)") and not name.startswith("Act "):
                self.pending_zone.setdefault("scene", name)
            return
        if l := LOAD_RE.match(msg):
            if self.pending_zone:
                self._flush_zone(name=l.group(1), load=float(l.group(2)))
            return
        if f := FOCUS_RE.match(msg):
            self.focus = f.group(1) == "Gained"
            self._emit(ts, "focus", on=self.focus)
            return
        if lg := LOGIN_RE.match(msg):
            self.switch_ok = True
            self._emit(ts, "login", server=lg.group(1))
            return
        if lv := LEVEL_RE.match(msg):
            # The log also announces level-ups of party members and players nearby, in the same format.
            # A known own name (or the very first name seen) counts at once; an unknown one only after a
            # launch/login (a character switch) and once a passive point is allocated within 15 minutes.
            name, cls, level = lv.group(1), lv.group(2), int(lv.group(3))
            if name in self.own or not self.own:
                self._own_level(name, cls, level)
                self._emit(ts, "level", char=name, cls=cls, level=level)
            else:
                ev = self._emit(ts, "level", char=name, cls=cls, level=level, other=True)
                if self.switch_ok:
                    self.pending_level = ev
            return
        if sl := SLAIN_RE.match(msg):
            name = sl.group(1)
            extra = {"other": True} if self.own and name not in self.own else {}
            ev = self._emit(ts, "death", char=name, **extra)
            self._death_clues(ev, now)
            self.open_deaths.append(ev)
            return
        if p := PASSIVE_RE.match(msg):
            if self.pending_level:
                self._confirm_pending(now)
            self._emit(ts, "passive", node=p.group(1), name=p.group(2), asc=p.group(1).startswith("Ascendancy"))
            return
        if p := UNALLOC_RE.match(msg):
            self._emit(ts, "refund", node=p.group(1), name=p.group(2))
            return
        if k := KILLS_RE.match(msg):
            total = int(re.sub(r"\D", "", k.group(1)))
            prev = self.last_kills
            if prev and prev["total"] > total:
                prev = None              # count went down (other character?): no gain to show
            self._emit(ts, "kills", total=total, char=self.current_char,
                       prev=dict(prev) if prev else None, gained=total - prev["total"] if prev else None)
            self.last_kills = {"total": total, "ts": ts, "session": self.session}
            return
        if pt := POINTS_RE.match(msg):
            self._emit(ts, "reward", text=f"Received {pt.group(1)}")
            return
        if w := WHISPER_RE.match(msg):
            self._emit(ts, "whisper", dir=w.group(1).lower(), who=w.group(2).strip(), text=w.group(3))
            return
        if pc := PARTY_RE.match(msg):
            self._emit(ts, "party" if pc.group(1) == "%" else "guild", who=pc.group(2).strip(), text=pc.group(3))
            return
        if msg.startswith(("#", "$")):
            return  # global / trade chat: too noisy for a timeline
        if sy := SYSTEM_RE.match(msg):
            text = sy.group(1).strip()
            if text == "Trade accepted.":
                self._emit(ts, "trade", text=text)
            elif text.startswith("Failed to apply item"):
                self._emit(ts, "craft", text=text.replace("Failed to apply item: ", ""))
            else:
                self._emit(ts, "system", text=text)
            return
        if msg.startswith("[") or msg.startswith(NPC_EXCLUDE):
            return
        if n := NPC_RE.match(msg):
            who, text = TAG_RE.sub("", n.group(1)), TAG_RE.sub("", n.group(2))
            if who in ("File Not Found", "INVALID CLIENTSTRING"):
                return
            if who.startswith(("Achivement", "Achievement")):
                self._emit(ts, "system", text=f"Achievement: {text}")
                return
            if self.current_area and not self.current_area.get("town"):
                self.voices.append((now, who))
            self._emit(ts, "npc", who=who, text=text)

    def poll(self):
        try:
            size = os.path.getsize(self.log_path)
        except OSError:
            return
        with self.lock:
            if size < self.offset:           # log truncated or replaced: start over
                self.epoch = int(time.time())
                self._reset()
            if size == self.offset:
                return
            with open(self.log_path, "rb") as fh:
                fh.seek(self.offset)
                chunk = fh.read(size - self.offset)
            self.offset = size
            lines = (self.partial + chunk).split(b"\n")
            self.partial = lines.pop()       # unfinished last line: completed next poll
            for raw in lines:
                self._parse_line(raw.decode("utf-8", "replace").rstrip("\r"))


# ================================================================ game config
_cfg_cache = {"mtime": None, "data": {}}

ACTION_LABELS = {
    "use_dodge_roll": "Dodge roll", "use_dodge_roll_no_sprint": "Dodge roll (no sprint)",
    "weapon_swap": "Weapon swap", "attack_in_place": "Attack in place",
    "use_flask_in_slot1": "Life flask", "use_flask_in_slot2": "Mana flask",
    "use_flask_in_slot3": "Flask 3", "use_flask_in_slot4": "Flask 4", "use_flask_in_slot5": "Flask 5",
    "use_temporary_skill1": "Charm 1", "use_temporary_skill2": "Charm 2",
    "move_up": "Move", "move_down": "Move", "move_left": "Move", "move_right": "Move",
    "highlight": "Highlight items", "chat": "Chat", "open_map": "Map", "enable_key_pickup": "Pick up",
    "direct_minions": "Direct minions", "detonate_mines": "Detonate", "use_portal_scroll": "Portal",
}


def action_label(action):
    if m := re.match(r"use_bound_skill(\d+)$", action):
        return f"Skill slot {m.group(1)}"
    if action in ACTION_LABELS:
        return ACTION_LABELS[action]
    a = re.sub(r"^(open|toggle|use)_|_(panel|screen)$", "", action).replace("_", " ")
    return ("Open " if action.startswith("open_") else "") + a


def action_kind(action):
    if action.startswith(("use_bound_skill", "use_flask", "use_temporary_skill")) \
            or action in ("use_dodge_roll", "use_dodge_roll_no_sprint", "weapon_swap", "attack_in_place"):
        return "skill"
    if action.startswith("move_"):
        return "move"
    return "ui"


def read_config(path):
    """Selected settings plus the active key bindings: {(vk, mods): action}."""
    try:
        mt = os.path.getmtime(path)
    except OSError:
        return {}
    if mt != _cfg_cache["mtime"]:
        out, sections, cur = {}, {}, None
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if line.startswith("[") and line.endswith("]"):
                    cur = line[1:-1]
                    sections[cur] = {}
                    continue
                k, _, v = line.partition("=")
                if cur:
                    sections[cur][k] = v
                if k in ("item_filter", "gateway_id", "language", "user_input_mode"):
                    out[k] = v
        wasd = out.get("user_input_mode") == "wasd"
        keys = sections.get("WASD_ACTION_KEYS" if wasd else "ACTION_KEYS", {})
        binds = {}
        for action, val in keys.items():
            parts = val.split()
            if not parts or not parts[0].isdigit() or parts[0] == "0" or "gamepad" in action:
                continue
            vk, mods = int(parts[0]), int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
            binds.setdefault((vk, mods), action)
        out["wasd"] = wasd
        out["binds"] = binds
        _cfg_cache.update(mtime=mt, data=out)
    return _cfg_cache["data"]


VK_NAMES = {1: "LMB", 2: "RMB", 4: "MMB", 5: "Mouse 4", 6: "Mouse 5", 8: "Backspace", 9: "Tab", 13: "Enter",
            16: "Shift", 17: "Ctrl", 18: "Alt", 27: "Esc", 32: "Space", 33: "PgUp", 34: "PgDn", 35: "End",
            36: "Home", 37: "Left", 38: "Up", 39: "Right", 40: "Down", 45: "Insert", 46: "Delete",
            186: ";", 187: "=", 188: ",", 189: "-", 190: ".", 191: "/", 192: "`", 219: "[", 220: "\\",
            221: "]", 222: "'"}


def vk_label(vk, mods=0):
    name = VK_NAMES.get(vk) or (chr(vk) if 48 <= vk <= 90 else f"F{vk - 111}" if 112 <= vk <= 123 else f"VK{vk}")
    pre = ("Shift+" if mods & 1 else "") + ("Ctrl+" if mods & 2 else "") + ("Alt+" if mods & 4 else "")
    return pre + name


# ============================================================ session history
class History:
    """Per-minute input counts of every session, kept in data/history.sqlite3 and keyed by the
    session's launch time from Client.txt (stable across server restarts and log re-reads)."""

    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS minutes (
                session TEXT NOT NULL, minute TEXT NOT NULL, n INTEGER NOT NULL, actions TEXT,
                PRIMARY KEY (session, minute));
            CREATE TABLE IF NOT EXISTS zone_inputs (
                session TEXT NOT NULL, zone_ts TEXT NOT NULL, n INTEGER NOT NULL,
                PRIMARY KEY (session, zone_ts));
        """)

    def put(self, session, minutes, action_minutes, zones):
        """Store a session's running totals (replaces what was stored for those minutes)."""
        if not session or not minutes:
            return
        rows = [(session, m, n, json.dumps(action_minutes.get(m) or {})) for m, n in minutes.items()]
        with self.lock, self.db:
            self.db.executemany("INSERT OR REPLACE INTO minutes VALUES (?, ?, ?, ?)", rows)
            self.db.executemany("INSERT OR REPLACE INTO zone_inputs VALUES (?, ?, ?)",
                                [(session, z, n) for z, n in zones.items()])

    def sessions(self):
        with self.lock:
            return dict(self.db.execute("SELECT session, SUM(n) FROM minutes GROUP BY session"))

    def get(self, session):
        with self.lock:
            mins = self.db.execute("SELECT minute, n, actions FROM minutes WHERE session = ? ORDER BY minute",
                                   (session,)).fetchall()
            zones = dict(self.db.execute("SELECT zone_ts, n FROM zone_inputs WHERE session = ?", (session,)))
        return {"minutes": [[m, n] for m, n, _ in mins],
                "actionMinutes": [[m, json.loads(a or "{}")] for m, _, a in mins], "zones": zones}


# ============================================================ input counting
# struct input_event on 64-bit Linux: timeval (2 x long), u16 type, u16 code, s32 value
EV_FMT = "llHHi"
EV_SIZE = struct.calcsize(EV_FMT)
EV_KEY, EV_REL = 0x01, 0x02
REL_X, REL_Y, REL_WHEEL = 0x00, 0x01, 0x08

_KEYS = ("Esc 1 2 3 4 5 6 7 8 9 0 - = Backspace Tab Q W E R T Y U I O P [ ] Enter LCtrl "
         "A S D F G H J K L ; ' ` LShift \\ Z X C V B N M , . / RShift Num* LAlt Space Caps "
         "F1 F2 F3 F4 F5 F6 F7 F8 F9 F10").split(" ")
KEY_NAMES = {i + 1: n for i, n in enumerate(_KEYS)}
KEY_NAMES.update({87: "F11", 88: "F12", 97: "RCtrl", 100: "RAlt", 103: "Up", 105: "Left",
                  106: "Right", 108: "Down", 110: "Insert", 111: "Delete", 102: "Home", 107: "End",
                  104: "PgUp", 109: "PgDn",
                  272: "Left click", 273: "Right click", 274: "Middle click", 275: "Mouse 4",
                  276: "Mouse 5", 277: "Mouse fwd", 278: "Mouse back", 279: "Mouse task"})
LINUX_TO_VK = {272: 1, 273: 2, 274: 4, 275: 5, 276: 6, 1: 27, 14: 8, 15: 9, 28: 13, 57: 32, 42: 16, 54: 16,
               29: 17, 97: 17, 56: 18, 100: 18, 104: 33, 109: 34, 107: 35, 102: 36, 105: 37, 103: 38,
               106: 39, 108: 40, 110: 45, 111: 46, 39: 186, 13: 187, 51: 188, 12: 189, 52: 190, 53: 191,
               41: 192, 26: 219, 43: 220, 27: 221, 40: 222, 87: 122, 88: 123}
for _code, _name in KEY_NAMES.items():
    if len(_name) == 1 and (_name.isalpha() or _name.isdigit()):
        LINUX_TO_VK.setdefault(_code, ord(_name))
    elif re.fullmatch(r"F([1-9]|10)", _name):
        LINUX_TO_VK.setdefault(_code, 111 + int(_name[1:]))
MODS = {42: 1, 54: 1, 29: 2, 97: 2, 56: 4, 100: 4}


def list_input_devices():
    """Keyboards and mice from /proc/bus/input/devices -> {"/dev/input/eventN": name}."""
    out = {}
    try:
        text = open("/proc/bus/input/devices").read()
    except OSError:
        return out
    for block in text.strip().split("\n\n"):
        name = re.search(r'^N: Name="(.*)"', block, re.M)
        handlers = re.search(r"^H: Handlers=(.*)$", block, re.M)
        if not name or not handlers:
            continue
        h = handlers.group(1)
        ev = re.search(r"\bevent(\d+)\b", h)
        if not ev or not ("kbd" in h or "mouse" in h):
            continue
        if re.search(r"Power Button|Sleep Button|PC Speaker|WMI hotkeys|Video Bus", name.group(1)):
            continue
        out[f"/dev/input/event{ev.group(1)}"] = name.group(1)
    return out


class InputCounter:
    """Counts presses per key/button and per game action while the game window has focus.
    Totals only, never sequences."""

    def __init__(self, timeline, path, config_path, history=None):
        self.tl = timeline
        self.history = history
        self.cur_key = None       # launch time of the session the s_* counters belong to
        self.path = path
        self.config_path = config_path
        self.lock = threading.Lock()
        self.fds = {}
        self.mods = {}            # fd -> held modifier bits (per device)
        self.status = "starting"
        self.devices, self.denied = [], []
        self.dirty = False
        self.session_key = None
        st = load_json(path, {})
        self.all_keys = st.get("keys", {})
        self.all_actions = st.get("actions", {})
        self.days = st.get("days", {})
        self.day_actions = st.get("dayActions", {})
        self.all_wheel = st.get("wheel", 0)
        self.all_travel = st.get("travel", 0)
        self._new_session()
        cur = st.get("current") or {}
        if cur.get("key") and cur.get("key") == self._session_id():
            self.session_key = timeline.session
            self.s_keys, self.s_actions = cur.get("keys", {}), cur.get("actions", {})
            self.s_minutes, self.s_action_minutes = cur.get("minutes", {}), cur.get("actionMinutes", {})
            self.s_zones = {int(k): v for k, v in cur.get("zones", {}).items()}
            self.s_wheel, self.s_travel = cur.get("wheel", 0), cur.get("travel", 0)
            self.cur_key = cur["key"]
        elif cur.get("key") and history:   # counts of a session that ended while the server was off
            history.put(cur["key"], cur.get("minutes", {}), cur.get("actionMinutes", {}),
                        self._zone_ts(cur.get("zones", {})))

    def _session_id(self):
        """Launch timestamp of the current game session (stable across server restarts)."""
        with self.tl.lock:
            for ev in reversed(self.tl.events):
                if ev["type"] == "launch":
                    return ev["ts"]
        return None

    def _zone_ts(self, zones):
        """{zone event id: n} -> {zone entry time: n}; event ids change when the log is re-read."""
        out = {}
        with self.tl.lock:
            for zid, n in zones.items():
                i = int(zid) - 1
                if 0 <= i < len(self.tl.events) and self.tl.events[i]["type"] == "zone":
                    out[self.tl.events[i]["ts"]] = n
        return out

    def _archive(self, key, minutes, action_minutes, zones):
        if self.history and key:
            try:
                self.history.put(key, minutes, action_minutes, self._zone_ts(zones))
            except sqlite3.Error as e:
                print("history write failed:", e)

    def save(self):
        with self.lock:
            if not self.dirty:
                return
            snap = (self.cur_key, dict(self.s_minutes), {k: dict(v) for k, v in self.s_action_minutes.items()}, dict(self.s_zones))
            data = {"keys": self.all_keys, "actions": self.all_actions, "days": self.days,
                    "dayActions": self.day_actions, "wheel": self.all_wheel, "travel": self.all_travel,
                    "current": {"key": self.cur_key, "keys": self.s_keys, "actions": self.s_actions,
                                "minutes": self.s_minutes, "actionMinutes": self.s_action_minutes,
                                "zones": self.s_zones, "wheel": self.s_wheel, "travel": self.s_travel}}
            data = json.loads(json.dumps(data))
            self.dirty = False
        save_json(self.path, data)
        self._archive(*snap)

    def _new_session(self):
        self.s_keys, self.s_actions, self.s_minutes, self.s_action_minutes, self.s_zones = {}, {}, {}, {}, {}
        self.s_wheel = self.s_travel = 0

    def counting(self):
        return game_running() and self.tl.focus is not False

    def _open_devices(self):
        want = list_input_devices()
        have = set(self.fds.values())
        denied = []
        for path in want:
            if path in have:
                continue
            try:
                fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
                self.fds[fd] = path
                self.mods[fd] = 0
            except PermissionError:
                denied.append(want[path])
            except OSError:
                pass
        base = lambda n: re.sub(r" (Keyboard|Mouse|Consumer Control|System Control)$", "", n.strip())
        self.devices = sorted({want[p].strip() for p in self.fds.values() if p in want})
        self.denied = sorted({base(d) for d in denied} - {base(d) for d in self.devices})
        self.status = "ok" if self.fds else ("no-permission" if denied else "no-devices")

    def _drop(self, fd):
        self.fds.pop(fd, None)
        self.mods.pop(fd, None)
        try:
            os.close(fd)
        except OSError:
            pass

    def run(self):
        last_scan = 0
        while True:
            if time.time() - last_scan > 10:
                self._open_devices()
                last_scan = time.time()
            if not self.fds:
                time.sleep(2)
                continue
            try:
                ready, _, _ = select.select(list(self.fds), [], [], 1.0)
            except (OSError, ValueError):
                for fd in list(self.fds):
                    self._drop(fd)
                continue
            for fd in ready:
                try:
                    data = os.read(fd, EV_SIZE * 64)
                except BlockingIOError:
                    continue
                except OSError:
                    self._drop(fd)
                    continue
                self._consume(fd, data, self.counting())

    def _consume(self, fd, data, counting):
        sess = self.tl.session
        if sess != self.session_key:            # game restarted: file the old session, start a new one
            with self.lock:
                old = (self.cur_key, dict(self.s_minutes), {k: dict(v) for k, v in self.s_action_minutes.items()}, dict(self.s_zones))
            self._archive(*old)
            self.session_key = sess
            self._new_session()
            self.cur_key = self._session_id()
        binds = read_config(self.config_path).get("binds", {})
        now = time.localtime()
        minute = time.strftime("%Y-%m-%dT%H:%M", now)
        day = time.strftime("%Y-%m-%d", now)
        zone = self.tl.current_zone_id
        with self.lock:
            for i in range(0, len(data) - EV_SIZE + 1, EV_SIZE):
                _s, _us, etype, code, value = struct.unpack_from(EV_FMT, data, i)
                if etype == EV_KEY and code in MODS:            # track held Shift/Ctrl/Alt even when not counting
                    bit = MODS[code]
                    self.mods[fd] = (self.mods.get(fd, 0) | bit) if value else (self.mods.get(fd, 0) & ~bit)
                if not counting:
                    continue
                if etype == EV_KEY and value == 1:              # press only: no releases, no auto-repeat
                    name = KEY_NAMES.get(code, f"Key {code}")
                    self.s_keys[name] = self.s_keys.get(name, 0) + 1
                    self.all_keys[name] = self.all_keys.get(name, 0) + 1
                    self.s_minutes[minute] = self.s_minutes.get(minute, 0) + 1
                    self.days[day] = self.days.get(day, 0) + 1
                    if zone:
                        self.s_zones[zone] = self.s_zones.get(zone, 0) + 1
                    vk = LINUX_TO_VK.get(code)
                    if vk and code not in MODS:
                        mods = self.mods.get(fd, 0)
                        action = binds.get((vk, mods)) or (binds.get((vk, 0)) if mods else None)
                        if action:
                            self.s_actions[action] = self.s_actions.get(action, 0) + 1
                            self.all_actions[action] = self.all_actions.get(action, 0) + 1
                            am = self.s_action_minutes.setdefault(minute, {})
                            am[action] = am.get(action, 0) + 1
                            da = self.day_actions.setdefault(day, {})
                            da[action] = da.get(action, 0) + 1
                    self.dirty = True
                elif etype == EV_REL:
                    if code == REL_WHEEL:
                        self.s_wheel += abs(value)
                        self.all_wheel += abs(value)
                        self.dirty = True
                    elif code in (REL_X, REL_Y):
                        self.s_travel += abs(value)
                        self.all_travel += abs(value)
                        self.dirty = True

    def snapshot(self):
        cfg = read_config(self.config_path)
        with self.lock:
            return {
                "status": self.status,
                "counting": self.counting(),
                "devices": self.devices,
                "denied": self.denied,
                "binds": {a: {"key": vk_label(vk, m), "label": action_label(a), "kind": action_kind(a)}
                          for (vk, m), a in cfg.get("binds", {}).items()},
                "session": {"keys": dict(self.s_keys), "actions": dict(self.s_actions),
                            "minutes": sorted(self.s_minutes.items())[-1440:],   # whole session for the overview
                            "actionMinutes": [[k, dict(v)] for k, v in sorted(self.s_action_minutes.items())[-240:]],
                            "zones": dict(self.s_zones), "wheel": self.s_wheel, "travel": self.s_travel},
                "allTime": {"keys": dict(self.all_keys), "actions": dict(self.all_actions), "days": dict(self.days),
                            "dayActions": {k: dict(v) for k, v in self.day_actions.items()},
                            "wheel": self.all_wheel, "travel": self.all_travel},
            }


# ============================================================ PoB build import
ITEM_META = {"Unique ID", "Item Level", "Quality", "Sockets", "LevelReq", "Implicits", "Selected Variant",
             "Has Alt Variant", "Catalyst", "CatalystQuality", "Radius", "Limited to", "League", "Requires",
             "Armour", "Evasion", "Energy Shield", "Ward", "ArmourBasePercentile", "EvasionBasePercentile",
             "EnergyShieldBasePercentile", "WardBasePercentile", "Prefix", "Suffix", "Rune", "Spirit",
             "Variant", "Talisman Tier", "Crafted", "Charm Slots"}
DOLL_SLOTS = ["Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring 1", "Ring 2",
              "Ring 3", "Belt", "Flask 1", "Flask 2", "Charm 1", "Charm 2", "Charm 3", "Weapon 1 Swap", "Weapon 2 Swap"]
STAT_KEYS = ["Life", "EnergyShield", "Mana", "Spirit", "Evasion", "Armour", "FireResist", "ColdResist",
             "LightningResist", "ChaosResist", "TotalDPS", "CombinedDPS", "AverageHit", "CritChance", "Speed",
             "EffectiveMovementSpeedMod", "Str", "Dex", "Int", "BlockChance"]


def decode_pob(code):
    code = re.sub(r"\s+", "", code).replace("-", "+").replace("_", "/")
    code += "=" * (-len(code) % 4)
    return zlib.decompress(base64.b64decode(code)).decode("utf-8", "replace")


def fetch_pob_code(text):
    """Accept a raw PoB code or a pobb.in / pastebin link."""
    text = text.strip()
    if m := re.match(r"^https?://pobb\.in/([A-Za-z0-9_-]+)", text):
        return http_get(f"https://pobb.in/{m.group(1)}/raw").decode().strip()
    if m := re.match(r"^https?://pastebin\.com/(?:raw/)?([A-Za-z0-9]+)", text):
        return http_get(f"https://pastebin.com/raw/{m.group(1)}").decode().strip()
    if text.startswith("http"):
        raise ValueError("only pobb.in and pastebin links can be fetched; paste the export code instead")
    return text


def parse_item(text):
    lines = [l.strip() for l in text.strip().splitlines() if l.strip()]
    it = {"rarity": "NORMAL", "name": "", "base": "", "implicits": [], "explicits": [], "props": {}}
    if lines and lines[0].startswith("Rarity:"):
        it["rarity"] = lines.pop(0).split(":", 1)[1].strip().upper()
    if it["rarity"] in ("RARE", "UNIQUE", "RELIC") and len(lines) >= 2:
        it["name"], it["base"] = lines[0], lines[1]
        lines = lines[2:]
    elif lines:
        it["name"] = it["base"] = lines[0]
        lines = lines[1:]
    implicit_left = 0
    for line in lines:
        key, sep, val = line.partition(":")
        if sep and key in ITEM_META:
            if key == "Implicits":
                implicit_left = int(re.sub(r"\D", "", val) or 0)
            elif key in ("Item Level", "Quality", "LevelReq", "Sockets", "Armour", "Evasion", "Energy Shield", "Spirit"):
                it["props"][key] = val.strip()
            continue
        tags = re.findall(r"\{([^}]*)\}", line)
        clean = re.sub(r"\{[^}]*\}", "", line).strip()
        if not clean:
            continue
        kind = "rune" if any(t.startswith("rune") for t in tags) else "enchant" if any("enchant" in t for t in tags) \
            else "crafted" if any("crafted" in t for t in tags) else None
        mod = {"text": clean, "kind": kind} if kind else {"text": clean}
        if implicit_left > 0:
            it["implicits"].append(mod)
            implicit_left -= 1
        else:
            it["explicits"].append(mod)
    it["icon"] = GAME.item_icon(it["rarity"], it["name"], it["base"])
    return it


def parse_pob(xml_text):
    if "<!ENTITY" in xml_text:
        raise ValueError("unexpected XML entities")
    root = ET.fromstring(xml_text)
    build = root.find("Build")
    out = {"importedAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "items": [], "skills": [], "stats": {}}
    if build is not None:
        out.update(level=int(build.get("level", 0) or 0), cls=build.get("className"),
                   ascendancy=build.get("ascendClassName"), mainGroup=int(build.get("mainSocketGroup", 1) or 1))
        for ps in build.findall("PlayerStat"):
            if ps.get("stat") in STAT_KEYS:
                try:
                    out["stats"][ps.get("stat")] = float(ps.get("value"))
                except (TypeError, ValueError):
                    pass
    items_el = root.find("Items")
    if items_el is not None:
        by_id = {i.get("id"): i.text or "" for i in items_el.findall("Item")}
        active = items_el.get("activeItemSet")
        sets = items_el.findall("ItemSet")
        slot_parent = next((s for s in sets if s.get("id") == active), sets[0] if sets else items_el)
        for sl in slot_parent.findall("Slot"):
            name, iid = sl.get("name"), sl.get("itemId")
            if iid and iid != "0" and iid in by_id and (name in DOLL_SLOTS or name.startswith(("Flask", "Charm"))):
                it = parse_item(by_id[iid])
                it["slot"] = name
                out["items"].append(it)
    skills_el = root.find("Skills")
    if skills_el is not None:
        active = skills_el.get("activeSkillSet")
        ssets = skills_el.findall("SkillSet")
        parent = next((s for s in ssets if s.get("id") == active), ssets[0] if ssets else skills_el)
        for sk in parent.findall("Skill"):
            gems = []
            for g in sk.findall("Gem"):
                name = g.get("nameSpec") or g.get("skillId") or "?"
                icon, gtype = GAME.gem(name)
                support = gtype == "support" or "Support" in (g.get("gemId") or "") or "Support" in (g.get("skillId") or "")
                gems.append({"name": name, "level": g.get("level"), "quality": g.get("quality"),
                             "enabled": g.get("enabled", "true") == "true", "support": support, "icon": icon})
            if gems:
                out["skills"].append({"label": sk.get("label") or "", "slot": sk.get("slot") or "",
                                      "enabled": sk.get("enabled", "true") == "true", "gems": gems})
    tree = root.find("Tree")
    if tree is not None:
        spec = tree.find("Spec")
        if spec is not None and spec.get("nodes"):
            out["passives"] = len(spec.get("nodes").split(","))
    return out


# =================================================================== art cache
ART_RE = re.compile(r"^Art/[A-Za-z0-9_/\-]+\.webp$")
_art_lock = threading.Lock()


def get_art(path):
    if not ART_RE.match(path) or ".." in path:
        return None
    local = os.path.join(DATA_DIR, "art", path)
    if not os.path.exists(local):
        try:
            data = http_get(REPOE + path)
        except Exception:
            return None
        with _art_lock:
            os.makedirs(os.path.dirname(local), exist_ok=True)
            with open(local, "wb") as fh:
                fh.write(data)
    return local


def get_portrait(name):
    """Ascendancy/class portrait from the community PoE2 wiki, cached locally."""
    if not re.fullmatch(r"[A-Za-z ]{2,30}", name or ""):
        return None
    local = os.path.join(DATA_DIR, "art", "portraits", name.replace(" ", "_") + ".png")
    miss = local + ".missing"
    if os.path.exists(local):
        return local
    if os.path.exists(miss) and time.time() - os.path.getmtime(miss) < 86400:
        return None
    titles = "|".join(f"File:{name}_{suffix}" for suffix in ("portrait.png", "avatar.png"))
    try:
        q = urllib.parse.urlencode({"action": "query", "format": "json", "prop": "imageinfo",
                                    "iiprop": "url", "redirects": 1, "titles": titles})
        pages = json.loads(http_get(f"{WIKI_API}?{q}"))["query"]["pages"].values()
        url = next((p["imageinfo"][0]["url"] for p in pages if p.get("imageinfo")), None)
        if url:
            data = http_get(url)
            os.makedirs(os.path.dirname(local), exist_ok=True)
            with open(local, "wb") as fh:
                fh.write(data)
            return local
    except Exception as e:
        print("portrait lookup failed:", e)
    os.makedirs(os.path.dirname(miss), exist_ok=True)
    open(miss, "w").close()
    return None


# ================================================================ game files
_run_cache = {"t": 0, "v": False}


def game_running():
    now = time.time()
    if now - _run_cache["t"] < 3:
        return _run_cache["v"]
    found = False
    for pid in os.listdir("/proc"):
        if not pid.isdigit():
            continue
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                exe = fh.read().split(b"\0", 1)[0]
        except OSError:
            continue
        if exe.endswith(b"PathOfExileSteam.exe") or exe.endswith(b"PathOfExile.exe"):
            found = True
            break
    _run_cache.update(t=now, v=found)
    return found


# ==================================================================== server
BUILD_PATH = os.path.join(DATA_DIR, "build.json")
SLOTS_PATH = os.path.join(DATA_DIR, "slot_names.json")


def make_handler(tl, inp, config_path, ha=None, history=None):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=os.path.join(HERE, "web"), **kw)

        def log_message(self, *a):
            pass

        def _send(self, code, body, ctype, cache="no-store"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", cache)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _json(self, obj, code=200):
            self._send(code, json.dumps(obj).encode(), "application/json")

        def _file(self, path, ctype):
            with open(path, "rb") as fh:
                self._send(200, fh.read(), ctype, "public, max-age=604800")

        def end_headers(self):
            if not self.path.startswith(("/api/", "/art/", "/portrait")):
                self.send_header("Cache-Control", "no-cache")   # always revalidate app files
            super().end_headers()

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/api/events":
                return self._events(parse_qs(u.query))
            if u.path == "/api/build":
                with tl.lock:
                    seen = sorted(tl.seen_skills.items(), key=lambda kv: kv[1]["last"], reverse=True)
                seen = [{"name": n, "icon": GAME.gem(n)[0], **v} for n, v in seen]
                return self._json({"build": load_json(BUILD_PATH, None), "slotNames": load_json(SLOTS_PATH, {}), "seenSkills": seen})
            if u.path == "/api/history":
                if not history:
                    return self._json({"sessions": {}})
                key = parse_qs(u.query).get("session", [""])[0]
                return self._json(history.get(key) if key else {"sessions": history.sessions(),
                                                                 "current": inp.cur_key})
            if u.path == "/api/skills":
                return self._json({"skills": GAME.skill_list})
            if u.path.startswith("/art/"):
                local = get_art(urllib.parse.unquote(u.path[5:]))
                return self._file(local, "image/webp") if local else self._send(404, b"", "text/plain")
            if u.path == "/portrait":
                local = get_portrait(parse_qs(u.query).get("name", [""])[0])
                return self._file(local, "image/png") if local else self._send(404, b"", "text/plain")
            return super().do_GET()

        def do_POST(self):
            u = urlparse(self.path)
            length = int(self.headers.get("Content-Length") or 0)
            if length > 2_000_000:
                return self._json({"error": "too large"}, 413)
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except ValueError:
                return self._json({"error": "bad json"}, 400)
            if u.path == "/api/build":
                if body.get("clear"):
                    if os.path.exists(BUILD_PATH):
                        os.remove(BUILD_PATH)
                    return self._json({"build": None})
                try:
                    code = fetch_pob_code(str(body.get("code", "")))
                    build = parse_pob(decode_pob(code))
                except Exception as e:
                    return self._json({"error": f"Could not read that build: {e}"}, 400)
                save_json(BUILD_PATH, build)
                return self._json({"build": build})
            if u.path == "/api/slots":
                names = load_json(SLOTS_PATH, {})
                for k, v in (body or {}).items():
                    if re.fullmatch(r"[a-z0-9_]{1,40}", k):
                        v = str(v).strip()[:40]
                        if v:
                            names[k] = v
                        else:
                            names.pop(k, None)
                save_json(SLOTS_PATH, names)
                return self._json({"slotNames": names})
            return self._json({"error": "not found"}, 404)

        def _events(self, q):
            since = int(q.get("since", ["0"])[0] or 0)
            epoch = int(q.get("epoch", ["0"])[0] or 0)
            with tl.lock:
                reset = epoch != tl.epoch
                events = tl.events if reset else tl.events[since:]
                pz = tl.pending_zone
                state = {
                    "running": game_running(),
                    "focus": tl.focus,
                    "session": tl.session,
                    "lastLine": tl.last_line_ts,
                    "char": tl.current_char,
                    "chars": dict(tl.chars),
                    "loading": {"area": pz["area"], "areaLevel": pz["level"]} if pz else None,
                }
                # deaths still collecting clues may have changed after the client saw them
                cutoff = time.time() - 300
                for i in [i for i, t in tl.changed.items() if t < cutoff]:
                    del tl.changed[i]
                ids = {d["id"] for d in tl.open_deaths} | set(tl.changed)
                touched = [tl.events[i - 1] for i in sorted(ids) if i <= since]
                payload = {"epoch": tl.epoch, "reset": reset, "events": list(events), "updated": touched}
                payload = json.loads(json.dumps(payload))
            cfg = read_config(config_path)
            state["config"] = {k: cfg.get(k) for k in ("item_filter", "gateway_id", "wasd")}
            state["serverTime"] = time.strftime("%Y-%m-%dT%H:%M:%S")
            state["lights"] = {"enabled": bool(ha and ha.url), "dead": bool(ha and ha.dead), "last": ha.last if ha else None}
            payload["state"] = state
            payload["input"] = inp.snapshot()
            self._json(payload)

    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--host", default="127.0.0.1", help="0.0.0.0 makes it reachable from other devices")
    ap.add_argument("--port", type=int, default=8642)
    ap.add_argument("--log", default=os.path.join(GAME_DIR, "logs", "Client.txt"))
    ap.add_argument("--config", default=os.path.join(PREFIX_DOCS, "poe2_production_Config.ini"))
    ap.add_argument("--interval", type=float, default=1.0, help="log poll interval in seconds")
    ap.add_argument("--no-input", action="store_true", help="do not count key/mouse presses")
    ap.add_argument("--ha-webhook", help="Home Assistant webhook URL for light effects (else data/settings.json)")
    args = ap.parse_args()
    settings = load_json(os.path.join(DATA_DIR, "settings.json"), {})
    ha = HaNotifier(args.ha_webhook or settings.get("ha_webhook"))

    GAME.load()
    tl = Timeline(args.log)
    t0 = time.time()
    tl.poll()
    print(f"Parsed {len(tl.events)} events from the log in {time.time() - t0:.2f}s")
    tl.listener = ha.on_event   # only new events from here on trigger lights
    print("HA light effects:", "on" if ha.url else "off (no webhook configured)")

    history = History(os.path.join(DATA_DIR, "history.sqlite3"))
    inp = InputCounter(tl, os.path.join(DATA_DIR, "input_stats.json"), args.config, history)
    if args.no_input:
        inp.status = "disabled"
    else:
        threading.Thread(target=inp.run, daemon=True).start()

    def follow():
        n = 0
        while True:
            time.sleep(args.interval)
            n += 1
            try:
                tl.poll()
                if n % 5 == 0:
                    ha.check_closed()
                if n % 30 == 0:
                    inp.save()
            except Exception as e:  # keep following even if one read fails
                print("poll error:", e)

    threading.Thread(target=follow, daemon=True).start()

    def stop(*_):
        inp.save()
        os._exit(0)
    signal.signal(signal.SIGTERM, stop)

    srv = ThreadingHTTPServer((args.host, args.port), make_handler(tl, inp, args.config, ha, history))
    print(f"Timeline at http://{args.host}:{args.port}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        inp.save()


if __name__ == "__main__":
    main()

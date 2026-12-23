#!/usr/bin/env python3
"""Download game art and data for the dashboard into web/assets and data/ (standard library only).

For your own local dashboard only; the files stay on this PC. Sources:
  - monster icons (the game's own, 512 px): names + ids from the mhwilds.kiranico.com monster list; the images
    from the companion project below (with transparency), else mhwilds.kiranico.net/em_icon
  - monster renders: the official site monsterhunter.com/wilds (monster page images)
  - UI ornaments (corners, dividers, sigils, textures): the official site's stylesheet images
  - item glyphs, element and status icons extracted from the game: github.com/preschian/mhwilds-companion
  - small monster data: github.com/LartTyler/mhdb-wilds-data (raw files behind wilds.mhdb.io)

Run:  python3 -I fetch_assets.py      (again later to refresh; existing files are skipped unless --force)
"""
import json
import os
import re
import sys
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "web", "assets")
DATA = os.path.join(HERE, "data")
UA = "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/140.0"
KIRA_LIST = "https://mhwilds.kiranico.com/data/monsters"
KIRA_ICON = "https://mhwilds.kiranico.net/em_icon/{em}.webp"
OFFICIAL = "https://www.monsterhunter.com"
OFFICIAL_MONSTERS = OFFICIAL + "/wilds/en-us/monster/"
COMPANION = "https://raw.githubusercontent.com/preschian/mhwilds-companion/main/"
MHDB_RAW = "https://raw.githubusercontent.com/LartTyler/mhdb-wilds-data/main/output/merged/"
# official stylesheet images -> stable names (picked by eye from the site's ornament set)
UI = {
    "corner-tl": "frame_04", "corner-tr": "frame_05", "corner-bl": "frame_06", "corner-br": "frame_07",
    "corner-big-tl": "frame_08", "corner-big-tr": "frame_09", "corner-plain-bl": "frame_10", "corner-plain-br": "frame_11",
    "divider-left": "h_under-line_l", "divider-right": "h_under-line_r", "divider-center": "h_under-line_center",
    "divider-wide": "icon_line", "divider-section": "section_line", "divider-thin": "deco_line",
    "line-tl": "line_h4_tl", "line-tr": "line_h4_tr", "line-bl": "line_h4_bl", "line-br": "line_h4_br",
    "bullet": "icon-bullet", "sigil": "icon-current", "sigil-2": "icon-current_2", "dot": "line_top_deco",
    "chevron-l": "frame_03_l", "chevron-r": "frame_03_r", "hero-bg": "main_monster__textBox_bg",
    "texture-brown": "bg_common", "ring-l": "ttl_deco_l", "ring-r": "ttl_deco_r", "title-bar": "fream_ttl",
    "ornament-top": "base_decoration", "h2-texture": "h2-texture",
}
STATUS_ICONS = ["fire", "water", "thunder", "ice", "dragon", "poison", "paralysis", "sleep", "blast", "stun", "bleeding", "frenzy"]


def get(url, binary=True):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    return data if binary else data.decode("utf-8", "replace")


def strip_png_gamma(data):
    """Drop gAMA/cHRM chunks: the extracted game textures say gamma 1.0, which makes browsers brighten them."""
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data
    out, i = [data[:8]], 8
    while i + 8 <= len(data):
        n = int.from_bytes(data[i:i + 4], "big")
        kind = data[i + 4:i + 8]
        end = i + 12 + n
        if kind not in (b"gAMA", b"cHRM"):
            out.append(data[i:end])
        i = end
    return b"".join(out)


def is_scene(path):
    """True for a picture with a background (its top left pixel is not transparent) instead of a cut-out monster."""
    try:
        with open(path, "rb") as fh:
            data = fh.read()
        if not data.startswith(b"\x89PNG") or data[24] != 8:
            return False
        if data[25] != 6:                 # palette cut-outs have transparency in a tRNS chunk, plain RGB has none
            return b"tRNS" not in data[:4096]
        i, idat = 8, b""
        while i + 8 <= len(data) and len(idat) < 65536:
            n = int.from_bytes(data[i:i + 4], "big")
            if data[i + 4:i + 8] == b"IDAT":
                idat += data[i + 8:i + 8 + n]
            i += 12 + n
        return zlib.decompressobj().decompress(idat, 16)[4] > 200   # filter byte, R, G, B, A
    except (OSError, IndexError, zlib.error):
        return False


def save(path, data):
    data = strip_png_gamma(data)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def fetch(url, path, force, log):
    if os.path.exists(path) and not force:
        return True
    try:
        save(path, get(url))
        return True
    except Exception as e:  # one missing file must not stop the rest
        log.append(f"failed {url}: {e}")
        return False


def data_files():
    """(path, url) of the open database files: large monsters, weapons, armour from the API (field guide + Smithy),
    small monsters and the item list from the raw files (the API only serves large monsters)."""
    out = [(os.path.join(DATA, f"mhdb-{n}.json"), f"https://wilds.mhdb.io/en/{n}") for n in ("monsters", "weapons", "armor")]
    return out + [(os.path.join(DATA, "mhdb-raw-" + n.lower()), MHDB_RAW + n) for n in ("Monsters.json", "Item.json")]


def fetch_data(force=False):
    log = []
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(lambda x: fetch(x[1], x[0], force, log), data_files()))
    return log


def run(force=False):
    log, man = [], {"monsters": {}, "ui": {}, "status": {}, "items": [], "sources": {}}
    old = {}
    try:
        with open(os.path.join(ASSETS, "manifest.json"), encoding="utf-8") as fh:
            old = json.load(fh)
    except (OSError, ValueError):
        pass

    # monster icons (large + small) from Kiranico's list: icon EMxxxx next to the monster's name
    try:
        html = get(KIRA_LIST, binary=False)
        rows = re.findall(r'em_icon/(EM[0-9_]+)\.webp".*?href="/data/monsters/([^"]+)"><span>([^<]+)</span>', html)
        for em, _, name in rows:
            name = name.replace("&#x27;", "'").replace("&amp;", "&").strip()
            # the game icon with transparency from the companion project; Kiranico's copy (no alpha) as fallback
            rel = f"monsters/icons/{slug(name)}.png"
            ok = fetch(f"{COMPANION}data/icons/tex_EmIcon_{em}_IMLM4.png", os.path.join(ASSETS, rel), force, [])
            opaque = False
            if not ok:
                rel = f"monsters/icons/{slug(name)}.webp"
                ok = opaque = fetch(KIRA_ICON.format(em=em), os.path.join(ASSETS, rel), force, log)
            if ok:
                man["monsters"].setdefault(name, {}).update(icon=rel, em=em)
                if opaque:
                    man["monsters"][name]["opaque"] = True
    except Exception as e:
        log.append(f"monster icon list failed: {e}")
        man["monsters"] = {k: {kk: vv for kk, vv in v.items() if kk in ("icon", "em", "opaque")} for k, v in old.get("monsters", {}).items()}

    # monster renders from the official monster page (<img alt="Name" ... src="/wilds/assets/img/monster/...">)
    try:
        html = get(OFFICIAL_MONSTERS, binary=False)
        for alt, src in re.findall(r'<img alt="([^"]+)"[^>]*?src="(/wilds/assets/img/monster/m_img_[^"]+)"', html):
            name = " ".join(alt.split())
            if "bg" in src or name == "Monster Image":
                continue
            rel = f"monsters/renders/{slug(name)}.png"
            if name not in man["monsters"] or "render" not in man["monsters"][name]:
                if fetch(OFFICIAL + src.replace(" ", "%20"), os.path.join(ASSETS, rel), force, log):
                    man["monsters"].setdefault(name, {})["render"] = rel
                    if is_scene(os.path.join(ASSETS, rel)):
                        man["monsters"][name]["scene"] = True
    except Exception as e:
        log.append(f"official monster page failed: {e}")
        for k, v in old.get("monsters", {}).items():
            if v.get("render"):
                man["monsters"].setdefault(k, {}).update({x: v[x] for x in ("render", "scene") if x in v})

    # UI ornaments: hashed names come from the site's stylesheet
    try:
        page = get(OFFICIAL + "/wilds/en-us/", binary=False)
        css = ""
        for href in sorted(set(re.findall(r'href="(/wilds/_next/static/css/[^"]+\.css)"', page))):
            css += get(OFFICIAL + href, binary=False)
        files = set(re.findall(r"url\(/wilds/_next/static/media/([^)]+)\)", css))
        for key, stem in UI.items():
            hit = sorted(f for f in files if f.split(".")[0] == stem)
            if not hit:
                log.append(f"ornament {stem} not on the site any more")
                continue
            f = hit[0]
            rel = f"ui/{key}.{f.rsplit('.', 1)[-1]}"
            if fetch(f"{OFFICIAL}/wilds/_next/static/media/{f}", os.path.join(ASSETS, rel), force, log):
                man["ui"][key] = rel
    except Exception as e:
        log.append(f"ornaments failed: {e}")
        man["ui"] = old.get("ui", {})

    # element / status icons and item glyphs (extracted from the game by the companion project)
    for k in STATUS_ICONS:
        rel = f"status/{k}.png"
        if fetch(f"{COMPANION}data/icons/elements/{k}.png", os.path.join(ASSETS, rel), force, log):
            man["status"][k] = rel
    try:
        tree = json.loads(get("https://api.github.com/repos/preschian/mhwilds-companion/git/trees/HEAD?recursive=1", binary=False))
        glyphs = sorted(t["path"] for t in tree.get("tree", []) if re.match(r"data/icons/items/itemglyph_\d+\.png$", t["path"]))
    except Exception as e:
        log.append(f"item glyph list failed: {e}")
        glyphs = [f"data/icons/items/itemglyph_{i:03d}.png" for i in old.get("items", [])]
    for p in glyphs:
        n = int(re.search(r"(\d+)\.png$", p).group(1))
        if fetch(COMPANION + p, os.path.join(ASSETS, f"items/{n:03d}.png"), force, log):
            man["items"].append(n)

    # endemic life + fish icons (EM5xxx) for the creatures in data/life.json
    man["life"] = {}
    try:
        with open(os.path.join(DATA, "life.json"), encoding="utf-8") as fh:
            life = json.load(fh)
    except (OSError, ValueError):
        life = []
    with ThreadPoolExecutor(8) as pool:
        def one(c):
            rel = f"life/{slug(c['name'])}.png"
            for em in c["ems"]:
                if fetch(f"{COMPANION}data/icons/tex_EmIcon_{em}_IMLM4.png", os.path.join(ASSETS, rel), force, []):
                    return c["name"], rel
            return c["name"], None
        for name, rel in pool.map(one, life):
            if rel:
                man["life"][name] = rel
            else:
                log.append(f"no icon for {name}")

    log += fetch_data(force)

    man["sources"] = {"icons": "mhwilds.kiranico.com", "renders": "monsterhunter.com/wilds", "ui": "monsterhunter.com/wilds",
                      "items": "github.com/preschian/mhwilds-companion", "data": "wilds.mhdb.io / LartTyler/mhdb-wilds-data"}
    save(os.path.join(ASSETS, "manifest.json"), json.dumps(man, indent=1, ensure_ascii=False).encode())
    n_icon = sum(1 for v in man["monsters"].values() if v.get("icon"))
    n_rend = sum(1 for v in man["monsters"].values() if v.get("render"))
    summary = (f"{n_icon} monster icons, {n_rend} renders, {len(man['ui'])} ornaments, {len(man['status'])} element/status icons, "
               f"{len(man['items'])} item glyphs, {len(man['life'])} creature icons")
    return summary, log


if __name__ == "__main__":
    s, problems = run(force="--force" in sys.argv)
    print(s)
    for p in problems:
        print("  " + p)

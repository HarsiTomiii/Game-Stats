#!/usr/bin/env python3
"""Draws the top-down locale maps for the Heat Map page (web/assets/maps/*.webp + maps.json).

Source: the game's own 3D map model with positions in world coordinates (metres), as published by
github.com/c-ola/wildsmap (public/assets/map.glb, data/map_area_points.json). Needs numpy + Pillow; only
needed again when a game update adds a locale.

  build_maps.py [--src FOLDER_WITH_map.glb_AND_map_area_points.json]   (without --src both are downloaded)
"""
import argparse
import json
import multiprocessing
import os
import struct
import tempfile
import urllib.request

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "web", "assets", "maps")
RAW = "https://raw.githubusercontent.com/c-ola/wildsmap/main/"
FILES = {"map.glb": "public/assets/map.glb", "map_area_points.json": "data/map_area_points.json"}
NAMES = {"ST101": "Windward Plains", "ST102": "Scarlet Forest", "ST103": "Oilwell Basin", "ST104": "Iceshard Cliffs",
         "ST105": "Ruins of Wyveria", "ST401": "Wounded Hollow", "ST402": "Rimechain Peak", "ST403": "Dragontorch Shrine"}
PX = 2.0     # pixels per metre in the finished image
SS = 2       # supersampling
MARGIN = 30  # metres around the drawn ground


def read_glb(path):
    b = open(path, "rb").read()
    n = struct.unpack("<I", b[12:16])[0]
    j = json.loads(b[20:20 + n])
    data = b[20 + n + 8:]
    ct = {5126: ("<f4", 4), 5123: ("<u2", 2), 5125: ("<u4", 4), 5121: ("u1", 1)}
    nc = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

    def acc(i):
        a = j["accessors"][i]
        v = j["bufferViews"][a["bufferView"]]
        t, _ = ct[a["componentType"]]
        return np.frombuffer(data, t, a["count"] * nc[a["type"]], v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(a["count"], -1)

    chunks, cur, last = [], None, 99
    for nd in j["nodes"]:
        if "mesh" not in nd:
            continue
        head, kind = nd["name"].split("__")
        sub = int(head.split("_")[-1])
        if sub <= last:          # sub meshes 0..6 belong to one piece of the map
            cur = []
            chunks.append(cur)
        last = sub
        for p in j["meshes"][nd["mesh"]]["primitives"]:
            tri = acc(p["attributes"]["POSITION"])[acc(p["indices"]).reshape(-1, 3)].astype(float)
            tri = tri[(np.abs(tri).sum(2) > 0.5).all(1)]      # stray corners at the origin
            if len(tri):
                cur.append((kind.split(".")[0], tri))
    return [c for c in chunks if c]


def draw(job):
    st, chunks, points, out = job
    v = np.concatenate([t.reshape(-1, 3) for ch in chunks for k, t in ch if k in ("main", "mainOther00")])
    x0, z0 = v[:, 0].min() - MARGIN, v[:, 2].min() - MARGIN
    x1, z1 = v[:, 0].max() + MARGIN, v[:, 2].max() + MARGIN
    y0, y1 = np.percentile(v[:, 1], [2, 98])
    k = PX * SS
    w, h = int((x1 - x0) * k), int((z1 - z0) * k)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    polys = []
    for ch in chunks:
        for kind, t in ch:
            if kind not in ("main", "wall", "outline", "mainOther00", "mainOther01", "mainOther02"):
                continue
            n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
            n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-9
            shade = np.abs(n[:, 1]) * .55 + np.abs(n @ np.array([-.55, .5, -.65])) * .45
            y = t[:, :, 1].mean(1)
            hgt = np.clip((y - y0) / (y1 - y0 + 1e-9), 0, 1)
            for tri, s, yy, hh in zip(t, shade, y, hgt):
                if kind == "outline":
                    c, yy = (214, 196, 156), yy + .6
                elif kind == "wall":
                    c = tuple(int(q * (.35 + .35 * s)) for q in (120, 104, 82))
                elif kind == "mainOther00":
                    c, yy = (44, 78, 92), yy + .2
                else:
                    lo, hi = np.array([58, 50, 40]), np.array([142, 126, 98])
                    c = tuple(int(q) for q in (lo + (hi - lo) * hh) * (.55 + .5 * s))
                polys.append((yy, [((p[0] - x0) * k, (p[2] - z0) * k) for p in tri], c))
    polys.sort(key=lambda p: p[0])
    for _, p, c in polys:
        dr.polygon(p, fill=c + (255,))
    img = img.resize((w // SS, h // SS), Image.LANCZOS)
    glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    glow.putalpha(img.getchannel("A").filter(ImageFilter.GaussianBlur(10)).point(lambda a: int(a * .8)))
    img = Image.alpha_composite(glow, img)
    name = st.lower() + ".webp"
    img.save(os.path.join(out, name), quality=88, method=6)
    m = {"name": NAMES[st], "file": "assets/maps/" + name, "w": img.width, "h": img.height, "px": PX,
                "x0": round(x0, 2), "z0": round(z0, 2),
                "areas": [{"n": int(a.split("_")[-1]), "x": round(p[0], 1), "y": round(p[1], 1), "z": round(p[2], 1)}
                          for a, p in sorted(points.items())]}
    print(st, NAMES[st], img.size, len(chunks), "pieces", os.path.getsize(os.path.join(out, name)) // 1000, "kB")
    return st, m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src")
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args()
    src = args.src
    if not src:
        src = tempfile.mkdtemp(prefix="mhw-map-")
        for f, p in FILES.items():
            req = urllib.request.Request(RAW + p, headers={"User-Agent": "mhwilds-timeline"})
            with urllib.request.urlopen(req, timeout=120) as r, open(os.path.join(src, f), "wb") as fh:
                fh.write(r.read())
    areas = {k: v for k, v in json.load(open(os.path.join(src, "map_area_points.json"))).items() if v and k in NAMES}
    pts = np.array([p for v in areas.values() for p in v.values()])
    own = [k for k, v in areas.items() for _ in v]
    per = {k: [] for k in areas}
    for ch in read_glb(os.path.join(src, "map.glb")):
        ground = [t for k, t in ch if k == "main"] or [t for _, t in ch]
        v = np.concatenate(ground).reshape(-1, 3)
        d = np.linalg.norm((pts[None] - v[:: max(1, len(v) // 60)][:, None]) * [1, 2, 1], axis=2)
        i = int(np.argmin(np.median(d, axis=0)))
        if np.median(d, axis=0)[i] < 260:
            per[own[i]].append(ch)
    os.makedirs(args.out, exist_ok=True)
    meta = {}
    jobs = [(st, chunks, areas[st], args.out) for st, chunks in per.items() if chunks]
    with multiprocessing.Pool(min(4, len(jobs))) as pool:
        for st, m in pool.imap(draw, jobs):
            meta[st] = m
    with open(os.path.join(args.out, "maps.json"), "w") as fh:
        json.dump(meta, fh)


if __name__ == "__main__":
    main()

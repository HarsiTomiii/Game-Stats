#!/usr/bin/env python3
"""Build the Windows package: dist/MH-Wilds-Timeline-Windows.zip (unzip, start the .bat, nothing to install).

Contains the program and Python's official portable build for Windows, so it can be shared.
NOT in it: your recorded hunts, data/setup.json, the monster database (downloaded at the first start), the game
art (the page fetches that with "Download game art") and the locale maps (made from game files, build_maps.py).

Run:  python3 build_windows.py              (needs internet once, for Python)
      python3 build_windows.py --with-art   also pack the database, art and maps you have (for your own PCs only, about 85 MB more)
"""
import argparse
import hashlib
import os
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(HERE, "dist")
TOP = "MH Wilds Timeline"
PY_URL = "https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip"
PY_SHA256 = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"
FILES = ["server.py", "fetch_assets.py", "README.md", "reframework/autorun/mhwilds_timeline.lua"]
DATA = ["life.json", "monster-extra.json"]
DATABASE = ["mhdb-monsters.json", "mhdb-weapons.json", "mhdb-armor.json", "mhdb-raw-monsters.json", "mhdb-raw-item.json"]


def portable_python():
    path = os.path.join(DIST, os.path.basename(PY_URL))
    if not os.path.exists(path):
        print("Downloading", PY_URL)
        with urllib.request.urlopen(PY_URL, timeout=120) as r:
            blob = r.read()
        with open(path, "wb") as fh:
            fh.write(blob)
    with open(path, "rb") as fh:
        got = hashlib.sha256(fh.read()).hexdigest()
    if got != PY_SHA256:
        os.remove(path)
        raise SystemExit(f"Python download has the wrong checksum ({got}); not used.")
    return path


def web_files(art):
    for root, dirs, files in os.walk(os.path.join(HERE, "web")):
        rel = os.path.relpath(root, HERE).replace(os.sep, "/")
        if rel == "web/assets" and not art:
            dirs[:], files = [], []
            yield "web/assets/maps/maps.json"   # scale and area numbers only; the drawn maps stay out
        dirs.sort()
        for f in sorted(files):
            yield f"{rel}/{f}"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--with-art", action="store_true")
    args = ap.parse_args()
    os.makedirs(DIST, exist_ok=True)
    py = portable_python()
    out = os.path.join(DIST, f"MH-Wilds-Timeline-Windows{'-with-art' if args.with_art else ''}.zip")
    with zipfile.ZipFile(out + ".part", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in FILES + [f"data/{d}" for d in DATA + (DATABASE if args.with_art else [])] + list(web_files(args.with_art)):
            z.write(os.path.join(HERE, f), f"{TOP}/{f}")
        z.write(os.path.join(HERE, "..", "LICENSE"), f"{TOP}/LICENSE.txt")
        for f in sorted(os.listdir(os.path.join(HERE, "windows"))):   # .bat and .txt need Windows line ends
            with open(os.path.join(HERE, "windows", f), encoding="utf-8", newline=None) as fh:
                text = fh.read()
            z.writestr(zipfile.ZipInfo(f"{TOP}/{f}", (2026, 1, 1, 0, 0, 0)), text.replace("\n", "\r\n").encode("ascii"), zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(py) as p:
            for n in p.namelist():
                z.writestr(f"{TOP}/python/{n}", p.read(n))
    os.replace(out + ".part", out)
    print(f"{out}  ({os.path.getsize(out) / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()

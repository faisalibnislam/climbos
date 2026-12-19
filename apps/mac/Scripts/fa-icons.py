#!/usr/bin/env python3
"""Copies the Font Awesome icons climbOS uses into the asset catalog and writes App/Design/IconName.swift.

Usage: Scripts/fa-icons.py <the pack's svgs/sharp-regular folder>

Font Awesome Pro is licensed to the owner. Embedding icons in the app is allowed; publishing the files is not, so
this repository stays private.
"""
import json, pathlib, re, shutil, sys

NAMES = """angles-up-down arrow-pointer arrow-right-arrow-left arrow-up-from-bracket arrow-up-right-from-square
arrows-rotate check chevron-down chevron-left chevron-right circle circle-check circle-dollar circle-exclamation
circle-info circle-minus circle-pause circle-question circle-xmark copy eye gear globe hand hard-drive image key
laptop lock magnifying-glass message message-question mobile moon octagon-exclamation pause play plus quote-left
shield-exclamation sparkles star stop triangle-exclamation universal-access user users xmark""".split()

root = pathlib.Path(__file__).resolve().parent.parent
pack = pathlib.Path(sys.argv[1])
out = root / "App/Resources/Assets.xcassets/Icons"
missing = [n for n in NAMES if not (pack / f"{n}.svg").exists()]
if missing:
    sys.exit(f"Not in the pack: {missing}")
shutil.rmtree(out, ignore_errors=True)
out.mkdir(parents=True)
info = {"author": "xcode", "version": 1}
(out / "Contents.json").write_text(json.dumps({"info": info, "properties": {"provides-namespace": True}}, indent=2))
for n in NAMES:
    folder = out / f"{n}.imageset"
    folder.mkdir()
    svg = re.sub(r"<!--.*?-->", "", (pack / f"{n}.svg").read_text(), flags=re.S)
    (folder / f"{n}.svg").write_text(svg)
    (folder / "Contents.json").write_text(json.dumps({"images": [{"filename": f"{n}.svg", "idiom": "universal"}], "info": info,
        "properties": {"preserves-vector-representation": True, "template-rendering-intent": "template"}}, indent=2))
camel = lambda n: re.sub(r"-(\w)", lambda m: m[1].upper(), n)
lines = [f'    case {camel(n)} = "{n}"' for n in NAMES]
(root / "App/Design/IconName.swift").write_text("// Written by Scripts/fa-icons.py. Font Awesome 7 Sharp Regular.\n\nenum IconName: String, CaseIterable {\n" + "\n".join(lines) + "\n}\n")
print(len(NAMES), "icons")

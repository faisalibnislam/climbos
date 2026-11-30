#!/usr/bin/env python3
"""Builds packages/leads/src/clean/nicknames-data.ts from carltonnorthern/nicknames' names.csv (Apache-2.0).

Usage: python3 -I scripts/nicknames.py <names.csv> packages/leads/src/clean/nicknames-data.ts <commit>
Download names.csv and License.txt from https://github.com/carltonnorthern/nicknames at that commit first;
the licence text is kept in packages/leads/data/nicknames/LICENSE.
"""
import collections
import csv
import re
import sys

src, out, commit = sys.argv[1], sys.argv[2], sys.argv[3]
groups = collections.OrderedDict()
rows = list(csv.reader(open(src, encoding="utf-8")))
assert rows[0] == ["name1", "relationship", "name2"]
skipped = 0
for a, rel, b in rows[1:]:
    a, b = a.strip().lower(), b.strip().lower()
    if rel != "has_nickname" or not re.fullmatch(r"[a-z]{2,}", a) or not re.fullmatch(r"[a-z]{2,}", b) or a == b:
        skipped += 1
        continue
    groups.setdefault(a, [])
    if b not in groups[a]:
        groups[a].append(b)
data = "|".join(f"{k}:{','.join(v)}" for k, v in groups.items())
lines = [data[i : i + 140] for i in range(0, len(data), 140)]
body = " +\n  ".join('"' + line + '"' for line in lines)
with open(out, "w") as f:
    f.write(
        f"""// Generated from carltonnorthern/nicknames (Apache-2.0, https://github.com/carltonnorthern/nicknames,
// names.csv at commit {commit}; licence text in packages/leads/data/nicknames/LICENSE).
// Each "name:nickname,nickname" group is one has_nickname row set, lowercased, letters only, unchanged otherwise.
// {len(groups)} names, {sum(len(v) for v in groups.values())} nickname links ({skipped} rows left out: not letters-only or under 2 letters).
// Rebuild with scripts/nicknames.py.

export const NICKNAME_DATA =
  {body};
"""
    )

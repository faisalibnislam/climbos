// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// node:net's isIP, isIPv4 and isIPv6 without Node, for the Mac app's background
// window (and the same in Node, so both runtimes agree). net.test.ts checks
// them against Node's answers on a corpus of good and bad addresses.

const V4_PART = /^(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;

export function isIPv4(s: string): boolean {
  if (typeof s !== "string" || s.length > 15) return false;
  const parts = s.split(".");
  return parts.length === 4 && parts.every((p) => V4_PART.test(p));
}

const HEX = /^[0-9a-fA-F]{1,4}$/;

export function isIPv6(s: string): boolean {
  if (typeof s !== "string" || s.length < 2 || s.length > 100) return false;
  let text = s;
  // A zone ("fe80::1%en0"): any non-empty run of characters after "%", as Node allows.
  const zone = text.indexOf("%");
  if (zone !== -1) {
    if (zone === text.length - 1) return false;
    text = text.slice(0, zone);
  }
  let groupsLimit = 8;
  // An IPv4 tail ("::ffff:1.2.3.4") counts as two groups.
  const lastColon = text.lastIndexOf(":");
  if (lastColon === -1) return false;
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!isIPv4(tail)) return false;
    text = `${text.slice(0, lastColon + 1)}0`;
    groupsLimit = 7;
  }
  const halves = text.split("::");
  if (halves.length > 2) return false;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  if (halves.length === 2) {
    const a = groups(halves[0]!);
    const b = groups(halves[1]!);
    if (![...a, ...b].every((g) => HEX.test(g))) return false;
    return a.length + b.length <= groupsLimit - 1;
  }
  const all = groups(text);
  return all.length === groupsLimit && all.every((g) => HEX.test(g));
}

export function isIP(s: string): 0 | 4 | 6 {
  if (isIPv4(s)) return 4;
  if (isIPv6(s)) return 6;
  return 0;
}

import { describe, expect, it } from "vitest";
import {
  checkGroupLabel,
  companyTopicText,
  cosI8,
  fromBase64,
  fromBytea,
  groupCompanies,
  groupTerms,
  hdbscan,
  keepGroupIds,
  knnExact,
  labelFromTerms,
  lookalikePoints,
  lookalikes,
  LOOKALIKE,
  minClusterSizeFor,
  nearestGroup,
  quantize,
  similarTo,
  toBase64,
  toByteaHex,
  topicTextHash,
  topicTokens,
} from "./index";
import { siteTopicText } from "./site-text";

/** A seeded random number generator, so the blobs are the same every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const unit = (v: number[]) => {
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};

/** `groups` tight blobs of `per` vectors around random directions, plus `noise` scattered vectors. */
function blobs(dims: number, groups: number, per: number, noise: number, spread = 0.25, seed = 7) {
  const r = rng(seed);
  const centres = Array.from({ length: groups }, () => unit(Array.from({ length: dims }, () => gauss(r))));
  const rows: number[][] = [];
  const truth: number[] = [];
  centres.forEach((c, g) => {
    for (let i = 0; i < per; i++) {
      rows.push(unit(c.map((x) => x + (spread / Math.sqrt(dims)) * gauss(r) * Math.sqrt(dims) / 4)));
      truth.push(g);
    }
  });
  for (let i = 0; i < noise; i++) {
    rows.push(unit(Array.from({ length: dims }, () => gauss(r))));
    truth.push(-1);
  }
  const data = new Int8Array(rows.length * dims);
  rows.forEach((v, i) => data.set(quantize(v), i * dims));
  return { data, truth, rows };
}

describe("topic text", () => {
  it("leaves the name out and needs a few description words", () => {
    expect(companyTopicText({ category: "Dentist" })).toBeNull();
    const t = companyTopicText({ category: "Dentist", siteText: "Family dental practice in Leeds offering implants and hygiene." });
    expect(t).toContain("Family dental practice");
    expect(t!.startsWith("Dentist. ")).toBe(true);
    // Repeats are dropped.
    expect(companyTopicText({ category: "Law Practice", industry: "law practice", siteText: "Solicitors for families and businesses" })).toBe("Law Practice. Solicitors for families and businesses");
  });

  it("hashes text and recipe, and tokens skip stop words in several languages", () => {
    expect(topicTextHash("a")).toMatch(/^[0-9a-f]{16}$/);
    expect(topicTextHash("a")).not.toBe(topicTextHash("b"));
    expect(topicTokens("Welcome to our dental practice. Wir sind Ihre Zahnarztpraxis für die ganze Familie, über 25 Jahre!")).toEqual(["dental", "practice", "zahnarztpraxis", "ganze", "familie", "jahre"]);
  });

  it("builds the site text from title, description and the about page", () => {
    const t = siteTopicText({
      title: "Acme Dental",
      description: "Dentists in Leeds",
      pages: [
        { url: "https://acme.test/", html: "<nav>Home About</nav><p>Book now</p>" },
        { url: "https://acme.test/about-us", html: "<h1>About</h1><p>We are a family dental practice with three dentists and a hygienist.</p><p>Call</p>" },
      ],
    });
    expect(t).toBe("Acme Dental. Dentists in Leeds. We are a family dental practice with three dentists and a hygienist.");
    expect(siteTopicText({ title: null, description: null, pages: [] })).toBeNull();
  });
});

describe("vectors", () => {
  it("int8 keeps cosines within 0.01 of float", () => {
    const { rows, data } = blobs(384, 3, 10, 0);
    for (let i = 0; i < 20; i++) {
      const exact = rows[i]!.reduce((s, x, d) => s + x * rows[i + 5]![d]!, 0);
      expect(Math.abs(cosI8(data, i * 384, data, (i + 5) * 384) - exact)).toBeLessThan(0.01);
    }
  });

  it("round-trips through base64 and bytea, with and without Buffer", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255, 128, 7]);
    for (let len = 0; len <= bytes.length; len++) expect([...fromBase64(toBase64(bytes.subarray(0, len)))]).toEqual([...bytes.subarray(0, len)]);
    const B = (globalThis as { Buffer?: unknown }).Buffer;
    (globalThis as { Buffer?: unknown }).Buffer = undefined;
    try {
      for (let len = 0; len <= bytes.length; len++) expect([...fromBase64(toBase64(bytes.subarray(0, len)))]).toEqual([...bytes.subarray(0, len)]);
    } finally {
      (globalThis as { Buffer?: unknown }).Buffer = B;
    }
    const v = new Int8Array([-127, -1, 0, 1, 127]);
    expect(toByteaHex(v)).toBe("\\x81ff00017f");
    expect([...fromBytea(toByteaHex(v))!]).toEqual([...v]);
    expect([...fromBytea(new Uint8Array(v.buffer))!]).toEqual([...v]);
  });

  it("finds exact neighbours, never the row itself, padded when short", () => {
    const data = new Int8Array([127, 0, 120, 30, 0, 127]);
    const r = knnExact(data, 2, 1);
    expect([...r.idx]).toEqual([1, 0, 1]);
    const short = knnExact(data, 2, 3);
    expect([...short.idx.subarray(0, 3)]).toEqual([1, 2, 0xffffffff]);
  });
});

describe("HDBSCAN on the neighbour graph", () => {
  it("finds the groups without being told how many, and leaves scattered rows out", () => {
    const { data, truth } = blobs(64, 5, 30, 20);
    const knn = knnExact(data, 64, 15);
    const res = hdbscan(truth.length, knn, { minSamples: 3, minClusterSize: 8, selection: "eom", minStrength: 0.3 });
    expect(res.clusters).toBe(5);
    // Each true group maps to one cluster.
    for (let g = 0; g < 5; g++) {
      const labels = new Set(truth.flatMap((t, i) => (t === g ? [res.labels[i]] : [])));
      expect(labels.size).toBe(1);
      expect([...labels][0]).toBeGreaterThanOrEqual(0);
    }
    const noise = truth.flatMap((t, i) => (t === -1 ? [res.labels[i]] : []));
    expect(noise.filter((l) => l === -1).length).toBeGreaterThanOrEqual(18);
    for (let i = 0; i < truth.length; i++) if (res.labels[i]! >= 0) expect(res.strength[i]).toBeGreaterThan(0);
  });

  it("handles a graph in pieces, duplicates and tiny inputs", () => {
    const one = quantize(unit([1, 0, 0, 0]));
    const two = quantize(unit([0, 0, 0, 1]));
    const data = new Int8Array(12 * 4);
    for (let i = 0; i < 12; i++) data.set(i < 6 ? one : two, i * 4);
    const res = hdbscan(12, knnExact(data, 4, 3), { minSamples: 2, minClusterSize: 3 });
    expect(res.clusters).toBe(2);
    expect(new Set(res.labels.subarray(0, 6)).size).toBe(1);
    expect(res.labels[0]).not.toBe(res.labels[6]);
    expect(hdbscan(2, knnExact(data.subarray(0, 8), 4, 3), { minSamples: 2, minClusterSize: 3 }).clusters).toBe(0);
  });
});

describe("groups", () => {
  it("names groups by the words they share more than others, with centroids and radii", () => {
    const { data, truth } = blobs(64, 2, 12, 0);
    const words = [
      ["dental", "practice", "implants", "hygiene"],
      ["law", "firm", "solicitors", "conveyancing"],
    ];
    const tokens = truth.map((g, i) => [...words[g]!, i % 2 ? "family" : "leeds"]);
    const res = groupCompanies(data, 64, knnExact(data, 64, 10), tokens, { minSamples: 3, minClusterSize: 5, selection: "eom" });
    expect(res.groups).toHaveLength(2);
    const dental = res.groups.find((g) => g.members.includes(0))!;
    expect(dental.terms.slice(0, 4).join(" ")).toMatch(/dental/);
    expect(dental.terms).not.toContain("leeds");
    // The cosine to the centroid at which the average similarity to the members reaches the join threshold.
    expect(dental.radius).toBeGreaterThan(0.15);
    expect(dental.radius).toBeLessThan(0.3);
    expect(nearestGroup(data.subarray(0, 64), res.groups)?.group).toBe(res.groups.indexOf(dental));
    expect(nearestGroup(quantize(unit(Array.from({ length: 64 }, (_, i) => (i % 2 ? 1 : -1)))), res.groups)).toBeNull();
  });

  it("prefers word pairs once and keeps one word per stem", () => {
    const tokens = [
      ["real", "estate", "agents", "lettings"],
      ["real", "estate", "agent", "property"],
      ["real", "estate", "lettings", "property"],
      ["software", "platform", "cloud"],
      ["software", "platform", "teams"],
    ];
    const [prop, soft] = groupTerms(tokens, [[0, 1, 2], [3, 4]]);
    expect(prop![0]).toBe("real estate");
    expect(prop).not.toContain("real");
    expect(prop!.filter((t) => t.startsWith("agent")).length).toBeLessThanOrEqual(1);
    expect(soft![0]).toBe("software platform");
    expect(labelFromTerms(["dental", "implants", "hygiene", "x"])).toBe("Dental, implants, hygiene");
  });

  it("keeps a language model's label only when it matches the terms", () => {
    expect(checkGroupLabel("Dental clinics", ["dental", "implants"])).toBe("Dental clinics");
    expect(checkGroupLabel("Financial advisers", ["dental", "implants"])).toBeNull();
    expect(checkGroupLabel("A very long label that goes on and on about things", ["label"])).toBeNull();
    expect(checkGroupLabel(42, ["x"])).toBeNull();
  });

  it("keeps a group's id when the new group is mostly the old one", () => {
    const old = [
      { id: "a", members: new Set(["1", "2", "3", "4"]) },
      { id: "b", members: new Set(["5", "6"]) },
    ];
    expect(keepGroupIds(old, [["1", "2", "3", "9"], ["7", "8", "5"], ["5", "6"]])).toEqual(["a", null, "b"]);
  });

  it("grows the smallest group with the workspace", () => {
    expect(minClusterSizeFor(100)).toBe(3);
    expect(minClusterSizeFor(50_000)).toBe(100);
  });
});

describe("similar companies and look-alikes", () => {
  const { data, truth } = blobs(64, 3, 8, 0);
  const set = { ids: truth.map((_, i) => `c${i}`), data, dims: 64 };

  it("ranks companies like any of the seeds, without the seeds", () => {
    const hits = similarTo(set, ["c0"], 7);
    expect(hits).toHaveLength(7);
    expect(hits.every((h) => truth[Number(h.id.slice(1))] === 0 && h.seed === "c0")).toBe(true);
    const both = similarTo(set, ["c0", "c8"], 14);
    expect(new Set(both.map((h) => truth[Number(h.id.slice(1))]))).toEqual(new Set([0, 1]));
    expect(similarTo(set, ["nope"], 5)).toEqual([]);
  });

  it("scores every company by its closest customer, and needs two customers", () => {
    expect(lookalikes(set, ["c0"]).size).toBe(0);
    const l = lookalikes(set, ["c0", "c1"]);
    expect(l.get("c2")!.nearest).toMatch(/^c[01]$/);
    expect(l.get("c0")!.nearest).toBe("c1");
    expect(l.get("c20")!.score).toBeLessThan(l.get("c2")!.score);
    expect(lookalikePoints(LOOKALIKE.strong)).toBe(LOOKALIKE.points);
    expect(lookalikePoints(LOOKALIKE.weak)).toBe(0);
    expect(lookalikePoints((LOOKALIKE.weak + LOOKALIKE.strong) / 2)).toBe(Math.round(LOOKALIKE.points / 2));
  });
});

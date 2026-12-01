// PGlite's WebAssembly (pglite.wasm) declares that it needs at least 128 MB of memory from the start (emscripten's
// INITIAL_MEMORY when it was linked), so `initialMemory` can't go lower than that. In the background window that
// matters for more than the 128 MB: JavaScriptCore counts the whole buffer as live heap and runs a full collection
// only once the heap has doubled since the last one, so a mostly untouched 128 MB buffer let ~150 MB of garbage pile
// up between collections (docs/mac-architecture-plan.md stage 5, "Sixth pass"). Postgres itself uses 50-70 MB of it.
//
// The module is built with memory growth (maximum 2 GB) and its static data and stack end at 10.9 MB (__heap_base),
// so a smaller declared minimum is safe: the window asks for WINDOW_PG_INITIAL_MEMORY and the heap grows in place as
// Postgres needs. This rewrites one number in the import section, the memory import's minimum (in 64 KB pages),
// keeping its encoded length, and refuses anything that doesn't look exactly like the expected module.

const PAGE = 65536;

function leb(bytes, at) {
  let value = 0;
  let shift = 0;
  let p = at;
  for (;;) {
    const b = bytes[p++];
    value += (b & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(b & 0x80)) return { value, end: p };
  }
}

/** The env.memory import's limits: where its minimum is encoded, and the values. Null when there is none. */
export function memoryImport(bytes) {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error("Not a WebAssembly module.");
  let p = 8;
  while (p < bytes.length) {
    const id = bytes[p++];
    const len = leb(bytes, p);
    p = len.end;
    const end = p + len.value;
    if (id === 2) {
      let n = leb(bytes, p);
      p = n.end;
      const td = new TextDecoder();
      for (let i = 0; i < n.value; i++) {
        let l = leb(bytes, p);
        const mod = td.decode(bytes.subarray(l.end, l.end + l.value));
        p = l.end + l.value;
        l = leb(bytes, p);
        const name = td.decode(bytes.subarray(l.end, l.end + l.value));
        p = l.end + l.value;
        const kind = bytes[p++];
        if (kind === 0) p = leb(bytes, p).end;
        else if (kind === 1) {
          p++;
          const flags = bytes[p++];
          p = leb(bytes, p).end;
          if (flags & 1) p = leb(bytes, p).end;
        } else if (kind === 2) {
          const flags = bytes[p++];
          const minAt = p;
          const min = leb(bytes, p);
          p = min.end;
          let max = null;
          if (flags & 1) {
            const m = leb(bytes, p);
            max = m.value;
            p = m.end;
          }
          if (mod === "env" && name === "memory") return { minAt, minLength: min.end - minAt, minPages: min.value, maxPages: max, shared: (flags & 2) !== 0 };
        } else if (kind === 3) p += 2;
        else throw new Error(`Unknown import kind ${kind}.`);
      }
      return null;
    }
    p = end;
  }
  return null;
}

/** A copy of `bytes` whose memory import asks for `minBytes` at the start (same encoded length, or an error). */
export function lowerInitialMemory(bytes, minBytes) {
  const mem = memoryImport(bytes);
  if (!mem) throw new Error("pglite.wasm has no env.memory import: PGlite changed, check scripts/pglite-memory.mjs.");
  const want = Math.ceil(minBytes / PAGE);
  if (mem.shared || mem.maxPages === null || mem.maxPages < mem.minPages) throw new Error("pglite.wasm's memory isn't the growable kind this expects: check scripts/pglite-memory.mjs.");
  if (want >= mem.minPages) return bytes;
  const encoded = [];
  let v = want;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    encoded.push(b);
  } while (v);
  // Pad to the old length (a LEB128 number may carry redundant continuation bytes).
  while (encoded.length < mem.minLength) {
    encoded[encoded.length - 1] |= 0x80;
    encoded.push(0);
  }
  if (encoded.length !== mem.minLength) throw new Error("The new minimum doesn't fit where the old one was.");
  const out = new Uint8Array(bytes);
  out.set(encoded, mem.minAt);
  return out;
}

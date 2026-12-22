// WebKit paints a large picture after the page unless told not to, and the runner's screenshot can be taken in between. Every picture is decoded with its page.
import { expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { scene } from "./index.ts";
import { png } from "./pictures.fixture.ts";

const pic = (name: string, size: [number, number]) => ({ name, mime: "image/png", bytes: png(...size), size });
const FIELDS = { name: "Larkfield", seed: "one", feed: "photo", style: "photo", finalUrl: "https://larkfield.example/" };
it.each([["page", [600, 900]], ["socialPost", [600, 600]], ["banner", [300, 250]], ["profile", [600, 600]], ["prototype", [390, 844]]] as const)("%s", (type, size) => {
  const files = ["a.png", "b.png"].map((n) => pic(n, [...size])), subject = { type, title: "Larkfield", text: "Words", fields: { ...FIELDS, avatar: "a.png" }, files: files.map(({ name, mime, bytes, size: pixels }) => ({ name, mime, size: bytes.length, asset: name, pixels })) } as unknown as Subject;
  const s = scene(subject, files.map(({ size: _, ...f }) => f), "desktop"), html = [s.html, ...[...s.files.values()].filter((f) => f.mime === "text/html").map((f) => new TextDecoder().decode(f.bytes))].join("");
  const all = html.match(/<img [^>]*>/g) ?? [];
  expect(all.length).toBeGreaterThan(0);
  for (const img of all) expect(img).toContain('decoding="sync"');
});

// What a test needs from its host when it is played inside Convex, without a browser: the way to the cloud's own functions, its parts, and its free checks.
// Apart from convex/play.ts, because the types of a Convex function can't rest on the list of all of them.
import { cutUnits, ideaMaterial, kindOf, lookMaterial, MOST_CLOSE, MOST_STILLS, OwnFault, readMaterial, readShelf, shelfMaterial, writingChecks, type AuditPage, type Material, type Run, type Subject } from "@climbos/engine";
import { ConvexError } from "convex/values";
import { CloudError } from "../client";
import type { ActionCtx } from "../convex/_generated/server";
import { MEDIA, WORKS } from "../convex/runs";
import { closePicture, MATERIAL, MOST_PICTURE, shelfPicture } from "../convex/uploads";
import { runner } from "../table";
import type { At, Playing } from "./hosted";
import type { Cloud } from "./send";

/** The most letters on their way to Claude at once, all visitors of a test together. A long book goes out whole with every request, and an action has 64 MB for everything. */
export const ROOM = 8_000_000;
/** How much whoever writes the answer key reads, in letters and in parts. */
const OPENING = 6000, FIRST_PARTS = 5;

/**
 * The runner's calls to the cloud, made from inside it. They fail the way they do for a runner, so `host` needs to know no difference. Changes go one after the
 * other: a test's visitors all write to its own row and its team's, and Convex refuses changes that meet there. Each takes a few thousandths of a second.
 */
export function calls(ctx: Pick<ActionCtx, "runQuery" | "runMutation">): Cloud {
  let last: Promise<unknown> = Promise.resolve();
  return (async (fn: keyof typeof runner, args: never) => {
    const [kind, ref] = runner[fn];
    try {
      if (kind === "query") return await ctx.runQuery(ref as never, args);
      const change = last.then(() => ctx.runMutation(ref as never, args));
      last = change.catch(() => {});
      return await change;
    } catch (e) {
      if (e instanceof ConvexError) { const d = (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as { code: string; message: string }; throw new CloudError(d.code, d.message); }
      console.error(fn, e instanceof Error ? e.message : e);
      throw new CloudError("server", "climbOS had a problem. Try again in a minute.");
    }
  }) as unknown as Cloud;
}

/** Has a film or a recording listened to (listen.ts). `say` tells the person what is being waited for. */
export type Hear = (run: Run, download: At["download"], signal: AbortSignal, say: (what: string) => void) => Promise<Material>;
const isWork = (s: Subject) => WORKS.includes(s.type);
/** The pictures of a subject by the id of their file: two uploads may have the same name, and a name can hold anything. */
function picturesOf(s: Subject): Subject["files"] {
  const all = s.files.filter((f) => f.mime.startsWith("image/")), big = all.find((f) => f.size > MOST_PICTURE);
  if (big) throw new Error(`${big.name} is over ${MOST_PICTURE / 1_000_000} MB, so nobody could be shown it.`);
  return all;
}
/**
 * What a test's people go through, part by part. A written work was made into parts in the person's own browser. A quick look, an idea and a shelf are
 * built from the subject. A film or a recording has to be listened to first, which `hear` does: it keeps what it made, so a test that changes hosts doesn't pay twice.
 */
export async function materialOf(run: Run, download: At["download"], signal: AbortSignal, hear?: Hear, say: (what: string) => void = () => {}): Promise<Material> {
  const subject = run.setup.subject!, stills = () => picturesOf(subject).slice(0, MOST_STILLS).map((f) => f.asset);
  if (isWork(subject)) {
    const file = subject.files.find((f) => f.mime === MATERIAL), bytes = file && (await download(file.asset, signal));
    signal.throwIfAborted();
    if (!bytes) throw new OwnFault("The work of this test couldn’t be loaded.");
    let json: unknown;
    try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { json = null; }
    return readMaterial(json);
  }
  if (hear && MEDIA.includes(subject.type)) return await hear(run, download, signal, say);
  if (subject.type === "look") return lookMaterial(subject, stills());
  if (subject.type === "idea") return ideaMaterial(subject, stills());
  if (subject.type === "shelf") {
    const files = picturesOf(subject), named = (name: string) => files.find((f) => f.name === name)?.asset;
    const all = (names: string[]) => names.flatMap((n) => named(n) ?? []), { things } = readShelf(subject), nth = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    return shelfMaterial(subject, { orders: all(nth(6).map(shelfPicture)), closer: Object.fromEntries(things.map(({ id }) => [id, all(nth(MOST_CLOSE).map((n) => closePicture(id, n)))])) });
  }
  throw new Error(`climbOS can’t play a ${kindOf(run.setup).noun} yet, so this test ended before it began.`);
}

/** What is told of a subject besides its title and text. The rest of its fields are climbOS's own. */
const TOLD = ["name", "brand", "what", "about", "line", "price", "rating", "place", "genre"];
/**
 * What the answer key is written from, which visitors' understanding is compared with. Of a work only its beginning, and never its last part or the second
 * half of its only one: somebody who comes back to it is told what it is about, and that mustn't be how it ends. Of anything else, what the team said of it.
 */
export function openingOf(work: Material, subject: Subject): AuditPage[] {
  const page = (n: number, title: string, text: string): AuditPage => ({ url: `part:${n}`, title, text, loadSeconds: 0 });
  if (!isWork(subject) && !MEDIA.includes(subject.type)) return [page(1, subject.title, [subject.text?.trim(), ...TOLD.flatMap((k) => (subject.fields[k]?.trim() ? [`${k}: ${subject.fields[k]!.trim()}`] : []))].filter(Boolean).join("\n").slice(0, OPENING))];
  const { pieces } = work, pages: AuditPage[] = [];
  let left = OPENING;
  for (const [i, p] of pieces.slice(0, Math.max(1, Math.min(FIRST_PARTS, pieces.length - 1))).entries()) {
    // What is heard counts as much as what is said. Writing has none of it.
    const whole = [p.text, p.heard].filter(Boolean).join("\n"), text = cutUnits(whole, pieces.length === 1 ? Math.min(left, whole.length >> 1) : left);
    if (text.trim()) pages.push(page(i + 1, p.title, text));
    if ((left -= text.length) <= 0) break;
  }
  return pages;
}

/** The part of a test that depends on being played here: no browser, no pictures of pages, and checks that only count words. */
export function tools({ run, download }: At, hear?: Hear): Playing {
  let got: Promise<Material> | null = null, say: (what: string) => void = () => {};
  // Read once. One that couldn't be had is asked for again by whoever needs it next.
  const material = (signal: AbortSignal) => (got ??= materialOf(run, download, signal, hear, (what) => say(what)).then((m) => {
    const letters = m.pieces.reduce((n, p) => n + p.text.length + (p.heard?.length ?? 0), 0);
    run.setup.parallelVisitors = Math.min(run.setup.parallelVisitors, Math.max(1, Math.floor(ROOM / Math.max(1, letters))));
    return m;
  }).catch((e: unknown) => { got = null; throw e; }));
  return {
    material,
    ours: (e) => console.error("play", run.id, e.message),
    browsers: async () => { throw new Error("This kind of test needs no browser."); },
    // Before anything is paid: a work that can't be read ends the test here.
    audit: async (setup, tell, signal) => {
      say = tell;
      const work = await material(signal), subject = setup.subject!;
      return { audit: { pages: openingOf(work, subject), checks: isWork(subject) ? writingChecks(subject, work.pieces) : kindOf(setup).checks(subject) } };
    },
  };
}

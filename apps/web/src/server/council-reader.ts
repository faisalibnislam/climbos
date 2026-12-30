// What the Design council asks of the runner: pages with their menu and what stands on them (`/look` with `council`), a prototype on one device, and a way through a flow (`/walk`). The only place that knows what goes there and what comes back.
// What comes back was read from websites. It is brought into shape here, so that nothing further on has to ask whether a number is one.
import "server-only";
import type { Seen, Thing } from "@climbos/engine/council-parts";
import { cut } from "@climbos/cloud/cut";
import { readBy } from "./look";
import type { Act } from "./people";

type Device = "desktop" | "phone";
/** A picture from a browser: base64, with its size in CSS pixels and what is known to stand on it. */
export type Shot = Pick<Seen, "device" | "at" | "step"> & { jpeg: string; width: number; height: number; things: Thing[] };
/** One more page: read, or why it couldn't be. */
export type Other = { asked: string } & ({ url: string; title: string; text: string; shot: Shot | null } | { error: string });
export type Looked = { url: string; title: string; text: string; shots: Shot[]; also: Other[] };
/** A guide walked a flow on one device. */
export type Walked = { title: string; shots: Shot[]; ended: "done" | "stopped" | "stuck" | "limit"; why: string; /** It was cut short after these steps, by something that isn't the design's: no credit, Claude busy, a runner that stopped. */ cut?: { code: string; message: string } };
/** Whoever pays for what Claude does on the way, and the line in Spending that it belongs to. */
export type Payer = { token: string; act: Act };

/** The most pictures of a page on both devices, steps on one, things on a picture and letters of one. */
const MOST = { shots: 12, steps: 12, things: 120, letters: 80, words: 60_000 };
/** The runner walks for four minutes at most. It is the one who says that it took too long. */
const WALKS = 255_000;
const KINDS: readonly string[] = ["text", "button", "link", "field", "image"] satisfies Thing["kind"][], ENDS: readonly string[] = ["done", "stopped", "stuck", "limit"] satisfies Walked["ended"][];
type Raw = Record<string, unknown>;
const words = (x: unknown, most: number) => (typeof x === "string" ? cut(x, most) : ""), list = (x: unknown): Raw[] => (Array.isArray(x) ? x.filter((y): y is Raw => typeof y === "object" && y !== null) : []), number = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
function thing(x: Raw): Thing[] {
  const b = (x.box ?? {}) as Raw, text = words(x.text, MOST.letters), sides = [b.x, b.y, b.w, b.h];
  if (!KINDS.includes(String(x.kind)) || !sides.every((v) => number(v) && v >= 0 && v <= 1.001)) return [];
  const [left, top, w, h] = sides as [number, number, number, number];
  return [{ text, kind: x.kind as Thing["kind"], box: { x: left, y: top, w, h }, ...(number(x.size) && x.size > 0 ? { size: x.size } : {}), ...(number(x.contrast) && x.contrast >= 1 ? { contrast: x.contrast } : {}) }];
}
/** How large a window is on each device, for a picture that doesn't say. */
const WINDOW: Record<Device, [number, number]> = { desktop: [1280, 800], phone: [390, 844] };
const shot = (x: Raw, device: Device, at: Seen["at"]): Shot[] => {
  if (typeof x.jpeg !== "string" || !x.jpeg) return [];
  const [w, h] = WINDOW[device], sized = number(x.width) && number(x.height) && x.width > 0 && x.height > 0;
  return [{ device, at, jpeg: x.jpeg, width: sized ? (x.width as number) : w, height: sized ? (x.height as number) : h, things: list(x.things).flatMap(thing).slice(0, MOST.things) }];
};
const other = (x: Raw | undefined, asked: string): Other => (!x || x.asked !== asked ? { asked, error: "climbOS couldn’t read it this time." } : typeof x.error === "string" ? { asked, error: words(x.error, 300) } : { asked, url: words(x.url, 2000) || asked, title: words(x.title, 300), text: words(x.text, MOST.words), shot: shot(x, "desktop", "top")[0] ?? null });

/**
 * Opens a page as the council needs it, with others beside it, or only the others. A prototype is opened the way the Prototype test opens its link, on the one device it is drawn for.
 * The team goes along, so that a page that asks for a key gets the team's own.
 */
export async function lookAt(ask: { url?: string; also?: { url: string; rival?: true }[]; prototype?: Device; team: string }, sorry: string, signal: AbortSignal): Promise<Looked> {
  const { prototype, also = [], url, team } = ask, got = await readBy<Raw>({ ...(url ? { url } : {}), ...(also.length ? { also } : {}), team, council: true, ...(prototype ? { prototype: true, device: prototype } : {}) }, sorry, signal);
  return { url: words(got.url, 2000) || (url ?? ""), title: words(got.title, 300), text: words(got.text, MOST.words), shots: list(got.shots).slice(0, MOST.shots).flatMap((s) => shot(s, prototype ?? (s.device === "phone" ? "phone" : "desktop"), s.at === "down" || s.at === "menu" ? s.at : "top")), also: also.map((a, n) => other(list(got.also)[n], a.url)) };
}
/** Has a guide try a task on one device, with a picture at each step. It never pays, sends, signs up, deletes or signs in, and says in `why` where it ended. */
export async function walk(ask: { url: string; task: string; device: Device; team: string; by: Payer }, signal: AbortSignal): Promise<Walked> {
  const got = await readBy<Raw>(ask, "The guide couldn’t be sent off. Try again in a minute.", signal, "walk", WALKS), steps = list(got.steps).slice(0, MOST.steps), error = got.error as Raw | undefined;
  return {
    title: words(steps[0]?.title, 300), ended: ENDS.includes(String(got.ended)) ? (got.ended as Walked["ended"]) : "stuck", why: words(got.why, 400), ...(error && typeof error === "object" ? { cut: { code: words(error.code, 40), message: words(error.message, 300) } } : {}),
    shots: steps.flatMap((s, n) => shot(s, ask.device, "step").map((x) => ({ ...x, step: { n: n + 1, url: words(s.url, 2000), did: words(s.did, 300), answered: words(s.answered, 300) } }))),
  };
}

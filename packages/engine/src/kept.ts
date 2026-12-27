// What a report goes on showing once the work it is about was deleted, for whoever deletes it.
import { stayingFigure } from "./staying.ts";
import type { Run } from "./types.ts";

/**
 * The names of the pictures the report of a work shows, in any of its forms: what somebody was looking at when they said something, and the stills along the line of
 * who was still there. Every other still and first look is only the work, and goes with it.
 */
export function shownPictures(run: Run): string[] {
  const names = new Set(run.visits.flatMap((v) => v.steps.map((s) => s.screenshot)));
  stayingFigure(run, undefined, false, false, (name) => { names.add(name); return "#"; });
  names.delete("");
  return [...names];
}

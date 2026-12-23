"use client";
import { useMemo } from "react";
import { builtIn, type Persona } from "@climbos/engine";
import { call, Problem, refresh, useData, type Answer } from "@/lib/call";
import { useApp, type Set, type TeamId } from "./app";

export const isBuiltIn = (id: string) => builtIn.some((b) => b.id === id);
function setsOf(data: Answer<"runs.sets"> | undefined): Set[] {
  const saved = (data ?? []).map((s) => ({ id: s.id, name: s.name, about: s.about, people: JSON.parse(s.people) as Persona[], hidden: s.hidden, ...(s.basedOn ? { basedOn: s.basedOn } : {}), ...(s.traffic ? { traffic: s.traffic } : {}) }));
  // A built-in group the team changed keeps its own name and people; without a description of its own it keeps the original one.
  // A built-in group the team deleted stays out of every list.
  const own = builtIn.flatMap((b) => { const s = saved.find((x) => x.id === b.id); return s?.hidden ? [] : [s ? { id: s.id, name: s.name || b.name, about: s.about || b.about, people: s.people, ...(s.basedOn ? { basedOn: s.basedOn } : {}), ...(s.traffic ? { traffic: s.traffic } : {}) } : b]; });
  return [...own, ...saved.filter((s) => !isBuiltIn(s.id)).map(({ hidden: _, ...s }) => s).sort((a, b) => a.name.localeCompare(b.name))];
}
/** The team's visitor groups, the built-in ones first. */
export function useSets(): { sets: Set[]; loaded: boolean } {
  const { team } = useApp(), { data } = useData("runs.sets", { team });
  return useMemo(() => ({ loaded: data !== undefined, sets: setsOf(data) }), [data]);
}

let last: Promise<unknown> = Promise.resolve();
/**
 * Changes a group that exists. A save sends the whole list, so saves wait for each other and each is built on the group as it is on the server
 * at that moment: two quick deletes, or a teammate's change, don't undo one another. People null deletes the group.
 */
export function saveSet(team: TeamId, id: string, change: { name?: string; about?: string; people?: Persona[] | null | ((now: Persona[]) => Persona[]); hidden?: boolean; basedOn?: string; traffic?: string }): Promise<void> {
  const work = last.then(async () => {
    const now = setsOf(await call("runs.sets", { team })).find((s) => s.id === id);
    if (!now) { refresh("runs.sets"); throw new Problem("not_found", "Someone deleted this group."); }
    const { people = now.people, name = now.name, ...rest } = change;
    await call("people.save", { team, id, name, ...rest, people: typeof people === "function" ? people(now.people) : people });
    refresh("runs.sets");
  });
  last = work.catch(() => {});
  return work;
}

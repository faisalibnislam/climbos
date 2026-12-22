"use client";
import { useMemo } from "react";
import { builtIn, type Persona } from "@climbos/engine";
import { useData } from "@/lib/call";
import { useApp, type Set } from "./app";

export const isBuiltIn = (id: string) => builtIn.some((b) => b.id === id);
/** The team's visitor groups, the built-in ones first. */
export function useSets(): { sets: Set[]; loaded: boolean } {
  const { team } = useApp(), { data } = useData("runs.sets", { team });
  return useMemo(() => {
    const saved = (data ?? []).map((s) => ({ id: s.id, name: s.name, about: s.about, people: JSON.parse(s.people) as Persona[], hidden: s.hidden, ...(s.basedOn ? { basedOn: s.basedOn } : {}), ...(s.traffic ? { traffic: s.traffic } : {}) }));
    // A built-in group the team changed keeps its own name and people; without a description of its own it keeps the original one.
    // A built-in group the team deleted stays out of every list.
    const own = builtIn.flatMap((b) => { const s = saved.find((x) => x.id === b.id); return s?.hidden ? [] : [s ? { id: s.id, name: s.name || b.name, about: s.about || b.about, people: s.people, ...(s.basedOn ? { basedOn: s.basedOn } : {}), ...(s.traffic ? { traffic: s.traffic } : {}) } : b]; });
    return { loaded: data !== undefined, sets: [...own, ...saved.filter((s) => !isBuiltIn(s.id)).map(({ hidden: _, ...s }) => s).sort((a, b) => a.name.localeCompare(b.name))] };
  }, [data]);
}

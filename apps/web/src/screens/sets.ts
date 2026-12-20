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
    const saved = (data ?? []).map((s) => ({ id: s.id, name: s.name, about: s.about, people: JSON.parse(s.people) as Persona[] }));
    // A built-in group the team changed keeps its own name and people; without a description of its own it keeps the original one.
    const own = builtIn.map((b) => { const s = saved.find((x) => x.id === b.id); return s ? { ...s, name: s.name || b.name, about: s.about || b.about } : b; });
    return { loaded: data !== undefined, sets: [...own, ...saved.filter((s) => !isBuiltIn(s.id)).sort((a, b) => a.name.localeCompare(b.name))] };
  }, [data]);
}

"use client";
import { useMemo } from "react";
import { builtIn, type Persona } from "@climbos/engine";
import { useData } from "@/lib/call";
import { useApp, type Set } from "./app";

export const isBuiltIn = (id: string) => builtIn.some((b) => b.id === id);
/** The team's visitor sets, the built-in ones first. */
export function useSets(): { sets: Set[]; loaded: boolean } {
  const { team } = useApp(), { data } = useData("runs.sets", { team });
  return useMemo(() => {
    const saved = (data ?? []).map((s) => ({ id: s.id, name: s.name, people: JSON.parse(s.people) as Persona[] }));
    return { loaded: data !== undefined, sets: [...builtIn.map((b) => ({ ...b, people: saved.find((s) => s.id === b.id)?.people ?? b.people })), ...saved.filter((s) => !isBuiltIn(s.id)).sort((a, b) => a.name.localeCompare(b.name))] };
  }, [data]);
}

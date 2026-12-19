"use client";
import { useMemo } from "react";
import { personas, type Persona } from "@climbos/engine";
import { useData } from "@/lib/call";
import { EVERYDAY, useApp, type Set } from "./app";

const builtIn: Set = { id: EVERYDAY, name: "Fifty everyday people", people: personas };
/** The team's visitor sets, the built-in one first. */
export function useSets(): { sets: Set[]; loaded: boolean } {
  const { team } = useApp(), { data } = useData("runs.sets", { team });
  return useMemo(() => {
    const saved = (data ?? []).map((s) => ({ id: s.id, name: s.name, people: JSON.parse(s.people) as Persona[] }));
    return { loaded: data !== undefined, sets: [saved.find((s) => s.id === EVERYDAY) ?? builtIn, ...saved.filter((s) => s.id !== EVERYDAY).sort((a, b) => a.name.localeCompare(b.name))] };
  }, [data]);
}
export { builtIn };

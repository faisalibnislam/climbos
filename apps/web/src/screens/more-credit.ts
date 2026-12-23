"use client";
// Where more credit comes from depends on who asks: the owner buys it, everyone else asks the owner, and until packs are on sale the whole team asks climbOS.
import { useData } from "@/lib/call";
import { useApp } from "./app";

/** `ask` starts a sentence. `buys` is true for the one person the Credit page can help. */
export function useMoreCredit(needed: boolean): { ask: string; buys: boolean } {
  const { team, role } = useApp(), { data } = useData("credits.history", needed ? { team } : null), selling = Boolean(data?.buying);
  return { ask: !selling ? "Ask climbOS for more credit" : role === "owner" ? "Add credit" : "Ask your team’s owner to add credit", buys: selling && role === "owner" };
}

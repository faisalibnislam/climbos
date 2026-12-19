"use client";
import { createContext, useContext } from "react";
import type { Persona, Setup } from "@climbos/engine";
import type { Answer } from "@/lib/call";

export type Me = Extract<Answer<"auth.me">, { stage: "full" }>;
export type TeamId = NonNullable<Me["team"]>;
export type Role = Me["teams"][number]["role"];
export type App = { me: Me; team: TeamId; role: Role; switchTeam: (id: TeamId) => Promise<void> };
export const AppContext = createContext<App | null>(null);
export const useApp = () => useContext(AppContext)!;
export const manages = (r: Role) => r !== "member";

/** The set everyone starts with. The Mac app uses the same id. */
export const EVERYDAY = "built-in";
export type Set = { id: string; name: string; people: Persona[] };

/** The test being prepared. It stays while the person looks at other pages. */
export type Draft = Pick<Setup, "mode" | "task" | "devices"> & { address: string; set: string; count: number | null; limit: number | null; signedIn: boolean };
export const blank = (): Draft => ({ address: "", mode: "blind", task: "", devices: "mixed", set: EVERYDAY, count: null, limit: null, signedIn: false });
export const draft = { now: blank() };

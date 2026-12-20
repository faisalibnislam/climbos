"use client";
// The tools in climbOS. Each has its own sidebar; teams, credit and settings are shared. Adding one means a line here and its rows in the sidebar.
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { IconName } from "@/ui/kit";

export const TOOLS = [
  { id: "audit", title: "Website audit", icon: "globe", home: "/app" },
  { id: "email", title: "Email verification", icon: "envelope", home: "/app/email" },
] as const satisfies { id: string; title: string; icon: IconName; home: string }[];
export type Tool = (typeof TOOLS)[number];

const KEY = "climbos.tool";
/** The tool this page belongs to. Settings and Admin belong to none, so there it is the last one used. */
export function useTool(): Tool {
  const path = usePathname(), shared = /^\/app\/(settings|admin|assistant)/.test(path), here = path.startsWith("/app/email") ? "email" : "audit", [last, setLast] = useState<string>("audit");
  useEffect(() => { try { if (shared) setLast(localStorage.getItem(KEY) ?? "audit"); else { localStorage.setItem(KEY, here); setLast(here); } } catch { /* storage is off */ } }, [shared, here]);
  return TOOLS.find((t) => t.id === (shared ? last : here)) ?? TOOLS[0];
}

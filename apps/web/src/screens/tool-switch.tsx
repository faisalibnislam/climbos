"use client";
// The switch between climbOS's tools, under the logo. What the tools are stands in lib/tools.ts.
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { opens, place, remember, toolAt, toolOf, toolsOf, type Tool, type ToolId } from "@/lib/tools";
import { Icon, Menu } from "@/ui/kit";
import { useApp } from "./app";

/** The tools this team has. */
export function useTools(): Tool[] { const { me, team } = useApp(); return toolsOf(me.teams.find((t) => t.id === team)?.tools); }
/** The tool the sidebar shows, and it is kept for the next page. The page's address says it at once; on a shared page this browser's memory does, once it is read. */
export function useTool(path: string): Tool {
  const { team } = useApp(), all = useTools(), own = toolAt(path), [last, setLast] = useState<ToolId>("visitors");
  useEffect(() => { const address = path + window.location.search; remember(address, team); setLast(place(address, team)); }, [path, team]);
  return all.find((t) => t.id === (own ?? last)) ?? toolOf("visitors");
}
export function ToolSwitch({ tool }: { tool: ToolId }) {
  const all = useTools(), router = useRouter(), { team } = useApp(), now = toolOf(tool);
  if (all.length < 2) return null;
  return (
    <Menu align="start" wide trigger={<button type="button" aria-label={`Tool: ${now.name}. Change tool`} className="flex h-11 w-full items-center gap-2.5 rounded-control border border-line-2 bg-surface px-2.5 text-left hover:bg-hover">
      <span className="grid size-6.5 shrink-0 place-items-center rounded-tiny bg-lime-soft text-sage"><Icon name={now.icon} size={13} /></span><span className="min-w-0 flex-1 truncate font-medium">{now.name}</span><Icon name="angles-up-down" size={11} className="text-fg-2" />
    </button>} items={all.map((t) => ({ title: t.name, note: t.note, icon: t.icon, on: t.id === tool, onClick: () => { if (t.id !== tool) router.push(opens(t.id, team)); } }))} />
  );
}

"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { refresh } from "@/lib/call";
import { chatCheck, chatSeen, chatTool, onCommand, startForChat } from "@/lib/mac";
import { useApp } from "./app";
import { CarryOn } from "./carry-on";
import { findNow } from "./find-now";
import { useSets } from "./sets";

/** What only the Mac app needs: its menus, and going on with a test that waited for it. */
export function MacApp() {
  const { team } = useApp(), router = useRouter(), { sets } = useSets(), now = useRef({ team, sets });
  useEffect(() => { now.current = { team, sets }; }, [team, sets]);
  useEffect(() => {
    (window as unknown as { climbOS: object }).climbOS = { startForChat: async (app: string, args: object) => { const r = await startForChat(now.current.team, now.current.sets, app, args); if ("uuid" in r) { refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); } return r; },
      chatTool: async (app: string, tool: string, args: Record<string, unknown>) => { const r = await chatTool(now.current.team, app, tool, args); if (r.played) { refresh("runs.list"); router.push(`/app/tests/${r.played}`); } return r; },
      chatSeen: (app: string) => chatSeen(now.current.team, app), chatCheck: (app: string) => chatCheck(now.current.team, app), open: (path: string) => router.push(path) };
    return onCommand((c) => {
      const press = document.querySelector<HTMLButtonElement>(`[data-command="${c}"]`);
      if (c === "new") router.push("/app/new");
      else if (c === "settings") router.push("/app/settings/account");
      else if (c === "find") findNow();
      else if (press) press.click();
      else if (/^\/app\/tests\//.test(location.pathname) && c !== "export" && c !== "again") history.replaceState(null, "", `${location.pathname}${c === "overview" ? "" : `?tab=${c}`}`);
    });
  }, [router]);
  return <CarryOn />;
}

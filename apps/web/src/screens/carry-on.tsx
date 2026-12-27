"use client";
// A test that waited for this Mac goes on by itself when climbOS opens, when the Mac wakes, and when the version before it is done. One line says so. A chat app can't be called from here, so its test is only named.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { call, refresh } from "@/lib/call";
import { askMac, playHere, useMacInfo } from "@/lib/mac";
import { macPlays } from "@/lib/mac-says";
import { IconButton, textLink } from "@/ui/kit";
import { useApp } from "./app";

/** How often it looks, how long the line stays, and how long a test rests that couldn't go on. */
const LOOKS = 30_000, STAYS = 15_000, RESTS = 5 * 60_000;

export function CarryOn() {
  const { team } = useApp(), info = useMacInfo(), mac = info?.carriesOn ? info.mac : undefined, [line, setLine] = useState<{ text: string; uuid: string } | null>(null);
  const busy = useRef(false), rests = useRef(new Map<string, number>()), named = useRef(new Set<string>());
  const look = useCallback(async () => {
    if (!mac || busy.current) return;
    busy.current = true;
    try {
      // Asked of the app first: after a sleep climbOS may think that nobody plays a test which this Mac is still at.
      if (await askMac("playing", {})) return;
      const { next, chat } = await call("runs.forMac", { team, mac, plays: macPlays(info) });
      if (next && (rests.current.get(next.uuid) ?? 0) <= Date.now()) {
        rests.current.set(next.uuid, Date.now() + RESTS);
        await playHere(team, next.uuid);
        rests.current.delete(next.uuid);
        setLine({ text: `Going on with “${next.what}” on this Mac.`, uuid: next.uuid });
        refresh("runs.list");
      } else if (!next && chat && !named.current.has(chat.uuid)) {
        named.current.add(chat.uuid);
        setLine({ text: `“${chat.what}” waits for ${chat.app}.`, uuid: chat.uuid });
      }
    } catch { /* Its page says what is wrong and has a button. */ } finally { busy.current = false; }
  }, [team, mac, info]);
  useEffect(() => {
    if (!mac) return;
    const now = () => void look(), t = setInterval(now, LOOKS);
    now(); addEventListener("climbos-wake", now);
    return () => { clearInterval(t); removeEventListener("climbos-wake", now); };
  }, [mac, look]);
  useEffect(() => { if (!line) return; const t = setTimeout(() => setLine(null), STAYS); return () => clearTimeout(t); }, [line]);
  if (!line) return null;
  return (
    <div role="status" className="fixed bottom-5 left-1/2 z-50 flex max-w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-card border border-line-2 bg-surface py-2 pl-4 pr-2 shadow-lg">
      <p className="min-w-0 truncate">{line.text}</p>
      <Link href={`/app/tests/${line.uuid}`} className={`${textLink} shrink-0`} onClick={() => setLine(null)}>Open it</Link>
      <IconButton name="xmark" kind="ghost" title="Close" className="!h-7 !w-7" onClick={() => setLine(null)} />
    </div>
  );
}

"use client";
import { useState, type ReactNode } from "react";
import { Button, Card, Confirm, Icon, Menu, IconButton, Tag, Waiting, type IconName } from "./kit";

export type Link = { id: string; name: string; icon: IconName; /** What it does for them, in one sentence. */ does: string; state: "off" | "checking" | "on" | "trouble" | "paused" | "closed"; account?: string; counts?: string; last?: string; trouble?: string; /** What stops arriving when it is disconnected. */ things?: string };
/** One of their other tools. `children` are rows such as what to follow and how fields match. */
export function ConnectionCard({ link: l, canChange, onConnect, onDisconnect, onPause, children }: { link: Link; canChange: boolean; onConnect: () => void; onDisconnect: () => void; onPause?: (on: boolean) => void; children?: ReactNode }) {
  const [asks, setAsks] = useState(false), live = l.state === "on" || l.state === "trouble" || l.state === "paused";
  const line = l.state === "trouble" ? (l.trouble ?? "It stopped answering.") : l.state === "paused" ? "Nothing arrives while it’s paused." : l.state === "closed" ? "climbOS is still setting this up." : [l.account, l.counts, l.last].filter(Boolean).join(" · ");
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-control bg-hover text-fg-2"><Icon name={l.icon} size={16} /></span>
        <div className="min-w-0 flex-1 basis-48"><div className="font-medium">{l.name}</div><div className="text-meta text-fg-2">{l.does}</div>{l.state === "checking" ? <Waiting now text={`Checking the key with ${l.name}`} className="mt-2" /> : line && <div className="break-words text-meta text-fg-2">{line}</div>}</div>
        {l.state === "on" && <Tag tone="green" icon="circle-check" text="Connected" />}{l.state === "trouble" && <Tag tone="amber" icon="triangle-exclamation" text="Needs a look" />}{l.state === "paused" && <Tag text="Paused" />}{l.state === "closed" && <Tag text="Not ready yet" />}
        {canChange && <>
          {l.state === "off" && <Button kind="primary" onClick={onConnect}>Connect</Button>}{l.state === "trouble" && <Button kind="primary" onClick={onConnect}>Connect again</Button>}{l.state === "paused" && onPause && <Button onClick={() => onPause(false)}>Resume</Button>}
          {live && <Menu trigger={<IconButton name="ellipsis" title={`More for ${l.name}`} kind="ghost" />} items={[...(l.state === "on" && onPause ? [{ title: "Pause", icon: "pause" as const, onClick: () => onPause(true) }] : []), { title: "Disconnect…", icon: "link-slash", danger: true, onClick: () => setAsks(true) }]} />}
        </>}
      </div>
      {live && children}
      <Confirm open={asks} title={`Disconnect ${l.name}?`} text={`New ${l.things ?? "things"} stop arriving. What already arrived stays.`} actions={[{ title: "Disconnect", danger: true, onClick: onDisconnect }]} onClose={() => setAsks(false)} />
    </Card>
  );
}

"use client";
// Something to know about the test just started, such as an earlier results page that couldn't be reused. It is shown above the
// page the start leads to, so it never holds that page up, and only there.
import { usePathname } from "next/navigation";
import { useState } from "react";
import { NAME, PROBLEMS, problemTone, type Provider } from "@/lib/connect";
import { forget, useEnded, wasRead } from "@/lib/connecting";
import { Button, Notice } from "@/ui/kit";
import { useApp } from "./app";

export const startNote = { now: null as { path: string; text: string } | null };
/** Keeps what a start's answer says for the page it leads to. An answer with nothing to say clears the last one. */
export function noteStart(answer: object | null, path: string) {
  const text = answer && "note" in answer && typeof answer.note === "string" ? answer.note : "";
  startNote.now = text ? { path, text } : null;
}

const Bar = ({ tone, text, onDismiss }: { tone: "red" | "amber" | "sage"; text: string; onDismiss: () => void }) => <div className="border-b border-line-2 px-gutter py-2"><Notice tone={tone} text={text}><Button size="small" kind="ghost" onClick={onDismiss}>Dismiss</Button></Notice></div>;

export function StartNoteBar({ path }: { path: string }) {
  const [, setGone] = useState<object | null>(null), note = startNote.now;
  if (!note || note.path !== path) return null;
  return <Bar tone="amber" text={note.text} onDismiss={() => { startNote.now = null; setGone(note); }} />;
}
export function StartNote() { return <StartNoteBar path={usePathname()} />; }

/** Says how connecting an account from the Mac app ended to someone who went to another page meanwhile. The Accounts page says it itself. */
export function ConnectNoteBar({ path, ended: q, read, team, teams }: { path: string; ended: URLSearchParams | null; read: boolean; team: string; teams: { id: string; name: string }[] }) {
  if (!q || read || path === "/app/settings/accounts") return null;
  const code = q.get("problem") ?? "", came = q.get("connected") ?? "", to = q.get("team"), other = to !== team && teams.find((t) => t.id === to);
  if (Object.hasOwn(PROBLEMS, code)) return <Bar tone={problemTone(code)} text={PROBLEMS[code]!.replace("listed below", "listed in Settings, Connections")} onDismiss={forget} />;
  return Object.hasOwn(NAME, came) ? <Bar tone="sage" text={`${NAME[came as Provider]} is connected${other ? ` in ${other.name}, the team you started from` : ""}.`} onDismiss={forget} /> : null;
}
export function ConnectNote() { const { me, team } = useApp(); return <ConnectNoteBar path={usePathname()} ended={useEnded()} read={wasRead()} team={team} teams={me.teams} />; }

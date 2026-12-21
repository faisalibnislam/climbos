"use client";
// Something to know about the test just started, such as an earlier results page that couldn't be reused. It is shown above the
// page the start leads to, so it never holds that page up, and only there.
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/ui/kit";

export const startNote = { now: null as { path: string; text: string } | null };
/** Keeps what a start's answer says for the page it leads to. An answer with nothing to say clears the last one. */
export function noteStart(answer: object | null, path: string) {
  const text = answer && "note" in answer && typeof answer.note === "string" ? answer.note : "";
  startNote.now = text ? { path, text } : null;
}

export function StartNoteBar({ path }: { path: string }) {
  const [, setGone] = useState<object | null>(null), note = startNote.now;
  if (!note || note.path !== path) return null;
  return <div className="border-b border-line-2 px-gutter py-2"><Notice tone="amber" text={note.text}><Button size="small" kind="ghost" onClick={() => { startNote.now = null; setGone(note); }}>Dismiss</Button></Notice></div>;
}
export function StartNote() { return <StartNoteBar path={usePathname()} />; }

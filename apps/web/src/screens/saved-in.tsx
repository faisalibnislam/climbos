"use client";
// One quiet line on New test: which project the report is kept in, with a way to choose another or make a new one.
import { MOST_NAME } from "@climbos/cloud/named";
import { useState } from "react";
import type { Home } from "@/lib/home";
import { Button, cx, Field, Icon, textLink } from "@/ui/kit";

export function SavedIn({ home, projects, onChoose }: { /** Null while the team's projects are loading. */ home: Home | null; projects: { host: string; name: string }[]; onChoose: (project: string) => void }) {
  const [open, setOpen] = useState(false), [name, setName] = useState("");
  const choose = (project: string) => { onChoose(project); setOpen(false); setName(""); }, add = () => { if (name.trim()) choose(name.trim()); };
  return (
    <section aria-label="Project" className="rounded-card border border-line-2 bg-surface">
      <div className="flex min-h-11 items-center gap-2.5 px-4 py-1">
        <Icon name={home?.site ? "globe" : "folder"} size={14} className="text-fg-2" />
        <p className="min-w-0 flex-1 break-words text-fg-2">{home ? <>Saved in <span className="font-medium text-fg">{home.name}</span></> : "Loading your projects"}</p>
        <button type="button" aria-expanded={open} disabled={!home} onClick={() => setOpen(!open)} className={cx(textLink, "h-10 px-1 font-medium disabled:opacity-55")}>{open ? "Close" : "Change"}</button>
      </div>
      {open && home && (
        <div className="flex flex-col gap-2 border-t border-line p-2">
          {projects.length > 0 && <ul aria-label="Projects" className="max-h-60 overflow-y-auto">{projects.map((p) => {
            const on = p.host === home.project;
            return <li key={p.host}><button type="button" aria-pressed={on} onClick={() => choose(p.host)} className="flex min-h-10 w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover"><Icon name={p.host === p.name ? "globe" : "folder"} size={13} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{p.name}</span>{on && <Icon name="check" size={12} className="text-sage" />}</button></li>;
          })}</ul>}
          {/* Not a form of its own: it stands inside the page's form, where Enter would go to the next step. */}
          <div className="flex gap-2 px-2 pb-1"><Field label="New project" placeholder="New project, such as Job search" maxLength={MOST_NAME} value={name} onChange={setName} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /><Button type="button" disabled={!name.trim()} onClick={add}>Add</Button></div>
        </div>
      )}
    </section>
  );
}

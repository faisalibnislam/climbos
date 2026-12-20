"use client";
import { useState } from "react";
import { call, useAct } from "@/lib/call";
import { Button, Icon, Notice, Select } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import type { Me, TeamId } from "./app";

const words = { "runs:read": "Read your tests and reports", "runs:write": "Start, pause and delete tests, using the team’s credit", "branding:read": "Read your branding", "emails:read": "Read your email checks and their results", "emails:write": "Check, stop and delete email addresses, using the team’s credit", "crm:read": "Read your people, companies, deals, campaigns and their history", "crm:write": "Add and change people, companies, deals, campaigns and automations", "workspace:write": "Change folders, schedules and standing instructions, invite people and rename the team" } as const;
type Scope = keyof typeof words;
export function Connect(p: { app: string; client: string; redirect: string; challenge: string; state: string | null; scopes: Scope[]; teams: Me["teams"]; team: TeamId | null; email: string; issuer: string }) {
  const [team, setTeam] = useState(p.team), { busy, error, act } = useAct();
  const back = (answer: Record<string, string>) => { const u = new URL(p.redirect); for (const [k, v] of Object.entries({ ...answer, ...(p.state ? { state: p.state } : {}), iss: p.issuer })) u.searchParams.set(k, v); location.assign(u); };
  return (
    <div className="flex h-full flex-col overflow-y-auto"><div className="p-6 in-data-mac:pt-11"><Logo size={22} /></div>
      <main className="mx-auto mb-auto mt-[6vh] w-full max-w-[420px] px-5 pb-12"><div className="flex flex-col gap-5 rounded-panel border border-line-2 bg-surface p-7 shadow-sm">
        <div><h1 className="text-page-title">Connect {p.app}?</h1><p className="mt-1 text-fg-2">You’re signed in as {p.email}. After this it goes back to {new URL(p.redirect).host}.</p></div>
        <ul className="flex flex-col gap-2">{p.scopes.map((s) => <li key={s} className="flex gap-2.5"><Icon name="check" size={13} className="mt-0.5 text-sage" />{words[s]}</li>)}</ul>
        {team && <div className="flex items-center justify-between gap-3">Team<Select label="Team" value={team} options={p.teams.map((t) => t.id)} title={(id) => p.teams.find((t) => t.id === id)!.name} onChange={setTeam} /></div>}
        <p className="text-meta text-fg-2">Only connect an app you started connecting yourself. You can disconnect it in Settings.</p>
        {error && <Notice text={error} />}
        <div className="flex gap-2"><Button size="large" className="flex-1" onClick={() => back({ error: "access_denied" })}>Cancel</Button><Button size="large" kind="primary" className="flex-1" disabled={busy || !team} onClick={() => void act(async () => { const { code } = await call("keys.approve", { team: team!, client: p.client, redirect: p.redirect, challenge: p.challenge, scopes: p.scopes }); back({ code }); })}>{busy ? "Connecting…" : "Connect"}</Button></div>
      </div></main>
    </div>
  );
}

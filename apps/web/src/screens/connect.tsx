"use client";
// The Allow page: a chat app that wants to work with a team's tests, or another website that wants to hand in audit requests.
import { useState } from "react";
import { call, useAct } from "@/lib/call";
import { credits } from "@/lib/format";
import { ASKS, type TestScope } from "@/lib/scopes";
import { Button, Icon, Notice, Select } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { AppContext, type Me, type Role, type TeamId } from "./app";
import { Proof } from "./proof";

const words: Record<TestScope, string> = { "runs:read": "Read your tests, reviews and reports", "runs:write": "Start, change and delete tests and reviews, using the team’s credit", "branding:read": "Read your branding" };
type Asked = { app: string; client: string; redirect: string; challenge: string; state: string | null; issuer: string };

/** Everything both kinds share: who asks, what for, which team, and going back with the answer. */
function Allow({ p, scopes, email, items, team, teams, onTeam, note, go, children }: { p: Asked; scopes: (TestScope | typeof ASKS)[]; email: string; items: string[]; team: TeamId | null; teams: { id: TeamId; name: string }[]; onTeam: (id: TeamId) => void; note: string; go: string; children?: React.ReactNode }) {
  const { busy, error, act } = useAct();
  const back = (answer: Record<string, string>) => { const u = new URL(p.redirect); for (const [k, v] of Object.entries({ ...answer, ...(p.state ? { state: p.state } : {}), iss: p.issuer })) u.searchParams.set(k, v); location.assign(u); };
  return (
    <div className="flex h-full flex-col overflow-y-auto"><div className="p-6 in-data-mac:pt-11"><Logo size={22} /></div>
      <main className="mx-auto mb-auto mt-[6vh] w-full max-w-[420px] px-5 pb-12"><div className="flex flex-col gap-5 rounded-panel border border-line-2 bg-surface p-7 shadow-sm">
        <div><h1 className="break-words text-page-title">Connect {p.app}?</h1><p className="mt-1 break-words text-fg-2">You’re signed in as {email}. After this it goes back to {new URL(p.redirect).host}.</p></div>
        {items.length > 0 && <ul className="flex flex-col gap-2">{items.map((s) => <li key={s} className="flex gap-2.5"><Icon name="check" size={13} className="mt-0.5 text-sage" />{s}</li>)}</ul>}
        {team && <div className="flex items-center justify-between gap-3">Team<Select label="Team" value={team} options={teams.map((t) => t.id)} title={(id) => teams.find((t) => t.id === id)!.name} onChange={onTeam} /></div>}
        {children}
        <p className="text-meta text-fg-2">{note}</p>
        {error && <Notice text={error} />}
        <div className="flex gap-2"><Button size="large" className="flex-1" onClick={() => back({ error: "access_denied" })}>Cancel</Button><Button size="large" kind="primary" className="flex-1" disabled={busy || !team} onClick={() => void act(async () => { const { code } = await call("keys.approve", { team: team!, client: p.client, redirect: p.redirect, challenge: p.challenge, scopes }); back({ code }); })}>{busy ? "Connecting…" : go}</Button></div>
      </div></main>
    </div>
  );
}

export function Connect({ scopes, teams, email, team: first, ...p }: Asked & { scopes: TestScope[]; teams: Me["teams"]; team: TeamId | null; email: string }) {
  const [team, setTeam] = useState(first);
  return <Allow p={p} scopes={scopes} email={email} items={scopes.map((s) => words[s])} team={team} teams={teams} onTeam={setTeam} go="Connect" note="Only connect an app you started connecting yourself. You can disconnect it in Settings." />;
}

/** A team whose owner or admin this is, and what counts there: the settings the app had before, or the usual ones. */
export type AuditTeam = { id: TeamId; name: string; role: Role; before: boolean; limit: number; start: "confirm" | "once" | "approve" };
const STARTS: Record<AuditTeam["start"], string> = { confirm: "People start their audit by pressing a link in an email", once: "An audit starts as soon as someone asks for it", approve: "An audit starts when someone in your team says yes" };

export function ConnectAudits({ me, teams, ...p }: Asked & { me: Me; teams: AuditTeam[] }) {
  const [team, setTeam] = useState<TeamId | null>((teams.find((t) => t.id === me.team) ?? teams[0])?.id ?? null), on = teams.find((t) => t.id === team);
  const page = (
    <Allow p={p} scopes={[ASKS]} email={me.email} team={team} teams={teams} onTeam={setTeam} go="Allow" note="Only connect an app you started connecting yourself. You can disconnect it under Audit requests, Connections."
      items={on ? ["Hand in audit requests from people on its website, and see how each one is doing", `Use this team’s credits for them, up to ${credits(on.limit)} a month`, STARTS[on.start]] : []}>
      {on ? <p className="text-fg-2">{on.before ? `${p.app} was connected to this team before. It gets its settings and requests back, and any older access it has ends. ` : ""}Change the monthly limit under Audit requests, Connections. {p.app} can’t see or start your other tests.</p>
        : <Notice tone="amber" text={`${p.app} wants to hand in audit requests, which use a team’s credits. Only an owner or admin can allow that, so ask one in your team to connect it.`} />}
    </Allow>
  );
  // The page asks who is there before it allows this, as it does before making a key.
  return <AppContext value={{ me, team: on?.id ?? me.team!, role: on?.role ?? "member", switchTeam: async () => {} }}>{page}<Proof /></AppContext>;
}

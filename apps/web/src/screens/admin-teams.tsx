"use client";
// Admin's lists of teams and people, 50 at a time, and one team's page. What staff may change is on the team's page and in a person's menu.
import type { SubjectType } from "@climbos/engine";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { credits, day, money, plural, used, when } from "@/lib/format";
import { typeLook } from "@/lib/type-looks";
import { Avatar } from "@/ui/avatar";
import { Button, Card, Confirm, Icon, Menu, Notice, Pad, Row, Select, Tag, Waiting } from "@/ui/kit";
import { roleName, useApp } from "./app";

export type Team = Answer<"admin.search">["teams"][number];
export type Person = Answer<"admin.search">["users"][number];
/** A step that asks first. */
export type Asked = { title: string; text: string; go: string; run: () => Promise<unknown> };
const again = () => refresh("admin.search", "admin.page", "admin.team");

const PAYS = ["credit", "climbos"] as const;
function Pays({ label, house, owner, onChange }: { label: string; house: boolean; owner: boolean; onChange: (on: boolean) => void }) {
  if (!owner) return <span className="w-40 text-fg-2">{house ? "climbOS pays" : "Uses credits"}</span>;
  return <Select label={`Who pays for ${label}`} className="w-40" value={house ? "climbos" : "credit"} options={PAYS} title={(p) => (p === "climbos" ? "climbOS pays" : "Uses credits")} onChange={(p) => onChange(p === "climbos")} />;
}
/** What is off until an admin allows it. */
function Extras({ label, of, owner, change }: { label: string; of: { customKeyAllowed: boolean; fixesAllowed: boolean }; owner: boolean; change: (fn: "admin.allowCustomKey" | "admin.allowFixes", allowed: boolean) => void }) {
  const on = [of.customKeyAllowed && "own key", of.fixesAllowed && "send the fix"].filter(Boolean).length;
  return (
    <Menu wide trigger={<Button aria-label={`Extras for ${label}`}>Extras{on ? `: ${on}` : ""}</Button>} items={[
      { title: "Own Anthropic key and models", on: of.customKeyAllowed, disabled: !owner, onClick: () => change("admin.allowCustomKey", !of.customKeyAllowed) },
      { title: "Send the fix to GitHub, Linear or Jira", on: of.fixesAllowed, onClick: () => change("admin.allowFixes", !of.fixesAllowed) },
    ]} />
  );
}

function TeamRow({ t, onOpen }: { t: Team; onOpen: (id: string) => void }) {
  return (
    <Row title={<button type="button" className="max-w-full truncate text-left font-medium underline-offset-2 hover:underline" onClick={() => onOpen(t.id)}>{t.name}</button>} note={`${t.owner}, since ${day(t.createdAt)}`}>
      <span className="tabular-nums text-fg-2">{t.house ? "climbOS pays" : credits(t.balance)}</span><Button aria-label={`Open ${t.name}`} onClick={() => onOpen(t.id)}>Open</Button>
    </Row>
  );
}
function PersonRow({ u, role }: { u: Person; role?: string }) {
  const { me } = useApp(), { error, act } = useAct(), [asks, setAsks] = useState<Asked | null>(null), change = (work: () => Promise<unknown>) => void act(async () => { await work(); again(); });
  return (
    <>
      <Row title={<span className="flex items-center gap-2"><Avatar name={u.name || u.email} picture={u.picture} size="sm" />{u.name || "No name yet"}{u.staff && <Tag text="Staff" />}{u.suspended && <Tag text="Suspended" tone="red" />}</span>} note={`${u.email}${role ? `. ${role}` : ""}, since ${day(u.createdAt)}`}>
        <Pays label={u.email} house={u.house} owner={me.platformOwner} onChange={(on) => change(() => call("admin.payFor", { user: u.id, on }))} />
        <Extras label={u.email} of={u} owner={me.platformOwner} change={(fn, allowed) => change(() => call(fn, { user: u.id, allowed }))} />
        <Menu trigger={<button type="button" aria-label={`More for ${u.email}`} className="grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name="ellipsis" size={14} /></button>} items={[
          ...(u.twoFactor ? [{ title: "Turn off two-factor…", onClick: () => setAsks({ title: `Turn off two-factor authentication for ${u.email}?`, text: "For someone who lost their phone and recovery codes. Check who they are first. They’re signed out everywhere, and sign in without a code until they turn it on again.", go: "Turn off", run: () => call("admin.resetSecond", { user: u.id }) }) }] : []),
          u.suspended ? { title: "Restore", onClick: () => change(() => call("admin.suspend", { user: u.id, suspended: false })) } : { title: "Suspend…", danger: true, onClick: () => setAsks({ title: `Suspend ${u.email}?`, text: "They’re signed out and can’t sign in. Teams they own can’t run tests.", go: "Suspend", run: () => call("admin.suspend", { user: u.id, suspended: true }) }) },
        ]} />
      </Row>
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={Boolean(asks)} title={asks?.title ?? ""} text={asks?.text ?? ""} actions={[{ title: asks?.go ?? "", danger: true, onClick: () => change(asks!.run) }]} onClose={() => setAsks(null)} />
    </>
  );
}

/** One page of a list. Only the last one offers the next. */
function Page({ what, cursor, last, onMore, onOpen }: { what: "people" | "teams"; cursor: string | null; last: boolean; onMore: (next: string) => void; onOpen: (id: string) => void }) {
  const { data, error } = useData("admin.page", { what, cursor });
  if (error) return <Pad><Notice text={error.message} /></Pad>;
  if (!data) return <Pad><Waiting text={what === "teams" ? "Loading teams" : "Loading people"} /></Pad>;
  return (
    <>
      {what === "teams" ? (data.rows as Team[]).map((t) => <TeamRow key={t.id} t={t} onOpen={onOpen} />) : (data.rows as Person[]).map((u) => <PersonRow key={u.id} u={u} />)}
      {last && data.next && <Pad><Button size="small" onClick={() => onMore(data.next!)}>Show 50 more</Button></Pad>}
    </>
  );
}
const LISTS = { teams: "Teams", people: "People" } as const;
export function Lists({ text, waiting, onOpen }: { text: string; /** Someone is still typing. */ waiting: boolean; onOpen: (id: string) => void }) {
  const [what, setWhat] = useState<"teams" | "people">("teams"), [cursors, setCursors] = useState<(string | null)[]>([null]), { data, error } = useData("admin.search", text ? { text } : null);
  if (waiting || (text && !data && !error)) return <Waiting text="Searching" />;
  if (error) return <Notice text={error.message} />;
  if (text) return (
    <>
      <Card title="Teams">{data!.teams.length ? data!.teams.map((t) => <TeamRow key={t.id} t={t} onOpen={onOpen} />) : <Row title={<span className="text-fg-2">No team matches</span>} />}</Card>
      <Card title="People">{data!.users.length ? data!.users.map((u) => <PersonRow key={u.id} u={u} />) : <Row title={<span className="text-fg-2">No one matches</span>} />}</Card>
    </>
  );
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="What to list" className="flex gap-1.5">{(["teams", "people"] as const).map((id) => <Button key={id} aria-pressed={what === id} kind={what === id ? "primary" : undefined} onClick={() => { setWhat(id); setCursors([null]); }}>{LISTS[id]}</Button>)}</div>
      <Card note={what === "teams" ? "Newest first" : "Newest first. When climbOS pays for a person, it covers every test they start."}>
        {cursors.map((c, n) => <Page key={`${what}${c}`} what={what} cursor={c} last={n === cursors.length - 1} onMore={(next) => setCursors((all) => [...all, next])} onOpen={onOpen} />)}
      </Card>
    </div>
  );
}

const STATUS: Record<string, string> = { finished: "Finished", failed: "Didn’t work", interrupted: "Stopped early", running: "Running", queued: "Waiting", paused: "Paused", cancelled: "Stopped" };
const KIND = { purchase: "Bought", refund: "Given back", grant: "By climbOS" } as const;
const signed = (micro: number) => (micro < 0 ? `−${credits(-micro)}` : `+${credits(micro)}`);
/** One team: who is in it, what it bought and used, and what staff may change. */
export function TeamPage({ id, onBack, onCredits, onLocalMcp }: { id: string; onBack: () => void; onCredits: (t: Team) => void; onLocalMcp: (t: Team) => void }) {
  const { me } = useApp(), { data: t, error: lost } = useData("admin.team", { team: id as never }, 30_000), { error, act } = useAct(), [asks, setAsks] = useState<Asked | null>(null), change = (work: () => Promise<unknown>) => void act(async () => { await work(); again(); });
  const back = <button type="button" onClick={onBack} className="flex items-center gap-1.5 self-start text-fg-2 hover:text-fg"><Icon name="chevron-left" size={12} />Teams and people</button>;
  if (lost) return <>{back}<Notice text={lost.message} /></>;
  if (!t) return <>{back}<Waiting text="Loading the team" /></>;
  return (
    <>
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h1 className="break-words text-page-title">{t.name}</h1><p className="text-fg-2">{t.owner}, since {day(t.createdAt)}</p></div>
        {me.platformOwner && <Menu trigger={<Button>More<Icon name="chevron-down" size={11} /></Button>} items={[
          ...(t.mac ? [{ title: "Local MCP…", onClick: () => onLocalMcp(t) }] : []),
          { title: "Delete team…", danger: true, onClick: () => setAsks({ title: `Delete “${t.name}”?`, text: "Everyone in it loses its reports, visitors and credits. We erase the reports after 30 days.", go: "Delete team", run: async () => { await call("admin.deleteTeam", { team: t.id }); onBack(); } }) },
        ]} />}
      </div>
      {error && <Notice text={error} />}
      {t.topUp?.problem && <Notice tone="amber" text={`Automatic top-up failed: ${t.topUp.problem}`} />}
      <Card title="Credits">
        <Row title={credits(t.balance)} note={`${used(t.month.used)} used this month${t.month.cost === null ? "" : `, which cost ${money(t.month.cost)} at Anthropic`}`}><Button onClick={() => onCredits(t)}>Give or take…</Button></Row>
        <Row title="Who pays for its tests"><Pays label={t.name} house={t.house} owner={me.platformOwner} onChange={(on) => change(() => call("admin.payFor", { team: t.id, on }))} /></Row>
        <Row title="Extras" note={t.hasKey && t.customKeyAllowed ? "It uses its own Anthropic key" : "Off until climbOS allows them"}><Extras label={t.name} of={t} owner={me.platformOwner} change={(fn, allowed) => change(() => call(fn, { team: t.id, allowed }))} /></Row>
        <Row title="Automatic top-up"><span className="text-fg-2">{t.topUp?.on ? `Buys the $${t.topUp.pack} package` : "Off"}</span></Row>
      </Card>
      <Card title={`People: ${t.morePeople ? "more than 100" : t.people.length}`}>{t.people.map((u) => <PersonRow key={u.id} u={u} role={roleName[u.role]} />)}</Card>
      <Card title="Purchases" note={t.orders.length === 30 ? "The newest 30" : undefined}>
        {t.orders.length ? t.orders.map((o) => <Row key={o.id} title={`$${o.price ?? (o.paid / 100).toFixed(2)} for ${credits(o.credit)}`} note={`${when(o.at)}${o.auto ? ". Bought automatically" : ""}`}>{o.refunded > 0 && <Tag text={`$${(o.refunded / 100).toFixed(2)} given back`} tone="amber" />}</Row>) : <Row title={<span className="text-fg-2">Nothing bought yet</span>} />}
      </Card>
      <Card title="Credits in and out" note={t.entries.length === 30 ? "The newest 30" : undefined}>
        {t.entries.length ? t.entries.map((e) => <Row key={e.id} title={e.note} note={`${KIND[e.kind]}, ${when(e.at)}`}><span className="tabular-nums">{signed(e.amount)}</span></Row>) : <Row title={<span className="text-fg-2">Nothing yet</span>} />}
      </Card>
      <Card title="Latest tests" note="Reading a report needs an invitation to the team.">
        {t.tests.length ? t.tests.map((r) => <Row key={r.id} title={<span className="flex min-w-0 items-center gap-2"><Icon name={typeLook(r.type as SubjectType).icon} size={14} className="shrink-0 text-fg-2" /><span className="truncate">{r.about}</span></span>} note={`${typeLook(r.type as SubjectType).title}, ${plural(r.visitors, "person", "people")}, ${when(r.at)}`}><span className="text-fg-2">{STATUS[r.status] ?? r.status}</span><span className="tabular-nums">{used(r.used)}</span></Row>) : <Row title={<span className="text-fg-2">No tests yet</span>} />}
      </Card>
      <Confirm open={Boolean(asks)} title={asks?.title ?? ""} text={asks?.text ?? ""} actions={[{ title: asks?.go ?? "", danger: true, onClick: () => change(asks!.run) }]} onClose={() => setAsks(null)} />
    </>
  );
}

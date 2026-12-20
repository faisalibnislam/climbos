"use client";
// For climbOS staff. The backend checks every call; this page only shows up for them.
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, money } from "@/lib/format";
import { Button, Card, Confirm, Empty, Field, Icon, Menu, Notice, NumberField, PageHeader, Row, Scroll, Search, Sheet, Switch, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { ModelJobs, ModelPrices } from "./models";

type Found = Answer<"admin.search">;
export function Admin() {
  const { me } = useApp(), [typed, setTyped] = useState(""), [text, setText] = useState(""), { data: o } = useData("admin.overview", me.staff ? {} : null, 15_000), { data, error: failed } = useData("admin.search", me.staff ? { text } : null), { error, act } = useAct();
  const [credit, setCredit] = useState<Found["teams"][number] | null>(null), [asks, setAsks] = useState<{ title: string; text: string; go: string; run: () => Promise<unknown> } | null>(null);
  useEffect(() => { const t = setTimeout(() => setText(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  if (!me.staff) return <Empty icon="lock" title="Nothing here" />;
  const change = (work: () => Promise<unknown>) => void act(async () => { await work(); refresh("admin.search"); });
  return (
    <>
      <PageHeader title="Admin" subtitle="Models, accounts, teams and credit across climbOS"><Search value={typed} onChange={setTyped} placeholder="Email or team name" className="w-70" /></PageHeader>
      <Scroll>
        <div className="flex flex-col gap-6">
          {(error ?? failed?.message) && <Notice text={(error ?? failed?.message)!} />}
          {o && <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">{[["Charged, 30 days", money(o.charge)], ["Claude cost", money(o.cost)], ["Margin", money(o.charge - o.cost)], ["Running, waiting", `${o.running}, ${o.queued}`]].map(([k, v]) => <div key={k} className="rounded-card border border-line-2 p-4"><dt className="text-meta text-fg-2">{k}</dt><dd className="text-figure tabular-nums">{v}</dd></div>)}</dl>}
          {o?.partial && <p className="text-meta text-fg-2">Only the newest 8,000 requests are added up.</p>}
          <Models />
          {!data ? <Waiting text="Searching" /> : <>
            <Card title="Teams" note="“Own key and models” lets the team add its own Anthropic key and choose models. “Send the fix” turns findings into GitHub, Linear or Jira tasks and prompts for coding tools. Both are off until you turn them on.">
              {!data.teams.length && <Row title={<span className="text-fg-2">No team matches</span>} />}
              {data.teams.map((t) => <Row key={t.id} title={t.name} note={`${t.owner}${t.hasKey ? ". Has its own key" : ""}`}><span className="tabular-nums">{money(t.balance)}</span><Button onClick={() => setCredit(t)}>Credit…</Button><label className="flex items-center gap-2 pl-2 text-fg-2">Own key and models<Switch label={`Own key for ${t.name}`} on={t.customKeyAllowed} onChange={(allowed) => change(() => call("admin.allowCustomKey", { team: t.id, allowed }))} /></label><label className="flex items-center gap-2 pl-2 text-fg-2">Send the fix<Switch label={`Send the fix for ${t.name}`} on={t.fixesAllowed} onChange={(allowed) => change(() => call("admin.allowFixes", { team: t.id, allowed }))} /></label></Row>)}
            </Card>
            <Card title="People" note="A switch on a person covers every team they own.">
              {!data.users.length && <Row title={<span className="text-fg-2">No one matches</span>} />}
              {data.users.map((u) => (
                <Row key={u.id} title={<span className="flex items-center gap-2">{u.name || "No name yet"}{u.staff && <Tag text="Staff" />}{u.suspended && <Tag text="Suspended" tone="red" />}</span>} note={`${u.email}, since ${day(u.createdAt)}`}>
                  <label className="flex items-center gap-2 text-fg-2">Own key and models<Switch label={`Own key for ${u.email}`} on={u.customKeyAllowed} onChange={(allowed) => change(() => call("admin.allowCustomKey", { user: u.id, allowed }))} /></label><label className="flex items-center gap-2 pl-2 text-fg-2">Send the fix<Switch label={`Send the fix for ${u.email}`} on={u.fixesAllowed} onChange={(allowed) => change(() => call("admin.allowFixes", { user: u.id, allowed }))} /></label>
                  <Menu trigger={<button type="button" aria-label={`More for ${u.email}`} className="grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name="ellipsis" size={14} /></button>} items={[
                    { title: "Reset authenticator…", onClick: () => setAsks({ title: `Reset the authenticator for ${u.email}?`, text: "Check who they are first. They’re signed out everywhere and set up a new app the next time they sign in with their email.", go: "Reset", run: () => call("admin.resetSecond", { user: u.id }) }) },
                    u.suspended ? { title: "Restore", onClick: () => change(() => call("admin.suspend", { user: u.id, suspended: false })) } : { title: "Suspend…", danger: true, onClick: () => setAsks({ title: `Suspend ${u.email}?`, text: "They’re signed out and can’t sign in. Teams they own can’t run tests.", go: "Suspend", run: () => call("admin.suspend", { user: u.id, suspended: true }) }) },
                  ]} />
                </Row>
              ))}
            </Card>
          </>}
        </div>
      </Scroll>
      {credit && <Grant team={credit} onClose={() => setCredit(null)} onDone={() => { setCredit(null); refresh("admin.search", "credits.balance"); }} />}
      <Confirm open={Boolean(asks)} title={asks?.title ?? ""} text={asks?.text ?? ""} actions={[{ title: asks?.go ?? "", danger: true, onClick: () => change(asks!.run) }]} onClose={() => setAsks(null)} />
    </>
  );
}
function Models() {
  const { data: use } = useData("models.get", {}), { busy, error, act } = useAct();
  return (
    <>
      {error && <Notice text={error} />}
      {use && <ModelJobs use={use} disabled={busy} share={1.5} visitors={10} note="For every team that hasn’t been allowed to choose. New tests use a change at once." onChange={(next) => void act(async () => { await call("models.set", { use: next }); refresh("models.get", "teams.get"); })} />}
      <ModelPrices />
    </>
  );
}
function Grant({ team, onClose, onDone }: { team: Found["teams"][number]; onClose: () => void; onDone: () => void }) {
  const [dollars, setDollars] = useState(5), [takes, setTakes] = useState(false), [reason, setReason] = useState(""), { busy, error, act } = useAct();
  return (
    <Sheet open title={`Credit for ${team.name}`} onClose={onClose} onSubmit={() => void act(async () => { await call("admin.grant", { team: team.id, dollars: takes ? -dollars : dollars, reason }); onDone(); })} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !reason.trim()}>{takes ? "Take" : "Give"} ${dollars}</Button></>}>
      <div className="flex flex-col gap-4"><p className="text-fg-2">The balance is {money(team.balance)}. The team sees the reason.</p><div className="flex items-center justify-between">Amount<NumberField label="Amount" prefix="$" min={0.01} max={1000} value={dollars} onChange={setDollars} /></div><div className="flex items-center justify-between">Take it back instead<Switch label="Take it back instead" on={takes} onChange={setTakes} /></div><Field label="Reason" placeholder="Reason" maxLength={200} value={reason} onChange={setReason} />{error && <Notice text={error} />}</div>
    </Sheet>
  );
}

"use client";
// For climbOS staff. The backend checks every call; this page only shows up for them.
import Link from "next/link";
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { models } from "@climbos/engine";
import { credits, day, DOLLAR, limitSaid, money, plural } from "@/lib/format";
import { bestModels, typesName } from "@/lib/measures";
import { Button, Card, Confirm, cx, Empty, Field, Icon, Menu, Meter, Notice, NumberField, Pad, Radios, Row, Scroll, Search, Select, Sheet, Switch, Tag, useTabInView, Waiting } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { roleName, useApp } from "./app";
import { Avatar } from "@/ui/avatar";
import { AdminConnections } from "./admin-connections";

/** The most credits the platform owner and other staff give at once. The backend holds the same limits. */
const OWNER_GRANT_MOST = 100_000, STAFF_GRANT_MOST = 10_000;
const OWNER_ONLY = "Only the platform owner changes this.";
import { ModelJobs, ModelPrices } from "./models";
import { Doors } from "./admin-doors";

type Found = Answer<"admin.search">;
export function Admin() {
  const { me } = useApp(), [typed, setTyped] = useState(""), [text, setText] = useState(""), { data: o } = useData("admin.overview", me.staff ? {} : null, 15_000), { data, error: failed } = useData("admin.search", me.staff ? { text } : null), { error, act } = useAct(), { data: account } = useData("models.account", me.platformOwner ? {} : null);
  const [tab, setTab] = useState<"accounts" | "invites" | "claude" | "connections" | "developers">("accounts"), tabs = useTabInView(tab), [credit, setCredit] = useState<Found["teams"][number] | null>(null), [access, setAccess] = useState<Found["teams"][number] | null>(null), [asks, setAsks] = useState<{ title: string; text: string; go: string; run: () => Promise<unknown> } | null>(null);
  useEffect(() => { const t = setTimeout(() => setText(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  if (!me.staff) return <Empty fill icon="lock" title="Nothing here" />;
  const change = (work: () => Promise<unknown>) => void act(async () => { await work(); refresh("admin.search"); });
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-4 border-b sm:gap-6 border-line-2 px-gutter in-data-mac:pl-[84px]">
        <span className="flex shrink-0 items-center gap-2"><span className="hidden sm:contents"><Logo size={16} /></span><span className="rounded-control bg-red px-1.5 py-0.5 text-meta font-semibold text-surface">Admin</span></span>
        <nav ref={tabs} className="-mb-px flex h-full min-w-0 flex-1 gap-5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] sm:flex-none">{([["accounts", "Teams and people"], ["invites", "Invites"], ["claude", "Claude and cost"], ["connections", "Connections"], ["developers", "API and MCP"]] as const).filter(([id]) => id !== "claude" || me.platformOwner).map(([id, name]) => <button key={id} type="button" aria-current={id === tab ? "page" : undefined} onClick={() => setTab(id)} className={cx("flex h-full items-center border-b-2 outline-offset-[-2px]", id === tab ? "border-fg font-medium" : "border-transparent text-fg-2 hover:text-fg")}>{name}</button>)}</nav>
        <span className="hidden flex-1 sm:block" />
        <Search value={typed} onChange={(v) => { setTyped(v); setTab("accounts"); }} placeholder="Email or team name" className="hidden w-64 md:block" />
        <Link href="/app" aria-label="Back to climbOS" className="flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-control border border-line px-2.5 hover:bg-hover sm:px-3"><Icon name="chevron-left" size={12} /><span className="hidden sm:inline">Back to climbOS</span></Link>
      </header>
      <Scroll width="max-w-[1080px]">
        <div className="flex flex-col gap-6">
          <div><h1 className="text-page-title">{{ accounts: "Teams and people", invites: "Invites", claude: "Claude and cost", connections: "Connections", developers: "API and MCP" }[tab]}</h1><p className="text-fg-2">{{ accounts: "Everyone using climbOS, and who pays for their tests", invites: "Add people to climbOS by email", claude: "climbOS’s Anthropic key, its limit and the model for each job", connections: "Which accounts teams can connect", developers: "Who may use climbOS from their own programs, chat apps and websites" }[tab]}</p></div>
          {(error ?? failed?.message) && <Notice text={(error ?? failed?.message)!} />}
          {account && !account.key && tab === "accounts" && <Notice tone="amber" text="Tests can’t run until you add climbOS’s Anthropic key."><button type="button" className="font-medium underline underline-offset-2" onClick={() => setTab("claude")}>Add it</button></Notice>}
          {tab === "developers" && <Doors />}
          {tab === "claude" && <>
          {o?.money && <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">{[["Claude cost, 30 days", money(o.money.cost)], ["Of that, climbOS paid", money(o.money.free)], ["Credits used", credits(o.money.charge)], ["Running, waiting", `${o.running}, ${o.queued}`]].map(([k, v]) => <div key={k} className="rounded-card border border-line-2 p-4"><dt className="text-meta text-fg-2">{k}</dt><dd className="text-figure tabular-nums">{v}</dd></div>)}</dl>}
          {o?.partial && <p className="text-meta text-fg-2">Only the newest 8,000 requests are added up.</p>}
          {o?.more && <p className="text-meta text-fg-2">More tests are running or waiting than these counts show.</p>}
          <Account />
          <LiveView />
          <Models spent={o?.money?.jobs} />
          <ModelAgreement />
          {Boolean(o?.money?.teams.length) && <Card title="Cost by team" note="What each team’s tests cost at Anthropic in the last 30 days.">{o!.money!.teams.map((t) => <Row key={t.id} title={t.name}><span className="tabular-nums">{money(t.cost)}</span></Row>)}</Card>}
          </>}
          {tab === "invites" && <Invites />}
          {tab === "connections" && <AdminConnections />}
          {tab === "accounts" && !me.platformOwner && o && <p className="text-meta text-fg-2">{plural(o.running, "test")} running, {o.queued} waiting</p>}
          {tab === "accounts" && <Search value={typed} onChange={setTyped} placeholder="Email or team name" className="md:hidden" />}
          {tab !== "accounts" ? null : !data || typed.trim() !== text ? <Waiting text="Searching" /> : <>
            <Card title="Teams" note="Choose who pays for a team’s tests. When climbOS pays, they need no credits.">
              {!data.teams.length && <Row title={<span className="text-fg-2">No team matches</span>} />}
              {data.teams.map((t) => (
                <Row key={t.id} title={t.name} note={`${t.owner}${t.hasKey && t.customKeyAllowed ? ". Uses its own key" : ""}`}>
                  <span className="tabular-nums">{credits(t.balance)}</span><Button onClick={() => setCredit(t)}>Credits…</Button>
                  <Pays label={t.name} house={t.house} owner={me.platformOwner} onChange={(on) => change(() => call("admin.payFor", { team: t.id, on }))} />
                  <Extras label={t.name} of={t} owner={me.platformOwner} change={(fn, allowed) => change(() => call(fn, { team: t.id, allowed }))} />
                  {!me.platformOwner && <Button onClick={() => setAccess(t)}>Mac app…</Button>}
                  {me.platformOwner && <Menu trigger={<button type="button" aria-label={`More for ${t.name}`} className="grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name="ellipsis" size={14} /></button>} items={[
                    { title: "Mac app and chat apps…", onClick: () => setAccess(t) },
                    { title: "Delete team…", danger: true, onClick: () => setAsks({ title: `Delete “${t.name}”?`, text: "Everyone in it loses its reports, visitors and credit. We erase the reports after 30 days.", go: "Delete team", run: () => call("admin.deleteTeam", { team: t.id }) }) },
                  ]} />}
                </Row>
              ))}
            </Card>
            <Card title="People" note="When climbOS pays for a person, it covers every test they start, in any team. Extras cover the teams they own.">
              {!data.users.length && <Row title={<span className="text-fg-2">No one matches</span>} />}
              {data.users.map((u) => (
                <Row key={u.id} title={<span className="flex items-center gap-2"><Avatar name={u.name || u.email} picture={u.picture} size="sm" />{u.name || "No name yet"}{u.staff && <Tag text="Staff" />}{u.suspended && <Tag text="Suspended" tone="red" />}</span>} note={`${u.email}, since ${day(u.createdAt)}`}>
                  <Pays label={u.email} house={u.house} owner={me.platformOwner} onChange={(on) => change(() => call("admin.payFor", { user: u.id, on }))} />
                  <Extras label={u.email} of={u} owner={me.platformOwner} change={(fn, allowed) => change(() => call(fn, { user: u.id, allowed }))} />
                  <Menu trigger={<button type="button" aria-label={`More for ${u.email}`} className="grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name="ellipsis" size={14} /></button>} items={[
                    { title: "Reset authenticator…", onClick: () => setAsks({ title: `Reset the authenticator for ${u.email}?`, text: "Check who they are first. They’re signed out everywhere and set up a new app the next time they sign in.", go: "Reset", run: () => call("admin.resetSecond", { user: u.id }) }) },
                    u.suspended ? { title: "Restore", onClick: () => change(() => call("admin.suspend", { user: u.id, suspended: false })) } : { title: "Suspend…", danger: true, onClick: () => setAsks({ title: `Suspend ${u.email}?`, text: "They’re signed out and can’t sign in. Teams they own can’t run tests.", go: "Suspend", run: () => call("admin.suspend", { user: u.id, suspended: true }) }) },
                  ]} />
                </Row>
              ))}
            </Card>
          </>}
        </div>
      </Scroll>
      {access && <MacAccess team={access} onClose={() => setAccess(null)} />}
      {credit && <Grant team={credit} most={me.platformOwner ? OWNER_GRANT_MOST : STAFF_GRANT_MOST} onClose={() => setCredit(null)} onDone={() => { setCredit(null); refresh("admin.search", "credits.balance"); }} />}
      <Confirm open={Boolean(asks)} title={asks?.title ?? ""} text={asks?.text ?? ""} actions={[{ title: asks?.go ?? "", danger: true, onClick: () => change(asks!.run) }]} onClose={() => setAsks(null)} />
    </>
  );
}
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
/** climbOS's own Anthropic key and what it may spend. */
function Account() {
  const owner = useApp().me.platformOwner, { data: a, error: lost } = useData("models.account", {}, 15_000), [key, setKey] = useState(""), [edits, setEdits] = useState(false), [removes, setRemoves] = useState(false), [most, setMost] = useState<number | null>(null), { busy, error, act } = useAct();
  if (!a) return lost ? <Notice text={lost.message} /> : <Waiting text="Opening the account" />;
  const limit = most ?? a.monthLimit / DOLLAR, share = Math.min(100, (a.spent / a.monthLimit) * 100), again = () => refresh("models.account");
  const form = <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("models.saveKey", { key }); setKey(""); setEdits(false); again(); }); }}><Field focus={edits} label="Anthropic API key" type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={setKey} />{edits && <Button onClick={() => { setEdits(false); setKey(""); }}>Cancel</Button>}<Button kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Check and save"}</Button></form>;
  return (
    <Card title="Claude" note={owner ? "One Anthropic key plays every test, unless a team uses its own. It’s kept encrypted and never shown again. The month is counted in UTC, and tests pause at the limit." : `${OWNER_ONLY} The month is counted in UTC, and tests pause at the limit.`}>
      {!a.key && <Pad className="flex flex-col gap-3"><Notice tone="amber" text="Tests can’t run until climbOS’s Anthropic key is added." />{owner && form}</Pad>}
      {a.key && (edits ? <Pad>{form}</Pad> : <Row title={`Key ending in ${a.key.tail}`} note={`Added ${day(a.key.addedAt)}`}>{owner && <><Button disabled={busy} onClick={() => setEdits(true)}>Replace…</Button><Button disabled={busy} onClick={() => setRemoves(true)}>Remove…</Button></>}</Row>)}
      <Row title="Spent this month" note={a.held > 0 ? `${money(a.held)} more is set aside for requests in progress` : undefined}><Meter value={share} label="Share of the monthly limit" className="w-40" /><span className={cx("tabular-nums", share >= 100 && "text-amber")}>{money(a.spent)} of {money(a.monthLimit)}</span></Row>
      <Row title="Stop at">{!owner ? <span className="tabular-nums text-fg-2">{money(a.monthLimit)}</span> : <><NumberField label="Monthly limit" prefix="$" min={1} max={100_000} value={limit} onChange={setMost} /><Button disabled={busy || most === null || Math.round(limit * DOLLAR) === a.monthLimit} onClick={() => void act(async () => { await call("models.setMonthLimit", { dollars: limit }); setMost(null); again(); })}>Save</Button></>}</Row>
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={removes} title="Remove climbOS’s key?" text="Every test that uses it stops, and new ones can’t run until you add another." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("models.removeKey", {}); again(); }) }]} onClose={() => setRemoves(false)} />
    </Card>
  );
}
function Models({ spent }: { spent?: NonNullable<Answer<"admin.overview">["money"]>["jobs"] }) {
  const owner = useApp().me.platformOwner, { data: use } = useData("models.get", {}), { busy, error, act } = useAct();
  return (
    <>
      {error && <Notice text={error} />}
      {use && <ModelJobs use={use} disabled={busy || !owner} amounts visitors={10} spent={spent ?? {}} note={owner ? "For every team that doesn’t choose its own. New tests use a change at once." : OWNER_ONLY} onChange={(next) => void act(async () => { await call("models.set", { use: next }); refresh("models.get", "teams.get"); })} />}
      <ModelPrices />
    </>
  );
}
/** Which model's simulated people agreed most often with real results, by type. Staff only: teams see their own counts, never the model. */
export function ModelAgreement() {
  const { me } = useApp(), { data, error } = useData("outcomes.models", me.staff ? {} : null), none = "Not enough real results yet.";
  if (!me.staff) return null;
  const best = data && bestModels(data), title = (id: string) => models.find((m) => m.id === id)?.title ?? id;
  return (
    <Card title="Which model agreed most often" note="Counts how often the test that did better with simulated people also did better for real, over every team. This isn’t a forecast.">
      {error ? <Pad><Notice text={error.message} /></Pad> : !best ? <Pad><Waiting text="Counting real results" /></Pad> : best.length ? best.map(({ subject, best: b, most: m }) => <Row key={subject} title={typesName(subject)}><span className={cx("tabular-nums", !b && "text-fg-2")}>{b ? `${title(b.model)}, ${b.agreed} of ${b.pairs} pairs` : m ? `${title(m.model)}, ${m.agreed} of ${m.pairs} pairs, too few pairs to compare models` : none}</span></Row>) : <Row title={none} />}
    </Card>
  );
}
function Grant({ team, most, onClose, onDone }: { team: Found["teams"][number]; most: number; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(500), [takes, setTakes] = useState(false), [reason, setReason] = useState(""), { busy, error, act } = useAct();
  return (
    <Sheet open title={`Credits for ${team.name}`} onClose={onClose} onSubmit={() => void act(async () => { await call("admin.grant", { team: team.id, credits: takes ? -amount : amount, reason }); onDone(); })} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !reason.trim()}>{takes ? "Take" : "Give"} {limitSaid(amount / 100)}</Button></>}>
      <div className="flex flex-col gap-4"><p className="text-fg-2">The team has {credits(team.balance)}. It sees the reason. Up to {limitSaid(most / 100)} at once.</p><div className="flex items-center justify-between">Credits<NumberField label="Credits" min={1} max={most} value={amount} onChange={(n) => setAmount(Math.round(n))} /></div><div className="flex items-center justify-between">Take it back instead<Switch label="Take it back instead" on={takes} onChange={setTakes} /></div><Field label="Reason" placeholder="Reason" maxLength={200} value={reason} onChange={setReason} />{error && <Notice text={error} />}</div>
    </Sheet>
  );
}
const SHARED = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|mac|aol|proton|protonmail|gmx|zoho)\./;
/** A first name for a new team: from their website, else their company address, else their own name. */
export function teamFor(email: string, site = "") {
  const [who = "", host = ""] = email.split("@"), from = site.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#\s]/)[0] || (SHARED.test(host) ? "" : host), word = (from ? from.split(".").at(-2) ?? from : who.split(/[.+_\d]/)[0] || who).slice(0, 50);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Invite someone to a team that exists, or make a team for them that they'll own. */
function Invites() {
  const { platformOwner } = useApp().me, most = platformOwner ? OWNER_GRANT_MOST : STAFF_GRANT_MOST, { data: teams } = useData("admin.teams", {}), { data: open } = useData("admin.invites", {}, 30_000), { data: asked } = useData("requests.list", {}, 30_000), { busy, error, act } = useAct();
  const [email, setEmail] = useState(""), [where, setWhere] = useState<"new" | "team">("new"), [name, setName] = useState(""), [team, setTeam] = useState(""), [role, setRole] = useState<"admin" | "member" | "viewer">("member"), [starting, setStarting] = useState(0), [sent, setSent] = useState(""), [cancels, setCancels] = useState<Answer<"admin.invites">[number] | null>(null);
  const chosen = team || teams?.[0]?.id || "", again = () => refresh("admin.invites", "requests.list", "admin.teams", "admin.search");
  const ready = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) && (where === "new" ? name.trim().length > 0 : Boolean(chosen));
  const send = () => void act(async () => {
    await call("admin.invite", { email: email.trim(), ...(where === "new" ? { newTeam: name.trim() } : { team: chosen as never, role }), ...(starting > 0 ? { credits: starting } : {}) });
    setSent(email.trim()); setEmail(""); setName(""); setStarting(0); again();
  });
  return (
    <>
      {platformOwner && <SignUpRule />}
      {asked && asked.length > 0 && <Card title={asked.length === 1 ? "1 request" : `${asked.length} requests`} note="People who asked for an invitation on the website. Inviting someone takes them off this list.">
        {asked.map((r) => (
          <Row key={r.id} title={<span className="flex flex-wrap items-center gap-2">{r.email}{r.has && <Tag text={r.has === "account" ? "Has an account" : "Invited"} />}</span>} note={<>{[r.site, r.wants].filter(Boolean).map((x) => <span key={x} className="block break-words">{x}</span>)}Asked {day(r.createdAt)}</>}>
            <Button disabled={busy} onClick={() => { setEmail(r.email); setName(teamFor(r.email, r.site)); setWhere("new"); setSent(""); document.getElementById("invite-someone")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" }); }}>Invite…</Button>
            <Button disabled={busy} onClick={() => void act(async () => { await call("requests.remove", { id: r.id }); again(); })}>Remove</Button>
          </Row>
        ))}
      </Card>}
      <div id="invite-someone" /><Card title="Invite someone" note="They get an email, sign in with Google or set a password with this address, then set up their authenticator.">
        <Pad className="flex flex-col gap-4">
          <Field label="Email" type="email" placeholder="name@company.com" autoComplete="off" value={email} onChange={(v) => { setEmail(v); setSent(""); }} />
          <Radios label="Team" value={where} onChange={setWhere} options={[{ id: "new", title: "A new team for them", note: "They become its owner when they join." }, { id: "team", title: "A team that exists", note: "They join it with the role you choose." }]} />
          {where === "new" ? <Field label="Team name" placeholder="Team name" maxLength={60} value={name} onChange={setName} /> : (
            <div className="flex flex-wrap gap-3">
              {teams?.length ? <Select label="Team" className="w-64" value={chosen} options={teams.map((t) => t.id as string)} title={(id) => teams.find((t) => t.id === id)?.name ?? ""} onChange={setTeam} /> : <p className="text-fg-2">No teams yet.</p>}
              <Select label="Role" className="w-40" value={role} options={["admin", "member", "viewer"] as const} title={(r) => roleName[r]} onChange={setRole} />
            </div>
          )}
          <div className="flex items-center justify-between gap-4"><span>Starting credits <span className="text-fg-2">(optional)</span></span><NumberField label="Starting credits" min={0} max={most} value={starting} onChange={(n) => setStarting(Math.round(n))} /></div>
          {error && <Notice text={error} />}
          {sent && <Notice tone="sage" text={`Invitation sent to ${sent}.`} />}
          <div className="flex justify-end"><Button kind="primary" disabled={busy || !ready} onClick={send}>{busy ? "Sending…" : "Send invitation"}</Button></div>
        </Pad>
      </Card>
      <Card title="Open invitations" note="Sent and not yet accepted. Each lasts 14 days; sending it again restarts the 14 days.">
        {!open ? <Waiting text="Loading invitations" /> : !open.length ? <Row title={<span className="text-fg-2">No open invitations</span>} /> : open.map((i) => (
          <Row key={i.id} title={<span className="flex items-center gap-2">{i.email}<Tag text={roleName[i.role]} /></span>} note={`${i.team}. Sent by ${i.by || "climbOS"}, ends ${day(i.expiresAt)}`}>
            <Button disabled={busy} onClick={() => void act(async () => { await call("admin.resendInvite", { id: i.id }); again(); })}>Send again</Button>
            <Button disabled={busy} onClick={() => setCancels(i)}>Cancel…</Button>
          </Row>
        ))}
      </Card>
      <Confirm open={Boolean(cancels)} title={`Cancel the invitation to ${cancels?.email ?? ""}?`} text="The link in their email stops working. A team made for them stays, empty, until you delete it." actions={[{ title: "Cancel invitation", danger: true, onClick: () => void act(async () => { await call("admin.cancelInvite", { id: cancels!.id }); again(); }) }]} onClose={() => setCancels(null)} />
    </>
  );
}

const LIVE_TO = ["everyone", "staff", "nobody"] as const;
/** Whether a running test shows each visitor step by step, and to whom. */
function LiveView() {
  const owner = useApp().me.platformOwner, { data, error: lost } = useData("models.account", {}), { error, act } = useAct();
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading the live view setting" />;
  return (
    <Card title="Live test view" note="Shows each visitor's screen, clicks and thoughts while a test runs. Anyone it's off for sees a simple card per visitor.">
      <Row title="Who sees it">
        <Select label="Who sees the live test view" className="w-56" disabled={!owner} value={data.liveView} options={LIVE_TO} title={(w) => ({ everyone: "Everyone", staff: "Only climbOS staff", nobody: "Nobody" })[w]} onChange={(to) => void act(async () => { await call("models.setLiveView", { to }); refresh("models.account"); })} />
      </Row>
      {error && <Pad><Notice text={error} /></Pad>}
    </Card>
  );
}

/** Who can make an account. The website changes its buttons with it, within a few minutes. */
function SignUpRule() {
  const owner = useApp().me.platformOwner, { data, error: lost } = useData("models.account", {}), { busy, error, act } = useAct(), [ask, setAsk] = useState(false);
  const set = (open: boolean) => void act(async () => { await call("models.setSignUp", { open }); refresh("models.account"); });
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading the sign-up setting" />;
  return (
    <Card title="Sign-up" note="Off, only people you invite can make an account, and the website says climbOS is invite only.">
      <Row title="Anyone can sign up" note="New people get a team of their own, with no credits. The website shows Sign up within five minutes.">
        <Switch label="Anyone can sign up" on={data.openSignUp} disabled={!owner || busy} onChange={(on) => (on ? setAsk(true) : set(false))} />
      </Row>
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={ask} title="Let anyone sign up?" text="Do this once people can buy credits and the terms have been reviewed. You can turn it off again; accounts made meanwhile stay." actions={[{ title: "Open sign-up", onClick: () => set(true) }]} onClose={() => setAsk(false)} />
    </Card>
  );
}

const OVERRIDES = ["team", "on", "off"] as const;
type Override = (typeof OVERRIDES)[number];
const overrideOf = (v: boolean | null): Override => (v === null ? "team" : v ? "on" : "off");
/** Who in a team may use the Mac app, and local MCP: a chat app on their Mac doing the AI work on its own plan. Mac app only, never on the website. */
function MacAccess({ team, onClose }: { team: Found["teams"][number]; onClose: () => void }) {
  const [limit, setLimit] = useState(100), { data, error: failed } = useData("localMcp.adminOf", { team: team.id, limit }), { busy, error, act } = useAct();
  const set = (what: "localMcp" | "macApp", on: boolean | null, user?: string) => void act(async () => { await call("localMcp.adminSet", { team: team.id, what, on, ...(user ? { user: user as never } : {}) }); refresh("localMcp.adminOf", "localMcp.status"); });
  const pick = (label: string, value: boolean | null, teamOn: boolean, change: (on: boolean | null) => void) => <Select label={label} className="w-40" disabled={busy} value={overrideOf(value)} options={OVERRIDES} title={(o) => (o === "team" ? `Team setting (${teamOn ? "on" : "off"})` : o === "on" ? "On" : "Off")} onChange={(o) => change(o === "team" ? null : o === "on")} />;
  return (
    <Sheet open title={`Mac app for ${team.name}`} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        {(error ?? failed?.message) && <Notice text={(error ?? failed?.message)!} />}
        {!data ? <Waiting text="Loading the team’s people" /> : <>
          <Card note="Staff always have the Mac app. Changes need a fresh code from your authenticator.">
            <Row title="Mac app" note="People in this team can sign in to the Mac app."><Switch label="Mac app" on={data.macApp ?? false} disabled={busy} onChange={(on) => set("macApp", on)} /></Row>
            <Row title="Local MCP" note={`A chat app on their Mac does the AI work, with no credit. Usually ${data.localMcpDefault ? "on" : "off"} here.`}><Switch label="Local MCP" on={data.localMcp ?? data.localMcpDefault} disabled={busy} onChange={(on) => set("localMcp", on)} /></Row>
          </Card>
          <Card title="People">
            {data.people.map((p) => (
              <Row key={p.id} title={<span className="flex items-center gap-2">{p.name || p.email}{p.staff && <Tag text="Staff" />}</span>} note={`${roleName[p.role]}. Mac app ${p.has.macApp ? "on" : "off"}, local MCP ${p.has.localMcp ? "on" : "off"}`}>
                {!p.staff && pick(`Mac app for ${p.email}`, p.macApp, data.macApp ?? false, (on) => set("macApp", on, p.id))}
                {pick(`Local MCP for ${p.email}`, p.localMcp, data.localMcp ?? data.localMcpDefault, (on) => set("localMcp", on, p.id))}
              </Row>
            ))}
            {data.more && <Pad><Button size="small" onClick={() => setLimit((n) => n + 100)}>Show more people</Button></Pad>}
          </Card>
        </>}
      </div>
    </Sheet>
  );
}

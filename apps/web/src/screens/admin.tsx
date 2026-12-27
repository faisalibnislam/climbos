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
import { AdminOverview } from "./admin-overview";
import { Lists, TeamPage, type Team } from "./admin-teams";

const TABS = [["overview", "Overview"], ["accounts", "Teams and people"], ["invites", "Invites"], ["claude", "Claude and cost"], ["connections", "Connections"], ["developers", "API and MCP"]] as const;
export function Admin() {
  const { me } = useApp(), [typed, setTyped] = useState(""), [text, setText] = useState(""), { data: o } = useData("admin.overview", me.staff ? {} : null, 15_000), { data: account } = useData("models.account", me.platformOwner ? {} : null);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("overview"), tabs = useTabInView(tab), [team, setTeam] = useState<string | null>(null), [credit, setCredit] = useState<Team | null>(null), [access, setAccess] = useState<Team | null>(null);
  const go = (to: typeof tab) => { setTab(to); setTeam(null); }, open = (id: string) => { setTab("accounts"); setTeam(id); };
  useEffect(() => { const t = setTimeout(() => setText(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  if (!me.staff) return <Empty fill icon="lock" title="Nothing here" />;
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-4 border-b sm:gap-6 border-line-2 px-gutter in-data-mac:pl-[84px]">
        <span className="flex shrink-0 items-center gap-2"><span className="hidden sm:contents"><Logo size={16} /></span><span className="rounded-control bg-red px-1.5 py-0.5 text-meta font-semibold text-surface">Admin</span></span>
        <nav ref={tabs} className="-mb-px flex h-full min-w-0 flex-1 gap-5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] sm:flex-initial min-[68.75rem]:flex-none">{TABS.filter(([id]) => id !== "claude" || me.platformOwner).map(([id, name]) => <button key={id} type="button" aria-current={id === tab ? "page" : undefined} onClick={() => go(id)} className={cx("flex h-full items-center border-b-2 outline-offset-[-2px]", id === tab ? "border-fg font-medium" : "border-transparent text-fg-2 hover:text-fg")}>{name}</button>)}</nav>
        <span className="hidden flex-1 min-[1100px]:block" />
        <Search value={typed} onChange={(v) => { setTyped(v); go("accounts"); }} placeholder="Name, email or website" className="hidden w-64 min-[1100px]:block" />
        <Link href="/app" aria-label="Back to climbOS" className="ml-auto flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-control border border-line px-2.5 hover:bg-hover sm:px-3"><Icon name="chevron-left" size={12} /><span className="hidden sm:inline">Back to climbOS</span></Link>
      </header>
      <main className="flex min-h-0 flex-1 flex-col"><Scroll width="max-w-[1080px]">
        <div className="flex flex-col gap-6">
          {!team && <div><h1 className="text-page-title">{TABS.find(([id]) => id === tab)![1]}</h1><p className="text-fg-2">{{ overview: "What needs you, and how climbOS is doing", accounts: "Everyone using climbOS, and who pays for their tests", invites: "Add people to climbOS by email", claude: "climbOS’s keys at Anthropic and Google, their limits and the model for each job", connections: "Which accounts teams can connect", developers: "Who may use climbOS from their own programs, chat apps and websites" }[tab]}</p></div>}
          {account && !account.key && tab === "overview" && <Notice tone="amber" text="Tests can’t run until you add climbOS’s Anthropic key."><button type="button" className="font-medium underline underline-offset-2" onClick={() => go("claude")}>Add it</button></Notice>}
          {tab === "developers" && <Doors />}
          {tab === "claude" && <>
          {o?.money && <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">{[["AI cost, 30 days", money(o.money.cost)], ["Of that, climbOS paid", money(o.money.free)], ["Credits used", credits(o.money.charge)], ["Running, waiting", `${o.running}, ${o.queued}`]].map(([k, v]) => <div key={k} className="rounded-card border border-line-2 p-4"><dt className="text-meta text-fg-2">{k}</dt><dd className="text-figure tabular-nums">{v}</dd></div>)}</dl>}
          {o?.more && <p className="text-meta text-fg-2">More tests are running or waiting than these counts show.</p>}
          <Account />
          <Listening />
          <LiveView />
          <Models spent={o?.money?.jobs} />
          <ModelAgreement />
          {Boolean(o?.money?.teams.length) && <Card title="Cost by team" note="The ten that cost most this month, at Anthropic and at Google.">{o!.money!.teams.map((t) => <Row key={t.id} title={t.name}><span className="tabular-nums">{money(t.cost)}</span></Row>)}</Card>}
          </>}
          {tab === "invites" && <Invites />}
          {tab === "connections" && <AdminConnections />}
          {tab === "overview" && <><AdminOverview onTeam={open} />{o && <p className="text-meta text-fg-2">{plural(o.running, "test")} running, {o.queued} waiting{o.more && ", and more"}</p>}</>}
          {tab === "accounts" && !team && <Search value={typed} onChange={setTyped} placeholder="Name, email or website" className="min-[1100px]:hidden" />}
          {tab === "accounts" && (team ? <TeamPage id={team} onBack={() => setTeam(null)} onCredits={setCredit} onLocalMcp={setAccess} /> : <Lists text={text} waiting={typed.trim() !== text} onOpen={open} />)}
        </div>
      </Scroll></main>
      {access && <MacAccess team={access} onClose={() => setAccess(null)} />}
      {credit && <Grant team={credit} most={me.platformOwner ? OWNER_GRANT_MOST : STAFF_GRANT_MOST} onClose={() => setCredit(null)} onDone={() => { setCredit(null); refresh("admin.search", "admin.page", "admin.team", "credits.balance"); }} />}
    </>
  );
}
/** climbOS's own Anthropic key and what it may spend. */
function Account() {
  const owner = useApp().me.platformOwner, { data: a, error: lost } = useData("models.account", {}, 15_000), [key, setKey] = useState(""), [edits, setEdits] = useState(false), [removes, setRemoves] = useState(false), { busy, error, act } = useAct();
  if (!a) return lost ? <Notice text={lost.message} /> : <Waiting text="Opening the account" />;
  const again = () => refresh("models.account");
  const form = <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("models.saveKey", { key }); setKey(""); setEdits(false); again(); }); }}><Field focus={edits} label="Anthropic API key" type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={setKey} />{edits && <Button onClick={() => { setEdits(false); setKey(""); }}>Cancel</Button>}<Button kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Check and save"}</Button></form>;
  return (
    <Card title="Claude" note={owner ? "One Anthropic key plays every test, unless a team uses its own. It’s kept encrypted and never shown again. The month is counted in UTC, and tests pause at the limit." : `${OWNER_ONLY} The month is counted in UTC, and tests pause at the limit.`}>
      {!a.key && <Pad className="flex flex-col gap-3"><Notice tone="amber" text="Tests can’t run until climbOS’s Anthropic key is added." />{owner && form}</Pad>}
      {a.key && (edits ? <Pad>{form}</Pad> : <Row title={`Key ending in ${a.key.tail}`} note={`Added ${day(a.key.addedAt)}`}>{owner && <><Button disabled={busy} onClick={() => setEdits(true)}>Replace…</Button><Button disabled={busy} onClick={() => setRemoves(true)}>Remove…</Button></>}</Row>)}
      <Month of={a} owner={owner} busy={busy} onSave={(dollars) => act(async () => { await call("models.setMonthLimit", { dollars }); again(); })} />
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={removes} title="Remove climbOS’s key?" text="Every test that uses it stops, and new ones can’t run until you add another." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("models.removeKey", {}); again(); }) }]} onClose={() => setRemoves(false)} />
    </Card>
  );
}
/** What a key has spent this month, and where it stops. */
function Month({ of: a, owner = true, busy, onSave }: { of: { spent: number; held: number; monthLimit: number }; owner?: boolean; busy: boolean; onSave: (dollars: number) => Promise<boolean> }) {
  const [most, setMost] = useState<number | null>(null), limit = most ?? a.monthLimit / DOLLAR, share = Math.min(100, (a.spent / a.monthLimit) * 100);
  return (
    <>
      <Row title="Spent this month" note={a.held > 0 ? `${money(a.held)} more is set aside for requests in progress` : undefined}><Meter value={share} label="Share of the monthly limit" className="w-40" /><span className={cx("tabular-nums", share >= 100 && "text-amber")}>{money(a.spent)} of {money(a.monthLimit)}</span></Row>
      <Row title="Stop at">{!owner ? <span className="tabular-nums text-fg-2">{money(a.monthLimit)}</span> : <><NumberField label="Monthly limit" prefix="$" min={1} max={100_000} value={limit} onChange={setMost} /><Button disabled={busy || most === null || Math.round(limit * DOLLAR) === a.monthLimit} onClick={() => void onSave(limit).then((saved) => { if (saved) setMost(null); })}>Save</Button></>}</Row>
    </>
  );
}
/** Google's key, which hears and watches what customers test, since Claude can't. Customers only ever read "listening". */
export function Listening() {
  const { data: a, error: lost } = useData("models.listenAccount", {}, 15_000), [key, setKey] = useState(""), [edits, setEdits] = useState(false), [removes, setRemoves] = useState(false), { busy, error, act } = useAct();
  if (!a) return lost ? <Notice text={lost.message} /> : <Waiting text="Opening the settings for listening" />;
  const again = () => refresh("models.listenAccount"), set = (to: { model?: string; links?: boolean; dollars?: number }) => act(async () => { await call("models.setListen", to); again(); }), of = (id: string) => a.models.find((m) => m.id === id)!;
  const form = <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("models.saveListenKey", { key }); setKey(""); setEdits(false); again(); }); }}><Field focus={edits} label="Google AI key" type="password" autoComplete="off" placeholder="Google AI key" value={key} onChange={setKey} />{edits && <Button onClick={() => { setEdits(false); setKey(""); }}>Cancel</Button>}<Button kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Check and save"}</Button></form>;
  return (
    <Card title="Listening" note="Claude can’t hear or watch, so a Google model describes videos and recordings for the visitors. It always takes credits. Use a key on a paid plan: it’s kept encrypted and never shown again. At the limit new listening stops, and other tests go on.">
      {!a.key && <Pad className="flex flex-col gap-3"><Notice tone="amber" text="Videos and recordings can’t be tested until Google’s key is added." />{form}</Pad>}
      {a.key && (edits ? <Pad>{form}</Pad> : <Row title={`Key ending in ${a.key.tail}`} note={`Added ${day(a.key.addedAt)}`}><Button disabled={busy} onClick={() => setEdits(true)}>Replace…</Button><Button disabled={busy} onClick={() => setRemoves(true)}>Remove…</Button></Row>)}
      <Month of={a} busy={busy} onSave={(dollars) => set({ dollars })} />
      <Row title="Model" note={`${money(of(a.model).input * DOLLAR)} for a million tokens read and ${money(of(a.model).output * DOLLAR)} for a million written, today`}><Select label="Model that listens" className="w-56" disabled={busy} value={a.model} options={a.models.map((m) => m.id)} title={(id) => of(id).title} onChange={(model) => void set({ model })} /></Row>
      <Row title="YouTube links" note="Google calls links a trial that may change. Off, people can only add files."><Switch label="YouTube links" on={a.links} disabled={busy} onChange={(links) => void set({ links })} /></Row>
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={removes} title="Remove Google’s key?" text="Videos and recordings can’t be tested until you add another. Tests that were listened to already go on." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("models.removeListenKey", {}); again(); }) }]} onClose={() => setRemoves(false)} />
    </Card>
  );
}
function Models({ spent }: { spent?: NonNullable<Answer<"admin.overview">["money"]>["jobs"] }) {
  const owner = useApp().me.platformOwner, { data: use } = useData("models.get", {}), { data: figures } = useData("models.figures", use ? { use } : null), { busy, error, act } = useAct();
  return (
    <>
      {error && <Notice text={error} />}
      {use && <ModelJobs use={use} disabled={busy || !owner} costs={figures?.costs} amounts={figures ?? null} visitors={10} spent={spent ?? {}} note={owner ? "For every team that doesn’t choose its own. New tests use a change at once." : OWNER_ONLY} onChange={(next) => void act(async () => { await call("models.set", { use: next }); refresh("models.get", "teams.get"); })} />}
      {figures && <ModelPrices prices={figures.models} />}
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
function Grant({ team, most, onClose, onDone }: { team: Team; most: number; onClose: () => void; onDone: () => void }) {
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
  const { platformOwner } = useApp().me, most = platformOwner ? OWNER_GRANT_MOST : STAFF_GRANT_MOST, { data: teams } = useData("admin.teams", {}), { data: open, error: lost } = useData("admin.invites", {}, 30_000), { data: asked } = useData("requests.list", {}, 30_000), { busy, error, act } = useAct();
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
          <Row key={r.id} title={<span className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words">{r.email}</span>{r.has && <Tag text={r.has === "account" ? "Has an account" : "Invited"} />}</span>} note={<>{[r.site, r.wants].filter(Boolean).map((x) => <span key={x} className="block break-words">{x}</span>)}Asked {day(r.createdAt)}</>}>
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
        {!open ? (lost ? <Notice text={lost.message} /> : <Waiting text="Loading invitations" />) : !open.length ? <Row title={<span className="text-fg-2">No open invitations</span>} /> : open.map((i) => (
          <Row key={i.id} title={<span className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words">{i.email}</span><Tag text={roleName[i.role]} /></span>} note={`${i.team}. Sent by ${i.by || "climbOS"}, ends ${day(i.expiresAt)}`}>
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
const MISSING = { polar: "Payments: Polar’s keys and all four packages", bot: "The check for scripts: Cloudflare Turnstile’s two keys", claude: "climbOS’s Anthropic key", mail: "Sending email: Resend’s key" } as const;
function SignUpRule() {
  const owner = useApp().me.platformOwner, { data, error: lost } = useData("models.account", {}), { busy, error, act } = useAct(), [ask, setAsk] = useState(false);
  const set = (open: boolean) => void act(async () => { await call("models.setSignUp", { open }); refresh("models.account"); });
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading the sign-up setting" />;
  return (
    <Card title="Sign-up" note="Off, only people you invite can make an account, and the website says climbOS is invite only.">
      <Row title="Anyone can sign up" note="New people get a team of their own, with no credits. The website shows Sign up within five minutes.">
        <Switch label="Anyone can sign up" on={data.openSignUp} disabled={!owner || busy || (!data.openSignUp && data.missing.length > 0)} onChange={(on) => (on ? setAsk(true) : set(false))} />
      </Row>
      {!data.openSignUp && data.missing.length > 0 && <Pad className="flex flex-col gap-1.5 text-fg-2"><p>Before it can open, these are still missing:</p><ul className="flex list-disc flex-col gap-1 pl-5">{data.missing.map((m) => <li key={m}>{MISSING[m]}</li>)}</ul></Pad>}
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={ask} title="Let anyone sign up?" text="Do this once people can buy credits and the terms have been reviewed. You can turn it off again; accounts made meanwhile stay." actions={[{ title: "Open sign-up", onClick: () => set(true) }]} onClose={() => setAsk(false)} />
    </Card>
  );
}

const OVERRIDES = ["team", "on", "off"] as const;
type Override = (typeof OVERRIDES)[number];
const overrideOf = (v: boolean | null): Override => (v === null ? "team" : v ? "on" : "off");
/** Local MCP in one of the owner's own teams: a chat app on their Mac doing the AI work on its own plan. Mac app only, never on the website. */
function MacAccess({ team, onClose }: { team: Team; onClose: () => void }) {
  const [limit, setLimit] = useState(100), { data, error: failed } = useData("localMcp.adminOf", { team: team.id, limit }), { busy, error, act } = useAct();
  const set = (on: boolean | null, user?: string) => void act(async () => { await call("localMcp.adminSet", { team: team.id, on, ...(user ? { user: user as never } : {}) }); refresh("localMcp.adminOf", "localMcp.status"); });
  return (
    <Sheet open title={`Local MCP for ${team.name}`} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        {(error ?? failed?.message) && <Notice text={(error ?? failed?.message)!} />}
        {!data ? <Waiting text="Loading the team’s people" /> : <>
          <Card note="Everyone in your own teams has the Mac app, and nobody else. Changes need a fresh code from your authenticator.">
            <Row title="Local MCP" note="A chat app on their Mac does the AI work, with no credits"><Switch label="Local MCP" on={data.localMcp} disabled={busy} onChange={(on) => set(on)} /></Row>
          </Card>
          <Card title="People">
            {data.people.map((p) => (
              <Row key={p.id} title={p.name || p.email} note={`${roleName[p.role]}. Local MCP ${p.has ? "on" : "off"}`}>
                <Select label={`Local MCP for ${p.email}`} className="w-40" disabled={busy} value={overrideOf(p.localMcp)} options={OVERRIDES} title={(o) => (o === "team" ? `Team setting (${data.localMcp ? "on" : "off"})` : o === "on" ? "On" : "Off")} onChange={(o) => set(o === "team" ? null : o === "on", p.id)} />
              </Row>
            ))}
            {data.more && <Pad><Button size="small" onClick={() => setLimit((n) => n + 100)}>Show more people</Button></Pad>}
          </Card>
        </>}
      </div>
    </Sheet>
  );
}

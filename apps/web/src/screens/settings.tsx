"use client";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ModelUse } from "@climbos/engine";
import { call, Problem, refresh, useAct, useData, type Answer } from "@/lib/call";
import { logged } from "@/lib/connect";
import { CREDIT } from "@climbos/cloud/money";
import { credits, day, DOLLAR, limitSaid, money, plural, used, when } from "@/lib/format";
import { askMac, useMacSignIns } from "@/lib/mac";
import { ChatApps, useLocalMcp } from "./chat-app";
import { Button, Card, Check, Confirm, Copy, cx, Field, Icon, type IconName, Menu, Notice, NumberField, Pad, PageHeader, Row, Scroll, Select, Sheet, Switch, Tag, TextArea, useTabInView, textLink, Waiting, inlineLink } from "@/ui/kit";
import { manages, type Role, roleName, roleNote, spends, useApp, VIEWER_NOTE } from "./app";
import { Avatar, TeamAvatar, squarePicture } from "@/ui/avatar";
import { ModelJobs } from "./models";
import { Spending } from "./spending";
import { currentTheme, setTheme, themeTitle, type Theme } from "@/ui/theme";
import { Channels } from "./settings-channels";
import { Connections as Accounts, problemIn, useAccounts, useCameBack } from "./settings-connections";
import { Authenticator, CodeField, Codes } from "./sign-in";
import { DigestCard } from "./settings-digest";
import { PublicLinks } from "./settings-public";

type Team = Answer<"teams.get">;
const SECTIONS: { id: string; title: string; icon: IconName; subtitle: string; page: (p: { t: Team }) => ReactNode }[] = [
  { id: "account", title: "Account", icon: "user", subtitle: "You, and how you sign in", page: Account },
  { id: "team", title: "Team", icon: "users", subtitle: "Who can see and run tests", page: TeamPage },
  { id: "credits", title: "Credits", icon: "circle-dollar", subtitle: "What is left, what tests used, and buying more", page: Credits },
  { id: "testing", title: "Testing", icon: "play", subtitle: "What new tests start with", page: Testing },
  { id: "branding", title: "Branding", icon: "image", subtitle: "Your name on reports you share", page: Branding },
  // Listed only when there is something in it: see Settings.
  { id: "accounts", title: "Connections", icon: "key", subtitle: "Accounts climbOS can read from", page: Accounts },
  { id: "connections", title: "API and apps", icon: "plug", subtitle: "Use climbOS from other services", page: Connections },
];

/** Choose, change or remove a person's picture. A team's owner and admins pass `team` to change someone else's. */
/** The team's own picture, for owners and admins. */
function TeamPictureEdit({ team, name, picture }: { team: Team["id"]; name: string; picture: string | null }) {
  const file = useRef<HTMLInputElement>(null), { busy, error, act } = useAct();
  const save = (data: string | null) => act(async () => { await call("teamPicture.save", { team, picture: data }); refresh("auth.me", "teams.get"); });
  const pick = (f: File | undefined) => f && void act(async () => { await save(await squarePicture(f).catch((e: Error) => { throw new Problem("invalid", e.message); })); });
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-2">
        <TeamAvatar name={name} logo={picture} size="md" />
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
        <Button disabled={busy} onClick={() => file.current?.click()}>{picture ? "Change…" : "Choose…"}</Button>
        {picture && <Button kind="ghost" disabled={busy} onClick={() => void save(null)}>Remove</Button>}
      </div>
      {busy && <Waiting text="Saving the picture…" className="w-48" />}
      {error && <p className="text-meta text-red">{error}</p>}
    </div>
  );
}

function PictureEdit({ user, name, picture, team }: { user: Team["people"][number]["id"]; name: string; picture: string | null; team?: Team["id"] }) {
  const file = useRef<HTMLInputElement>(null), { busy, error, act } = useAct();
  const save = (data: string | null) => act(async () => { await call("picture.save", { user, team, picture: data }); refresh("auth.me", "teams.get"); });
  const pick = (f: File | undefined) => f && void act(async () => {
    const data = await squarePicture(f).catch((e: Error) => { throw new Problem("invalid", e.message); });
    await call("picture.save", { user, team, picture: data }); refresh("auth.me", "teams.get");
  });
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-2">
        <Avatar name={name} picture={picture} size="md" />
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
        <Button disabled={busy} onClick={() => file.current?.click()}>{picture ? "Change…" : "Choose…"}</Button>
        {picture && <Button kind="ghost" disabled={busy} onClick={() => void save(null)}>Remove</Button>}
      </div>
      {busy && <Waiting text="Saving the picture…" className="w-48" />}
      {error && <p className="text-meta text-red">{error}</p>}
    </div>
  );
}

export function Settings({ section }: { section: string }) {
  const { team } = useApp(), router = useRouter(), { data: t, error } = useData("teams.get", { team }), accounts = useAccounts(), q = useCameBack(), asked = section === "accounts" && accounts.may;
  // Listed only once it is known to have something to show, and once open for as long as the person stays, so what happened to a last account can be read.
  const [stays, setStays] = useState(false), some = Boolean(accounts.shown?.length), waits = asked && !accounts.shown, lists = accounts.may && !waits && (some || (asked && (stays || problemIn(q) !== null)));
  useEffect(() => { if (asked && some) setStays(true); }, [asked, some]);
  const listed = SECTIONS.filter((s) => s.id !== "accounts" || lists), here = waits ? null : listed.find((s) => s.id === section) ?? listed[0]!, Page = here?.page, tabs = useTabInView(here?.id ?? section, listed.length), wrong = error ?? (waits ? accounts.error : undefined);
  return (
    <>
      <PageHeader width="max-w-[768px]" title="Settings" subtitle={here?.subtitle} tabs={<nav ref={tabs} className="-mb-px flex gap-5 overflow-x-auto [scrollbar-width:none]">{listed.map((s) => <button key={s.id} type="button" aria-current={s === here ? "page" : undefined} onClick={() => router.push(`/app/settings/${s.id}`)} className={cx("flex h-9 items-center gap-1.5 whitespace-nowrap border-b-2 outline-offset-[-2px]", s === here ? "border-fg font-medium" : "border-transparent text-fg-2 hover:text-fg")}>{s.title}</button>)}</nav>} />
      <Scroll key={here?.id ?? section} width="max-w-[768px]">{t && Page ? <div className="flex flex-col gap-6"><Page t={t} /></div> : wrong ? <Notice text={wrong.message} /> : <Waiting text="Opening settings" />}</Scroll>
    </>
  );
}
const OnlyAdmins = ({ what }: { what: string }) => <Notice tone="amber" text={`Only the team’s owner and admins can change ${what}.`} />;

/** Saves a moment after the last change, and when the field loses the page. */
function useAutosave<T>(save: (v: T) => Promise<unknown>) {
  const { error, act } = useAct(), waiting = useRef<T | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), run = useRef(save);
  useEffect(() => { run.current = save; });
  const now = useRef(() => { clearTimeout(timer.current); const v = waiting.current; waiting.current = null; if (v !== null) void act(async () => { await run.current(v); }); });
  useEffect(() => { const flush = now.current; addEventListener("pagehide", flush); return () => { removeEventListener("pagehide", flush); flush(); }; }, []);
  return { error, later: (v: T) => { waiting.current = v; clearTimeout(timer.current); timer.current = setTimeout(now.current, 600); } };
}

// Account

function Account() {
  const { me } = useApp(), { data: sessions } = useData("auth.sessions", {}), [name, setName] = useState(me.name), { busy, error, act } = useAct();
  const [codes, setCodes] = useState<string[] | null>(null), [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null), [deletes, setDeletes] = useState(false), [changes, setChanges] = useState(false), [theme, setLook] = useState<Theme>("system");
  const saved = useAutosave<string>(async (n) => { if (n.trim()) { await call("auth.rename", { name: n }); refresh("auth.me"); } });
  useEffect(() => setLook(currentTheme()), []);
  const look = (t: Theme) => { setLook(t); setTheme(t); };
  return (
    <>
      {(error ?? saved.error) && <Notice text={(error ?? saved.error)!} />}
      <Card title="You">
        <Row title="Picture" note="PNG, JPEG or WebP, up to 2 MB. Cut to a square."><PictureEdit user={me.id} name={me.name || me.email} picture={me.picture} /></Row>
        <Row title="Name"><Field label="Name" maxLength={80} value={name} onChange={(v) => { setName(v); saved.later(v); }} className="!w-70" /></Row>
        <Row title="Email"><span className="text-fg-2">{me.email}</span></Row>
        <Row title="Appearance"><Select label="Appearance" value={theme} options={["system", "light", "dark"] as Theme[]} title={(v) => themeTitle[v]} onChange={look} /></Row>
      </Card>
      <Card title="Sign-in" note="You sign in with your password and a code from your authenticator app.">
        <Row title="Password" note="A new one signs out your other devices."><Button onClick={() => setChanges(true)}>Change…</Button></Row>
        <Row title="Authenticator app" note="A new one signs out your other devices."><Button disabled={busy} onClick={() => void act(async () => setSecret(await call("auth.beginTotp", {})))}>Change…</Button></Row>
        <Row title="Recovery codes" note={<span className={me.recoveryLeft < 4 ? "text-amber" : undefined}>{plural(me.recoveryLeft, "code")} left</span>}><Button disabled={busy} onClick={() => void act(async () => { setCodes(await call("auth.renewRecovery", {})); refresh("auth.me"); })}>Make new codes…</Button></Row>
      </Card>
      <Card title="Signed-in devices">
        {sessions?.map((s) => <Row key={s.id} title={s.device} note={s.current ? "This device" : `Last used ${when(s.seenAt)}`}>{!s.current && <Button disabled={busy} onClick={() => void act(async () => { await call("auth.endSession", { id: s.id }); refresh("auth.sessions"); })}>Sign out</Button>}</Row>)}
      </Card>
      <DigestCard />
      <Card><Row title="Delete your account" note="Teams you own must be handed over or deleted first."><Button onClick={() => setDeletes(true)}>Delete…</Button></Row></Card>
      {changes && <NewPassword onClose={() => setChanges(false)} />}
      {codes && <Sheet open title="Your new recovery codes" onClose={() => setCodes(null)} footer={<Button kind="primary" onClick={() => setCodes(null)}>I’ve saved them</Button>}><div className="flex flex-col gap-3"><p className="text-fg-2">The old codes no longer work. Each of these works once, and we won’t show them again.</p><Codes codes={codes} /></div></Sheet>}
      {secret && <NewAuthenticator secret={secret} onClose={() => setSecret(null)} onDone={(c) => { setSecret(null); setCodes(c); refresh("auth.me", "auth.sessions"); }} />}
      <Confirm open={deletes} title="Delete your account?" text="You leave every team and can’t sign in any more. Reports stay with their teams. This can’t be undone." actions={[{ title: "Delete account", danger: true, onClick: () => void act(async () => { await call("auth.deleteAccount", {}); location.assign("/"); }) }]} onClose={() => setDeletes(false)} />
    </>
  );
}
function NewPassword({ onClose }: { onClose: () => void }) {
  const { me } = useApp(), [password, setPassword] = useState(""), { busy, error, act } = useAct();
  return (
    <Sheet open title="Change your password" width="max-w-[420px]" onClose={onClose} onSubmit={() => void act(async () => { await call("auth.changePassword", { password }); refresh("auth.sessions"); onClose(); })} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || password.length < 10}>{busy ? "Saving…" : "Change"}</Button></>}>
      <div className="flex flex-col gap-3"><input type="email" name="email" autoComplete="username" value={me.email} readOnly hidden /><Field focus label="New password" type="password" name="new-password" autoComplete="new-password" maxLength={200} height="h-10" value={password} onChange={setPassword} /><p className="text-meta text-fg-2">At least 10 characters. A few unrelated words work well.</p>{error && <Notice text={error} />}</div>
    </Sheet>
  );
}
function NewAuthenticator({ secret, onClose, onDone }: { secret: { secret: string; uri: string }; onClose: () => void; onDone: (codes: string[]) => void }) {
  const [code, setCode] = useState(""), { busy, error, act } = useAct();
  const confirm = (c: string) => act(async () => { const r = await call("auth.confirmTotp", { code: c }); if (!r.ok) { setCode(""); throw new Problem("wrong", r.message); } onDone(r.recovery); });
  return (
    <Sheet open title="Change your authenticator app" width="max-w-[420px]" onClose={onClose} onSubmit={() => void confirm(code)} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || code.length < 6}>{busy ? "Checking…" : "Change"}</Button></>}>
      <div className="flex flex-col gap-4"><p className="text-fg-2">Scan this with the new app, then type the code it shows. The old app works until then.</p><Authenticator {...secret} /><CodeField label="Code from the new app" value={code} onChange={setCode} onDone={(c) => void confirm(c)} />{error && <Notice text={error} />}</div>
    </Sheet>
  );
}

// Team

function TeamPage({ t }: { t: Team }) {
  const { team, role, me } = useApp(), can = manages(role), [name, setName] = useState(t.name), [email, setEmail] = useState(""), [as, setAs] = useState<Grantable>("member"), [pictures, setPictures] = useState<Team["people"][number] | null>(null), { busy, error, act } = useAct();
  const [asks, setAsks] = useState<{ kind: "remove" | "leave" | "hand" | "delete"; id?: Team["people"][number]["id"]; name?: string } | null>(null), { data: log } = useData("teams.history", can ? { team } : null);
  const saved = useAutosave<string>(async (n) => { if (n.trim()) { await call("teams.rename", { team, name: n }); refresh("teams.get", "auth.me"); } });
  const change = (work: () => Promise<unknown>) => void act(async () => { await work(); refresh("teams.get", "teams.history", "auth.me"); });
  const words = asks && { remove: { title: `Remove ${asks.name}?`, text: "They lose access to this team’s reports right away.", go: "Remove" }, leave: { title: "Leave this team?", text: "You lose access to its reports. An admin can invite you again.", go: "Leave" }, hand: { title: `Make ${asks.name} the owner?`, text: "You become an admin. Only the new owner can hand the team back.", go: "Hand over" }, delete: { title: `Delete “${t.name}”?`, text: `Everyone loses its reports, visitors and connections${t.balance > 0 ? `, and ${credits(t.balance)}` : ""}. We erase the reports after 30 days.`, go: "Delete team" } }[asks.kind];
  const go = async () => {
    if (!asks) return;
    if (asks.kind === "delete") { await call("teams.destroy", { team }); location.assign("/app"); return; }
    if (asks.kind === "hand") await call("teams.handOver", { team, user: asks.id! }); else await call("teams.remove", { team, user: asks.id! });
    if (asks.kind === "leave") location.assign("/app");
  };
  return (
    <>
      {(error ?? saved.error) && <Notice text={(error ?? saved.error)!} />}
      <Card title="Team"><Row title="Name">{can ? <Field label="Team name" maxLength={60} value={name} onChange={(v) => { setName(v); saved.later(v); }} className="!w-70" /> : <span className="text-fg-2">{t.name}</span>}</Row>
        <Row title="Picture" note={can ? "Shows on the team menu at the bottom left. PNG, JPEG or WebP, up to 2 MB." : "Shows on the team menu at the bottom left."}>{can ? <TeamPictureEdit team={team} name={t.name} picture={t.picture} /> : <TeamAvatar name={t.name} logo={t.picture ?? t.branding?.logo} size="md" />}</Row></Card>
      <Card title="People" note="Owners buy credits. Admins manage people and branding. Members run tests. Viewers only read.">
        {t.people.map((p) => {
          // Admins set roles below admin; only the owner makes or changes admins.
          const sets = can && !p.you && p.role !== "owner" && (role === "owner" || p.role !== "admin"), removes = can && p.role !== "owner" && (role === "owner" || p.role !== "admin");
          const more = [
            ...(can && !p.you ? [{ title: "Change picture…", onClick: () => setPictures(p) }] : []),
            ...(role === "owner" && !p.you ? [{ title: "Make owner…", onClick: () => setAsks({ kind: "hand", id: p.id, name: p.name }) }] : []),
            ...((p.you && p.role !== "owner") || (!p.you && removes) ? [{ title: p.you ? "Leave team…" : "Remove…", danger: true, onClick: () => setAsks({ kind: p.you ? "leave" : "remove", id: p.id, name: p.name }) }] : []),
          ];
          return (
            <Row key={p.id} title={<span className="flex items-center gap-2.5"><Avatar name={p.name || p.email} picture={p.picture} size="sm" /><span className="min-w-0 truncate">{p.name || p.email}{p.you && <span className="text-fg-2"> (you)</span>}</span></span>} note={p.email}>
              {sets ? <Select label={`Role of ${p.name}`} className="w-28" value={p.role as Grantable} options={grantableBy(role)} title={(r) => roleName[r]} note={(r) => roleNote[r]} onChange={(r) => change(() => call("teams.setRole", { team, user: p.id, role: r }))} /> : <span className="text-fg-2">{roleName[p.role]}</span>}
              {more.length > 0 && <Menu trigger={<button type="button" aria-label={`More for ${p.name}`} className="grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name="ellipsis" size={14} /></button>} items={more} />}
            </Row>
          );
        })}
        {t.invites.map((i) => <Row key={i.id} title={i.email} note={`Invited as ${roleName[i.role].toLowerCase()}, until ${day(i.expiresAt)}`}><Button disabled={busy} onClick={() => change(() => call("teams.cancelInvite", { team, id: i.id }))}>Cancel invitation</Button></Row>)}
        {can && <Pad><form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); change(async () => { await call("teams.invite", { team, email, role: as }); setEmail(""); }); }}><Field label="Email to invite" type="email" placeholder="colleague@example.com" value={email} onChange={setEmail} className="!w-auto min-w-50 flex-1" /><Select label="Role" className="w-28" value={as} options={grantableBy(role)} title={(r) => roleName[r]} note={(r) => roleNote[r]} onChange={setAs} /><Button type="submit" kind="primary" disabled={busy || !email.includes("@")}>Invite</Button></form></Pad>}
      </Card>
      <PublicLinks />
      {log && log.length > 0 && <Card title="History"><ul className="max-h-72 divide-y divide-line overflow-y-auto">{log.map((l, n) => <li key={n} className="flex flex-wrap justify-between gap-x-4 px-4 py-2.5"><span>{logged(l.what)}</span><span className="text-meta text-fg-2">{l.who}, {when(l.at)}</span></li>)}</ul></Card>}
      {role === "owner" && <Card><Row title="Delete this team" note={me.teams.length > 1 ? "Its reports and credit go with it." : "This is your only team."}><Button onClick={() => setAsks({ kind: "delete" })}>Delete…</Button></Row></Card>}
      <Confirm open={Boolean(asks)} title={words?.title ?? ""} text={words?.text ?? ""} actions={[{ title: words?.go ?? "", danger: asks?.kind !== "hand", onClick: () => change(go) }]} onClose={() => setAsks(null)} />
      {pictures && <Sheet open title={`Picture of ${pictures.name || pictures.email}`} width="max-w-[420px]" onClose={() => setPictures(null)} footer={<Button kind="primary" onClick={() => setPictures(null)}>Done</Button>}>
        <div className="flex flex-col gap-3"><p className="text-fg-2">PNG, JPEG or WebP, up to 2 MB. Cut to a square.</p><PictureEdit user={pictures.id} name={pictures.name || pictures.email} picture={t.people.find((x) => x.id === pictures.id)?.picture ?? null} team={team} /></div>
      </Sheet>}
    </>
  );
}
type Grantable = Exclude<Role, "owner">;
/** The roles someone may give: the owner any below owner, an admin those below admin. */
const grantableBy = (r: Role): readonly Grantable[] => (r === "owner" ? ["admin", "member", "viewer"] : ["member", "viewer"]);

// Credit

const entryName = { purchase: "Credit pack", grant: "From climbOS", refund: "Refund", dispute: "Payment dispute" } as Record<string, string>;
function Credits({ t }: { t: Team }) {
  const { team, role } = useApp(), q = useSearchParams(), paid = q.has("paid"), { data: c } = useData("credits.history", { team }, paid ? 3000 : undefined), [pack, setPack] = useState<number | null>(null), { busy, error, act } = useAct();
  const first = useRef<number | null>(null);
  useEffect(() => { if (c && first.current === null) first.current = c.entries.length; }, [c]);
  if (!c) return <Waiting text="Adding up your credits" />;
  const arrived = paid && ((first.current !== null && c.entries.length > first.current) || (c.entries[0] && Date.now() - c.entries[0].at < 120_000)), chosen = c.packs.find((p) => p.price === pack) ?? c.packs[1]!;
  return (
    <>
      {error && <Notice text={error} />}
      {paid && (arrived ? <Notice tone="sage" text="Your credits are here." /> : <Waiting now text="Waiting for the payment to arrive. This usually takes a few seconds." />)}
      <Card title="Balance" note={{ key: "This team uses its own key, so tests don’t take credits.", climbos: "climbOS pays for your tests, so they don’t take credits.", credit: c.buying ? "Tests take credits as they run. Your card is only charged when you buy a package or turn on automatic top-up." : "Tests take credits as they run. Buying them isn’t open yet; climbOS can add some for you." }[t.pays]}>
        <Pad className="flex items-baseline gap-3"><span className={cx("text-figure tabular-nums", c.balance <= 0 && "text-amber")}>{credits(c.balance)}</span>{c.held > 0 && <span className="text-fg-2">{used(c.held)} set aside for tests that are running</span>}</Pad>
      </Card>
      {!c.buying && t.pays === "credit" && <Card title="Packages" note={c.paused ? "Buying is paused for a short while. The credits you have stay, so try again later." : "They aren’t on sale yet. Ask climbOS when you need more credits."}>
        <Pad className="grid grid-cols-2 gap-2 sm:grid-cols-4">{c.packs.map((p) => <div key={p.price} className="flex flex-col gap-0.5 rounded-control border border-line-2 p-3 text-fg-2"><Package p={p} /></div>)}</Pad>
      </Card>}
      {c.buying && role !== "owner" && <Card title="Buy credits"><Pad className="text-fg-2">Only the team’s owner buys credits. Ask them when you need more.</Pad></Card>}
      {c.buying && role === "owner" && <Card title="Buy credits" note="You pay once, and there is no subscription. Polar handles the payment and adds sales tax or VAT where it applies. Credits don’t expire.">
        <Pad className="flex flex-col gap-4">
          <div role="radiogroup" aria-label="Package" className="grid grid-cols-2 gap-2 sm:grid-cols-4">{c.packs.map((p) => <button key={p.price} type="button" role="radio" aria-checked={p === chosen} onClick={() => setPack(p.price)} className={cx("flex flex-col gap-0.5 rounded-control border p-3 text-left", p === chosen ? "border-leaf bg-lime-soft" : "border-line-2 hover:border-line-3 hover:bg-surface-2")}><Package p={p} /></button>)}</div>
          <Button kind="primary" size="large" className="self-start" disabled={busy} onClick={() => void act(async () => { location.assign((await call("credits.checkout", { team, pack: chosen.price })).url); await new Promise((r) => setTimeout(r, 5000)); })}>{busy ? "Opening…" : `Buy ${limitSaid(chosen.credits / 100)} for $${chosen.price}`}</Button>
        </Pad>
      </Card>}
      {c.buying && <TopUp c={c} can={role === "owner"} />}
      {t.customKey.allowed && <CustomKey t={t} can={manages(role)} />}
      <Spending />
    </>
  );
}
/** One package: its credits, its price, and how much further a dollar goes than in the smallest. */
export function Package({ p }: { p: { price: number; credits: number } }) {
  const more = Math.round(p.credits / p.price) - 100;
  return <><span className="text-section-title tabular-nums">{p.credits.toLocaleString("en-US")}</span><span className="tabular-nums text-fg-2">${p.price}</span>{more > 0 && <span className="text-meta text-sage">{more}% more per dollar</span>}</>;
}
function TopUp({ c, can }: { c: Answer<"credits.history">; can: boolean }) {
  const { team } = useApp(), u = c.topUp, { busy, error, act } = useAct(), [edits, setEdits] = useState(false), [pack, setPack] = useState(c.packs.some((p) => p.price === u?.pack) ? u!.pack : 30), [below, setBelow] = useState(u ? Math.round(u.below / CREDIT) : 500), [most, setMost] = useState(u ? u.monthLimit / DOLLAR : 100);
  const save = () => act(async () => { await call("topUp.set", { team, pack, below: Math.round(below) * CREDIT, monthLimit: most * DOLLAR }); setEdits(false); refresh("credits.history"); }), stop = () => act(async () => { await call("topUp.stop", { team }); refresh("credits.history"); });
  return (
    <Card title="Automatic top-up" note="Uses the card you paid with last. Each top-up is in the list below, and Polar emails a receipt.">
      <Row title="Buy credits when they run low" note={u?.on ? `The $${u.pack} package when fewer than ${credits(u.below)} are left, at most ${money(u.monthLimit)} a month` : can ? "Tests don’t pause because the credits ran out." : "Only the team’s owner can turn this on."}>{can && <>{u?.on && <Button disabled={busy} onClick={() => setEdits(true)}>Change…</Button>}<Switch label="Automatic top-up" on={Boolean(u?.on)} disabled={busy} onChange={(on) => { if (on) setEdits(true); else void stop(); }} /></>}</Row>
      {u?.on && u.problem && <Pad><Notice tone="amber" text={u.problem}>{can && <span className="flex gap-2">{u.payUrl && <a href={u.payUrl} target="_blank" rel="noreferrer" className={textLink}>Pay or confirm</a>}<Button size="small" disabled={busy} onClick={() => void act(async () => { await call("topUp.again", { team }); refresh("credits.history"); })}>Try again</Button></span>}</Notice></Pad>}
      {error && !edits && <Pad><Notice text={error} /></Pad>}
      <Sheet open={edits} title="Automatic top-up" onClose={() => setEdits(false)} onSubmit={() => void save()} footer={<><Button onClick={() => setEdits(false)}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || most < pack}>{busy ? "Saving…" : u?.on ? "Save" : "Turn on"}</Button></>}>
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">When fewer are left than<span className="flex items-center gap-2"><NumberField label="Credits left" min={100} max={50_000} value={below} onChange={setBelow} /><span className="text-fg-2">credits</span></span></div>
          <div className="flex items-center justify-between gap-4">Buy<Select label="Package" value={pack} options={c.packs.map((p) => p.price)} title={(n) => { const p = c.packs.find((x) => x.price === n); return `${limitSaid((p?.credits ?? 0) / 100)} for $${n}`; }} onChange={(p) => { setPack(p); if (most < p) setMost(p); }} /></div>
          <div className="flex items-center justify-between gap-4">At most each month<NumberField label="At most each month" prefix="$" min={10} max={2000} value={most} onChange={setMost} /></div>
          <p className="text-meta text-fg-2">climbOS charges your saved card ${pack} each time fewer than {limitSaid(below / 100)} are left, and never more than ${most} in a calendar month, plus any sales tax or VAT. You can turn this off at any time.</p>
          {error && <Notice text={error} />}
        </div>
      </Sheet>
    </Card>
  );
}
function CustomKey({ t, can }: { t: Team; can: boolean }) {
  const { team } = useApp(), [key, setKey] = useState(""), { busy, error, act } = useAct(), [removes, setRemoves] = useState(false), save = (k: string | null) => void act(async () => { await call("key.save", { team, key: k }); setKey(""); refresh("teams.get", "teams.history"); });
  return (
    <Card title="Your own Anthropic key" note="With a key, Anthropic bills you for tests and they use no credit. We keep it encrypted and never show it again.">
      {t.customKey.tail ? <Row title={`Key ending in ${t.customKey.tail}`}>{can && <Button disabled={busy} onClick={() => setRemoves(true)}>Remove…</Button>}</Row>
        : can ? <Pad><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); save(key); }}><Field label="Anthropic API key" type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={setKey} /><Button kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Check and save"}</Button></form></Pad> : <Row title="No key yet" note="The owner or an admin can add one." />}
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={removes} title="Remove the key?" text="New tests use the team’s credit again." actions={[{ title: "Remove", danger: true, onClick: () => save(null) }]} onClose={() => setRemoves(false)} />
    </Card>
  );
}

// Testing

function Testing({ t }: { t: Team }) {
  const { team, role } = useApp(), can = manages(role), [d, setD] = useState(t.defaults), saved = useAutosave<Team["defaults"]>(async (v) => { await call("teams.setDefaults", { team, defaults: v }); refresh("teams.get"); });
  const set = (part: Partial<Team["defaults"]>) => { const n = { ...d, ...part }; setD(n); saved.later(n); };
  return (
    <>
      {!can && <OnlyAdmins what="these" />}
      {saved.error && <Notice text={saved.error} />}
      <fieldset disabled={!can} className="flex flex-col gap-6">
        <Card title="New tests" note="For the whole team.">
          <Row title="Number of visitors"><NumberField label="Number of visitors" min={1} max={50} value={d.visitorCount} onChange={(v) => set({ visitorCount: Math.round(v) })} /></Row>
          <Row title="Visitors at once" note="More finish sooner, but load the website harder."><Select label="Visitors at once" className="w-24" disabled={!can} value={d.parallel} options={[1, 2, 3, 4, 5, 6]} title={String} onChange={(parallel) => set({ parallel })} /></Row>
          <Row title="Pause and ask at"><NumberField label="Credits to pause and ask at" min={100} max={50_000} value={Math.round(d.spendLimit / CREDIT)} onChange={(v) => set({ spendLimit: Math.round(v) * CREDIT })} /><span className="text-fg-2">credits</span></Row>
        </Card>
      </fieldset>
      {t.models && <TeamModels t={t} can={can} />}
      <SavedSignIns />
      <MacSignIns />
    </>
  );
}
/** Only for teams climbOS staff have allowed. */
function TeamModels({ t, can }: { t: Team; can: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct(), change = (use: ModelUse | null) => void act(async () => { await call("models.setForTeam", { team, use }); refresh("teams.get"); });
  return (
    <>
      {error && <Notice text={error} />}
      {t.use && <ModelJobs use={t.use} costs={t.costs} disabled={!can || busy} onChange={change} note={t.ownModels ? <>Your team’s own choice. {can && <button type="button" className={inlineLink} disabled={busy} onClick={() => change(null)}>Use climbOS’s choice</button>}</> : "climbOS’s choice. Change one to make your own."} visitors={t.defaults.visitorCount} />}
    </>
  );
}
function MacSignIns() {
  const { hosts, again } = useMacSignIns(), { busy, error, act } = useAct();
  if (!hosts?.length) return null;
  return (
    <Card title="Sign-ins on this Mac" note="Kept in this Mac’s keychain and used only for tests that run here.">
      {error && <Pad><Notice text={error} /></Pad>}
      {hosts.map((host) => <Row key={host} title={host}><Button disabled={busy} onClick={() => void act(async () => { await askMac("removeSignIn", { host }); again(); })}>Remove</Button></Row>)}
    </Card>
  );
}
function SavedSignIns() {
  const { team } = useApp(), { data } = useData("signIns.list", { team }), { busy, error, act } = useAct();
  return (
    <Card title="Your saved sign-ins" note="Cookies and site data from the sign-in window, encrypted and kept for 90 days. Only your own tests use them. climbOS doesn’t store your passwords. Removing a sign-in here doesn’t sign you out on the website’s side.">
      {error && <Pad><Notice text={error} /></Pad>}
      {data && !data.length && <Row title={<span className="text-fg-2">No saved sign-ins</span>} />}
      {data?.map((s) => <Row key={s.host} title={s.host} note={`Saved ${day(s.savedAt)}`}><Button disabled={busy} onClick={() => void act(async () => { await call("signIns.remove", { team, host: s.host }); refresh("signIns.list"); })}>Remove</Button></Row>)}
    </Card>
  );
}

// Branding

function Branding({ t }: { t: Team }) {
  const { team, role } = useApp(), can = manages(role), [b, setB] = useState({ on: t.branding?.on ?? false, company: t.branding?.company ?? t.name, color: t.branding?.color ?? "#4b7f0f", website: t.branding?.website ?? "", footer: t.branding?.footer ?? "" });
  const saved = useAutosave<typeof b>(async (v) => { await call("teams.setBranding", { team, ...v, website: v.website && !/^https?:\/\//.test(v.website) ? `https://${v.website}` : v.website }); refresh("teams.get"); }), { busy, error, act } = useAct(), file = useRef<HTMLInputElement>(null), good = useRef({ color: b.color, company: b.company || t.name });
  const isColor = (c: string) => /^#[0-9a-f]{6}$/i.test(c), badColor = !isColor(b.color), noCompany = b.on && !b.company.trim();
  // A color or name that isn't finished yet doesn't hold up the rest: the last good one is saved with it.
  const set = (part: Partial<typeof b>) => {
    const n = { ...b, ...part }; setB(n);
    if (isColor(n.color)) good.current.color = n.color;
    if (n.company.trim()) good.current.company = n.company;
    saved.later({ ...n, color: good.current.color, company: n.on && !n.company.trim() ? good.current.company : n.company });
  };
  const logo = (f: File | undefined) => f && void act(async () => {
    if (f.size > 3_000_000) throw new Problem("big", "Use a picture under 3 MB.");
    const picture = await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(",")[1] ?? ""); r.onerror = fail; r.readAsDataURL(f); });
    await call("logo.save", { team, picture }); refresh("teams.get");
  });
  return (
    <>
      {!can && <OnlyAdmins what="branding" />}
      {(error ?? saved.error) && <Notice text={(error ?? saved.error)!} />}
      <fieldset disabled={!can} className="flex flex-col gap-6">
        <Card title="Reports" note="Shared pages, PDFs and the API then show your name and never mention climbOS. They still say the visitors are simulated.">
          <Row title="Use our branding"><Switch label="Use our branding" disabled={!can} on={b.on} onChange={(on) => set({ on })} /></Row>
          <Row title="Company" note={noCompany && <span className="text-red">Type a name to show on your reports.</span>}><Field aria-invalid={noCompany} label="Company" maxLength={60} value={b.company} onChange={(company) => set({ company })} className="!w-70" /></Row>
          <Row title="Logo" note="PNG, JPEG or WebP, on a transparent or white background">
            {t.branding?.logo && <span className="grid h-10 place-items-center rounded-control border border-line-2 bg-white px-2">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={t.branding.logo} alt="Your logo" className="max-h-7 max-w-32" /></span>}
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { logo(e.target.files?.[0]); e.target.value = ""; }} />
            <Button disabled={busy || !can} onClick={() => file.current?.click()}>{busy ? "Saving…" : t.branding?.logo ? "Replace…" : "Choose…"}</Button>
            {t.branding?.logo && <Button kind="ghost" disabled={busy || !can} onClick={() => void act(async () => { await call("logo.save", { team, picture: null }); refresh("teams.get"); })}>Remove</Button>}
          </Row>
          <Row title="Color" note={badColor ? <span className="text-red">Use # and six digits or letters, such as #1f6feb.</span> : "For headings and bars"}><span aria-hidden className="size-8 rounded-control border border-line-2" style={{ background: b.color }} /><Field aria-invalid={badColor} label="Color" value={b.color} maxLength={7} spellCheck={false} onChange={(color) => set({ color })} className="!w-28 font-mono" /></Row>
          <Row title="Website"><Field label="Website" placeholder="https://example.com" value={b.website} onChange={(website) => set({ website })} className="!w-70" /></Row>
          <Pad className="flex flex-col gap-1.5"><span>Footer</span><TextArea label="Footer" rows={2} maxLength={300} placeholder="Prepared by Example Studio. Questions? hello@example.com" value={b.footer} onChange={(footer) => set({ footer })} /></Pad>
        </Card>
      </fieldset>
      <Domain t={t} can={can} />
    </>
  );
}
function Domain({ t, can }: { t: Team; can: boolean }) {
  const { team } = useApp(), [host, setHost] = useState(""), { busy, error, act } = useAct(), [found, setFound] = useState<string | null>(null), { data: records } = useData("domain.records", t.domain ? { team } : null);
  const change = (h: string | null) => void act(async () => { await call("teams.setDomain", { team, host: h }); setFound(null); setHost(""); refresh("teams.get", "domain.records"); });
  if (!t.domain) return <Card title="Your own address" note="Report links then open on your domain, such as reports.example.com.">{can ? <Pad><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); change(host); }}><Field label="Address for reports" placeholder="reports.example.com" value={host} onChange={setHost} /><Button type="submit" kind="primary" disabled={busy || !host.includes(".")}>Add</Button></form>{error && <div className="pt-3"><Notice text={error} /></div>}</Pad> : <Row title="Not set up" />}</Card>;
  return (
    <Card title="Your own address" note={t.domain.verified ? "New and existing report links open here." : "Add both records where you manage the domain, then check. Until then, links use climbos.app."}>
      <Row title={t.domain.host}><Tag text={t.domain.verified ? "Working" : "Waiting for DNS"} icon={t.domain.verified ? "circle-check" : "circle-exclamation"} tone={t.domain.verified ? "green" : "amber"} />{can && <Button kind="ghost" disabled={busy} onClick={() => change(null)}>Remove</Button>}</Row>
      {!t.domain.verified && can && <>
        {records?.map((r) => <Row key={r.type} title={<span className="font-medium">{r.type}</span>} note={<span className="font-mono">{r.name}<br />{r.value}</span>}><Copy text={r.name} label="Name" /><Copy text={r.value} label="Value" /></Row>)}
        <Pad className="flex flex-col gap-3"><Button kind="primary" className="self-start" disabled={busy} onClick={() => void act(async () => { const r = await call("domain.check", { team }); setFound(r.problem); refresh("teams.get"); })}>{busy ? "Checking…" : "Check now"}</Button>{(error ?? found) && <Notice tone={error ? "red" : "amber"} text={(error ?? found)!} />}</Pad>
      </>}
    </Card>
  );
}

// API and apps

const scopes = [["runs:read", "Read tests and reports"], ["runs:write", "Start, pause and delete tests, using the team’s credit"], ["branding:read", "Read the branding"]] as const;
const events = [["run.finished", "A report is ready"], ["run.paused", "A test paused"], ["run.failed", "A test stopped without a report"], ["grade.dropped", "A scheduled test’s grade dropped"], ["request.confirm", "Someone asked for an audit and has to confirm their address"], ["request.checked", "An audit’s technical checks are in"], ["request.ready", "An audit is ready"], ["request.failed", "An audit didn’t work"]] as const;
const trackers = { github: "GitHub", linear: "Linear", jira: "Jira" } as const;
type Kind = keyof typeof trackers;
function Trackers({ t, can }: { t: Team; can: boolean }) {
  const { team } = useApp(), [adds, setAdds] = useState(false), [removes, setRemoves] = useState<NonNullable<Team["fixes"]>[number] | null>(null), { busy, error, act } = useAct(), all = t.fixes ?? [];
  return (
    <Card title="Send the fix" action={can && <Button size="small" icon="plus" onClick={() => setAdds(true)}>Connect</Button>} note="Turns a finding into a task, when someone chooses to. Tokens are encrypted and never shown again. Copying a prompt for Claude Code or Cursor needs no connection.">
      {!all.length && <Row title={<span className="text-fg-2">{can ? "Connect GitHub, Linear or Jira" : "Nothing connected yet"}</span>} />}
      {all.map((x) => <Row key={x.id} title={x.label} note={trackers[x.kind]}>{can && <Button disabled={busy} onClick={() => setRemoves(x)}>Disconnect…</Button>}</Row>)}
      {error && <Pad><Notice text={error} /></Pad>}
      {adds && <NewTracker onClose={() => setAdds(false)} />}
      <Confirm open={Boolean(removes)} title={`Disconnect ${removes?.label ?? ""}?`} text="Tasks that were made stay there. Delete the token there too if nothing else uses it." actions={[{ title: "Disconnect", danger: true, onClick: () => void act(async () => { await call("fixes.disconnect", { team, id: removes!.id }); refresh("teams.get"); }) }]} onClose={() => setRemoves(null)} />
    </Card>
  );
}
const howTo: Record<Kind, string> = {
  github: "In GitHub, make a fine-grained personal access token for this repository only, with read and write access to Issues.",
  linear: "In Linear, make a personal API key under Settings, Security and access.",
  jira: "In your Atlassian account, make an API token without scopes under Security. The account needs permission to create tasks in the project.",
};
function NewTracker({ onClose }: { onClose: () => void }) {
  const { team } = useApp(), [kind, setKind] = useState<Kind>("github"), [v, setV] = useState({ secret: "", repo: "", site: "", email: "", project: "" }), [teams, setTeams] = useState<{ id: string; name: string }[] | null>(null), [linearTeam, setLinearTeam] = useState(""), { busy, error, setError, act } = useAct();
  const set = (part: Partial<typeof v>) => { setV({ ...v, ...part }); setTeams(null); }, full = v.secret.trim() && (kind === "github" ? v.repo.trim() : kind === "jira" ? v.site.trim() && v.email.trim() && v.project.trim() : true);
  const save = () => act(async () => {
    const more = await call("fixes.connect", { team, kind, secret: v.secret, ...(kind === "github" ? { repo: v.repo } : kind === "jira" ? { site: v.site, email: v.email, project: v.project } : { linearTeam: teams ? linearTeam : undefined }) });
    if (more) { setTeams(more.choose); setLinearTeam(more.choose[0]!.id); return; }
    refresh("teams.get"); onClose();
  });
  return (
    <Sheet open title="Connect a tracker" onClose={onClose} onSubmit={() => void save()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !full}>{busy ? "Checking…" : "Check and connect"}</Button></>}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">Tracker<Select label="Tracker" value={kind} options={Object.keys(trackers) as Kind[]} title={(k) => trackers[k]} onChange={(k) => { setKind(k); setTeams(null); setError(null); }} /></div>
        <p className="text-fg-2">{howTo[kind]}</p>
        {kind === "github" && <Field label="Repository" placeholder="owner/name" value={v.repo} onChange={(repo) => set({ repo })} autoCapitalize="none" spellCheck={false} />}
        {kind === "jira" && <><Field label="Jira address" placeholder="yourteam.atlassian.net" value={v.site} onChange={(site) => set({ site })} autoCapitalize="none" spellCheck={false} /><Field label="Account email" type="email" placeholder="Account email" value={v.email} onChange={(email) => set({ email })} /><Field label="Project key" placeholder="Project key, such as WEB" value={v.project} onChange={(project) => set({ project })} spellCheck={false} /></>}
        <Field label="Token" type="password" autoComplete="off" placeholder="Token" value={v.secret} onChange={(secret) => set({ secret })} />
        {teams && <div className="flex items-center justify-between gap-4">Linear team<Select label="Linear team" value={linearTeam} options={teams.map((x) => x.id)} title={(id) => teams.find((x) => x.id === id)?.name ?? ""} onChange={setLinearTeam} /></div>}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

function Connections({ t }: { t: Team }) {
  const mcp = useLocalMcp();
  const { team, role } = useApp(), can = manages(role), { data: k } = useData("keys.list", can ? { team } : null), { data: hooks } = useData("hooks.list", can ? { team } : null), { busy, error, act } = useAct();
  const [makes, setMakes] = useState<"key" | "hook" | null>(null), [secret, setSecret] = useState<{ title: string; text: string; value: string } | null>(null), [removes, setRemoves] = useState<{ title: string; text: string; go: () => Promise<unknown> } | null>(null), [site, setSite] = useState("");
  useEffect(() => setSite(location.origin), []);
  return (
    <>
      {error && <Notice text={error} />}
      {t.doors.mcp && <Card title="Claude, ChatGPT and other chat apps" note={<>Add this as a connector in your chat app and sign in. It can then start tests with the team’s credit and read reports.{mcp && " It can’t play tests on your own plan: for that, connect climbos-local below."}</>}><Row title={<span className="font-mono">{site}/api/mcp</span>}><Copy text={`${site}/api/mcp`} label="Copy address" /></Row></Card>}
      <ChatApps />
      {t.fixes && <Trackers t={t} can={can} />}
      <Channels />
      {!t.doors.api && !t.doors.mcp && !k?.keys.length ? null : !can ? <OnlyAdmins what="API keys and webhooks" /> : <>
        {!t.doors.api && !t.doors.mcp && <Notice tone="amber" text="The API isn’t open for this team, so its keys don’t work now." />}
        <Card title="Audits from your website" note="Visitors of your own website ask for an audit, climbOS runs it, and the report goes back in your name."><Row title={<Link href="/app/requests?tab=connections" className={inlineLink}>Audit requests</Link>} /></Card>
        {k && k.apps.length > 0 && <Card title="Connected apps">{k.apps.map((a) => <Row key={a.family} title={a.name} note={`Connected by ${a.person}, ${day(a.at)}`}><Button disabled={busy} onClick={() => void act(async () => { await call("keys.disconnect", { team, family: a.family }); refresh("keys.list"); })}>Disconnect</Button></Row>)}</Card>}
        <Card title="API keys" action={<Button size="small" icon="plus" onClick={() => setMakes("key")}>New key</Button>} note={<>Use a key from your own server to run tests and fetch white-label reports. <a href="/docs" className={inlineLink}>API documentation</a></>}>
          {k && !k.keys.length && <Row title={<span className="text-fg-2">No keys yet</span>} />}
          {k?.keys.map((x) => <Row key={x.id} title={x.name} note={<><span className="font-mono">cos_live_…{x.tail}</span>. {x.usedAt ? `Last used ${day(x.usedAt)}` : "Not used yet"}</>}><Button disabled={busy} onClick={() => setRemoves({ title: `Delete “${x.name}”?`, text: "Programs that use this key stop working right away.", go: () => call("keys.remove", { team, id: x.id }) })}>Delete…</Button></Row>)}
        </Card>
        <Card title="Webhooks" action={<Button size="small" icon="plus" onClick={() => setMakes("hook")}>New webhook</Button>} note="climbOS sends a signed message to your address when a test finishes, pauses or stops.">
          {hooks && !hooks.length && <Row title={<span className="text-fg-2">No webhooks yet</span>} />}
          {hooks?.map((h) => <Row key={h.id} title={<span className="break-all">{h.url}</span>} note={`${h.events.join(", ")}${h.last ? `. Last sent ${when(h.last.at)}${h.last.answer ? `, answered ${h.last.answer}` : ""}` : ""}`}><Button disabled={busy} onClick={() => setRemoves({ title: "Delete this webhook?", text: "Your address gets no more messages.", go: () => call("hooks.remove", { team, id: h.id }) })}>Delete…</Button></Row>)}
        </Card>
      </>}
      {makes === "key" && <NewKey onClose={() => setMakes(null)} onDone={(value) => { setMakes(null); setSecret({ title: "Your new API key", text: "Copy it now. We don’t keep it, so it can’t be shown again.", value }); refresh("keys.list"); }} />}
      {makes === "hook" && <NewHook onClose={() => setMakes(null)} onDone={(value) => { setMakes(null); setSecret({ title: "Signing secret", text: "Copy it now. Use it to check that messages come from climbOS.", value }); refresh("hooks.list"); }} />}
      {secret && <Sheet open title={secret.title} onClose={() => setSecret(null)} footer={<Button kind="primary" onClick={() => setSecret(null)}>Done</Button>}><div className="flex flex-col gap-3"><p className="text-fg-2">{secret.text}</p><div className="flex gap-2"><Field label={secret.title} className="font-mono" value={secret.value} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={secret.value} /></div></div></Sheet>}
      <Confirm open={Boolean(removes)} title={removes?.title ?? ""} text={removes?.text ?? ""} actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await removes!.go(); refresh("keys.list", "hooks.list"); }) }]} onClose={() => setRemoves(null)} />
    </>
  );
}
function NewKey({ onClose, onDone }: { onClose: () => void; onDone: (key: string) => void }) {
  const { team } = useApp(), [name, setName] = useState(""), [on, setOn] = useState<string[]>(scopes.map(([s]) => s)), { busy, error, act } = useAct();
  return (
    <Sheet open title="New API key" onClose={onClose} onSubmit={() => void act(async () => onDone((await call("keys.create", { team, name, scopes: on as never })).key))} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !name.trim() || !on.length}>Make key</Button></>}>
      <div className="flex flex-col gap-4"><Field focus label="Name" placeholder="What it’s for" maxLength={60} value={name} onChange={setName} /><div>{scopes.map(([id, note]) => <Check key={id} label={note} note={id} on={on.includes(id)} onChange={(v) => setOn(v ? [...on, id] : on.filter((x) => x !== id))} />)}</div>{error && <Notice text={error} />}</div>
    </Sheet>
  );
}
function NewHook({ onClose, onDone }: { onClose: () => void; onDone: (secret: string) => void }) {
  const { team } = useApp(), [url, setUrl] = useState(""), [on, setOn] = useState<string[]>(events.map(([s]) => s)), { busy, error, act } = useAct();
  return (
    <Sheet open title="New webhook" onClose={onClose} onSubmit={() => void act(async () => onDone((await call("hooks.add", { team, url, events: on as never })).secret))} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !url.startsWith("https://") || !on.length}>Add webhook</Button></>}>
      <div className="flex flex-col gap-4"><Field focus label="Address" inputMode="url" placeholder="https://example.com/climbos" value={url} onChange={setUrl} /><div>{events.map(([id, note]) => <Check key={id} label={note} note={id} on={on.includes(id)} onChange={(v) => setOn(v ? [...on, id] : on.filter((x) => x !== id))} />)}</div>{error && <Notice text={error} />}</div>
    </Sheet>
  );
}

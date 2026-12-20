"use client";
import { Dialog } from "@base-ui/react/dialog";
import { Tooltip } from "@base-ui/react/tooltip";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { call, Problem, proof, refresh, useAct, useData } from "@/lib/call";
import { initials, money } from "@/lib/format";
import { onCommand, startForChat, useMac } from "@/lib/mac";
import { Button, cx, Field, Icon, IconButton, Menu, Notice, Sheet, textLink, type IconName, Empty } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { OfflineBar } from "@/ui/states";
import { CrmLookup } from "./crm/lookup";
import { Toasts } from "@/ui/toast";
import { AppContext, type App, type Me, type TeamId, useApp } from "./app";
import { useSets } from "./sets";
import { Assistant } from "./assistant";
import { CommandMenu } from "./command";
import { JobsRow } from "./jobs";
import { CodeField } from "./sign-in";

type Entry = { href: string; icon: IconName; title: string; /** Other pages that belong to it. */ also?: RegExp; count?: number };
const CUSTOMERS: Entry[] = [{ href: "/app/people", icon: "users", title: "People", also: /^\/app\/(import|duplicates|bin)/ }, { href: "/app/companies", icon: "building", title: "Companies" }, { href: "/app/deals", icon: "handshake", title: "Deals" }, { href: "/app/invoices", icon: "file-invoice", title: "Invoices" }];
const MARKETING: Entry[] = [{ href: "/app/segments", icon: "filter", title: "Segments" }, { href: "/app/campaigns", icon: "paper-plane", title: "Campaigns" }, { href: "/app/automations", icon: "diagram-project", title: "Automations", also: /^\/app\/assistant/ }, { href: "/app/forms", icon: "rectangle-list", title: "Forms" }, { href: "/app/meetings", icon: "calendar", title: "Meetings" }, { href: "/app/social", icon: "share-nodes", title: "Social" }];
const WEBSITE: Entry[] = [{ href: "/app/tests", icon: "flask", title: "Tests", also: /^\/app\/(compare|schedules|visitors|folders)/ }, { href: "/app/problems", icon: "circle-exclamation", title: "Problems" }, { href: "/app/visits", icon: "chart-line", title: "Visits" }];
const within = (path: string, e: Entry) => path === e.href || path.startsWith(`${e.href}/`) || Boolean(e.also?.test(path));

function NavRow({ href, icon, title, active, count }: { href: string; icon: IconName; title: string; active: boolean; count?: number }) {
  return <Link href={href} aria-current={active ? "page" : undefined} className={cx("flex h-8 shrink-0 items-center gap-2.5 rounded-control px-2.5 text-ui", active ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}><Icon name={icon} size={14} /><span className="min-w-0 flex-1 truncate">{title}</span>{Boolean(count) && <span className="text-meta tabular-nums text-fg-2">{count! > 99 ? "99+" : count}</span>}</Link>;
}
/** Folding is kept on this device. A folded group still shows the page that is open. */
function NavGroup({ id, title, entries }: { id: string; title: string; entries: Entry[] }) {
  const path = usePathname(), [folded, setFolded] = useState(false), shown = entries.filter((e) => !folded || within(path, e));
  useEffect(() => { try { setFolded(((JSON.parse(localStorage.getItem("climbos.nav") ?? "[]") ?? []) as string[]).includes(id)); } catch { /* storage is off */ } }, [id]);
  const fold = () => { setFolded(!folded); try { const old = (JSON.parse(localStorage.getItem("climbos.nav") ?? "[]") ?? []) as string[]; localStorage.setItem("climbos.nav", JSON.stringify(folded ? old.filter((x) => x !== id) : [...new Set([...old, id])])); } catch { /* storage is off */ } };
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-0.5">
      <button type="button" aria-expanded={!folded} onClick={fold} className="flex h-7 items-center justify-between rounded-control px-2.5 text-caption text-fg-3 hover:text-fg-2">{title}<Icon name={folded ? "chevron-right" : "chevron-down"} size={9} /></button>
      {shown.map((e) => <NavRow key={e.href} {...e} active={within(path, e)} />)}
    </div>
  );
}
function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { me, team, switchTeam } = useApp(), path = usePathname(), [naming, setNaming] = useState(false);
  const { data: credit } = useData("credits.balance", { team }, 20_000), { data: t } = useData("teams.get", { team }), { data: checks } = useData("emails.lists", { team }), free = t && t.pays !== "credit", here = me.teams.find((t) => t.id === team)!;
  const marketing = checks?.open ? [...MARKETING, { href: "/app/email", icon: "envelope", title: "Email checks" } satisfies Entry] : MARKETING;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col gap-3 px-3 pb-2"><div className="px-2.5 pb-1 pt-5 in-data-mac:pt-11"><Logo size={18} /></div>
        <div className="flex gap-1.5">
          <button type="button" data-search onClick={onSearch} className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control border border-line-2 bg-surface px-2.5 text-left text-fg-2 hover:border-line-3"><Icon name="magnifying-glass" size={13} className="text-fg-3" /><span className="flex-1 truncate">Search or jump to</span><kbd className="font-sans text-caption text-fg-3">⌘K</kbd></button>
          <IconButton name="sparkles" title="Ask climbOS (⌘J)" onClick={() => dispatchEvent(new Event("climbos:ask"))} />
        </div>
      </div>
      <nav aria-label="climbOS" className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3 pt-1">
        <div className="flex flex-col gap-0.5">
          <NavRow href="/app" icon="house" title="Home" active={path === "/app"} />
          <NavRow href="/app/tasks" icon="square-check" title="Tasks" active={path === "/app/tasks"} />
          <NavRow href="/app/growth" icon="star" title="Growth" active={path === "/app/growth"} />
          <NavRow href="/app/reports" icon="chart-simple" title="Reports" active={path === "/app/reports"} />
        </div>
        <NavGroup id="customers" title="Customers" entries={CUSTOMERS} /><NavGroup id="marketing" title="Marketing" entries={marketing} /><NavGroup id="website" title="Website" entries={WEBSITE} />
      </nav>
      <div className="flex flex-col gap-0.5 border-t border-line-2 p-3">
        <JobsRow />
        {me.staff && <NavRow href="/app/admin" icon="shield-exclamation" title="Admin" active={path === "/app/admin"} />}
        <Link href="/app/settings/credits" className="flex h-8 items-center gap-2.5 rounded-control px-2.5 text-fg-2 hover:bg-hover hover:text-fg"><Icon name="circle-dollar" size={14} /><span className="flex-1">{free ? "Cost" : "Credit"}</span>{credit && !free && <span className={cx("tabular-nums", credit.balance <= 0 && "text-amber")}>{money(credit.balance)}</span>}</Link>
        <NavRow href="/app/settings/account" icon="gear" title="Settings" active={path.startsWith("/app/settings")} />
        <Menu align="start" trigger={<button type="button" className="flex h-11 w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover">
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-lime-soft text-caption text-sage">{initials(me.name)}</span>
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{here.name}</span><span className="block truncate text-caption font-normal text-fg-2">{me.email}</span></span><Icon name="angles-up-down" size={11} className="text-fg-3" />
        </button>} items={[
          ...me.teams.map((t) => ({ title: t.name, icon: (t.id === team ? "check" : "users") as IconName, onClick: () => void switchTeam(t.id) })),
          ...(me.staff ? [{ title: "New team…", icon: "plus" as IconName, onClick: () => setNaming(true) }] : []), null,
          { title: "Sign out", icon: "arrow-right-from-bracket", onClick: () => void call("auth.signOut", {}).then(() => location.assign("/sign-in")) },
        ]} />
      </div>
      {naming && <NewTeam onClose={() => setNaming(false)} onDone={async (id) => { setNaming(false); await switchTeam(id, "/app/settings/team"); }} />}
    </div>
  );
}

function NewTeam({ onClose, onDone }: { onClose: () => void; onDone: (id: TeamId) => Promise<void> }) {
  const [name, setName] = useState(""), { busy, error, act } = useAct();
  return (
    <Sheet open title="New team" onClose={onClose} onSubmit={() => void act(async () => onDone(await call("teams.create", { name })))} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !name.trim()}>Create team</Button></>}>
      <div className="flex flex-col gap-3"><Field focus label="Team name" placeholder="Team name" value={name} onChange={setName} maxLength={60} /><p className="text-meta text-fg-2">A team has its own reports, visitors, people and credit.</p>{error && <Notice text={error} />}</div>
    </Sheet>
  );
}

/** Asks for a fresh code before a sensitive change, then carries on with it. */
function Proof() {
  const [open, setOpen] = useState(false), [code, setCode] = useState(""), [byRecovery, setByRecovery] = useState(false), answer = useRef<(ok: boolean) => void>(() => {});
  const { busy, error, setError, act } = useAct();
  useEffect(() => { proof.ask = () => new Promise((done) => { answer.current = done; setCode(""); setByRecovery(false); setError(null); setOpen(true); }); return () => { proof.ask = null; }; }, [setError]);
  const finish = (ok: boolean) => { setOpen(false); answer.current(ok); };
  const check = (c: string) => act(async () => { const r = await call("auth.checkSecond", { code: c }); if (!r.ok) { setCode(""); throw new Problem("wrong", r.message); } finish(true); });
  return (
    <Sheet open={open} title="Confirm it’s you" width="max-w-[380px]" onClose={() => finish(false)} onSubmit={() => void check(code)} footer={<><Button onClick={() => finish(false)}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || code.length < 6}>{busy ? "Checking…" : "Confirm"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p className="text-fg-2">{byRecovery ? "Type one of your recovery codes. Each works once." : "Type the code from your authenticator app."}</p>
        {byRecovery ? <Field focus label="Recovery code" value={code} onChange={setCode} height="h-11" className="!text-center font-mono" /> : <CodeField label="Code from your authenticator app" value={code} onChange={setCode} onDone={(c) => void check(c)} />}
        {error && <Notice text={error} />}
        <button type="button" className={cx(textLink, "self-center")} onClick={() => { setByRecovery(!byRecovery); setCode(""); }}>{byRecovery ? "Use your authenticator app" : "Use a recovery code"}</button>
      </div>
    </Sheet>
  );
}

function Invites() {
  const { me, switchTeam } = useApp(), { busy, error, act } = useAct(), i = me.invites[0];
  if (!i) return null;
  const answer = (accept: boolean) => act(async () => { const team = await call("teams.answerInvite", { id: i.id, accept }); refresh("auth.me"); if (team) await switchTeam(team); });
  return <div className="flex flex-wrap items-center gap-3 border-b border-line-2 bg-lime-soft px-gutter py-2.5"><p className="min-w-0 flex-1">{error ?? <>You’re invited to <b className="font-semibold">{i.team}</b> as {i.role === "admin" ? "an admin" : "a member"}.</>}</p><Button size="small" disabled={busy} onClick={() => void answer(false)}>Decline</Button><Button size="small" kind="primary" disabled={busy} onClick={() => void answer(true)}>Join</Button></div>;
}

const search = () => { dispatchEvent(new Event("climbos:search")); };
/** What only the Mac app needs: its menus. */
function MacApp() {
  const { team } = useApp(), router = useRouter(), { sets } = useSets(), now = useRef({ team, sets });
  useEffect(() => { now.current = { team, sets }; }, [team, sets]);
  useEffect(() => {
    (window as unknown as { climbOS: object }).climbOS = { startForChat: async (app: string, args: object) => { const r = await startForChat(now.current.team, now.current.sets, app, args); if ("uuid" in r) { refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); } return r; }, open: (path: string) => router.push(path) };
    return onCommand((c) => {
      const press = document.querySelector<HTMLButtonElement>(`[data-command="${c}"]`);
      if (c === "new") router.push("/app/tests/new");
      else if (c === "settings") router.push("/app/settings/account");
      else if (c === "find") dispatchEvent(new Event("climbos:search"));
      else if (press) press.click();
      else if (/^\/app\/tests\//.test(location.pathname) && c !== "export" && c !== "again") history.replaceState(null, "", `${location.pathname}${c === "overview" ? "" : `?tab=${c}`}`);
    });
  }, [router]);
  return null;
}

export function Shell({ first, children }: { first: Me; children: ReactNode }) {
  const { data } = useData("auth.me", {}, 60_000), me = data?.stage === "full" ? data : first;
  const [chosen, setChosen] = useState<TeamId | null>(first.team), [menu, setMenu] = useState(false), path = usePathname(), router = useRouter(), mac = useMac();
  const team = me.teams.find((t) => t.id === chosen) ?? me.teams[0];
  useEffect(() => { void call("auth.seen", {}).catch(() => {}); }, []);
  useEffect(() => setMenu(false), [path]);
  if (!team) return <NoTeam me={me} />;
  const app: App = {
    me, team: team.id, role: team.role,
    switchTeam: async (id, to) => { await call("auth.chooseTeam", { team: id }); const fresh = await call("auth.me", {}); if (fresh.stage === "full" && fresh.teams.some((t) => t.id === id)) { refresh("auth.me"); setTimeout(() => { setChosen(id); router.push(to ?? "/app"); }, 0); } },
  };
  return (
    <AppContext value={app}><CrmLookup><Tooltip.Provider delay={400}>
      <div className="flex h-dvh bg-shell">
        <aside className="hidden w-60 shrink-0 md:block"><Sidebar onSearch={search} /></aside>
        <div className="flex min-w-0 flex-1 flex-col p-2 md:pl-0">
          <div className="flex h-10 shrink-0 items-center gap-2 px-1 pb-2 md:hidden"><IconButton name="bars" title="Menu" kind="ghost" onClick={() => setMenu(true)} /><Logo size={16} /><span className="flex-1" /><IconButton name="magnifying-glass" title="Search" kind="ghost" onClick={search} /><IconButton name="sparkles" title="Ask climbOS" kind="ghost" onClick={() => dispatchEvent(new Event("climbos:ask"))} /></div>
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel border border-line-2 bg-surface"><OfflineBar /><Invites /><div key={team.id} className="flex min-h-0 flex-1 flex-col">{children}</div></main>
        </div>
      </div>
      <Dialog.Root open={menu} onOpenChange={setMenu}><Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-30 bg-scrim" /><Dialog.Popup aria-label="Menu" className="fixed inset-y-0 left-0 z-30 w-68 bg-shell shadow-lg outline-none"><Sidebar onSearch={search} /></Dialog.Popup></Dialog.Portal></Dialog.Root>
      <CommandMenu key={`search ${team.id}`} />
      <Assistant key={`assistant ${team.id}`} />
      <Proof />
      <Toasts />
      {mac && <MacApp />}
    </Tooltip.Provider></CrmLookup></AppContext>
  );
}
/** Someone who left or was removed from every team, or hasn’t answered an invitation yet. */
function NoTeam({ me }: { me: Me }) {
  const [naming, setNaming] = useState(false), { busy, error, act } = useAct(), out = () => void call("auth.signOut", {}).then(() => location.assign("/sign-in"));
  return (
    <div className="grid h-dvh place-items-center bg-shell">
      <Empty icon="users" title="You aren’t in a team" text={me.invites.length ? "Join a team to see its tests." : me.staff ? "Make a team to run tests and invite people." : "climbOS is invite only. Ask the person who runs your team to invite you."}>
        {error && <Notice text={error} />}
        {me.invites.map((i) => <Button key={i.id} kind="primary" disabled={busy} onClick={() => void act(async () => { await call("teams.answerInvite", { id: i.id, accept: true }); location.assign("/app"); })}>Join {i.team}</Button>)}
        {me.staff && <Button kind="primary" onClick={() => setNaming(true)}>New team…</Button>}
        <Button onClick={out}>Sign out</Button>
      </Empty>
      {naming && <NewTeam onClose={() => setNaming(false)} onDone={async () => location.assign("/app")} />}
    </div>
  );
}

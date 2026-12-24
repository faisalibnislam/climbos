"use client";
import { Dialog } from "@base-ui/react/dialog";
import { Tooltip } from "@base-ui/react/tooltip";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { call, Problem, proof, refresh, useAct, useData, whileRunning } from "@/lib/call";
import { creditNumber } from "@/lib/format";
import { chatCheck, chatSeen, chatTool, onCommand, startForChat, useMac } from "@/lib/mac";
import { Button, ButtonLink, cx, Field, Grade, Icon, IconButton, Menu, Notice, Search, Select, Sheet, textLink, type IconName, Empty } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { currentTheme, setTheme, THEMES, themeTitle, type Theme } from "@/ui/theme";
import { Avatar, TeamAvatar } from "@/ui/avatar";
import { AppContext, type App, type Me, type TeamId, draftFor, roleName, spends, useApp } from "./app";
import { Assistant } from "./assistant";
import { Bell } from "./comments";
import { ConnectNote, StartNote } from "./start-note";
import { useSets } from "./sets";
import { CodeField } from "./sign-in";
import { MacNav } from "./mac-nav";
import { stopUploads } from "@/lib/uploads";
import { SmartFind } from "./find";
import { ProjectList } from "./sidebar-projects";
import { SidebarResizer } from "./sidebar-resizer";
import { useSidebarWidth } from "@/lib/sidebar-width";

function NavRow({ href, icon, title, active, count }: { href: string; icon: IconName; title: string; active: boolean; count?: number }) {
  return <Link href={href} aria-current={active ? "page" : undefined} className={cx("flex h-9 items-center gap-2.5 rounded-control px-2.5 text-ui", active ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}><Icon name={icon} size={14} /><span className="min-w-0 flex-1 truncate">{title}</span>{count ? <span className="tabular-nums text-caption font-normal text-fg-2">{count}<span className="sr-only"> open</span></span> : null}</Link>;
}

/** The rows under New test. The People row opens /app/visitors, which keeps its address. */
export const NAV: { href: string; icon: IconName; title: string }[] = [
  { href: "/app", icon: "inbox", title: "Home" },
  { href: "/app/problems", icon: "circle-exclamation", title: "Problems" },
  { href: "/app/visitors", icon: "users", title: "People" },
  { href: "/app/schedules", icon: "calendar-clock", title: "Schedules" },
];

/** Puts the cursor in the sidebar's search. Where the sidebar is in a menu, that opens first. */
function findNow() {
  const seen = () => [...document.querySelectorAll<HTMLInputElement>("[data-find] input")].find((x) => x.getClientRects().length > 0), field = seen();
  if (field) return field.focus();
  dispatchEvent(new Event("climbos-menu"));
  setTimeout(() => seen()?.focus(), 250);
}

function Sidebar() {
  const { me, team, role, switchTeam } = useApp(), { data: sites } = useData("projects.list", { team }, whileRunning), open = (sites ?? []).filter((s) => !s.archived).reduce((n, s) => n + s.problems, 0), path = usePathname(), router = useRouter();
  const [find, setFind] = useState(""), field = useRef<HTMLDivElement>(null), [naming, setNaming] = useState(false), { error, act } = useAct();
  const [look, setLook] = useState<Theme>("system");
  useEffect(() => setLook(currentTheme()), []);
  const { data: credit } = useData("credits.balance", { team }, 20_000), { data: t } = useData("teams.get", { team }), free = t && t.pays !== "credit";
  const here = me.teams.find((t) => t.id === team)!;
  return (
    <div className="flex h-full flex-col gap-3 px-3 pb-3">
      <div className="px-2.5 pb-1 pt-5 in-data-mac:pt-11"><Link href="/app" aria-label="climbOS, Home" className="inline-block rounded-tiny"><Logo size={18} /></Link></div>
      <div ref={field} data-find><SmartFind value={find} onChange={setFind} /></div>
      {spends(role) && <ButtonLink kind="primary" icon="plus" href="/app/new" aria-current={path === "/app/new" ? "page" : undefined} className="w-full">New test</ButtonLink>}
      <nav aria-label="Places" className="flex flex-col gap-0.5">
        {[...NAV, ...(me.teams.find((t) => t.id === team)?.requests ? [{ href: "/app/requests", icon: "message" as const, title: "Audit requests" }] : [])].map((r) => <NavRow key={r.href} {...r} active={r.href === "/app" ? path === "/app" : path.startsWith(r.href)} count={r.href === "/app/problems" ? open : undefined} />)}
      </nav>
      <ProjectList find={find} />
      <div className="flex flex-col gap-0.5 border-t border-line-2 pt-3">
        {error && <Notice text={error} />}
        <Bell />
        <Link href="/app/settings/credits" className="flex h-9 items-center gap-2.5 rounded-control px-2.5 text-fg-2 hover:bg-hover hover:text-fg"><Icon name="circle-dollar" size={14} /><span className="flex-1">{free ? "Usage" : "Credits"}</span>{credit && !free && <span className={cx("tabular-nums", credit.balance <= 0 && "text-amber")}>{creditNumber(credit.balance)}</span>}</Link>
        <NavRow href="/app/settings/account" icon="gear" title="Settings" active={path.startsWith("/app/settings")} />
        <Menu align="start" trigger={<button type="button" className="flex h-11 w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover">
          <span className="relative mr-1 shrink-0">
            <TeamAvatar name={here.name} logo={here.logo} />
            <Avatar name={me.name || me.email} picture={me.picture} size="xs" className="absolute -right-1.5 -bottom-1.5 border-2 border-surface-2" />
          </span>
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{here.name}</span><span className="block truncate text-caption font-normal text-fg-2">{me.name || me.email}</span></span><Icon name="angles-up-down" size={11} className="text-fg-3" />
        </button>} items={[
          { title: `${me.name || "Your account"} · ${me.email}`, icon: "user" as IconName, onClick: () => router.push("/app/settings/account") }, null,
          ...me.teams.map((t) => ({ title: t.name, icon: (t.id === team ? "check" : "users") as IconName, onClick: () => void act(() => switchTeam(t.id)) })),
          ...(me.openSignUp && !me.staff ? [{ title: "New team…", icon: "plus" as IconName, onClick: () => setNaming(true) }] : []), ...(me.staff ? [{ title: "New team…", icon: "plus" as IconName, onClick: () => setNaming(true) }, null, { title: "Admin", icon: "shield-exclamation" as IconName, onClick: () => router.push("/app/admin") }] : []), null,
          ...THEMES.map((t) => ({ title: themeTitle[t], icon: ({ light: "sun", dark: "moon", system: "laptop" } as const)[t] as IconName, on: look === t, onClick: () => { setTheme(t); setLook(t); } })), null,
          { title: "Sign out", icon: "arrow-right-from-bracket", onClick: () => void act(async () => { await call("auth.signOut", {}); location.assign("/sign-in"); }) },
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
  return <div className="flex flex-wrap items-center gap-3 border-b border-line-2 bg-lime-soft px-gutter py-2.5"><p className="min-w-0 flex-1">{error ?? <>You’re invited to <b className="font-semibold">{i.team}</b> as {i.role === "admin" ? "an" : "a"} {roleName[i.role].toLowerCase()}.</>}</p><Button size="small" disabled={busy} onClick={() => void answer(false)}>Decline</Button><Button size="small" kind="primary" disabled={busy} onClick={() => void answer(true)}>Join</Button></div>;
}

/** What only the Mac app needs: its menus. */
function MacApp() {
  const { team } = useApp(), router = useRouter(), { sets } = useSets(), now = useRef({ team, sets });
  useEffect(() => { now.current = { team, sets }; }, [team, sets]);
  useEffect(() => {
    (window as unknown as { climbOS: object }).climbOS = { startForChat: async (app: string, args: object) => { const r = await startForChat(now.current.team, now.current.sets, app, args); if ("uuid" in r) { refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); } return r; },
      chatTool: async (app: string, tool: string, args: Record<string, unknown>) => { const r = await chatTool(now.current.team, app, tool, args); if (r.played) { refresh("runs.list"); router.push(`/app/tests/${r.played}`); } return r; },
      chatSeen: (app: string) => chatSeen(now.current.team, app), chatCheck: (app: string) => chatCheck(now.current.team, app), open: (path: string) => router.push(path) };
    return onCommand((c) => {
      const press = document.querySelector<HTMLButtonElement>(`[data-command="${c}"]`);
      if (c === "new") router.push("/app/new");
      else if (c === "settings") router.push("/app/settings/account");
      else if (c === "find") findNow();
      else if (press) press.click();
      else if (/^\/app\/tests\//.test(location.pathname) && c !== "export" && c !== "again") history.replaceState(null, "", `${location.pathname}${c === "overview" ? "" : `?tab=${c}`}`);
    });
  }, [router]);
  return null;
}

export function Shell({ first, children }: { first: Me; children: ReactNode }) {
  const { data } = useData("auth.me", {}, 60_000), me = data?.stage === "full" ? data : first;
  const [chosen, setChosen] = useState<TeamId | null>(first.team), [menu, setMenu] = useState(false), path = usePathname(), router = useRouter(), mac = useMac(), [width, setWidth] = useSidebarWidth();
  const team = me.teams.find((t) => t.id === chosen) ?? me.teams[0];
  useEffect(() => { void call("auth.seen", {}).catch(() => {}); }, []);
  useEffect(() => setMenu(false), [path]);
  useEffect(() => { const show = () => setMenu(true); addEventListener("climbos-menu", show); return () => removeEventListener("climbos-menu", show); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); findNow(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  // Before the page is drawn for another team, so it never shows what was typed for the last one.
  useMemo(() => { if (team && draftFor(team.id)) stopUploads(); }, [team?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- only the team counts
  if (!team) return <NoTeam me={me} />;
  const app: App = {
    me, team: team.id, role: team.role,
    switchTeam: async (id, to) => { await call("auth.chooseTeam", { team: id }); const fresh = await call("auth.me", {}); if (fresh.stage === "full" && fresh.teams.some((t) => t.id === id)) { refresh("auth.me"); setTimeout(() => { setChosen(id); router.push(to ?? "/app"); }, 0); } },
  };
  // Admin is its own console, always dark, without the app's sidebar.
  if (me.staff && path.startsWith("/app/admin")) return <AppContext value={app}><Tooltip.Provider delay={400}><Dark /><div className="theme-dark flex h-dvh flex-col bg-shell text-fg">{children}</div><Proof /></Tooltip.Provider></AppContext>;
  return (
    <AppContext value={app}><Tooltip.Provider delay={400}>
      <div className="flex h-dvh bg-shell">
        <aside className="relative hidden shrink-0 md:block" style={{ width }}>{mac && <MacNav />}<Sidebar /><SidebarResizer width={width} onChange={setWidth} /></aside>
        <div className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
          <div className="flex h-12 shrink-0 items-center gap-2 px-2.5 in-data-mac:pl-[76px] md:hidden"><IconButton name="bars" title="Menu" kind="ghost" onClick={() => setMenu(true)} /><Link href="/app" aria-label="climbOS, Home" className="rounded-tiny"><Logo size={16} /></Link>{spends(team.role) && <ButtonLink kind="primary" icon="plus" size="small" href="/app/new" className="ml-auto">New test</ButtonLink>}</div>
          <main className="@container/page flex min-h-0 flex-1 flex-col overflow-hidden border-line-2 bg-surface max-md:border-t md:rounded-panel md:border"><Invites /><StartNote /><ConnectNote /><div key={team.id} className="flex min-h-0 flex-1 flex-col">{children}</div></main>
        </div>
      </div>
      <Dialog.Root open={menu} onOpenChange={setMenu}><Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-30 bg-scrim" /><Dialog.Popup aria-label="Menu" className="fixed inset-y-0 left-0 z-30 w-68 bg-shell shadow-lg outline-none" onClick={(e) => { if ((e.target as Element).closest("a")) setMenu(false); /* also the page already open */ }}><Sidebar /></Dialog.Popup></Dialog.Portal></Dialog.Root>
      <Proof />
      <Assistant key={team.id} />
      {mac && <MacApp />}
    </Tooltip.Provider></AppContext>
  );
}
/** Turns the whole page dark while Admin is open, menus and sheets included, and puts the person's choice back after. */
function Dark() {
  useEffect(() => {
    const root = document.documentElement, before = root.dataset.theme;
    root.dataset.theme = "dark";
    return () => { if (before) root.dataset.theme = before; else delete root.dataset.theme; };
  }, []);
  return null;
}
/** Someone who left or was removed from every team, or hasn’t answered an invitation yet. */
function NoTeam({ me }: { me: Me }) {
  const [naming, setNaming] = useState(false), { busy, error, act } = useAct(), out = () => void call("auth.signOut", {}).then(() => location.assign("/sign-in"));
  return (
    <div className="grid h-dvh place-items-center bg-shell">
      <Empty icon="users" title="You aren’t in a team" text={me.invites.length ? "Join a team to see its tests." : me.staff || me.openSignUp ? "Make a team to run tests and invite people." : "climbOS is invite only. Ask the person who runs your team to invite you."}>
        {error && <Notice text={error} />}
        {me.invites.map((i) => <Button key={i.id} kind="primary" disabled={busy} onClick={() => void act(async () => { await call("teams.answerInvite", { id: i.id, accept: true }); location.assign("/app"); })}>Join {i.team}</Button>)}
        {(me.staff || me.openSignUp) && <Button kind="primary" onClick={() => setNaming(true)}>New team…</Button>}
        <Button onClick={out}>Sign out</Button>
      </Empty>
      {naming && <NewTeam onClose={() => setNaming(false)} onDone={async () => location.assign("/app")} />}
    </div>
  );
}

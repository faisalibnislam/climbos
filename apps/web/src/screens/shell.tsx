"use client";
import { Tooltip } from "@base-ui/react/tooltip";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { call, Problem, proof, refresh, useAct, useData, whileRunning } from "@/lib/call";
import { day, money } from "@/lib/format";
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
import { Finder } from "./find";

/** The places in the bar. People opens /app/visitors, which keeps its address. */
export const NAV: { href: string; title: string; on: (path: string) => boolean }[] = [
  { href: "/app", title: "Websites", on: (p) => p === "/app" || /^\/app\/(projects|tests|compare|studies)(\/|$)/.test(p) },
  { href: "/app/problems", title: "Problems", on: (p) => p.startsWith("/app/problems") },
  { href: "/app/visitors", title: "People", on: (p) => p.startsWith("/app/visitors") },
  { href: "/app/schedules", title: "Schedules", on: (p) => p.startsWith("/app/schedules") },
];

/** The team, credit, settings, theme and signing out. */
function TeamMenu() {
  const { me, team, switchTeam } = useApp(), router = useRouter(), [naming, setNaming] = useState(false), { error, act } = useAct(), [look, setLook] = useState<Theme>("system");
  useEffect(() => setLook(currentTheme()), []);
  const { data: credit } = useData("credits.balance", { team }, 20_000), { data: t } = useData("teams.get", { team }), free = t && t.pays !== "credit", here = me.teams.find((x) => x.id === team)!;
  return (
    <>
      <Menu align="end" trigger={<button type="button" aria-label={`${here.name}: credit, settings and teams`} className="relative ml-1 shrink-0 rounded-control pr-1.5 hover:opacity-85">
        <TeamAvatar name={here.name} logo={here.logo} /><Avatar name={me.name || me.email} picture={me.picture} size="xs" className="absolute -bottom-1 right-0 border-2 border-surface" />
      </button>} items={[
        { title: `${me.name || "Your account"} · ${me.email}`, icon: "user" as IconName, onClick: () => router.push("/app/settings/account") },
        { title: free ? "Cost" : credit ? `Credit: ${money(credit.balance)}` : "Credit", icon: "circle-dollar" as IconName, onClick: () => router.push("/app/settings/credits") },
        { title: "Settings", icon: "gear" as IconName, onClick: () => router.push("/app/settings/account") }, null,
        ...me.teams.map((x) => ({ title: x.name, icon: (x.id === team ? "check" : "users") as IconName, onClick: () => void act(() => switchTeam(x.id)) })),
        ...(me.staff || me.openSignUp ? [{ title: "New team…", icon: "plus" as IconName, onClick: () => setNaming(true) }] : []), ...(me.staff ? [null, { title: "Admin", icon: "shield-check" as IconName, onClick: () => router.push("/app/admin") }] : []), null,
        ...THEMES.map((x) => ({ title: themeTitle[x], icon: ({ light: "sun", dark: "moon", system: "laptop" } as const)[x] as IconName, on: look === x, onClick: () => { setTheme(x); setLook(x); } })), null,
        { title: "Sign out", icon: "arrow-right-from-bracket", onClick: () => void act(async () => { await call("auth.signOut", {}); location.assign("/sign-in"); }) },
      ]} />
      {error && <span role="alert" className="text-meta text-red">{error}</span>}
      {naming && <NewTeam onClose={() => setNaming(false)} onDone={async (id) => { setNaming(false); await switchTeam(id, "/app/settings/team"); }} />}
    </>
  );
}

/** The bar on every page: where you are, Find, and one way to start. On a phone the places are in a menu. */
function Bar({ mac }: { mac: boolean }) {
  const { team, role } = useApp(), path = usePathname(), router = useRouter(), [finds, setFinds] = useState(false), { data: sites } = useData("projects.list", { team }, whileRunning);
  const open = (sites ?? []).filter((s) => !s.archived).reduce((n, s) => n + s.problems, 0), opened = useRef(path);
  // A test that just started is on the hill at once, though the list is asked for seldom while nothing runs.
  useEffect(() => { if (opened.current !== path && /^\/app\/(tests|studies|compare)\//.test(path)) refresh("projects.list"); opened.current = path; }, [path]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); setFinds(true); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  return (
    <header className="relative z-20 flex h-14 shrink-0 items-center gap-1 border-b border-line-2 bg-surface px-2.5 md:gap-2 in-data-mac:h-10 md:px-5 in-data-mac:!pl-[150px]">
      {mac && <MacNav />}
      <span className="md:hidden"><Menu align="start" trigger={<IconButton name="bars" title="Menu" kind="ghost" className="!h-9 !w-9" />} items={NAV.map((n) => ({ title: n.title, on: n.on(path), onClick: () => router.push(n.href) }))} /></span>
      <Link href="/app" aria-label="climbOS, your websites" className="shrink-0 rounded-tiny"><span className="md:hidden"><Logo size={16} /></span><span className="hidden md:block"><Logo size={19} /></span></Link>
      <nav aria-label="Places" className="ml-4 hidden items-center gap-1 md:flex">
        {NAV.map((n) => <Link key={n.href} href={n.href} aria-current={n.on(path) ? "page" : undefined} className={cx("flex h-9 items-center gap-1.5 rounded-control px-3 text-ui font-medium in-data-mac:h-8", n.on(path) ? "bg-lime-soft text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}>{n.title}{n.href === "/app/problems" && open > 0 && <span className="text-meta font-normal tabular-nums text-fg-2">{open}<span className="sr-only"> open</span></span>}</Link>)}
      </nav>
      <div className="ml-auto flex items-center gap-0.5 md:gap-1">
        <button type="button" data-find aria-label={spends(role) ? "Find or ask" : "Find"} onClick={() => setFinds(true)} className="flex h-9 items-center gap-2 rounded-control px-2.5 max-md:px-2 text-ui text-fg-2 hover:bg-hover hover:text-fg in-data-mac:h-8"><Icon name="magnifying-glass" size={15} /><span className="hidden lg:inline">{spends(role) ? "Find or ask" : "Find"}</span><kbd className="hidden font-sans text-caption text-fg-2 xl:inline">⌘K</kbd></button>
        <Bell />
        {spends(role) && <ButtonLink kind="primary" icon="plus" href="/app/new" aria-current={path === "/app/new" ? "page" : undefined} className="!h-9 max-md:!px-2.5 md:ml-1 in-data-mac:!h-8">New test</ButtonLink>}
        <TeamMenu />
      </div>
      {finds && <Finder onClose={() => setFinds(false)} />}
    </header>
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
      else if (c === "find") document.querySelector<HTMLButtonElement>("[data-find]")?.click();
      else if (press) press.click();
      else if (/^\/app\/tests\//.test(location.pathname) && c !== "export" && c !== "again") history.replaceState(null, "", `${location.pathname}${c === "overview" ? "" : `?tab=${c}`}`);
    });
  }, [router]);
  return null;
}

export function Shell({ first, children }: { first: Me; children: ReactNode }) {
  const { data } = useData("auth.me", {}, 60_000), me = data?.stage === "full" ? data : first;
  const [chosen, setChosen] = useState<TeamId | null>(first.team), path = usePathname(), router = useRouter(), mac = useMac();
  const team = me.teams.find((t) => t.id === chosen) ?? me.teams[0];
  useEffect(() => { void call("auth.seen", {}).catch(() => {}); }, []);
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
      <div className="flex h-dvh flex-col bg-surface">
        <Bar mac={mac} />
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden"><Invites /><StartNote /><ConnectNote /><div key={team.id} className="flex min-h-0 flex-1 flex-col">{children}</div></main>
      </div>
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

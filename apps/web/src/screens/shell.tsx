"use client";
import { Dialog } from "@base-ui/react/dialog";
import { Tooltip } from "@base-ui/react/tooltip";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { letter } from "@climbos/engine";
import { pairName } from "./pair";
import { call, Problem, proof, refresh, useAct, useData } from "@/lib/call";
import { day, initials, money } from "@/lib/format";
import { onCommand, startForChat, useMac } from "@/lib/mac";
import { Button, cx, Field, Grade, Icon, IconButton, Menu, Notice, Search, Select, Sheet, textLink, type IconName, Empty } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { AppContext, type App, type Me, type TeamId, useApp } from "./app";
import { useSets } from "./sets";
import { Assistant } from "./assistant";
import { CodeField } from "./sign-in";
import { TOOLS, useTool } from "./tools";

function NavRow({ href, icon, title, active }: { href: string; icon: IconName; title: string; active: boolean }) {
  return <Link href={href} aria-current={active ? "page" : undefined} className={cx("flex h-8 items-center gap-2.5 rounded-control px-2.5 text-ui", active ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}><Icon name={icon} size={14} />{title}</Link>;
}

/** Website audit: its pages, then the reports. */
function AuditNav() {
  const { team } = useApp(), path = usePathname();
  const [find, setFind] = useState(""), field = useRef<HTMLDivElement>(null), [folder, setFolder] = useState(""), { data: folders } = useData("folders.list", { team });
  const { data: runs, error } = useData("runs.list", { team, limit: 200 }, 6000);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); field.current?.querySelector("input")?.focus(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  const other = useCallback((r: { pair: string | null }) => (r.pair ? runs?.find((x) => x.pair === r.pair && x.side === 1) : undefined), [runs]);
  const shown = useMemo(() => { const q = find.trim().toLowerCase(); return (runs ?? []).filter((r) => r.side === 0 && (!folder || r.folder === folder) && (!q || `${r.host} ${other(r)?.host ?? ""} ${r.headline ?? ""}`.toLowerCase().includes(q))); }, [runs, find, folder, other]);
  return (
    <>
      <div ref={field} data-find><Search value={find} onChange={setFind} placeholder="Find a report" /></div>
      <nav aria-label="Website audit" className="flex flex-col gap-0.5">
        <NavRow href="/app" icon="plus" title="New test" active={path === "/app"} />
        <NavRow href="/app/visitors" icon="users" title="Visitors" active={path === "/app/visitors"} />
        <NavRow href="/app/problems" icon="circle-exclamation" title="Problems" active={path === "/app/problems"} />
        <NavRow href="/app/growth" icon="star" title="Growth" active={path === "/app/growth"} />
        <NavRow href="/app/schedules" icon="calendar-clock" title="Schedules" active={path === "/app/schedules"} />
        <NavRow href="/app/folders" icon="folder" title="Folders" active={path === "/app/folders"} />
      </nav>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 px-2.5 pb-1.5"><h2 className="text-meta font-medium text-fg-2">Reports</h2>{Boolean(folders?.length) && <Select label="Show reports in" value={folders!.some((f) => f.id === folder) ? folder : ""} options={["", ...folders!.map((f) => f.id)]} title={(id) => folders!.find((f) => f.id === id)?.name ?? "All"} onChange={setFolder} className="max-w-32" />}</div>
        <ul className="-mx-1 relative min-h-0 flex-1 overflow-y-auto px-1">
          {shown.map((r) => {
            const pair = other(r), href = pair ? `/app/compare/${r.pair}` : `/app/tests/${r.uuid}`, active = path === href || (pair !== undefined && [r.uuid, pair.uuid].some((id) => path === `/app/tests/${id}`)), name = pair ? pairName(r, pair) : r.host, busy = ["queued", "running"].includes(r.status);
            return (
              <li key={r.uuid}><Link href={href} aria-current={active ? "page" : undefined} className={cx("flex items-center gap-2.5 rounded-control px-2.5 py-1.5", active ? "bg-press" : "hover:bg-hover")}>
                {pair ? <span className="grid size-6.5 shrink-0 place-items-center rounded-chip bg-hover text-fg-2"><Icon name="code-compare" size={12} /></span> : r.score !== null && r.status === "finished" ? <Grade letter={letter(r.score)} size={26} /> : <span className="grid size-6.5 shrink-0 place-items-center rounded-chip bg-hover text-fg-2"><Icon name={busy ? "play" : r.status === "paused" ? "pause" : "circle-exclamation"} size={11} /></span>}
                <span className="min-w-0"><span className={cx("block truncate", active && "font-medium")}>{name}</span><span className="block truncate text-caption font-normal text-fg-2">{{ queued: "Waiting to start", running: `${r.done} of ${r.visitors} done`, paused: "Paused", finished: day(r.date), failed: "Didn’t finish", interrupted: "Stopped" }[r.status]}</span></span>
              </Link></li>
            );
          })}
          {runs && !shown.length && <li className="px-2.5 py-1 text-meta text-fg-2">{find ? `No report matches “${find}”.` : folder ? "Nothing in this folder yet." : "Your reports will be listed here."}</li>}
          {error && <li className="px-2.5 py-1 text-meta text-red">{error.message}</li>}
        </ul>
      </div>
    </>
  );
}
function EmailNav() {
  const path = usePathname();
  return (
    <nav aria-label="Email verification" className="flex min-h-0 flex-1 flex-col gap-0.5">
      <NavRow href="/app/email" icon="plus" title="New check" active={path === "/app/email"} />
      <NavRow href="/app/email/lists" icon="folder" title="Lists" active={path.startsWith("/app/email/lists")} />
      <NavRow href="/app/email/history" icon="clock" title="History" active={path === "/app/email/history"} />
    </nav>
  );
}
function Sidebar() {
  const { me, team, switchTeam } = useApp(), path = usePathname(), router = useRouter(), tool = useTool(), [naming, setNaming] = useState(false);
  const { data: credit } = useData("credits.balance", { team }, 20_000), { data: t } = useData("teams.get", { team }), free = t && t.pays !== "credit", here = me.teams.find((t) => t.id === team)!;
  return (
    <div className="flex h-full flex-col gap-3 px-3 pb-3">
      <div className="px-2.5 pb-1 pt-5 in-data-mac:pt-11"><Logo size={18} /></div>
      <Menu align="start" wide trigger={<button type="button" aria-label={`Tool: ${tool.title}`} className="flex h-9 w-full items-center gap-2.5 rounded-control border border-line-2 bg-surface px-2.5 text-left hover:bg-hover"><Icon name={tool.icon} size={14} className="text-fg-2" /><span className="min-w-0 flex-1 truncate font-medium">{tool.title}</span><Icon name="chevron-down" size={11} className="text-fg-3" /></button>}
        items={TOOLS.map((t) => ({ title: t.title, icon: t.icon, on: t.id === tool.id, onClick: () => router.push(t.home) }))} />
      {tool.id === "email" ? <EmailNav /> : <AuditNav />}
      <div className="flex flex-col gap-0.5 border-t border-line-2 pt-3">
        <NavRow href="/app/assistant" icon="sparkles" title="Standing instructions" active={path === "/app/assistant"} />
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

/** What only the Mac app needs: its menus. */
function MacApp() {
  const { team } = useApp(), router = useRouter(), { sets } = useSets(), now = useRef({ team, sets });
  useEffect(() => { now.current = { team, sets }; }, [team, sets]);
  useEffect(() => {
    (window as unknown as { climbOS: object }).climbOS = { startForChat: async (app: string, args: object) => { const r = await startForChat(now.current.team, now.current.sets, app, args); if ("uuid" in r) { refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); } return r; }, open: (path: string) => router.push(path) };
    return onCommand((c) => {
      const press = document.querySelector<HTMLButtonElement>(`[data-command="${c}"]`);
      if (c === "new") router.push("/app");
      else if (c === "settings") router.push("/app/settings/account");
      else if (c === "find") document.querySelector<HTMLInputElement>("[data-find] input")?.focus();
      else if (press) press.click();
      else if (/^\/app\/tests\//.test(location.pathname) && c !== "export" && c !== "again") history.replaceState(null, "", `${location.pathname}${c === "overview" ? "" : `?tab=${c}`}`);
    });
  }, [router]);
  return null;
}

export function Shell({ first, children }: { first: Me; children: ReactNode }) {
  const { data } = useData("auth.me", {}, 60_000), me = data?.stage === "full" ? data : first;
  const [chosen, setChosen] = useState<TeamId | null>(first.team), [menu, setMenu] = useState(false), path = usePathname(), router = useRouter(), mac = useMac();
  const team = me.teams.find((t) => t.id === chosen) ?? me.teams[0], tool = useTool();
  useEffect(() => { void call("auth.seen", {}).catch(() => {}); }, []);
  useEffect(() => setMenu(false), [path]);
  if (!team) return <NoTeam me={me} />;
  const app: App = {
    me, team: team.id, role: team.role,
    switchTeam: async (id, to) => { await call("auth.chooseTeam", { team: id }); const fresh = await call("auth.me", {}); if (fresh.stage === "full" && fresh.teams.some((t) => t.id === id)) { refresh("auth.me"); setTimeout(() => { setChosen(id); router.push(to ?? tool.home); }, 0); } },
  };
  return (
    <AppContext value={app}><Tooltip.Provider delay={400}>
      <div className="flex h-dvh bg-shell">
        <aside className="hidden w-60 shrink-0 md:block"><Sidebar /></aside>
        <div className="flex min-w-0 flex-1 flex-col p-2 md:pl-0">
          <div className="flex h-10 shrink-0 items-center gap-2 px-1 pb-2 md:hidden"><IconButton name="bars" title="Menu" kind="ghost" onClick={() => setMenu(true)} /><Logo size={16} /></div>
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel border border-line-2 bg-surface"><Invites /><div key={team.id} className="flex min-h-0 flex-1 flex-col">{children}</div></main>
        </div>
      </div>
      <Dialog.Root open={menu} onOpenChange={setMenu}><Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-30 bg-scrim" /><Dialog.Popup aria-label="Menu" className="fixed inset-y-0 left-0 z-30 w-68 bg-shell shadow-lg outline-none"><Sidebar /></Dialog.Popup></Dialog.Portal></Dialog.Root>
      <Assistant key={`assistant ${team.id}`} />
      <Proof />
      {mac && <MacApp />}
    </Tooltip.Provider></AppContext>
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

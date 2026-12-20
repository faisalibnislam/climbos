"use client";
// Every automation of the team, and the recipes to start from.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { refresh, useData } from "@/lib/call";
import { when } from "@/lib/format";
import { Button, ButtonLink, Empty, IconButton, Menu, Notice, PageHeader, Scroll, Search, Segmented, Tag, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { useApp } from "../app";
import { AutomationsTabs } from "../automations-tabs";
import type { AutoRow } from "./choices";
import { Recipes, RecipeSheet } from "./recipes";
import { useManage } from "./turn-on";

const STATE: Record<AutoRow["state"], React.ReactNode> = { draft: <Tag text="Draft" />, asked: <Tag tone="amber" text="Waiting for approval" />, on: <Tag tone="green" text="On" />, paused: <Tag text="Paused" /> };
const FILTERS = [{ id: "all", title: "All" }, { id: "on", title: "On" }, { id: "paused", title: "Paused" }, { id: "draft", title: "Drafts" }] as const;
export function AutomationsPage({ tab }: { tab: "list" | "recipes" }) {
  const router = useRouter(), search = useSearchParams(), recipe = search.get("recipe");
  return (
    <>
      <PageHeader title="Automations" subtitle="Follow-up that happens by itself" tabs={<AutomationsTabs at={tab === "list" ? "automations" : "recipes"} />}>{tab === "list" && <ButtonLink kind="primary" icon="plus" href="/app/automations/recipes">New automation</ButtonLink>}</PageHeader>
      {tab === "list" ? <List /> : <Recipes />}
      {recipe && <RecipeSheet key={recipe} id={recipe} given={Object.fromEntries([...search].filter(([k]) => k !== "recipe"))} onClose={() => router.replace(tab === "list" ? "/app/automations" : "/app/automations/recipes")} />}
    </>
  );
}
function List() {
  const { team } = useApp(), router = useRouter(), { data, error } = useData("automations.list", { team }, 15_000), [find, setFind] = useState(""), [state, setState] = useState<(typeof FILTERS)[number]["id"]>("all"), m = useManage();
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("automations.list")} /></div>;
  if (!data) return <Waiting text="Loading automations" />;
  if (!data.length) return <Empty icon="bolt" title="No automations yet" text="An automation does follow-up for you: when something happens, it waits, checks, then acts."><ButtonLink kind="primary" href="/app/automations/recipes">Start from a recipe</ButtonLink></Empty>;
  const rows = data.filter((a) => (state === "all" || a.state === state || (state === "draft" && a.state === "asked")) && a.name.toLowerCase().includes(find.trim().toLowerCase())), asked = data.filter((a) => a.state === "asked"), n = (x: number) => x.toLocaleString();
  const more = (a: AutoRow) => { const about = { id: a.id, name: a.name, inside: a.inside }; return <Menu trigger={<IconButton name="ellipsis" title={`More for ${a.name}`} kind="ghost" />} items={[{ title: "Open", icon: "pen", onClick: () => router.push(`/app/automations/${a.id}`) }, { title: "See runs", icon: "rectangle-list", onClick: () => router.push(`/app/automations/${a.id}?tab=runs`) }, ...(a.state === "on" ? [{ title: "Pause", icon: "pause" as const, onClick: () => m.pause(about) }] : []), null, { title: "Rename", icon: "pen", onClick: () => m.ask("rename", about) }, { title: "Duplicate", icon: "clone", onClick: () => m.copy(about) }, null, { title: "Delete", icon: "trash", danger: true, onClick: () => m.ask("delete", about) }]} />; };
  const head = "h-9 px-3 text-left text-meta font-medium text-fg-2", num = "px-3 text-right tabular-nums", note = (a: AutoRow) => a.problem && <span className="block truncate text-meta text-amber">{a.problem}</span>;
  return (
    <Scroll width="max-w-[1200px]"><div className="flex flex-col gap-4">
      {m.error && <Notice text={m.error} />}
      {asked.length > 0 && <Notice tone="amber" text={asked.length === 1 ? `${asked[0]!.ask?.by?.name ?? "Someone"} asks to turn on ${asked[0]!.name}.` : `${asked.length} automations wait for approval.`}>{asked.length === 1 ? <Link href={`/app/automations/${asked[0]!.id}`} className="shrink-0 font-medium underline underline-offset-2">Open</Link> : <button type="button" onClick={() => setState("draft")} className="shrink-0 font-medium underline underline-offset-2">Show them</button>}</Notice>}
      <div className="flex flex-wrap items-center gap-2"><Search value={find} onChange={setFind} placeholder="Find an automation" className="w-60 max-sm:w-full" /><Segmented label="Which automations" value={state} options={FILTERS} onChange={setState} /></div>
      {!rows.length ? <div className="flex flex-col items-start gap-2 py-6"><p className="text-fg-2">No automation matches.</p><Button size="small" onClick={() => { setFind(""); setState("all"); }}>Show all</Button></div> : <>
        <table className="w-full table-fixed border-collapse max-sm:hidden"><thead><tr className="border-b border-line-2"><th className={head}>Name</th><th className={`${head} w-44`}>State</th><th className={`${head} w-20 !text-right`}>Inside</th><th className={`${head} w-24 !text-right`}>Finished</th><th className={`${head} w-28 !text-right max-md:hidden`}>Emails sent</th><th className={`${head} w-32 max-md:hidden`}>Last run</th><th className="w-12"><span className="sr-only">More</span></th></tr></thead>
          <tbody>{rows.map((a) => <tr key={a.id} className="h-12 border-b border-line hover:bg-hover"><td className="px-3 py-2"><Link href={`/app/automations/${a.id}`} className="block truncate font-medium hover:underline">{a.name}</Link><span className="block truncate text-meta text-fg-2">{a.when}</span>{note(a)}</td><td className="px-3">{STATE[a.state]}</td><td className={num}>{n(a.inside)}</td><td className={num}>{n(a.finished)}</td><td className={`${num} max-md:hidden`}>{n(a.emails)}</td><td className="px-3 text-fg-2 max-md:hidden">{a.lastRun ? when(a.lastRun) : "Never"}</td><td className="px-1">{more(a)}</td></tr>)}</tbody></table>
        <ul className="flex flex-col sm:hidden">{rows.map((a) => <li key={a.id} className="flex items-start gap-2 border-b border-line py-3"><Link href={`/app/automations/${a.id}`} className="min-w-0 flex-1"><span className="block truncate font-medium">{a.name}</span><span className="block truncate text-meta text-fg-2">{a.when}</span>{note(a)}<span className="mt-1 flex items-center gap-2 text-meta text-fg-2">{STATE[a.state]}{n(a.inside)} inside, {n(a.finished)} finished</span></Link>{more(a)}</li>)}</ul></>}
      {m.shown}</div></Scroll>
  );
}

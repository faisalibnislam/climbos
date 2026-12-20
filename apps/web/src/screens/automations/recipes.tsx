"use client";
// Ready-made automations. A few questions, then a draft. Nothing is turned on here.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { Combobox } from "@/ui/combobox";
import { Button, ButtonLink, Field, Icon, Notice, Scroll, Sheet, Waiting, type IconName } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { useApp } from "../app";
import { useChoices } from "./choices";

type Recipe = Answer<"recipes.list">[number];
const NEED: Record<Recipe["needs"][number]["id"], { title: string; href: string; why: string }> = { sending: { title: "Set up sending", href: "/app/settings/sending", why: "sending set up" }, forms: { title: "Connect Forms", href: "/app/forms", why: "Forms" }, meetings: { title: "Connect Meetings", href: "/app/meetings", why: "Meetings" }, invoices: { title: "Connect Invoices", href: "/app/invoices", why: "Invoices" }, visits: { title: "Set up Visits", href: "/app/visits", why: "Visits" } };
const ICON: Record<string, IconName> = { When: "bolt", Wait: "timer", Send: "envelope", Check: "code-branch", Task: "square-check", Segment: "filter" };
/** The steps in one line: When, Wait, Send */
const Line = ({ line }: { line: string[] }) => <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-fg-2">{line.map((w, n) => <span key={n} className="flex items-center gap-1.5">{n > 0 && <Icon name="arrow-right" size={9} className="text-fg-3" />}<Icon name={ICON[w] ?? "bolt"} size={11} />{w}</span>)}</p>;
const start = async (team: ReturnType<typeof useApp>["team"], recipe: string, answers: Record<string, string>) => { const r = await call("recipes.use", { team, recipe, answers, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }); refresh("automations.list"); return r.id; };

export function Recipes() {
  const { team } = useApp(), router = useRouter(), { data, error } = useData("recipes.list", { team }), [making, setMaking] = useState<string | null>(null), { error: failed, act } = useAct();
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("recipes.list")} /></div>;
  if (!data) return <Waiting text="Loading recipes" />;
  const use = (r: Recipe) => { if (r.questions.length) { router.push(`/app/automations/recipes?recipe=${r.id}`); return; } setMaking(r.id); void act(async () => router.push(`/app/automations/${await start(team, r.id, {})}`)).then((ok) => { if (!ok) setMaking(null); }); };
  return (
    <Scroll width="max-w-[1200px]">{failed && <div className="mb-4"><Notice text={failed} /></div>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">{data.map((r) => { const missing = r.needs.filter((n) => !n.has); return (
        <li key={r.id} className="flex flex-col gap-3 rounded-card border border-line-2 bg-surface p-4"><div className="flex-1"><h2 className="font-medium">{r.name}</h2><p className="mt-1 text-fg-2">{r.text}</p></div><Line line={r.line} />
          {missing.length > 0 && <p className="text-meta text-amber">Needs {missing.map((n) => NEED[n.id].why).join(" and ")}</p>}
          <div className="flex flex-wrap gap-2">{missing[0] && <ButtonLink size="small" href={NEED[missing[0].id].href}>{NEED[missing[0].id].title}</ButtonLink>}<Button size="small" kind={missing.length ? "ghost" : "secondary"} disabled={making !== null} onClick={() => use(r)}>{making === r.id ? "Making a draft…" : missing.length ? "Use it anyway" : r.id === "blank" ? "Start" : "Use this"}</Button></div></li>); })}</ul></Scroll>
  );
}
/** The questions of one recipe. `given` holds answers that came with the link, such as which form. */
export function RecipeSheet({ id, given, onClose }: { id: string; given: Record<string, string>; onClose: () => void }) {
  const { team } = useApp(), router = useRouter(), { data, error: lost } = useData("recipes.list", { team }), c = useChoices(team), [answers, setAnswers] = useState<Record<string, string>>(given), { busy, error, act } = useAct(), r = data?.find((x) => x.id === id), open = r?.questions.filter((q) => !q.open && !answers[q.id]?.trim()) ?? [];
  const options = (kind: Recipe["questions"][number]["kind"]) => kind === "form" ? { word: "Choose a form", list: c.details("form.filled")!.options, none: "Follow a form in Forms first.", href: "/app/forms" } : kind === "segment" ? { word: "Choose a segment", list: c.segments, none: "Make a segment first.", href: "/app/segments" } : kind === "stage" ? { word: "Choose a stage", list: c.stages, none: "", href: "" } : kind === "meeting" ? { word: "Any kind", list: c.details("meeting.held")!.options, none: "", href: "" } : { word: "Whoever it’s assigned to", list: c.members, none: "", href: "" };
  const put = (q: string, v: string) => setAnswers((a) => ({ ...a, [q]: v }));
  return (
    <Sheet open title={r?.name ?? (data ? "That recipe isn’t there" : "Recipe")} onClose={onClose} width="max-w-[440px]" onSubmit={() => { if (r && !open.length && !busy) void act(async () => router.push(`/app/automations/${await start(team, r.id, Object.fromEntries(r.questions.map((q) => [q.id, answers[q.id] ?? ""])))}`)); }}
      footer={r ? <><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || open.length > 0}>{busy ? "Making a draft…" : "Make a draft"}</Button></> : <Button kind="primary" onClick={onClose}>Close</Button>}>
      {lost ? <Failed text={lost.message} onAgain={() => refresh("recipes.list")} /> : !data ? <Waiting text="Loading the recipe" /> : !r ? <p className="text-fg-2">Choose another one from the list.</p> : (
        <div className="flex flex-col gap-4">{error && <Notice text={error} />}<div className="flex flex-col gap-2"><p>{r.text}</p><Line line={r.line} /></div>
          {r.questions.map((q) => { const o = options(q.kind), label = q.ask, free = q.kind === "page"; return <div key={q.id} className="flex flex-col gap-1.5"><span className="font-medium">{label}{q.open && <span className="font-normal text-fg-2"> Optional</span>}</span>
            {free ? <Field label={label} placeholder="/pricing" value={answers[q.id] ?? ""} onChange={(v) => put(q.id, v)} /> : <Combobox label={label} placeholder={o.word} clearable={q.open} value={answers[q.id] || null} options={o.list} onChange={(v) => put(q.id, v ?? "")} className="w-full" />}
            {!q.open && o.none && !free && o.list?.length === 0 && <p className="text-meta text-amber">{o.none} <a href={o.href} className="underline">Open</a></p>}</div>; })}
          <p className="text-fg-2">This makes a draft. Nothing is sent until you turn it on.</p></div>)}
    </Sheet>
  );
}

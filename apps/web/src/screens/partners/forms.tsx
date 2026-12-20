"use client";
// Forms made in Livoform: which ones matter, how their questions match, and every answer on the right person.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { Combobox, type Option } from "@/ui/combobox";
import { Button, ButtonLink, Card, Check, Empty, IconButton, Menu, Notice, PageHeader, Scroll, Switch, Tabs, Tag, Waiting } from "@/ui/kit";
import { RecordPick } from "@/ui/lookup";
import { Peek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { crmChanged } from "../crm/data";
import { ConnectionButton, NeedsPartner, partnerUrl, usePartner } from "./connect";

type One = Answer<"forms.answers">["items"][number];
export const FormsPage = () => <><PageHeader title="Forms" subtitle="Answers from your forms, on the right person"><ConnectionButton product="livoform" /></PageHeader><NeedsPartner product="livoform"><List /></NeedsPartner></>;

function List() {
  const { team, role } = useApp(), router = useRouter(), { data, error } = useData("forms.list", { team }), { data: chosen } = useData("forms.chosen", { team }, 30_000), { partner } = usePartner("livoform"), [busy, setBusy] = useState<string | null>(null), { error: failed, act } = useAct();
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("forms.list")} /></div>;
  if (!data) return <Waiting text="Loading your forms" />;
  const url = partnerUrl(partner), waiting = chosen?.reduce((n, c) => n + c.waiting, 0) ?? 0;
  if (!data.length) return <Empty icon="rectangle-list" title="No forms in Livoform yet" text="Make a form in Livoform and it shows up here.">{url && <ButtonLink kind="primary" href={url} target="_blank">Open Livoform</ButtonLink>}</Empty>;
  const follow = (id: string, on: boolean) => { setBusy(id); void act(async () => { const r = await call("forms.choose", { team, form: id, on, past: on || undefined }); refresh("forms.list", "forms.chosen", "forms.answers"); if (on && !r.matched) router.push(`/app/forms/${encodeURIComponent(id)}?tab=fields`); }).finally(() => setBusy(null)); };
  return (
    <Scroll>
      {failed && <Notice text={failed} />}
      {waiting > 0 && <Notice tone="amber" text={`${waiting.toLocaleString()} ${waiting === 1 ? "answer is" : "answers are"} waiting to reach your customers. They arrive by themselves once the fields match and your customer list answers.`}><button type="button" onClick={() => void act(async () => { await call("forms.again", { team }); refresh("forms.chosen", "forms.answers"); toast({ text: "Trying the waiting answers again." }); })} className="shrink-0 font-medium underline underline-offset-2">Try now</button></Notice>}
      <Card>{[...data].sort((a, b) => Number(b.on) - Number(a.on)).map((f) => { const c = chosen?.find((x) => x.id === f.id); return (
        <div key={f.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-3 last:border-0">
          <div className="min-w-0 flex-1 basis-56">{f.on ? <Link href={`/app/forms/${encodeURIComponent(f.id)}`} className="font-medium hover:underline">{f.title}</Link> : <span className="font-medium">{f.title}</span>}<p className="text-meta text-fg-2">{f.on ? [`${f.answers.toLocaleString()} ${f.answers === 1 ? "answer" : "answers"}`, c?.last ? `last ${when(c.last)}` : null].filter(Boolean).join(" · ") : "Not followed"}</p>{c?.problem && <p className="text-meta text-amber">{c.problem}</p>}</div>
          {f.on && !f.matched && <ButtonLink size="small" href={`/app/forms/${encodeURIComponent(f.id)}?tab=fields`}>Match the fields</ButtonLink>}{f.on && f.matched && <Tag tone="green" icon="circle-check" text="Fields matched" />}
          <Switch label={`Follow ${f.title}`} on={f.on} disabled={role === "member" || busy === f.id} onChange={(on) => follow(f.id, on)} />
        </div>); })}</Card>
    </Scroll>
  );
}

export function FormPage({ id, tab }: { id: string; tab: string }) {
  const { team } = useApp(), router = useRouter(), { data, error } = useData("forms.get", { team, form: id }), now = tab === "fields" ? "fields" : "answers";
  return (
    <><PageHeader title={data?.title ?? "Form"} back={{ href: "/app/forms", title: "Forms" }} tabs={<Tabs value={now} tabs={[{ id: "answers", title: "Answers", href: `/app/forms/${encodeURIComponent(id)}` }, { id: "fields", title: "Fields", href: `/app/forms/${encodeURIComponent(id)}?tab=fields` }]} />}>
      {data?.link && <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Open the form", icon: "arrow-up-right-from-square", onClick: () => window.open(data.link!, "_blank", "noopener") }]} />}
      {data?.matched && <Button kind="primary" icon="diagram-project" onClick={() => router.push(`/app/automations?recipe=form&form=${encodeURIComponent(id)}`)}>Follow up by itself</Button>}</PageHeader>
      {error ? <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("forms.get")} /></div> : !data ? <Waiting text="Loading the form" /> : now === "fields" ? <Fields key={`${id} ${data.matched}`} form={data} /> : <Answers form={id} />}</>
  );
}

type Match = Answer<"forms.get">["matches"][number];
function Fields({ form }: { form: Answer<"forms.get"> }) {
  const { team, role } = useApp(), [matches, setMatches] = useState<Match[]>(form.matches), { data: answers } = useData("forms.answers", { team, form: form.id, most: 3 }), { busy, error, act } = useAct(), dirty = !form.matched || JSON.stringify(matches) !== JSON.stringify(form.matches), used = new Set(matches.map((m) => m.to));
  const options = (mine: string): Option[] => [{ id: "none", title: "Keep with the answer only" }, { id: "fullName", title: "Full name", group: "Person" }, ...form.fields.map((f) => ({ id: f.key, title: f.label, group: "Person" })), { id: "consent", title: "Says they agree to get email", group: "Agreement" }].filter((o) => o.id === mine || o.id === "none" || !used.has(o.id));
  const put = (question: string, m: Partial<Match>) => setMatches((l) => l.map((x) => (x.question === question ? { ...x, ...m } : x)));
  const save = () => void act(async () => { const r = await call("forms.save", { team, form: form.id, matches }); refresh("forms.get", "forms.list", "forms.chosen", "forms.answers"); toast({ text: r.email ? "Saved. New answers go straight to your customers." : "Saved. Without an email question, answers wait here until you put them on a person." }); });
  return (
    <Scroll>
      {error && <Notice text={error} />}{!form.matched && <p className="text-fg-2">Check where each answer goes, then save. Answers wait until you do.</p>}
      <Card>{form.questions.map((q) => { const m = matches.find((x) => x.question === q.id) ?? { question: q.id, to: "none" }, seen = answers?.items.flatMap((a) => a.first.filter((f) => f.question === q.title).map((f) => f.value)).filter(Boolean).slice(0, 3) ?? []; return (
        <div key={q.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-line px-4 py-3 last:border-0"><div className="min-w-0 flex-1 basis-56"><p className="font-medium">{q.title}</p>{(seen.length > 0 || q.options.length > 0) && <p className="truncate text-meta text-fg-2">{seen.length ? seen.join(" · ") : `Choices: ${q.options.join(", ")}`}</p>}
          {m.to === "consent" && <div className="mt-2 flex flex-col gap-1.5"><p className="text-meta text-fg-2">Which answer means yes?</p>{(q.options.length ? q.options : ["Yes"]).map((o) => <Check key={o} label={o} on={m.yes?.includes(o) ?? false} onChange={(on) => put(q.id, { yes: on ? [...(m.yes ?? []), o] : (m.yes ?? []).filter((y) => y !== o) })} />)}</div>}</div>
          <Combobox label={`Where “${q.title}” goes`} value={m.to} options={options(m.to)} disabled={role === "member"} onChange={(to) => put(q.id, { to: to ?? "none", yes: undefined })} className="w-64 max-sm:w-full" /></div>); })}</Card>
      {role !== "member" && <div className="flex justify-end"><Button kind="primary" disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : "Save the fields"}</Button></div>}
    </Scroll>
  );
}

const STATE: Record<One["state"], { text: string; tone: "gray" | "amber" } | null> = { done: null, waiting: { text: "Waiting to be filed", tone: "gray" }, unmatched: { text: "Fields not matched yet", tone: "amber" }, nobody: { text: "No email in it", tone: "amber" }, gone: { text: "Deleted in Livoform", tone: "gray" } };
function Answers({ form }: { form: string }) {
  const { team } = useApp(), { data, error } = useData("forms.answers", { team, form, most: 50 }, 20_000), [older, setOlder] = useState<One[]>([]), [next, setNext] = useState<number | null | undefined>(undefined), [open, setOpen] = useState<string | null>(null), { busy, error: failed, act } = useAct();
  useEffect(() => { setOlder([]); setNext(undefined); }, [form]);
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("forms.answers")} /></div>; if (!data) return <Waiting text="Loading the answers" />;
  const items = [...data.items, ...older.filter((o) => !data.items.some((d) => d.id === o.id))], before = next === undefined ? data.next : next, asked = [...new Set(items.flatMap((i) => i.first.map((f) => f.question)))].slice(0, 3), at = items.findIndex((i) => i.id === open);
  if (!items.length) return <Empty icon="rectangle-list" title="No answers yet" text="New answers arrive within a few minutes." />;
  return (
    <div className="flex min-h-0 flex-1"><div className="min-h-0 min-w-0 flex-1 overflow-auto">{failed && <div className="p-4"><Notice text={failed} /></div>}
      <table className="w-full min-w-[40rem] max-sm:hidden"><thead className="sticky top-0 z-10 bg-surface text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="w-48 py-2 pl-gutter font-medium">When</th><th className="w-52 font-medium">Person</th>{asked.map((q) => <th key={q} className="max-w-56 truncate pr-3 font-medium">{q}</th>)}</tr></thead>
        <tbody>{items.map((a) => <tr key={a.id} onClick={() => setOpen(a.id)} className="h-10 cursor-pointer border-b border-line hover:bg-hover"><td className="whitespace-nowrap pl-gutter pr-4 text-fg-2">{when(a.at)}</td><td className="max-w-52 py-1 pr-3"><button type="button" className="block max-w-full truncate font-medium hover:underline">{a.name || a.email || "No name"}</button>{STATE[a.state] && <Tag {...STATE[a.state]!} />}</td>{asked.map((q) => <td key={q} className="max-w-56 truncate pr-3">{a.first.find((f) => f.question === q)?.value}</td>)}</tr>)}</tbody></table>
      <ul className="sm:hidden">{items.map((a) => <li key={a.id}><button type="button" onClick={() => setOpen(a.id)} className="flex w-full flex-col items-start gap-0.5 border-b border-line px-4 py-3 text-left"><span className="font-medium">{a.name || a.email || "No name"}</span><span className="text-meta text-fg-2">{when(a.at)}</span>{STATE[a.state] && <Tag {...STATE[a.state]!} />}</button></li>)}</ul>
      {before !== null && <div className="flex justify-center p-4"><Button disabled={busy} onClick={() => void act(async () => { const p = await call("forms.answers", { team, form, most: 50, before }); setOlder((o) => [...o, ...p.items]); setNext(p.next); })}>{busy ? "Loading…" : "Show more"}</Button></div>}</div>
      <Peek open={open !== null} title={items[at]?.name || items[at]?.email || "Answer"} onClose={() => setOpen(null)} onPrev={at > 0 ? () => setOpen(items[at - 1]!.id) : undefined} onNext={at >= 0 && at < items.length - 1 ? () => setOpen(items[at + 1]!.id) : undefined}>{open && <AnswerView key={open} id={open} />}</Peek></div>
  );
}
export function AnswerView({ id }: { id: string }) {
  const { team } = useApp(), { data: a, error } = useData("forms.answerOf", { team, answer: id }), { error: failed, act } = useAct();
  if (error) return <Failed text={error.message} />; if (!a) return <Waiting text="Loading the answer" />;
  return (
    <div className="flex flex-col gap-4 p-4">{failed && <Notice text={failed} />}
      <p className="text-fg-2">{a.title} · {when(a.at)}</p>{a.person ? <ButtonLink href={`/app/people/${a.person}`} icon="user">Open {a.name || "the person"}</ButtonLink> : a.state === "nobody" && <div className="flex flex-col gap-1.5"><p className="text-amber">There is no email address in this answer, so climbOS can’t tell whose it is.</p><RecordPick kind="person" label="Put it on a person" value={null} placeholder="Choose a person" onChange={(r) => { if (r) void act(async () => { await call("forms.attach", { team, answer: id, person: r.id }); refresh("forms.answerOf", "forms.answers", "forms.chosen"); crmChanged(); toast({ text: "The answer is on that person now." }); }); }} /></div>}
      {a.problem && <Notice tone="amber" text={a.problem} />}
      <dl className="flex flex-col gap-3">{a.answers.map((x, i) => <div key={i}><dt className="text-meta text-fg-2">{x.question}</dt><dd className="whitespace-pre-wrap break-words">{x.file ? <a href={x.file} target="_blank" rel="noreferrer" className="text-sage hover:underline">{Array.isArray(x.value) ? x.value.join(", ") : x.value || "Open the file"}</a> : Array.isArray(x.value) ? x.value.join(", ") : x.value || "No answer"}</dd></div>)}</dl>
      {(a.filled.length > 0 || a.skipped.length > 0) && <p className="text-meta text-fg-2">{a.filled.length > 0 && `Filled in: ${a.filled.join(", ")}. `}{a.skipped.length > 0 && `Left alone: ${a.skipped.join(", ")}.`}</p>}{a.link && <a href={a.link} target="_blank" rel="noreferrer" className="self-start text-sage hover:underline">Open in Livoform</a>}</div>
  );
}

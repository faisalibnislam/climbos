"use client";
// Compare beyond "since the last test": any two tests of a site, what the team changed in between, more competitors, and a preview against the live site.
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { countedIn, countedVersus, REGRADED, changes, colorsOn, compare, everyVisit, figureCss, NOISE, stopsSince, type Finding, type Run, type Visit } from "@climbos/engine";
import { earlierOf } from "@climbos/cloud/same";
import { call, refresh, useAct, useData } from "@/lib/call";
import { underPage } from "@/lib/headings";
import { useWords } from "@/lib/test-types";
import { day, plural, when } from "@/lib/format";
import { Button, ButtonLink, Empty, Field, Icon, IconButton, type IconName, Notice, Select, Sheet, Waiting } from "@/ui/kit";
import { manages, spends, useApp } from "./app";
import type { Stored } from "./test";
import { useCalled } from "@/lib/use-called";
import { called } from "@/lib/called";

const look = colorsOn(".rf") + figureCss;
const Chart = ({ html }: { html: string }) => <><style>{look}</style><div dangerouslySetInnerHTML={{ __html: underPage(html) }} /></>;

/** Extra competitor addresses under the first one, up to two. */
export function MoreCompetitors({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-col gap-2">
      {value.map((m, n) => <div key={n} className="flex items-center gap-2"><Field label={`Competitor ${n + 2}`} inputMode="url" placeholder={`competitor${n + 2}.com`} height="h-11" className="text-[15px]" value={m} onChange={(x) => onChange(value.map((y, k) => (k === n ? x : y)))} autoCapitalize="none" spellCheck={false} /><IconButton name="xmark" title={`Remove competitor ${n + 2}`} onClick={() => onChange(value.filter((_, k) => k !== n))} /></div>)}
      {value.length < 2 && <Button kind="ghost" size="small" icon="plus" className="-ml-2.5 self-start" onClick={() => onChange([...value, ""])}>Add another competitor</Button>}
    </div>
  );
}

// Notes: what the team changed on a site, and when

/** Days to choose from when marking a change, newest first. */
const DAYS_BACK = 90;
const dayAt = (back: number, now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 12).getTime();
const dayName = (back: number) => (back === 0 ? "Today" : back === 1 ? "Yesterday" : day(dayAt(back)));

export function NoteSheet({ host, onClose, at }: { host: string; onClose: () => void; /** Days ago to start from. */ at?: number }) {
  const name = useCalled();
  const { team } = useApp(), [text, setText] = useState(""), [back, setBack] = useState(at ?? 0), { busy, error, act } = useAct();
  const save = () => act(async () => { await call("insights.addNote", { team, host, at: dayAt(back), text }); refresh("insights.site"); onClose(); });
  return (
    <Sheet open title="Mark a change" onClose={onClose} onSubmit={() => { if (text.trim() && !busy) void save(); }} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !text.trim()}>{busy ? "Saving…" : "Save"}</Button></>}>
      <div className="flex flex-col gap-4">
        <p className="text-fg-2">What changed on {name(host)}, such as a new pricing page. It shows on the grade over time and in Compare.</p>
        <Field focus label="What changed" maxLength={200} placeholder="New pricing page" value={text} onChange={setText} />
        <div className="flex items-center justify-between gap-4">When it went live<Select label="When it went live" value={back} options={Array.from({ length: DAYS_BACK }, (_, n) => n)} title={dayName} onChange={setBack} /></div>
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}
export type Note = { id: string; at: number; text: string; by: string; mine: boolean };
export function NoteList({ notes, numbered }: { notes: Note[]; numbered?: boolean }) {
  const { team, role } = useApp(), { busy, error, act } = useAct();
  return (
    <>
      <ol className="flex flex-col divide-y divide-line">
        {notes.map((n, i) => <li key={n.id} className="flex items-center gap-3 py-2">
          {numbered && <span className="grid size-5 shrink-0 place-items-center rounded-full bg-press text-[11px] font-semibold tabular-nums" aria-hidden>{i + 1}</span>}
          <span className="min-w-0 flex-1"><span className="block break-words">{n.text}</span><span className="block text-meta text-fg-2">{day(n.at)}{n.by ? ` · ${n.by}` : ""}</span></span>
          {(n.mine || manages(role)) && <IconButton name="trash" kind="ghost" title={`Remove “${n.text}”`} disabled={busy} onClick={() => void act(async () => { await call("insights.removeNote", { team, id: n.id }); refresh("insights.site"); })} />}
        </li>)}
      </ol>
      {error && <Notice text={error} />}
    </>
  );
}

// Compare tab

type Test = { uuid: string; date: number; score: number | null; status: string; kind: string; relation: string | null; retest: boolean; condition: string | null; audience: string | null; /** The audience's id, a panel's own included. */ audienceSet?: string | null; subject?: string | null; title?: string | null; name?: string | null };
/** Two audiences can share a name, as a new panel can take an old one's, so the id decides. The name does only where there is no id. */
export const sameAudience = (mine: { set: string; name: string } | null | undefined, t: Pick<Test, "audience" | "audienceSet">) => !mine || !t.audience || (t.audienceSet ? t.audienceSet === mine.set : t.audience === mine.name);
const key = (f: Finding) => f.problem ?? f.title.trim().toLowerCase();
const list = (heading: string, items: string[], icon: IconName, color: string) => items.length > 0 && (
  <section className="flex min-w-0 flex-col gap-3"><h2 className="text-section-title">{heading}</h2><ul className="flex flex-col gap-2">{items.map((t) => <li key={t} className="flex items-start gap-2.5"><Icon name={icon} size={14} className={`mt-0.5 ${color}`} /><p>{t}</p></li>)}</ul></section>
);

/** Any two finished tests of the same site, the last one by default, with what the team changed in between. */
export function CompareTab({ run, info, testAgain }: { run: Run; info: Stored; testAgain: () => void }) {
  const { team, role } = useApp(), w = useWords(), { data: site, error: lost } = useData("projects.tests", { team, host: info.host }), { data: runs } = useData("runs.list", { team, limit: 200 });
  const { data: context } = useData("insights.site", { team, host: info.host, subject: info.subject ?? undefined }), [picked, setPicked] = useState<string | null>(null), [marking, setMarking] = useState(false);
  const usual = runs ? (earlierOf(info, runs)?.uuid ?? null) : undefined;
  const choices = useMemo(() => ((site?.tests ?? []) as Test[]).filter((t) => t.uuid !== info.uuid && t.status === "finished" && (t.score !== null || /* These have no grade, and are held against each other by their counts. */ countedIn(run) !== null) && !t.condition && !t.retest && t.relation !== "versions" && t.kind === (info.kind ?? "full") && (t.subject ?? null) === (info.subject ?? null)
    && sameAudience(info.audience, t)), [site, info]);
  // Two emails of one company aren't before and after, so without a test it came from, someone has to pick the other one.
  const other = picked ?? usual ?? (info.subject ? null : choices.find((t) => t.date < info.date)?.uuid) ?? null;
  const { data, error } = useData("runs.get", other ? { team, uuid: other } : null);
  const them = useMemo(() => (data ? { ...(JSON.parse(data.body) as Run), visits: everyVisit((JSON.parse(data.body) as Run).setup, data.visits.map((v) => JSON.parse(v.body) as Visit)) } : null), [data]);
  if (error ?? lost) return <Notice text={(error ?? lost)!.message} />;
  if (!site || usual === undefined || (other && !them)) return <Waiting text="Finding the tests of this website" />;
  const label = (t: Pick<Test, "uuid" | "date" | "score" | "audience" | "title" | "name">) => `${info.subject && (t.name ?? t.title) ? `${t.name ?? t.title} · ` : ""}${day(t.date)}${t.score === null ? "" : ` · ${Math.round(t.score)}`}${t.audience ? ` · ${t.audience}` : ""}${t.uuid === usual ? (info.subject ? " · the version before" : " · the last test") : t.date > info.date ? " · later" : ""}`;
  if (!other || !them) return <Empty icon="arrow-right-arrow-left" title="Nothing to compare yet" text={info.subject ? `Press Test again and put the new version in, with the same ${w.many}.${choices.length ? " You can also pick another test yourself." : ""}` : `Fix something, then test this website again with the same ${w.many}.`}>{choices.length > 0 && <Select label="Compare with" value="" options={["", ...choices.map((t) => t.uuid)]} title={(u) => (u ? label(choices.find((t) => t.uuid === u)!) : "Pick a test")} onChange={(u) => setPicked(u || null)} />}{spends(role) && <Button kind="primary" onClick={testAgain}>Test again</Button>}</Empty>;
  const later = data!.date > info.date, [newer, older] = later ? [them, run] : [run, them], [newDate, oldDate] = later ? [data!.date, info.date] : [info.date, data!.date], c = compare(newer, older), counts = countedVersus([older, newer], ["Before", "Now"], () => -1, "Since the test before");
  // The report's own list is Claude's reading of the test it was compared with; for any other pair, problems are matched by their key.
  const own = other === usual && !later, was = new Set((older.analysis?.findings ?? []).map(key)), now = new Set((newer.analysis?.findings ?? []).map(key));
  const gone = own ? (run.analysis?.earlier.filter((e) => !e.stillPresent).map((e) => e.title) ?? []) : (older.analysis?.findings ?? []).filter((f) => !now.has(key(f))).map((f) => f.title);
  const still = own ? (run.analysis?.earlier.filter((e) => e.stillPresent).map((e) => e.title) ?? []) : (newer.analysis?.findings ?? []).filter((f) => was.has(key(f))).map((f) => f.title);
  const fresh = (newer.analysis?.findings ?? []).filter((f) => !was.has(key(f)) && (!own || !run.analysis?.earlier.some((e) => e.title === f.title))).map((f) => f.title);
  const between = (context?.notes ?? []).filter((n) => n.at > oldDate && n.at <= newDate).sort((a, b) => a.at - b.at);
  // The last test can be one the list leaves out, such as one without a grade. It is still what is shown, so it is offered too.
  const offered: Pick<Test, "uuid" | "date" | "score" | "audience" | "title" | "name">[] = choices.some((t) => t.uuid === other) ? choices : [(site.tests as Test[]).find((t) => t.uuid === other) ?? { uuid: other, date: data!.date, score: null, audience: null }, ...choices];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col items-start gap-1.5"><h2 className="text-title">{later ? `From this test to ${day(newDate)}` : `Since ${when(oldDate)}`}</h2>
          {c && <p className="text-fg-2">{c.differences.length ? `Not like for like: ${later ? "the later" : "this"} test had ${new Intl.ListFormat("en").format(c.differences)}.` : `Same ${w.many} and settings. AI models don’t behave identically twice, so changes of up to ${NOISE} points are within normal variation.`}</p>}
          {counts && <p className="text-fg-2">AI models don’t behave identically twice, so one or two people more or less are normal.</p>}
          {c?.regraded && <p className="text-meta text-fg-2">{REGRADED}</p>}
          <ButtonLink kind="ghost" size="small" href={`/app/tests/${other}`} className="-ml-2.5 !text-sage">Open the other report</ButtonLink></div>
        {offered.length > 1 && <div className="flex items-center gap-2.5"><span className="text-fg-2">Compare with</span><Select label="Compare with" value={other} options={offered.map((t) => t.uuid)} title={(u) => label(offered.find((t) => t.uuid === u)!)} onChange={setPicked} /></div>}
      </div>
      {c ? <div className="rounded-card border border-line-2 p-4"><Chart html={`<div class=rf>${changes(newer, older)}${stopsSince(newer, older)}</div>`} /></div> : counts ? <div className="rounded-card border border-line-2 p-4"><Chart html={`<div class=rf>${counts}</div>`} /></div> : <Notice tone="amber" text="One of these tests has no grade, so only its problems are compared." />}
      <section className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-section-title">What changed in between</h2><p className="text-meta text-fg-2">Changes your team marked on {called(info)} between the two tests.</p></div>{spends(role) && <Button size="small" icon="plus" onClick={() => setMarking(true)}>Mark a change</Button>}</div>
        {between.length ? <NoteList notes={between} /> : <p className="text-fg-2">Nothing marked. Mark what changed, such as a new pricing page, and it shows here and on the grade over time.</p>}
      </section>
      {list("Not seen this time", gone, "circle-check", "text-sage")}{list("Still there", still, "circle-exclamation", "text-amber")}{list("New this time", fresh, "circle-question", "text-fg-3")}
      {marking && <NoteSheet host={info.host} onClose={() => setMarking(false)} />}
    </div>
  );
}

// A preview link against the live site

/** One click from a project: the live address against a staging or preview link, as a test of two versions. */
export function PreviewSheet({ live, onClose }: { live: string; onClose: () => void }) {
  const router = useRouter(), [preview, setPreview] = useState(""), ok = /^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(preview.trim());
  const go = () => router.push(`/app/new?versions=${encodeURIComponent(live)}&with=${encodeURIComponent(preview.trim())}`);
  return (
    <Sheet open title="Compare a preview with the live site" onClose={onClose} onSubmit={() => { if (ok) go(); }} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={!ok}>Set up the test</Button></>}>
      <div className="flex flex-col gap-4">
        <p className="text-fg-2">The same visitors try the live site and the preview, so you see what the change does before it goes live.</p>
        <Field focus label="Preview or staging address" inputMode="url" placeholder="preview.example.com" value={preview} onChange={setPreview} autoCapitalize="none" spellCheck={false} />
        <p className="text-meta text-fg-2">It needs a public address, such as a preview link from your host. You choose the visitors and see the estimate before anything starts.</p>
      </div>
    </Sheet>
  );
}
export const sitesName = (hosts: string[]) => (hosts.length > 2 ? `${hosts[0]} and ${plural(hosts.length - 1, "competitor")}` : hosts.join(" and "));

"use client";
// Marketing critics, New review: what to review, who reviews it, and the check before it starts. The same frame as New test.
import { cleanSeats, CRITICS, criticOf, dissenter, hostOf, isPrivate, LEAST_SEATS, MOST_ABOUT, MOST_QUESTION, MOST_REVIEWED, MOST_SEATS, suggestCritics, webAddress, type CriticId, type ReviewAsk, type TextForm } from "@climbos/engine";
import { briefTold } from "@climbos/engine/brief-parts";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { About, about, plural } from "@/lib/format";
import { projectsFor, type Home } from "@/lib/home";
import { Button, Card, cx, Empty, Field, Icon, Notice, Row, Segmented, Switch, Tag, TextArea, textLink, Tiles, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { CRITIC_ICON } from "./critics";
import { reviewHref } from "./critics-list";
import { Count } from "./new-test-parts";
import { Chosen, StepBar, StepHead, stepInAddress, stepOf, StepsRow, type Line, type Reason, type Step } from "./new-test-steps";
import { SavedIn } from "./saved-in";
import "@/ui/hill.css";

export type ReviewDraft = { kind: ReviewAsk["kind"]; url: string; form: TextForm; text: string; question: string; about: string; /** Who sits, once the person chose. Without it, the suggested four. */ seats: CriticId[] | null; /** A project's key or a new name. */ project: string | null; /** Whether the critics read the project’s business brief. */ brief: boolean; /** The start's own number, so that a second press makes no second review. */ uuid: string | null };
export const blankReview = (): ReviewDraft => ({ kind: "page", url: "", form: "email", text: "", question: "", about: "", seats: null, project: null, brief: true, uuid: null });
/** The review being prepared. It stays while the person looks at other pages, and belongs to the team it was typed in. */
export const reviewDraft: { now: ReviewDraft; team: string | null } = { now: blankReview(), team: null };
/** The form for the same thing once more. */
export const draftOf = (ask: ReviewAsk, seats: CriticId[], project: string | null): ReviewDraft => ({ ...blankReview(), ...(ask.kind === "page" ? { kind: "page" as const, url: ask.url } : ask.kind === "text" ? { kind: "text" as const, form: ask.form, text: ask.text } : { kind: "question" as const, question: ask.question }), about: ask.about ?? "", seats, project: ask.kind === "page" ? null : project });

const FORM = "review", NAMES: Record<Step, string> = { 1: "What to review", 2: "Who reviews it", 3: "Check and start" };
export const FORMS: { id: TextForm; title: string }[] = [{ id: "email", title: "Email" }, { id: "ad", title: "Ad" }, { id: "post", title: "Post" }, { id: "other", title: "Other" }];
const WHAT = [{ id: "page" as const, title: "Web page", note: "climbOS opens it once and reads it", icon: "globe" as const }, { id: "text" as const, title: "Pasted text", note: "An email, an ad, a post or other words", icon: "file-lines" as const }, { id: "question" as const, title: "Question", note: "A decision you are about to make", icon: "circle-question" as const }];
const askOf = (d: ReviewDraft): ReviewAsk => { const more = d.about.trim() ? { about: d.about.trim() } : {}; return d.kind === "page" ? { kind: "page", url: webAddress(d.url) ?? d.url.trim(), ...more } : d.kind === "text" ? { kind: "text", form: d.form, text: d.text.trim(), ...more } : { kind: "question", question: d.question.trim(), ...more }; };
/** What the first step still lacks, or null. */
function lacks(d: ReviewDraft): string | null {
  if (d.about.length > MOST_ABOUT) return `Keep the background under ${MOST_ABOUT.toLocaleString("en-US")} characters`;
  if (d.kind === "page") { const url = webAddress(d.url); return !d.url.trim() ? "Type the page’s address" : !url ? "That isn’t a web address" : isPrivate(url) ? "Only pages open to the internet can be read" : null; }
  if (d.kind === "text") return !d.text.trim() ? "Paste the text to review" : d.text.trim().length > MOST_REVIEWED ? `Keep the text under ${MOST_REVIEWED.toLocaleString("en-US")} characters` : null;
  return !d.question.trim() ? "Type your question" : d.question.trim().length > MOST_QUESTION ? `Keep the question under ${MOST_QUESTION} characters` : null;
}
/** The same value once it has stood still for a moment, so that an address isn't asked about at every letter. */
function useSettled(value: string | null, ms = 600) { const [still, set] = useState(value); useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]); return still === value ? still : null; }
/** Whether the critics get the project's business brief, or the way to write one. Nothing without a project. */
function BriefRow({ host, name, on, onChange }: { host: string; name: string; on: boolean; onChange: (on: boolean) => void }) {
  const { team } = useApp(), { data } = useData("briefs.get", { team, host });
  if (!data) return null;
  return briefTold(data.brief) ? <Card><Row title={`Use the business brief of ${name}`} note={<>The critics take it as what you say, not as proof. <Link href={`/app/critics/projects/${encodeURIComponent(host)}?tab=brief`} className={textLink}>Read or change it</Link></>}><Switch label={`Use the business brief of ${name}`} on={on} onChange={onChange} /></Row></Card>
    : <p className="text-fg-2"><Link href={`/app/critics/projects/${encodeURIComponent(host)}?tab=brief`} className={textLink}>Add a business brief for {name}</Link>, and the critics know what you sell in every review.</p>;
}
const NOBODY: Home = { project: "", name: "no project", site: null };

export function NewReview() {
  const { role, team } = useApp();
  if (reviewDraft.team !== team) { if (reviewDraft.team !== null) reviewDraft.now = blankReview(); reviewDraft.team = team; }
  return spends(role) ? <ReviewForm key={team} /> : <Empty fill icon="bullhorn" title="Viewers can’t start reviews" text="Ask a member of your team to start one. You can read every review that is done." />;
}
function ReviewForm() {
  const { team } = useApp(), router = useRouter(), step = stepOf(useSearchParams().get("step")), [d, setD] = useState(reviewDraft.now), [asked, setAsked] = useState(false), { busy, error, setError, act } = useAct(), box = useRef<HTMLDivElement>(null);
  const set = (part: Partial<ReviewDraft>) => { setError(null); setD((reviewDraft.now = { ...reviewDraft.now, uuid: null, ...part })); };
  const ask = useMemo(() => askOf(d), [d]), usual = suggestCritics(ask), seats = d.seats ?? usual, differs = dissenter(seats, ask), missing = lacks(d), few = seats.length < LEAST_SEATS;
  const letters = Math.ceil((d.kind === "text" ? d.text.length : d.question.length) / 1000) * 1000 + Math.ceil(d.about.length / 1000) * 1000, { data: cost } = useData("critics.cost", { team, seats: Math.max(LEAST_SEATS, seats.length), letters, page: d.kind === "page" });
  const { data: known } = useData("projects.names", { team }), { data: sites } = useData("projects.list", { team }), { data: credit } = useData("credits.balance", { team }), { data: t } = useData("teams.get", { team }), broke = t?.pays === "credit" && credit !== undefined && credit.balance - credit.held <= 0;
  const projects = projectsFor(sites ?? [], known), place: Home | null = d.project === null ? NOBODY : (() => { const p = projects.find((x) => x.host === d.project || x.name === d.project); return { project: d.project, name: p?.name ?? d.project!, site: p && p.host === p.name ? p.host : null }; })();
  /** The project it will be saved in, as far as it is one already. A new name has no brief yet. */
  const whole = d.kind === "page" ? webAddress(d.url) : null, home = useSettled(d.kind === "page" ? (whole && !isPrivate(whole) ? hostOf(whole).replace(/^www\./, "") : null) : projects.some((p) => p.host === d.project) ? d.project : null), homeName = d.kind === "page" ? home : place!.name;
  const reasons: Reason[] = [...(missing ? [{ text: missing, step: 1 as const }] : []), ...(few ? [{ text: `Choose at least ${LEAST_SEATS} critics`, step: 2 as const }] : [])], reason = reasons.find((r) => (r.step ?? 3) <= step) ?? null;
  const open = (to: Step) => { setError(null); stepInAddress(step, to); };
  useEffect(() => { box.current?.scrollTo({ top: 0 }); if (step > 1) box.current?.querySelector<HTMLElement>(`[data-head="${step}"]`)?.focus({ preventScroll: true }); }, [step]);
  const start = () => act(async () => {
    const uuid = reviewDraft.now.uuid ?? crypto.randomUUID(); reviewDraft.now = { ...reviewDraft.now, uuid };
    const made = await call("critics.start", { team, uuid, ask, seats, ...(d.kind !== "page" && d.project ? { project: d.project } : {}), ...(d.brief ? {} : { brief: false }) });
    reviewDraft.now = blankReview(); refresh("reviews.list", "projects.names"); router.push(reviewHref(made.uuid));
  });
  /** Enter and the button do the same: the next step when this one is in order, and the start on the last. */
  const next = () => { if (busy) return; const first = reasons[0]; if (first && (first.step ?? 3) <= step) { setAsked(true); if (first.step! < step) open(first.step!); return; } setAsked(false); if (step < 3) open((step + 1) as Step); else void start(); };
  const toggle = (id: CriticId) => { const on = seats.includes(id); if (!on && seats.length >= MOST_SEATS) return; const now = on ? seats.filter((s) => s !== id) : CRITICS.map((c) => c.id).filter((c) => c === id || seats.includes(c)); set({ seats: now }); };
  const what = d.kind === "page" ? (webAddress(d.url) ? hostOf(webAddress(d.url)!) + new URL(webAddress(d.url)!).pathname.replace(/\/$/, "") : "") : (d.kind === "text" ? d.text : d.question).replace(/\s+/g, " ").trim().slice(0, 140), who = seats.map((s) => criticOf(s)!.title).join(", "), price = cost === undefined ? "Working out the cost" : about(cost);
  const told = { 1: { answer: what || "Nothing yet", done: missing === null }, 2: { answer: plural(seats.length, "critic"), done: missing === null && !few && (d.seats !== null || step > 2) }, 3: { answer: cost === undefined ? "…" : About(cost), done: false } };
  const lines: Line[] = [
    { name: WHAT.find((w) => w.id === d.kind)!.title, value: what || "Nothing added yet", missing: !what, step: 1 }, ...(d.about.trim() ? [{ name: "Background", value: d.about.trim().slice(0, 200), step: 1 as const }] : []),
    { name: "Critics", value: who || "Nobody yet", missing: few, step: 2 }, { name: "Saved in", value: d.kind === "page" ? (what ? hostOf(webAddress(d.url)!).replace(/^www\./, "") : "…") : place!.name === "no project" ? "No project" : place!.name, ...(d.kind === "page" ? {} : { step: 1 as const }) },
  ];
  return (
    <>
      <div ref={box} className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <StepsRow title="New review" step={step} told={told} names={NAMES} text="Say what to look at. The critics are chosen for you, and you can change them." onStep={open} />
        <form id={FORM} className="mx-auto flex w-full max-w-[calc(760px+2*var(--spacing-gutter))] flex-col gap-7 px-gutter pb-12 pt-7" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) next(); }}>
          {broke && <Notice tone="amber" text="This team has no credits left, so a review can’t start." />}
          {step === 1 && <>
            <StepHead step={1} name={NAMES[1]} text="Critics judge what you give them here. They know nothing of your visitor tests." />
            <Tiles label="What to review" columns={3} value={d.kind} options={WHAT} onChange={(kind) => set({ kind, seats: null })} />
            {d.kind === "page" && <section className="flex flex-col gap-2"><h2 className="text-section-title">Which page?</h2>
              <div className="relative"><Icon name="globe" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Web address" inputMode="url" placeholder="example.com/offer" height="h-13" className="!pl-11 text-[17px]" value={d.url} onChange={(url) => set({ url })} autoCapitalize="none" spellCheck={false} maxLength={2000} /></div>
              <p className="text-meta text-fg-2">climbOS opens it once on a computer and once on a phone, and presses nothing. Review pages that are yours or that you may use.</p></section>}
            {d.kind === "text" && <section className="flex flex-col gap-2"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-section-title">The text</h2><Segmented label="Kind of text" value={d.form} options={FORMS} onChange={(form) => set({ form, seats: null })} /></div>
              <TextArea label="Text to review" rows={12} placeholder={d.form === "email" ? "Paste the email, with its subject line first" : "Paste the words here"} value={d.text} onChange={(text) => set({ text })} /><div className="flex justify-end"><Count n={d.text.trim().length} of={MOST_REVIEWED} over={d.text.trim().length > MOST_REVIEWED} /></div></section>}
            {d.kind === "question" && <section className="flex flex-col gap-2"><h2 className="text-section-title">Your question</h2><TextArea label="Question" rows={3} placeholder="Should we drop the price from $29 to $19?" value={d.question} onChange={(question) => set({ question })} /><div className="flex justify-end"><Count n={d.question.trim().length} of={MOST_QUESTION} over={d.question.trim().length > MOST_QUESTION} /></div></section>}
            <section className="flex flex-col gap-2"><h2 className="text-section-title">What should they know? <span className="font-normal text-fg-2">Optional</span></h2><TextArea label="Background" rows={3} placeholder="What you sell, to whom, and what this should achieve" value={d.about} onChange={(v) => set({ about: v })} />{d.about.length > MOST_ABOUT * 0.8 && <div className="flex justify-end"><Count n={d.about.length} of={MOST_ABOUT} over={d.about.length > MOST_ABOUT} /></div>}</section>
            {home && <BriefRow key={home} host={home} name={homeName!} on={d.brief} onChange={(brief) => set({ brief })} />}
            {d.kind !== "page" && <SavedIn home={place} projects={projects} onChoose={(project) => set({ project })} />}
          </>}
          {step === 2 && <>
            <StepHead step={2} name={NAMES[2]} text={`These fit what you gave them. Choose ${LEAST_SEATS} to ${MOST_SEATS}.`} />
            <div role="group" aria-label="Critics" className="grid gap-2.5 @min-[640px]/page:grid-cols-2">
              {CRITICS.map((c) => { const on = seats.includes(c.id), full = !on && seats.length >= MOST_SEATS; return (
                <button key={c.id} type="button" role="checkbox" aria-checked={on} aria-label={c.title} aria-describedby={`critic-${c.id}${differs === c.id ? ` critic-${c.id}-differs` : ""}`} aria-disabled={full || undefined} onClick={() => toggle(c.id)} className={cx("flex min-h-21 items-start gap-3 rounded-card border p-3.5 text-left", on ? "border-leaf bg-lime-soft" : "border-line-2 bg-surface hover:bg-hover", full && "cursor-not-allowed opacity-55 hover:bg-surface")}>
                  <span className={cx("mt-0.5 grid size-8 shrink-0 place-items-center rounded-control", on ? "bg-surface text-sage" : "bg-surface-2 text-fg-2")}><Icon name={CRITIC_ICON[c.id]} size={14} /></span>
                  <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">{c.title}{differs === c.id && <span id={`critic-${c.id}-differs`} className="inline-flex"><Tag text="Likely to disagree" tone="amber" /></span>}</span><span id={`critic-${c.id}`} className="block text-pretty text-meta text-fg-2">{c.lens}</span></span>
                  <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-tiny border", on ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{on && <Icon name="check" size={11} />}</span>
                </button>); })}
            </div>
            <div className="flex min-h-9 flex-wrap items-center justify-between gap-3"><p className="text-fg-2" role="status">{few ? `Choose at least ${LEAST_SEATS} critics.` : seats.length >= MOST_SEATS ? `${plural(seats.length, "critic")}. Six is the most.` : `${plural(seats.length, "critic")}.${differs ? "" : " None of them is likely to disagree."}`}</p>{d.seats !== null && cleanSeats(usual)!.join() !== [...seats].join() && <Button size="small" onClick={() => set({ seats: null })}>Use the suggested four</Button>}</div>
          </>}
          {step === 3 && <>
            <StepHead step={3} name={NAMES[3]} text="Each critic answers alone. Then one recommendation is written from all of them." />
            <Chosen lines={lines} onChange={(s) => open(s)} />
            <Card title="Cost" note="You are charged for what it takes. If it stops, a new try asks only who is missing."><Row title="Estimate"><span className="tabular-nums">{price}</span></Row><Row title="How long it takes" note="You can leave the page meanwhile"><span className="text-fg-2">{d.kind === "page" ? "Two or three minutes" : "About two minutes"}</span></Row></Card>
          </>}
        </form>
      </div>
      <StepBar form={FORM} next={step < 3} price={cost === undefined ? "…" : About(cost)} limit={plural(seats.length, "critic")} reason={busy || error ? null : asked || step === 3 || (step === 2 && few) ? reason : null} onReason={() => reason?.step && open(reason.step)} onBack={step > 1 ? () => open((step - 1) as Step) : undefined}
        state={(busy || error) && <div className="mb-3">{busy ? <Waiting text="Starting the review" /> : <Notice text={error!} />}</div>}
        start={<Button className="hill-go order-4 !h-11 min-w-0 !px-5 !text-[15px] @max-[768px]/page:flex-1 @min-[768px]/page:order-none" icon="play" aria-describedby={`${FORM}-why`} disabled={busy || broke} onClick={next}>{busy ? "Starting…" : "Start review"}</Button>} />
    </>
  );
}

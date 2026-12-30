"use client";
// Marketing critics, New review: what to review, who reviews it, and the check before it starts. The same frame as New test.
import { cleanSeats, CRITICS, criticOf, dissenter, hostOf, isPrivate, LEAST_SEATS, MOST_ABOUT, MOST_QUESTION, MOST_REVIEWED, MOST_SEATS, REVIEW_MOST, REVIEW_PICTURES, samePlace, shortAddress, suggestCritics, webAddress, type CriticId, type PictureForm, type ReviewAsk, type TextForm } from "@climbos/engine";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { About, about, mostSaid, plural, when } from "@/lib/format";
import { addPictures, removePicture, retryPicture, type Pic } from "@/lib/review-pictures";
import { FileDrop } from "@/ui/file-drop";
import { Button, Card, cx, Empty, Field, Icon, inlineLink, Notice, Row, Segmented, Tag, TextArea, Tiles, Waiting } from "@/ui/kit";
import { spends, useApp, type TeamId } from "./app";
import { useChatOffer } from "./chat-app";
import { CastProvider, CriticFace } from "./critics-cast";
import { useOwn } from "./critics-own";
import { Besides, besidesLack, besidesOf } from "./critics-besides";
import { reviewHref } from "./critics-list";
import { Count } from "./new-test-parts";
import { Chosen, StepBar, StepHead, stepInAddress, stepOf, StepsRow, type Line, type Reason, type Step } from "./new-test-steps";
import { SavedIn } from "./saved-in";
import { BriefRow, placeSaid, usePlace } from "./start-parts";
import "@/ui/hill.css";

export type ReviewDraft = { kind: ReviewAsk["kind"]; url: string; form: TextForm; text: string; question: string; /** Of a review of pictures: the pictures, and their words if somebody types them. */ pictures: Pic[]; words: string; /** More pages of the same website, the page a text or a picture leads to, and rivals, as they are typed. A line can be empty, and `leadsTo` is null until its row is opened. */ pages: string[]; leadsTo: string | null; rivals: string[]; about: string; /** Who sits, once the person chose. Without it, the suggested four. */ seats: CriticId[] | null; /** A project's key or a new name. */ project: string | null; /** Whether the critics read the project’s business brief. */ brief: boolean; /** The review this one comes after, with what it was about: the new one says what became of its points. */ follows: Follows | null; /** The start's own number, so that a second press makes no second review. */ uuid: string | null };
type Follows = { uuid: string; title: string; date: number; kind: ReviewAsk["kind"]; url?: string };
export const blankReview = (): ReviewDraft => ({ kind: "page", url: "", form: "email", text: "", question: "", pictures: [], words: "", pages: [], leadsTo: null, rivals: [], about: "", seats: null, project: null, brief: true, follows: null, uuid: null });
/** The review being prepared. It stays while the person looks at other pages, and belongs to the team it was typed in. */
export const reviewDraft: { now: ReviewDraft; team: string | null } = { now: blankReview(), team: null };
/** Whoever shows the form hears of what changes while nobody types, such as a picture that has arrived. */
const heard = new Set<() => void>();
const pictured = (to: (now: Pic[]) => Pic[]) => { reviewDraft.now = { ...reviewDraft.now, pictures: to(reviewDraft.now.pictures) }; heard.forEach((l) => l()); };
/** Adds pictures to the review being prepared. */
export const addToDraft = (team: TeamId, files: readonly File[]) => { reviewDraft.now = { ...reviewDraft.now, uuid: null }; addPictures(team, files, reviewDraft.now.pictures, pictured, REVIEW_MOST.pictures, "PNG, JPEG or WebP"); };
/** The form for the same thing once more. The pictures of a review are fetched and added by whoever opens it. */
export function draftOf(ask: ReviewAsk, seats: CriticId[], project: string | null, was: Pick<Follows, "uuid" | "title" | "date">): ReviewDraft {
  const same = { ...blankReview(), follows: { ...was, kind: ask.kind, ...(ask.kind === "page" ? { url: ask.url } : {}) }, rivals: ask.rivals ?? [], about: ask.about ?? "", seats, project: ask.kind === "page" ? null : project };
  switch (ask.kind) {
    case "page": return { ...same, kind: "page", url: ask.url, pages: ask.pages ?? [] };
    case "text": return { ...same, kind: "text", form: ask.form, text: ask.text, leadsTo: ask.leadsTo ?? null };
    case "picture": return { ...same, kind: "picture", form: ask.form, words: ask.text ?? "", leadsTo: ask.leadsTo ?? null };
    case "question": return { ...same, kind: "question", question: ask.question };
  }
}

const FORM = "review", NAMES: Record<Step, string> = { 1: "What to review", 2: "Who reviews it", 3: "Check and start" };
export const FORMS: { id: TextForm; title: string }[] = [{ id: "email", title: "Email" }, { id: "ad", title: "Ad" }, { id: "post", title: "Post" }, { id: "other", title: "Other" }];
const WHAT = [{ id: "page" as const, title: "Web page", note: "climbOS opens it once and reads it", icon: "globe" as const }, { id: "text" as const, title: "Pasted text", note: "An email, an ad, a post or other words", icon: "file-lines" as const }, { id: "picture" as const, title: "Pictures", note: "An ad or a post as people see it", icon: "image" as const }, { id: "question" as const, title: "Question", note: "A decision you are about to make", icon: "circle-question" as const }];
/** What pictures can be of. A draft that was an email before counts as an ad. */
const pictureForm = (d: ReviewDraft): PictureForm => (d.form === "email" ? "ad" : d.form);
const ready = (d: ReviewDraft) => d.pictures.flatMap((p) => p.id ?? []);
function askOf(d: ReviewDraft): ReviewAsk {
  const whole = (typed: string) => webAddress(typed) ?? typed, b = besidesOf(d), more = { ...(b.rivals.length ? { rivals: b.rivals.map(whole) } : {}), ...(d.about.trim() ? { about: d.about.trim() } : {}) }, leads = b.leadsTo ? { leadsTo: whole(b.leadsTo) } : {};
  switch (d.kind) {
    case "page": return { kind: "page", url: whole(d.url.trim()), ...(b.pages.length ? { pages: b.pages.map(whole) } : {}), ...more };
    case "text": return { kind: "text", form: d.form, text: d.text.trim(), ...leads, ...more };
    case "picture": return { kind: "picture", form: pictureForm(d), count: ready(d).length, ...(d.words.trim() ? { text: d.words.trim() } : {}), ...leads, ...more };
    case "question": return { kind: "question", question: d.question.trim(), ...more };
  }
}
/** The review it is held against, unless the draft has become about something else: another kind or another address can't be compared. */
const followed = (d: ReviewDraft) => (d.follows && d.follows.kind === d.kind && (d.kind !== "page" || samePlace(webAddress(d.url) ?? "") === samePlace(d.follows.url!)) ? d.follows : null);
/** What the first step still lacks, or null. */
const lacks = (d: ReviewDraft): string | null => mainLacks(d) ?? besidesLack(d);
function mainLacks(d: ReviewDraft): string | null {
  if (d.about.length > MOST_ABOUT) return `Keep the background under ${MOST_ABOUT.toLocaleString("en-US")} characters`;
  if (d.kind === "page") { const url = webAddress(d.url); return !d.url.trim() ? "Type the page’s address" : !url ? "That isn’t a web address" : isPrivate(url) ? "Only pages open to the internet can be read" : null; }
  if (d.kind === "text") return !d.text.trim() ? "Paste the text to review" : d.text.trim().length > MOST_REVIEWED ? `Keep the text under ${MOST_REVIEWED.toLocaleString("en-US")} characters` : null;
  if (d.kind === "picture") { const going = d.pictures.filter((p) => !p.refused); return !going.length ? "Add a picture to review" : going.some((p) => p.error) ? "Try the picture that didn’t upload again, or remove it" : going.some((p) => !p.id) ? "Wait until the pictures are uploaded" : d.words.trim().length > MOST_REVIEWED ? `Keep the words under ${MOST_REVIEWED.toLocaleString("en-US")} characters` : null; }
  return !d.question.trim() ? "Type your question" : d.question.trim().length > MOST_QUESTION ? `Keep the question under ${MOST_QUESTION} characters` : null;
}
export function NewReview() {
  const { role, team } = useApp();
  if (reviewDraft.team !== team) { if (reviewDraft.team !== null) reviewDraft.now = blankReview(); reviewDraft.team = team; }
  return spends(role) ? <ReviewForm key={team} /> : <Empty fill icon="bullhorn" title="Viewers can’t start reviews" text="Ask a member of your team to start one. You can read every review that is done." />;
}
function ReviewForm() {
  const { team } = useApp(), router = useRouter(), step = stepOf(useSearchParams().get("step")), [d, setD] = useState(reviewDraft.now), [asked, setAsked] = useState(false), { busy, error, setError, act } = useAct(), box = useRef<HTMLDivElement>(null);
  const set = (part: Partial<ReviewDraft>) => { setError(null); setD((reviewDraft.now = { ...reviewDraft.now, uuid: null, ...part })); };
  useEffect(() => { const l = () => setD(reviewDraft.now); heard.add(l); return () => void heard.delete(l); }, []);
  const beside = besidesOf(d), after = followed(d), others = beside.pages.length + (beside.leadsTo ? 1 : 0), ask = useMemo(() => askOf(d), [d]), { data: known } = useOwn(), made = known ?? [], /** One of the team’s own is chosen and not known yet. */ unsure = !known && Boolean(d.seats?.some((s) => s.startsWith("own"))), all = [...CRITICS, ...made], usual = suggestCritics(ask), /** Without those that were deleted since they were chosen. */ seats = (d.seats ?? usual).filter((s) => all.some((c) => c.id === s)), differs = dissenter(seats, ask), missing = lacks(d), few = seats.length < LEAST_SEATS;
  const letters = Math.ceil((d.kind === "text" ? d.text.length : d.kind === "picture" ? d.words.length : d.question.length) / 1000) * 1000 + Math.ceil(d.about.length / 1000) * 1000, /* In the Mac app a chat app may do it on the person's own plan. Then there is no estimate, and a team without credits can go on. */ { chat, sure, picker } = useChatOffer({ keep: "review" }), { data: cost } = useData("critics.cost", !sure || chat ? null : { team, seats: Math.max(LEAST_SEATS, seats.length), letters, page: d.kind === "page", pages: Math.min(REVIEW_MOST.pages, others), rivals: Math.min(REVIEW_MOST.rivals, beside.rivals.length), pictures: d.kind === "picture" ? Math.min(REVIEW_MOST.pictures, d.pictures.filter((p) => !p.refused).length) : 0, ...(after ? { follows: true } : {}) });
  const { data: credit } = useData("credits.balance", { team }), { data: t } = useData("teams.get", { team }), broke = !chat && t?.pays === "credit" && credit !== undefined && credit.balance - credit.held <= 0, { projects, place, home, homeName } = usePlace(d.project, d.kind === "page" ? d.url : undefined);
  const reasons: Reason[] = [...(missing ? [{ text: missing, step: 1 as const }] : []), ...(few ? [{ text: `Choose at least ${LEAST_SEATS} critics`, step: 2 as const }] : [])], reason = reasons.find((r) => (r.step ?? 3) <= step) ?? null;
  const open = (to: Step) => { setError(null); stepInAddress(step, to); };
  useEffect(() => { box.current?.scrollTo({ top: 0 }); if (step > 1) box.current?.querySelector<HTMLElement>(`[data-head="${step}"]`)?.focus({ preventScroll: true }); }, [step]);
  const start = () => act(async () => {
    const uuid = reviewDraft.now.uuid ?? crypto.randomUUID(); reviewDraft.now = { ...reviewDraft.now, uuid };
    const made = await call("critics.start", { team, uuid, ask, seats, ...(d.kind === "picture" ? { pictures: ready(d) } : {}), ...(d.kind !== "page" && d.project ? { project: d.project } : {}), ...(d.brief ? {} : { brief: false }), ...(after ? { follows: after.uuid } : {}), ...(chat ? { chat } : {}) });
    reviewDraft.now = blankReview(); refresh("reviews.list", "projects.names"); router.push(reviewHref(made.uuid));
  });
  /** Enter and the button do the same: the next step when this one is in order, and the start on the last. */
  const next = () => { if (busy || (unsure && step > 1) || (!sure && step > 2)) return; const first = reasons[0]; if (first && (first.step ?? 3) <= step) { setAsked(true); if (first.step! < step) open(first.step!); return; } setAsked(false); if (step < 3) open((step + 1) as Step); else void start(); };
  const toggle = (id: CriticId) => { const on = seats.includes(id); if (!on && seats.length >= MOST_SEATS) return; const now = on ? seats.filter((s) => s !== id) : all.map((c) => c.id).filter((c) => c === id || seats.includes(c)); set({ seats: now }); };
  const what = d.kind === "page" ? (webAddress(d.url) ? shortAddress(webAddress(d.url)!) : "") : d.kind === "picture" ? (ready(d).length ? plural(ready(d).length, "picture") : "") : (d.kind === "text" ? d.text : d.question).replace(/\s+/g, " ").trim().slice(0, 140), who = seats.map((s) => criticOf(s, made)!.title).join(", "), price = chat ? `No credits, on your ${chat} plan` : cost === undefined ? "Working out the cost" : about(cost.likely);
  const told = { 1: { answer: what || "Nothing yet", done: missing === null }, 2: { answer: plural(seats.length, "critic"), done: missing === null && !few && (d.seats !== null || step > 2) }, 3: { answer: chat ? "No credits" : cost === undefined ? "…" : About(cost.likely), done: false } };
  const lines: Line[] = [
    ...(after ? [{ name: "Comes after", value: `${after.title}, ${when(after.date)}`, step: 1 as const }] : []), { name: WHAT.find((w) => w.id === d.kind)!.title, value: what || "Nothing added yet", missing: !what, step: 1 }, ...(beside.pages.length ? [{ name: "More pages", value: beside.pages.join(", "), step: 1 as const }] : []), ...(beside.leadsTo ? [{ name: "Leads to", value: beside.leadsTo, step: 1 as const }] : []), ...(beside.rivals.length ? [{ name: "Rivals", value: beside.rivals.join(", "), step: 1 as const }] : []), ...(d.about.trim() ? [{ name: "Background", value: d.about.trim().slice(0, 200), step: 1 as const }] : []),
    { name: "Critics", value: who || "Nobody yet", missing: few, step: 2 }, { name: "Saved in", value: d.kind === "page" ? (what ? hostOf(webAddress(d.url)!).replace(/^www\./, "") : "…") : placeSaid(place), ...(d.kind === "page" ? {} : { step: 1 as const }) },
  ];
  return (
    <CastProvider own={made}>
      <div ref={box} className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <StepsRow title="New review" step={step} told={told} names={NAMES} text="Say what to look at. The critics are chosen for you, and you can change them." onStep={open} />
        <form id={FORM} className="mx-auto flex w-full max-w-[calc(760px+2*var(--spacing-gutter))] flex-col gap-7 px-gutter pb-12 pt-7" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) next(); }}>
          {broke && <Notice tone="amber" text="This team has no credits left, so a review can’t start." />}
          {step === 1 && <>
            <StepHead step={1} name={NAMES[1]} text="Critics judge what you give them here. They know nothing of your visitor tests." />
            {d.follows && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-line-2 bg-surface-2 px-4 py-3"><p className="min-w-0 flex-1 basis-64 text-pretty">{after ? <>This comes after <span className="font-medium">{after.title}</span>, {when(after.date)}. You’ll see what was fixed, what is still there and what is new.</> : <>This is about something else than <span className="font-medium">{d.follows.title}</span>, so the two won’t be compared.</>}</p>{after && <Button size="small" onClick={() => set({ follows: null })}>Don’t compare</Button>}</div>}
            <Tiles label="What to review" value={d.kind} options={WHAT} onChange={(kind) => set({ kind, seats: null })} />
            {d.kind === "page" && <section className="flex flex-col gap-2"><h2 className="text-section-title">Which page?</h2>
              <div className="relative"><Icon name="globe" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Web address" inputMode="url" placeholder="example.com/offer" height="h-13" className="!pl-11 text-[17px]" value={d.url} onChange={(url) => set({ url })} autoCapitalize="none" spellCheck={false} maxLength={2000} /></div>
              <p className="text-meta text-fg-2">climbOS opens it once on a computer and once on a phone, and presses nothing. Review pages that are yours or that you may use.</p></section>}
            {d.kind === "text" && <section className="flex flex-col gap-2"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-section-title">The text</h2><Segmented label="Kind of text" value={d.form} options={FORMS} onChange={(form) => set({ form, seats: null })} /></div>
              <TextArea label="Text to review" rows={12} placeholder={d.form === "email" ? "Paste the email, with its subject line first" : "Paste the words here"} value={d.text} onChange={(text) => set({ text })} /><div className="flex justify-end"><Count n={d.text.trim().length} of={MOST_REVIEWED} over={d.text.trim().length > MOST_REVIEWED} /></div></section>}
            {d.kind === "picture" && <section className="flex flex-col gap-2"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-section-title">The pictures</h2><Segmented label="Kind of picture" value={pictureForm(d)} options={FORMS.filter((f) => f.id !== "email")} onChange={(form) => set({ form, seats: null })} /></div>
              <FileDrop label="Pictures to review" accept={REVIEW_PICTURES} limits={`Up to ${REVIEW_MOST.pictures} pictures of one thing. PNG, JPEG or WebP, 10 MB each`} files={d.pictures.map((p) => ({ key: p.key, name: p.name, mime: p.mime, size: p.size, progress: p.progress, done: Boolean(p.id), looking: p.looking, error: p.error, retry: Boolean(p.error && !p.refused) }))}
                onAdd={(files) => { setError(null); addToDraft(team, files); }} onRemove={(key) => { set({}); removePicture(key, pictured); }} onRetry={(key) => retryPicture(team, key, pictured)} />
              <h3 className="pt-1.5">Words in the pictures <span className="text-fg-2">Optional</span></h3><TextArea label="Words in the pictures" rows={3} placeholder="Type them if you want critics to quote them" value={d.words} onChange={(words) => set({ words })} />{d.words.length > MOST_REVIEWED * 0.8 && <div className="flex justify-end"><Count n={d.words.trim().length} of={MOST_REVIEWED} over={d.words.trim().length > MOST_REVIEWED} /></div>}</section>}
            {d.kind === "question" && <section className="flex flex-col gap-2"><h2 className="text-section-title">Your question</h2><TextArea label="Question" rows={3} placeholder="Should we drop the price from $29 to $19?" value={d.question} onChange={(question) => set({ question })} /><div className="flex justify-end"><Count n={d.question.trim().length} of={MOST_QUESTION} over={d.question.trim().length > MOST_QUESTION} /></div></section>}
            <Besides d={d} home={home} set={set} />
            <section className="flex flex-col gap-2"><h2 className="text-section-title">What should they know? <span className="font-normal text-fg-2">Optional</span></h2><TextArea label="Background" rows={3} placeholder="What you sell, to whom, and what this should achieve" value={d.about} onChange={(v) => set({ about: v })} />{d.about.length > MOST_ABOUT * 0.8 && <div className="flex justify-end"><Count n={d.about.length} of={MOST_ABOUT} over={d.about.length > MOST_ABOUT} /></div>}</section>
            {home && <BriefRow key={home} host={home} name={homeName!} on={d.brief} onChange={(brief) => set({ brief })} takes="The critics take it" note="and the critics know what you sell in every review." />}
            {d.kind !== "page" && <SavedIn home={place} projects={projects} onChoose={(project) => set({ project })} />}
          </>}
          {step === 2 && <>
            <StepHead step={2} name={NAMES[2]} text={`These fit what you gave them. Choose ${LEAST_SEATS} to ${MOST_SEATS}.`} />
            <div role="group" aria-label="Critics" className="grid gap-2.5 @min-[640px]/page:grid-cols-2">
              {all.map((c) => { const on = seats.includes(c.id), full = !on && seats.length >= MOST_SEATS; return (
                <button key={c.id} type="button" role="checkbox" aria-checked={on} aria-label={`${c.name}, ${c.title}`} aria-describedby={`critic-${c.id}${differs === c.id ? ` critic-${c.id}-differs` : ""}`} aria-disabled={full || undefined} onClick={() => toggle(c.id)} className={cx("flex min-h-21 items-start gap-3 rounded-card border p-3.5 text-left", on ? "border-leaf bg-lime-soft" : "border-line-2 bg-surface hover:bg-hover", full && "cursor-not-allowed opacity-55 hover:bg-surface")}>
                  <CriticFace id={c.id} size={44} />
                  <span className="min-w-0 flex-1 break-words"><span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">{c.name}{differs === c.id && <span id={`critic-${c.id}-differs`} className="inline-flex"><Tag text="Likely to disagree" tone="amber" /></span>}</span><span className="block">{c.title}</span><span id={`critic-${c.id}`} className="block text-pretty text-meta text-fg-2">{c.lens}</span></span>
                  <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-tiny border", on ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{on && <Icon name="check" size={11} />}</span>
                </button>); })}
            </div>
            <div className="flex min-h-9 flex-wrap items-center justify-between gap-3"><p className="text-fg-2" role="status">{few ? `Choose at least ${LEAST_SEATS} critics.` : seats.length >= MOST_SEATS ? `${plural(seats.length, "critic")}. Six is the most.` : `${plural(seats.length, "critic")}.${differs ? "" : " None of them is likely to disagree."}`}</p>{d.seats !== null && cleanSeats(usual)!.join() !== [...seats].join() && <Button size="small" onClick={() => set({ seats: null })}>Use the suggested four</Button>}</div>
            {!made.length && <p className="text-meta text-fg-2">You can also <Link href="/app/critics/who" className={inlineLink}>make a critic of your own</Link>.</p>}
          </>}
          {step === 3 && <>
            <StepHead step={3} name={NAMES[3]} text="Each critic answers alone. Then one recommendation is written from all of them." />
            <Chosen lines={lines} onChange={(s) => open(s)} />
            {picker && <Card><Row title="AI" note={chat ? `${chat} plays every critic on your own plan. No credits are used.` : undefined}>{picker("AI")}</Row></Card>}
            <Card title="Cost" note={chat ? "If it stops, a new try asks only who is missing." : "You are charged for what it takes. If it stops, a new try asks only who is missing."}><Row title="Estimate" note={!chat && cost && `Up to ${mostSaid(cost.most)} when critics disagree and answer each other`}><span className="tabular-nums">{price}</span></Row><Row title="How long it takes" note="You can leave the page meanwhile"><span className="text-fg-2">{chat ? `As long as ${chat} needs` : others + beside.rivals.length > 0 ? "Three or four minutes" : d.kind === "page" ? "Two or three minutes" : "About two minutes"}</span></Row></Card>
          </>}
        </form>
      </div>
      <StepBar form={FORM} next={step < 3} price={chat ? "No credits" : cost === undefined ? "…" : About(cost.likely)} limit={chat ? `On your ${chat} plan` : plural(seats.length, "critic")} reason={busy || error ? null : asked || step === 3 || (step === 2 && few) ? reason : null} onReason={() => reason?.step && open(reason.step)} onBack={step > 1 ? () => open((step - 1) as Step) : undefined}
        state={(busy || error) && <div className="mb-3">{busy ? <Waiting text="Starting the review" /> : <Notice text={error!} />}</div>}
        start={<Button className="hill-go order-4 !h-11 min-w-0 !px-5 !text-[15px] @max-[768px]/page:flex-1 @min-[768px]/page:order-none" icon="play" aria-describedby={`${FORM}-why`} disabled={busy || broke || !sure || (unsure && step > 1)} onClick={next}>{busy ? "Starting…" : "Start review"}</Button>} />
    </CastProvider>
  );
}

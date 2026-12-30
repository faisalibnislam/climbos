"use client";
// The Design council, New review: what they look at, who sits, and the check before it starts. The same frame as New test.
import { hostOf, isPrivate, samePlace, shortAddress, webAddress } from "@climbos/engine";
import type { Brief } from "@climbos/engine/brief-parts";
import { COUNCIL_MOST, LEAST_MEMBERS, memberOf, MOST_MEMBERS, POST_PLACES, suggestMembers, type CouncilAsk } from "@climbos/engine/council-parts";
import { REVIEW_PICTURES } from "@climbos/engine/review-parts";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { addToCouncil, blankCouncil, councilDraft, councilPictures, useCouncilDraft, type CouncilDraft, type PicturesOf } from "@/lib/council-draft";
import { About, about, credits, plural, when } from "@/lib/format";
import { removePicture, retryPicture } from "@/lib/review-pictures";
import { FileDrop } from "@/ui/file-drop";
import { Button, Card, cx, Empty, Field, Icon, Notice, Row, Segmented, Switch, TextArea, Tiles, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { councilHref } from "./council-list";
import { PICTURES_OF, PlaceOf, PostFields, postFrom, postLacks, type PostOf, type Typed } from "./council-post";
import { CouncilSeats } from "./council-seats";
import { Addresses, FromBrief } from "./critics-besides";
import { Count } from "./new-test-parts";
import { Chosen, Disclosure, StepBar, StepHead, stepInAddress, stepOf, StepsRow, type Line, type Reason, type Step } from "./new-test-steps";
import { SavedIn } from "./saved-in";
import { BriefRow, placeSaid, usePlace, useSettled } from "./start-parts";
import "@/ui/hill.css";

const FORM = "council", NAMES: Record<Step, string> = { 1: "What to look at", 2: "Who sits", 3: "Check and start" };
const WHAT = [{ id: "page" as const, title: "Web page", note: "On computer and phone", icon: "globe" as const }, { id: "flow" as const, title: "A task to walk through", note: "A guide does every step", icon: "arrow-pointer" as const }, { id: "social" as const, title: "Social media post", note: "Its pictures and its caption", icon: "hashtag" as const }, { id: "ad" as const, title: "Digital ad", note: "One ad, or versions of it", icon: "rectangle-ad" as const }, { id: "pictures" as const, title: "Pictures", note: "Screenshots, mockups, a logo or a brand board", icon: "image" as const }, { id: "prototype" as const, title: "Prototype link", note: "From Figma or another tool", icon: "mobile-screen" as const }];
const OF: { id: PicturesOf; title: string }[] = [{ id: "app", title: "App" }, { id: "website", title: "Website" }, { id: "logo", title: "Logo" }, { id: "brand", title: "Brand" }, { id: "other", title: "Other" }];
/** "3 to 5 minutes". */
export const minutesSaid = ([from, to]: [number, number]) => { const [a, b] = [Math.max(1, Math.ceil(from / 60)), Math.max(1, Math.ceil(to / 60))]; return a === b ? `About ${plural(a, "minute")}` : `${a} to ${b} minutes`; };
/** As much of a brief's line as one box may hold, up to the end of a sentence or a word. */
export function fitted(text: string, most: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= most) return t;
  const cut = t.slice(0, most), at = Math.max(cut.lastIndexOf(". ") + 1, 0);
  return at > most / 3 ? cut.slice(0, at) : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1));
}
const whole = (typed: string) => webAddress(typed) ?? typed.trim(), written = (all: readonly string[]) => all.map((x) => x.trim()).filter(Boolean), /** A post or an ad, or null for everything else. */ postIn = (d: CouncilDraft): PostOf | null => (d.kind === "social" || d.kind === "ad" ? d.kind : null), typedIn = (d: CouncilDraft, of: PostOf): Typed => ({ ...d.post, where: d.post[of] }), withPictures = (d: CouncilDraft) => d.kind === "pictures" || postIn(d) !== null, ready = (d: CouncilDraft) => d.pictures.flatMap((p) => p.id ?? []);
/** The website that is looked at, as far as one was typed. A prototype stands on somebody else's. */
const ownHost = (d: CouncilDraft) => { const url = d.kind === "page" || d.kind === "flow" ? webAddress(d.url) : null; return url && hostOf(url); };
type Told = { who: string; task: string };
function askOf(d: CouncilDraft, told: Told): CouncilAsk {
  const rivals = written(d.rivals).map(whole), does = d.does.trim(), same = { about: { who: (d.who ?? told.who).trim(), task: d.kind === "flow" ? does : (d.task ?? told.task).trim() }, freedom: d.freedom, ...(rivals.length ? { rivals } : {}), /* Left out, the project’s brief goes along; empty, none does. */ ...(d.brief ? {} : { background: "" }), ...(d.draft ? { draft: true } : {}) };
  switch (d.kind) {
    case "page": return { kind: "page", url: whole(d.url), ...same };
    case "flow": return { kind: "flow", url: whole(d.url), task: does, ...same };
    case "social": case "ad": return { kind: "pictures", of: d.kind, count: ready(d).length, post: postFrom(d.kind, typedIn(d, d.kind)), ...same };
    case "pictures": return { kind: "pictures", of: d.of, count: ready(d).length, ...same };
    case "prototype": return { kind: "prototype", url: whole(d.prototype), device: d.device, ...same };
  }
}
/** The review it is held against, unless the form has become about something else: another kind or another address can’t be compared. */
const followed = (d: CouncilDraft, ask: CouncilAsk) => (d.follows && d.follows.kind === d.kind && (!("url" in ask) || samePlace(ask.url) === samePlace(d.follows.url ?? "")) ? d.follows : null);
const wrongRival = (typed: string, own: string | null): string | null => { const url = webAddress(typed); return !typed.trim() ? null : !url ? `“${typed.trim().slice(0, 60)}” isn’t a web address` : isPrivate(url) ? "Only pages open to the internet can be read" : own && hostOf(url) === own ? `${own} is your own website` : null; };
const address = (typed: string, missing: string) => { const url = webAddress(typed); return !typed.trim() ? missing : !url ? "That isn’t a web address" : isPrivate(url) ? "Only pages open to the internet can be read" : null; };
/** What the first step still lacks, or null. */
function lacks(d: CouncilDraft, ask: CouncilAsk): string | null {
  const going = d.pictures.filter((p) => !p.refused), post = postIn(d);
  return (d.kind === "page" ? address(d.url, "Type the page’s address")
    : d.kind === "flow" ? address(d.url, "Type the address where it starts") ?? (!d.does.trim() ? "Say what the guide should do" : null)
    : d.kind === "prototype" ? address(d.prototype, "Paste the link to the prototype")
    : !going.length ? (post === "social" ? "Add a picture of the post" : post ? "Add a picture of the ad" : "Add a picture to look at") : going.some((p) => p.error) ? "Try the picture that didn’t upload again, or remove it" : going.some((p) => !p.id) ? "Wait until the pictures are uploaded" : null)
    ?? (post && postLacks(post, typedIn(d, post)))
    ?? (ask.about.who.length > COUNCIL_MOST.who ? `Say who it is for in ${COUNCIL_MOST.who} characters` : ask.about.task.length > COUNCIL_MOST.task ? `Say what they do in ${COUNCIL_MOST.task} characters` : null)
    ?? (d.rivals.map((r) => wrongRival(r, ownHost(d))).find(Boolean) ?? null);
}

export function NewCouncil() {
  const { role, team } = useApp();
  return spends(role) ? <CouncilForm key={team} /> : <Empty fill icon="pen-ruler" title="Viewers can’t start reviews" text="Ask a member of your team to start one. You can read every review that is done." />;
}
/** A question in a line or two, with the letters it still takes once that matters. */
function Short({ label, note, value, placeholder, most, onChange }: { label: string; note?: string; value: string; placeholder: string; most: number; onChange: (v: string) => void }) {
  const n = value.trim().length;
  return <div className="flex flex-col gap-1.5"><h3 className="font-medium">{label}</h3><TextArea label={label} rows={1} className="field-sizing-content min-h-9" placeholder={placeholder} value={value} aria-invalid={n > most || undefined} onChange={onChange} />{(note || n > most * 0.8) && <div className="flex items-start justify-between gap-3"><p className="text-pretty text-meta text-fg-2">{note}</p>{n > most * 0.8 && <Count n={n} of={most} over={n > most} />}</div>}</div>;
}
function CouncilForm() {
  const { team, me } = useApp(), router = useRouter(), step = stepOf(useSearchParams().get("step")), kept = useCouncilDraft(me.id, team), /** What was sent. It stays on the screen until the review opens, though the draft is empty by then. */ [sent, setSent] = useState<{ was: CouncilDraft; left: CouncilDraft } | null>(null), leaving = sent !== null && sent.left === kept, d = leaving ? sent.was : kept, [asked, setAsked] = useState(false), [more, setMore] = useState(false), { busy: working, error, setError, act } = useAct(), busy = working || leaving, box = useRef<HTMLDivElement>(null);
  const set = (part: Partial<CouncilDraft>) => { setError(null); councilDraft.change((now) => ({ ...now, uuid: null, ...part })); }, site = d.kind === "page" || d.kind === "flow", post = postIn(d);
  const { projects, place, home, homeName } = usePlace(d.project, site ? d.url : undefined), { data: known } = useData("briefs.get", home ? { team, host: home } : null), brief = known?.brief as Brief | undefined;
  const told: Told = useMemo(() => ({ who: d.brief ? fitted(brief?.for?.text ?? "", COUNCIL_MOST.who) : "", task: d.brief ? fitted(brief?.goal?.text ?? "", COUNCIL_MOST.task) : ""}), [brief, d.brief]);
  const ask = useMemo(() => askOf(d, told), [d, told]), after = followed(d, ask), usual = suggestMembers(ask), members = d.members ?? usual, missing = lacks(d, ask), few = members.length < LEAST_MEMBERS;
  // The price is asked for once the typing has stopped, and the last one stands until the next is here.
  const wanted = useSettled(missing || few ? null : JSON.stringify({ ask, members })), { data: cost } = useData("council.cost", wanted ? { team, ...(JSON.parse(wanted) as { ask: CouncilAsk; members: typeof members }), ...(after ? { follows: true } : {}) } : null), [last, setLast] = useState(cost), price = missing || few ? undefined : cost ?? last;
  useEffect(() => { if (cost) setLast(cost); }, [cost]);
  const { data: credit } = useData("credits.balance", { team }), { data: t } = useData("teams.get", { team }), broke = t?.pays === "credit" && credit !== undefined && credit.balance - credit.held <= 0, /** What the team has, in micro-dollars, when that is less than the review will likely take. */ short = t?.pays === "credit" && credit && !broke && price && credit.balance - credit.held < price.credits * 10_000 ? credit.balance - credit.held : null;
  const reasons: Reason[] = [...(missing ? [{ text: missing, step: 1 as const }] : []), ...(few ? [{ text: `Choose at least ${LEAST_MEMBERS} members`, step: 2 as const }] : [])], reason = reasons.find((r) => (r.step ?? 3) <= step) ?? null;
  const open = (to: Step) => { setError(null); stepInAddress(step, to); };
  useEffect(() => { box.current?.scrollTo({ top: 0 }); if (step > 1) box.current?.querySelector<HTMLElement>(`[data-head="${step}"]`)?.focus({ preventScroll: true }); }, [step]);
  const start = () => act(async () => {
    const uuid = d.uuid ?? crypto.randomUUID(); councilDraft.change((now) => ({ ...now, uuid }));
    const made = await call("council.start", { team, uuid, ask, members, ...(!site && d.project ? { host: d.project } : {}), ...(withPictures(d) ? { pictures: ready(d) } : {}), ...(after ? { follows: after.uuid, title: after.title } : {}) });
    councilDraft.change(blankCouncil); setSent({ was: d, left: councilDraft.now() }); refresh("council.list", "projects.names"); router.push(councilHref(made.uuid));
  });
  /** Enter and the button do the same: the next step when this one is in order, and the start on the last. */
  const next = () => { if (busy) return; const first = reasons[0]; if (first && (first.step ?? 3) <= step) { setAsked(true); if (/rival|own website/.test(first.text)) setMore(true); if (first.step! < step) open(first.step!); return; } setAsked(false); if (step < 3) open((step + 1) as Step); else if (!broke) void start(); };
  const what = withPictures(d) ? (ready(d).length ? plural(ready(d).length, "picture") : "") : ((typed: string) => (webAddress(typed) ? shortAddress(webAddress(typed)!) : ""))(d.kind === "prototype" ? d.prototype : d.url), rivals = written(d.rivals), fromBrief = (typed: string | null, says: string) => (typed === null && says ? `From the business brief of ${homeName}. Change it if this is for somebody else.` : undefined);
  const said = price ? About(price.credits / 100) : "", told3 = { 1: { answer: what || "Nothing yet", done: missing === null }, 2: { answer: plural(members.length, "member"), done: missing === null && !few && (d.members !== null || step > 2) }, 3: { answer: said || "…", done: false } };
  const lines: Line[] = [
    ...(after ? [{ name: "Comes after", value: `${after.title}, ${when(after.date)}`, step: 1 as const }] : []), { name: WHAT.find((w) => w.id === d.kind)!.title.replace("A task to walk through", "Starts at"), value: what || "Nothing added yet", missing: !what, step: 1 }, ...(post ? [{ name: "Appears on", value: POST_PLACES.find((p) => p.id === d.post[post])!.title, step: 1 as const }, ...([[post === "ad" ? "Main text" : "Caption", d.post.text], ...(post === "ad" ? [["Headline", d.post.headline], ["Button", d.post.button]] : [])] as [string, string][]).flatMap(([name, says]) => (says.trim() ? [{ name, value: says.replace(/\s+/g, " ").trim().slice(0, 140), step: 1 as const }] : []))] : []), ...(d.kind === "flow" ? [{ name: "Task", value: ask.about.task || "Nothing yet", missing: !ask.about.task, step: 1 as const }] : []), { name: "It’s for", value: ask.about.who || "Not said, so they have to guess", step: 1 }, ...(d.kind === "flow" ? [] : [{ name: post ? "They should" : "They come to", value: ask.about.task || "Not said, so they have to guess", step: 1 as const }]),
    ...(rivals.length ? [{ name: "Rivals", value: rivals.join(", "), step: 1 as const }] : []), ...(d.draft ? [{ name: "Draft", value: "Yes, placeholders are no faults", step: 1 as const }] : []), { name: "Members", value: members.map((m) => memberOf(m)!.name).join(", "), missing: few, step: 2 }, { name: "Saved in", value: site ? (ownHost(d) ?? "…").replace(/^www\./, "") : placeSaid(place), ...(site ? {} : { step: 1 as const }) },
  ];
  const url = (label: string, placeholder: string, value: string, onChange: (v: string) => void) => <div className="relative"><Icon name={d.kind === "prototype" ? "mobile-screen" : "globe"} size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label={label} inputMode="url" placeholder={placeholder} height="h-13" className="!pl-11 text-[17px]" value={value} onChange={onChange} autoCapitalize="none" spellCheck={false} maxLength={COUNCIL_MOST.address} /></div>;
  return (
    <>
      <div ref={box} className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <StepsRow title="New review" step={step} told={told3} names={NAMES} text="Say what to look at. Five designers are chosen for you, and you can change them." onStep={open} />
        <form id={FORM} className="mx-auto flex w-full max-w-[calc(760px+2*var(--spacing-gutter))] flex-col gap-7 px-gutter pb-12 pt-7" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) next(); }}>
          {broke && <Notice tone="amber" text="This team has no credits left, so a review can’t start." />}
          {step === 1 && <>
            <StepHead step={1} name={NAMES[1]} text="The council judges what it sees here. It knows nothing of your visitor tests." />
            {d.follows && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-line-2 bg-surface-2 px-4 py-3"><p className="min-w-0 flex-1 basis-64 text-pretty">{after ? <>This comes after <span className="font-medium">{after.title}</span>, {when(after.date)}. The council looks at its points first and says what became of them.</> : <>This is about something else than <span className="font-medium">{d.follows.title}</span>, so the two won’t be compared.</>}</p>{after && <Button size="small" onClick={() => set({ follows: null })}>Don’t compare</Button>}</div>}
            <Tiles low label="What to look at" value={d.kind} options={WHAT} onChange={(kind) => set({ kind, members: null })} />
            {site && <section className="flex flex-col gap-2"><h2 className="text-section-title">{d.kind === "page" ? "Which page?" : "Where does it start?"}</h2>{url("Web address", d.kind === "page" ? "example.com/offer" : "example.com", d.url, (v) => set({ url: v }))}
              {d.kind === "page" ? <p className="text-meta text-fg-2">climbOS opens it on a computer and a phone and takes pictures. Use pages that are yours or that you may use.</p>
                : <div className="pt-3"><Short label="What should the guide do?" placeholder="Buy a candle as a present" most={COUNCIL_MOST.task} value={d.does} onChange={(does) => set({ does })} note="The guide does it once on a computer and once on a phone. It stops before it pays, sends or signs up." /></div>}</section>}
            {d.kind === "prototype" && <section className="flex flex-col gap-2"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-section-title">Which prototype?</h2><Segmented label="Made for" value={d.device} options={[{ id: "phone", title: "Phone" }, { id: "desktop", title: "Computer" }]} onChange={(device) => set({ device })} /></div>{url("Link to the prototype", "figma.com/proto/…", d.prototype, (prototype) => set({ prototype }))}
              <p className="text-meta text-fg-2">In Figma, choose Share and let anyone with the link view it. climbOS can’t sign in to see it.</p></section>}
            {withPictures(d) && <section className="flex flex-col gap-2"><div className="flex flex-wrap items-center justify-between gap-2">{post ? <><h2 className="text-section-title">Where will it appear?</h2><PlaceOf of={post} value={d.post[post]} onChange={(where) => set({ post: { ...d.post, [post]: where } })} /></> : <><h2 className="text-section-title">Pictures of what?</h2><Segmented label="Pictures of" value={d.of} options={OF} onChange={(of) => set({ of, members: null })} /></>}</div>
              <FileDrop label="Pictures to look at" accept={REVIEW_PICTURES} limits={post ? `${PICTURES_OF[post]} PNG, JPEG or WebP, 10 MB each` : `Up to ${COUNCIL_MOST.pictures} pictures. PNG, JPEG or WebP, 10 MB each`} files={d.pictures.map((p) => ({ key: p.key, name: p.name, mime: p.mime, size: p.size, progress: p.progress, done: Boolean(p.id), looking: p.looking, error: p.error, retry: Boolean(p.error && !p.refused) }))}
                onAdd={(files) => { setError(null); addToCouncil(team, files); }} onRemove={(key) => { set({}); removePicture(key, councilPictures); }} onRetry={(key) => retryPicture(team, key, councilPictures)} />{post && <div className="pt-2"><PostFields of={post} value={typedIn(d, post)} onChange={({ where: _, ...part }) => set({ post: { ...d.post, ...part } })} /></div>}</section>}
            <section className="flex flex-col gap-2"><h2 className="text-section-title">{post ? "Who sees it?" : "Who uses it?"} <span className="font-normal text-fg-2">Optional</span></h2><div className={cx("grid items-start gap-4", d.kind !== "flow" && "@min-[640px]/page:grid-cols-2")}>
              <Short label="Who is it for?" placeholder="People who buy presents for friends" most={COUNCIL_MOST.who} value={d.who ?? told.who} onChange={(who) => set({ who })} note={fromBrief(d.who, told.who) ?? "Without it the council has to guess."} />
              {d.kind !== "flow" && <Short label={post ? "What should they do next?" : "What do they come to do?"} placeholder={post ? "Order a candle, or save the post" : "Find a candle and order it"} most={COUNCIL_MOST.task} value={d.task ?? told.task} onChange={(task) => set({ task })} note={fromBrief(d.task, told.task)} />}</div></section>
            {home && <BriefRow key={home} host={home} name={homeName!} on={d.brief} onChange={(on) => set({ brief: on })} takes="The council takes it" note="and the council knows who your work is for in every review." />}
            {!site && <SavedIn home={place} projects={projects} onChoose={(project) => set({ project })} />}
            <div className="flex flex-col gap-3"><Disclosure title="More" note={[rivals.length ? plural(rivals.length, "rival") : "Rivals to compare with", d.draft ? "it’s a draft" : "and whether it’s a draft"].join(rivals.length || d.draft ? ", " : " ")} open={more} onToggle={() => setMore(!more)} />
              {more && <Card>
                <Addresses title="Rivals" note={`One member compares how they do the same job, up to ${COUNCIL_MOST.rivals}`} add="Add a rival" name="rival" most={COUNCIL_MOST.rivals} values={d.rivals} trouble={(x) => wrongRival(x, ownHost(d))} onChange={(x) => set({ rivals: x })}>{home && <FromBrief key={home} home={home} taken={d.rivals} own={ownHost(d)} onAdd={(x) => set({ rivals: [...written(d.rivals), x] })} />}</Addresses>
                <Row title="It’s a draft" note="Placeholder words and pictures then count as no fault."><Switch label="It’s a draft" on={d.draft} onChange={(draft) => set({ draft })} /></Row>
              </Card>}</div>
          </>}
          {step === 2 && <>
            <StepHead step={2} name={NAMES[2]} text={`${d.members ? "You chose them." : "These five fit what you gave them."} Between ${LEAST_MEMBERS} and ${MOST_MEMBERS} can sit, all of them simulated.`} />
            <CouncilSeats members={members} usual={usual} compares={rivals.length > 0} onChange={(m) => set({ members: m })} />
          </>}
          {step === 3 && <>
            <StepHead step={3} name={NAMES[3]} text="Each member judges alone. Two who disagree answer each other, and then the council concludes." />
            <Chosen lines={lines} onChange={(s) => open(s)} />
            <Card title="How far may they go?"><Row title="Allow bolder ideas" note={d.freedom === "bolder" ? "Every suggestion still keeps your design. Up to three ideas that change it stand in a part of their own." : "Every suggestion keeps your look, fonts, colors, layout and features."}><Switch label="Allow bolder ideas" on={d.freedom === "bolder"} onChange={(on) => set({ freedom: on ? "bolder" : "keep" })} /></Row></Card>
            {short !== null && <Notice tone="amber" text={`The team has ${credits(short)}, so this review will probably stop halfway. What was said by then is kept.`} />}
            <Card title="Cost" note="You are charged for what it takes. If it stops, a new try asks only who is missing."><Row title="Estimate"><span className="tabular-nums">{price ? about(price.credits / 100) : missing || few ? "Once nothing is missing" : "Working out the cost"}</span></Row><Row title="How long it takes" note="You can leave the page meanwhile"><span className="tabular-nums text-fg-2">{price ? minutesSaid(price.seconds) : "…"}</span></Row></Card>
          </>}
        </form>
      </div>
      <StepBar form={FORM} next={step < 3} price={said || plural(members.length, "member")} limit={said ? plural(members.length, "member") : missing || few ? "The cost comes with the rest" : "Working out the cost"} reason={busy || error ? null : asked || step === 3 || (step === 2 && few) ? reason : null} onReason={() => reason?.step && open(reason.step)} onBack={step > 1 ? () => open((step - 1) as Step) : undefined}
        state={(busy || error) && <div className="mb-3">{busy ? <Waiting text="Starting the review" /> : <Notice text={error!} />}</div>}
        start={<Button className="hill-go order-4 !h-11 min-w-0 !px-5 !text-[15px] @max-[768px]/page:flex-1 @min-[768px]/page:order-none" icon="play" aria-describedby={`${FORM}-why`} disabled={busy || broke} onClick={next}>{busy ? "Starting…" : "Start review"}</Button>} />
    </>
  );
}

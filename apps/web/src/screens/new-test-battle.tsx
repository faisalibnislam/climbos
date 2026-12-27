"use client";
// The New test form for a Competitor battle: the team's website, one to five competitors, what the buyer wants, who goes, and one Start. What it holds and sends is in lib/battle-form.ts.
import { battleReady, ids, isPrivate, testPeople, title, webAddress, type Devices } from "@climbos/engine";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { afterBattle, asBattle, BUYERS, battleSent, battleTime, battleWhy, byName, CANT_TELL, EXAMPLES, MANNERS, MOST_GOAL, MOST_OTHERS, MOST_SITE_NAME, MOST_TERMS, newSite, said, WHAT, withName, type BattleDraft, type SiteDraft } from "@/lib/battle-form";
import { call, refresh, useAct, useData } from "@/lib/call";
import { About, DOLLAR, limitSaid, mostSaid, plural } from "@/lib/format";
import { playHere, useMac, useMacInfo } from "@/lib/mac";
import { macPlaysBattles, macSays, macUnheard } from "@/lib/mac-says";
import { battleCost, roomFor } from "@/lib/more-cost";
import { Button, ButtonLink, Card, cx, Field, Icon, IconButton, Notice, NumberField, Pad, Row, Select, Switch, TextArea, Waiting } from "@/ui/kit";
import { draft, useApp, type Draft } from "./app";
import { useMoreCredit } from "./more-credit";
import { Labelled, StartState } from "./new-test-ad";
import { asCampaign, CampaignEntry } from "./new-test-campaign";
import { Chosen, StepBar, StepHead, stepOf, STEPS, StepsRow, type Line, type Reason, type Step } from "./new-test-steps";
import { pickType, TypeChooser } from "./new-test-types";
import { useSets } from "./sets";
import { noteStart } from "./start-note";
import { Glance } from "./visitors";

type Change = (part: Partial<Draft>) => void;
const COUNTS = [5, 10, 15, 25], CUSTOM = -1, FORM = "battle", NAMES: Record<Step, string> = { ...STEPS, 2: "Who buys" };

/** Under the types of website test: the way to a battle. Nothing before battles can be started. */
export function BattleEntry({ on, onChoose }: { on: boolean; onChoose: () => void }) {
  return !battleReady() ? null : (
    <button type="button" aria-pressed={on} onClick={onChoose} className={cx("flex min-w-0 items-start gap-2.5 rounded-card border px-3 py-2 text-left transition-[border-color,background-color,box-shadow] duration-150", on ? "border-leaf bg-lime-soft/40 shadow-[0_0_0_1px_var(--leaf)]" : "border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>
      <Icon name="building" size={14} className={cx("mt-[3px]", on ? "text-sage" : "text-fg-2")} />
      <span className="min-w-0"><span className="block font-medium text-fg">Competitor battle</span><span className="block text-meta text-fg-2">{WHAT}</span></span>
    </button>
  );
}

/** The step shown, which is in the address too, and where the keyboard goes when one opens. As on the rest of New test. */
function useSteps() {
  const inUrl = stepOf(useSearchParams().get("step")), [seen, setSeen] = useState(inUrl), [at, setAt] = useState<{ step: Step; to?: string; n: number }>({ step: inUrl, n: 0 }), box = useRef<HTMLDivElement>(null), body = useRef<HTMLFormElement>(null);
  if (inUrl !== seen) { setSeen(inUrl); if (inUrl !== at.step) setAt((x) => ({ step: inUrl, n: x.n + 1 })); }
  const open = (step: Step, to?: string) => {
    const u = new URL(window.location.href);
    if (step === 1) u.searchParams.delete("step"); else u.searchParams.set("step", String(step));
    if (u.href !== window.location.href) window.history.replaceState(null, "", u);
    setAt((x) => ({ step, to, n: x.n + 1 }));
  };
  useEffect(() => {
    if (!at.n) return;
    const part = at.to ? body.current?.querySelector<HTMLElement>(`[data-at="${at.to}"] :is(input, textarea, button):not([disabled])`) : null;
    if (part) { part.focus({ preventScroll: true }); part.scrollIntoView?.({ block: "center" }); return; }
    body.current?.querySelector<HTMLElement>(`[data-head="${at.step}"]`)?.focus({ preventScroll: true });
    const top = body.current?.offsetTop ?? 0;
    box.current?.scrollTo?.({ top: top < box.current.clientHeight / 2 ? 0 : top });
  }, [at]);
  return { step: at.step, open, box, body };
}

/** “Each buyer’s own”: here nobody is called a visitor. */
const devicesSaid = (id: Devices) => title("devices", id).replace("visitor", "buyer");
const Wrong = ({ text }: { text: string | null }) => text && <p className="text-meta text-amber">{text}</p>;
/** An address and the name buyers see for it. */
function SiteFields({ n, site, address, reading, big, needed, onAddress, onName, onDone, onRemove }: { /** 0 is the team's own. */ n: number; site: Pick<SiteDraft, "key" | "name">; address: string; reading: boolean; big?: boolean; /** Buyers see no address, so the name isn't optional. */ needed: boolean; onAddress: (v: string) => void; onName: (v: string) => void; onDone: () => void; onRemove?: () => void }) {
  const what = n ? `Competitor ${n}` : "Website";
  return (
    <div data-at={n ? site.key : "address"} className="flex flex-col gap-1.5">
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-2 @min-[640px]/page:grid-cols-[minmax(0,1fr)_220px]">
          <div className="relative min-w-0"><Icon name="globe" size={big ? 16 : 14} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label={what} inputMode="url" enterKeyHint="next" placeholder={n ? `competitor${n > 1 ? n : ""}.com` : "example.com"} height={big ? "h-13" : "h-11"} className={cx("!pl-11", big ? "text-[17px]" : "text-[15px]")} maxLength={2000} value={address} onChange={onAddress} onBlur={onDone} autoCapitalize="none" spellCheck={false} /></div>
          <Field label={n ? `Name of competitor ${n}` : "Name of your website"} placeholder={needed ? "Name" : "Name (optional)"} height={big ? "h-13" : "h-11"} className="text-[15px]" maxLength={MOST_SITE_NAME} value={site.name} onChange={onName} />
        </div>
        {onRemove && <IconButton name="xmark" kind="ghost" title={`Remove competitor ${n}`} className="mt-1" onClick={onRemove} />}
      </div>
      {reading && <Waiting text={`Reading the name of ${said(address)}`} />}
    </div>
  );
}

export function BattleForm({ d, set }: { d: Draft; set: Change }) {
  const { team, me } = useApp(), router = useRouter(), { sets } = useSets(), { data: t } = useData("teams.get", { team }), { data: credit } = useData("credits.balance", { team }), { busy: working, error, setError, act } = useAct();
  // Still busy while the next page opens, so a second press can't start it twice.
  const [leaving, leave] = useTransition(), busy = working || leaving, [custom, setCustom] = useState(false), /* A number typed above the most: it isn’t taken, and Start waits for another. */ [over, setOver] = useState<{ count?: string | null; limit?: string | null }>({}), [reading, setReading] = useState<string[]>([]), { step, open, box, body } = useSteps();
  const b = d.battle!, change: Change = (part) => { setError(null); set(part); };
  /** A change to the newest form, since a name may arrive while somebody types. */
  const edit = (part: Partial<BattleDraft> | ((now: BattleDraft) => Partial<BattleDraft>)) => { const now = draft.now.battle ?? b; change({ battle: { ...now, ...(typeof part === "function" ? part(now) : part) } }); };
  const other = (key: string, part: (s: SiteDraft) => SiteDraft) => edit((now) => ({ others: now.others.map((o) => (o.key === key ? part(o) : o)) }));
  /** Asks what a website calls itself, once its address is typed. Its name can be typed too, so nothing waits for it. */
  const read = async (key: string, address: string, known?: string) => {
    const url = webAddress(address);
    if (!url || isPrivate(url) || known === url || reading.includes(key)) return;
    setReading((all) => [...all, key]);
    try {
      const got = { url, ...(await call("tests.siteName", { team, url })) }, now = draft.now;
      if (!now.battle) return;
      if (key === "own") edit((x) => ({ own: withName(x.own, now.address, got) })); else other(key, (o) => withName(o, o.address, got));
    } catch { /* the name is typed then, or the address stands for it */ } finally { setReading((all) => all.filter((k) => k !== key)); }
  };

  const mac = useMac(), info = useMacInfo(), group = sets.find((s) => s.id === d.set) ?? sets[0]!, most = Math.min(BUYERS.most, group.people.length), few = most < BUYERS.least, count = few ? most : Math.min(most, Math.max(BUYERS.least, d.count ?? BUYERS.usual)), using = testPeople(group.people, count, false);
  const asking = mac && info === undefined, able = mac && macPlaysBattles(info), unheard = able ? macUnheard(info, using) : null, here = able && !unheard && (d.place ?? "mac") === "mac";
  const sites = 1 + b.others.filter((o) => o.address.trim()).length, costs = t && ((here && t.macCosts) || t.costs), cost = costs ? battleCost(costs, count, Math.max(2, sites)) : null, usual = t ? t.defaults.spendLimit / DOLLAR : 20, room = cost ? roomFor(cost.likely) : 0, limit = d.limit ?? Math.max(usual, room), raised = d.limit === null && room > usual;
  const pauses = cost !== null && cost.likely > limit ? "With this limit the battle is likely to pause and ask before it is done." : null, own = t !== undefined && t.pays !== "credit", broke = credit !== undefined && !own && credit.balance <= 0, credits = useMoreCredit(broke && !me.staff);
  const bare = byName(d), missing = battleWhy(d, here), reasons: Reason[] = [...missing.map((m) => ({ text: m.text, step: 1 as const, at: m.at })), ...(few ? [{ text: `“${group.name}” has fewer than ${BUYERS.least} people.`, step: 2 as const, at: "group" }] : []), ...(over.count ? [{ text: `${over.count} buyers can take part.`, step: 2 as const, at: "count" }] : []), ...(over.limit ? [{ text: `The limit can be a${over.limit.slice(1)} credits.`, step: 3 as const, at: "limit" }] : []), ...(asking ? [{ text: "Checking what this Mac can play.", step: null }] : []), ...(broke ? [{ text: "The team has no credits.", step: null }] : [])], reason = reasons[0] ?? null;
  const wrong = (at: string) => { const m = missing.find((x) => x.at === at); return m && (at === "address" ? d.address.trim() : b.others.some((o) => o.key === at && o.address.trim())) ? m.text : null; };
  const next = () => { const left = step === 1 ? missing[0]?.at : step === 2 && over.count ? "count" : undefined; if (left) open(step, left); else if (step < 3) open((step + 1) as Step); };
  const start = () => act(async () => {
    const run = await call("tests.start", { team, url: d.address, battle: battleSent(d), set: group.id, count, devices: d.devices, ownLanguage: d.ownLanguage || undefined, spendLimit: limit, ...(here ? { place: "mac" as const } : {}), ...macSays(info) }), to = `/app/tests/${run.uuid}`;
    draft.now = afterBattle(draft.now);
    refresh("runs.list", "projects.list", "projects.names");
    noteStart(run, to);
    if (here) await playHere(team, run.uuid).catch((e: unknown) => { leave(() => router.push(to)); throw e; });
    leave(() => router.push(to));
  });

  const named = (o: { address: string; name: string }) => o.name.trim() || said(o.address), others = b.others.filter((o) => o.address.trim()).map(named), who = `${plural(count, "buyer")} from ${group.name}`, price = cost ? About(cost.likely) : "…", now = here ? "Now, on this Mac" : "Now";
  const lines: Line[] = [
    { name: "Test", value: "Competitor battle", step: 1, at: "type" }, { name: "Your website", value: d.address.trim() ? named({ address: d.address, name: b.own.name }) : "Not chosen yet", missing: !webAddress(d.address), step: 1, at: "address" },
    { name: others.length === 1 ? "Competitor" : "Competitors", value: others.length ? new Intl.ListFormat("en-US").format(others) : "Nobody yet", missing: !others.length, step: 1, at: b.others[0]?.key },
    { name: "They want", value: b.goal.trim() || "Nothing said yet", missing: !b.goal.trim(), step: 1, at: "goal" }, ...(b.budget.trim() ? [{ name: "Budget", value: b.budget.trim(), step: 1 as const, at: "budget" }] : []), ...(b.deadline.trim() ? [{ name: "Needed by", value: b.deadline.trim(), step: 1 as const, at: "deadline" }] : []),
    { name: "Buyers", value: who, step: 2, at: "group" }, { name: "Devices", value: devicesSaid(d.devices), step: 2, at: "devices" }, ...(d.ownLanguage ? [{ name: "Language", value: "They think in their own language", step: 2 as const, at: "language" }] : []), { name: "When", value: now, ...(able ? { step: 3 as const, at: "when" } : {}) }, { name: "How long", value: battleTime(sites, count) },
  ];
  return (
    <>
      <div ref={box} className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <StepsRow step={step} names={NAMES} text="Two addresses and a wish are enough." onStep={(n) => open(n)}
          told={{ 1: { answer: others.length ? `${sites} websites` : "No competitor yet", done: !missing.length }, 2: { answer: who, done: !few }, 3: { answer: price, done: !reasons.length } }} />
        <form ref={body} id={FORM} className="mx-auto flex w-full max-w-[calc(760px+2*var(--spacing-gutter))] flex-col gap-7 px-gutter pb-12 pt-7" onSubmit={(e) => { e.preventDefault(); next(); }}>
          {broke && <Notice tone="amber" text={me.staff ? "This team has no credits. Give it some in Admin, or choose that climbOS pays." : `This team has no credits left. ${credits.ask}.`}>{me.staff && <Link href="/app/admin" className="font-medium underline underline-offset-2">Open Admin</Link>}{!me.staff && credits.buys && <ButtonLink size="small" href="/app/settings/credits">Buy credits</ButtonLink>}</Notice>}
          {step === 1 && <>
            <StepHead step={1} text="Simulated buyers visit you and your competitors, and choose one or none." />
            <section data-at="type" className="flex flex-col gap-2"><h2 className="text-section-title">What do you want to test?</h2>
              <TypeChooser value={null} start="Websites" onChange={(type) => change(pickType(draft.now, type))} websites={<BattleEntry on onChoose={() => {}} />}><CampaignEntry on={false} onChoose={() => change(asCampaign(draft.now))} /></TypeChooser></section>
            <section className="flex flex-col gap-2"><h2 className="text-section-title">Your website</h2>
              <SiteFields n={0} big needed={bare} site={b.own} address={d.address} reading={reading.includes("own")} onAddress={(address) => change({ address })} onName={(name) => edit((x) => ({ own: { ...x.own, name } }))} onDone={() => void read("own", d.address, b.own.at)} />
              {wrong("address") ? <Wrong text={wrong("address")} /> : <p className="text-meta text-fg-2">{bare ? "Buyers see names only, because one of the addresses would show whose website it is." : "Buyers see the name, or the address when there is none."} Nobody tells them which one is yours.</p>}
            </section>
            <section data-at="add" className="flex flex-col gap-2.5"><h2 className="text-section-title">Competitors</h2>
              <div className="flex flex-col gap-6 @min-[640px]/page:gap-2.5">{b.others.map((o, i) => <div key={o.key} className="flex flex-col gap-1">
                <SiteFields n={i + 1} needed={bare} site={o} address={o.address} reading={reading.includes(o.key)} onAddress={(address) => other(o.key, (x) => ({ ...x, address }))} onName={(name) => other(o.key, (x) => ({ ...x, name }))} onDone={() => void read(o.key, o.address, o.at)} onRemove={b.others.length > 1 ? () => edit((x) => ({ others: x.others.filter((y) => y.key !== o.key) })) : undefined} />
                <Wrong text={wrong(o.key)} /></div>)}</div>
              {b.others.length < MOST_OTHERS && <Button kind="ghost" size="small" icon="plus" className="-ml-2.5 self-start" onClick={() => edit((x) => ({ others: [...x.others, newSite()] }))}>Add another competitor</Button>}
              <p className="text-meta text-fg-2">{MANNERS}</p>
            </section>
            <section className="flex flex-col gap-2.5"><h2 className="text-section-title">What the buyer wants</h2>
              <div data-at="goal"><TextArea label="What the buyer wants" rows={3} maxLength={MOST_GOAL} placeholder="In one or two sentences, without naming a business" value={b.goal} onChange={(goal) => edit({ goal })} /></div>
              {(!b.goal.trim() || EXAMPLES.includes(b.goal)) && <div className="flex flex-col items-start gap-1.5"><p className="text-meta text-fg-2">Or start from one of these:</p>{EXAMPLES.map((x) => <button key={x} type="button" onClick={() => edit({ goal: x })} className="min-h-9 rounded-control border border-line-2 bg-surface px-3 py-1.5 text-left hover:border-line-3 hover:bg-surface-2">{x}</button>)}</div>}
              <div className="grid gap-3 @min-[640px]/page:grid-cols-2">
                <div data-at="budget"><Labelled title="Budget"><Field label="Budget" placeholder="Optional, such as under $40" maxLength={MOST_TERMS} value={b.budget} onChange={(budget) => edit({ budget })} /></Labelled></div>
                <div data-at="deadline"><Labelled title="Needed by"><Field label="Needed by" placeholder="Optional, such as Friday" maxLength={MOST_TERMS} value={b.deadline} onChange={(deadline) => edit({ deadline })} /></Labelled></div>
              </div>
              <p className="text-meta text-fg-2">{CANT_TELL}</p>
            </section>
          </>}
          {step === 2 && <>
            <StepHead step={2} name={NAMES[2]} text="The people who look for it. Each gets the list in an order of their own." />
            <Card title="Buyers">
              <div data-at="group"><Row title="Who buys" note="A battle uses one group."><Select label="Who buys" value={group.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={(id) => change({ set: id, sets: [] })} /></Row></div>
              <Pad><Glance set={group} /></Pad>
              {few ? <Row title="Number of buyers" note={`A battle needs at least ${BUYERS.least}. Choose a bigger group.`}><span className="text-fg-2">{plural(most, "person", "people")} in this group</span></Row>
                : <div data-at="count"><Row title="Number of buyers" note={count < 5 ? "Fewer than 5 choices show reasons, not shares." : `${BUYERS.least} to ${most}. More buyers show more reasons.`}>{(custom || !COUNTS.includes(count)) && <NumberField label="Number of buyers" min={BUYERS.least} max={most} value={count} onChange={(n) => change({ count: Math.round(n) })} onWrong={(count) => setOver((o) => ({ ...o, count }))} />}<Select label={custom || !COUNTS.includes(count) ? "How many" : "Number of buyers"} value={custom || !COUNTS.includes(count) ? CUSTOM : count} options={[...COUNTS.filter((n) => n <= most), CUSTOM]} title={(n) => (n === CUSTOM ? "Custom" : String(n))} onChange={(n) => { setCustom(n === CUSTOM); if (n !== CUSTOM) change({ count: n }); }} /></Row></div>}
            </Card>
            <Card title="Devices and language">
              <div data-at="devices"><Row title="Devices"><Select label="Devices" value={d.devices} options={ids<Devices>("devices")} title={devicesSaid} onChange={(devices) => change({ devices })} /></Row></div>
              <div data-at="language"><Row title="Think in their own language" note="Buyers who grew up with another language think in it, and get a website in it if it has one. Reports stay in English."><Switch label="Think in their own language" on={d.ownLanguage} onChange={(ownLanguage) => change({ ownLanguage })} /></Row></div>
            </Card>
          </>}
          {step === 3 && <>
            <StepHead step={3} text="Read it through, then start." />
            <Chosen lines={lines} onChange={open} />
            {mac && !asking && <div data-at="when"><Card title="Where" note={here && info?.carriesOn ? "If climbOS is closed, the battle waits up to 7 days for this Mac and goes on by itself." : undefined}>
              {able ? <Row title="Runs on" note={unheard ?? undefined}><Select label="Runs on" value={here ? "mac" : "cloud"} disabled={unheard !== null} options={["cloud", "mac"] as const} title={(p) => (p === "mac" ? "This Mac" : "climbOS servers")} onChange={(place) => change({ place })} /></Row> : <Row title={<span className="text-fg-2">Update climbOS to play battles on this Mac.</span>} />}
            </Card></div>}
            <Card title="Cost" note={!t ? undefined : t.pays === "key" ? "Your team’s own key pays, so no credits are taken." : t.pays === "climbos" ? "climbOS pays for this battle, so no credits are taken." : "A battle takes the credits it used, not the estimate."}>
              <Row title={`Estimate for ${plural(Math.max(2, sites), "website")}`} note={cost ? `At most ${mostSaid(cost.most, limit)}` : undefined}><span className="tabular-nums text-fg-2">{price}</span></Row>
              {pauses && <div className="px-4 py-2.5 text-meta text-amber">{pauses}</div>}
              <div data-at="limit"><Row title="Pause and ask at" note={raised ? `Higher than your usual ${limitSaid(usual)}, because buyers visit several websites` : undefined}><NumberField label="Credits to pause and ask at" min={100} max={50_000} value={Math.round(limit * 100)} onChange={(n) => change({ limit: Math.round(n) / 100 })} live onWrong={(limit) => setOver((o) => ({ ...o, limit }))} /><span className="text-fg-2">credits</span></Row></div>
            </Card>
          </>}
        </form>
      </div>
      <StepBar form={FORM} next={step < 3} price={price} warn={pauses !== null} limit={pauses ? `Likely to pause and ask at ${limitSaid(limit)}` : `Pauses and asks at ${limitSaid(limit)}`} reason={busy || error ? null : reason} onReason={() => reason?.step && open(reason.step, reason.at)} onBack={step > 1 ? () => open((step - 1) as Step) : undefined}
        state={(busy || error) && <StartState busy={busy} error={error} chat={false} doing="Looking at each address once, then starting" className="mb-3" />}
        start={<Button className="hill-go order-4 !h-11 min-w-0 !px-5 !text-[15px] @max-[768px]/page:flex-1 @min-[768px]/page:order-none" icon="play" aria-describedby={`${FORM}-why`} disabled={busy || !t || reasons.length > 0} onClick={() => void start()}>{busy ? "Starting…" : "Start battle"}</Button>} />
    </>
  );
}
/** The way to a battle as New test and the campaign show it, until one is chosen. */
export const ToBattle = ({ set }: { set: Change }) => <BattleEntry on={false} onChoose={() => set(asBattle(draft.now))} />;

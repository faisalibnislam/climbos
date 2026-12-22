"use client";
// The New test form for a whole campaign: an ad, the page it opens and the emails that follow, on one page with one group, one spending limit and one Start.
// Its parts are the drafts of an ad test and of a sequence test, so what was typed for those is here too, and stays when the person goes back to them.
import { hostOf, ids, title, webAddress, type Devices, type SubjectType } from "@climbos/engine";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { writingCost } from "@/lib/ad-limits";
import { CAMPAIGN_LINE, campaignCosts, campaignShares, FEW, LEAST_PEOPLE, limitWhy, MOST_LIMIT, SERVERS } from "@/lib/campaign-limits";
import { DOLLAR, money, plural } from "@/lib/format";
import { importedOf } from "@/lib/import";
import { emailsOf, moreWhy } from "@/lib/more-draft";
import { playsOn } from "@/lib/social-draft";
import { edited } from "@/lib/templates";
import { addFiles, removeFile, retryFile } from "@/lib/uploads";
import { Button, Card, cx, Field, Icon, Notice, NumberField, Pad, PageHeader, Row, Scroll, Segmented, Select, Switch } from "@/ui/kit";
import { draft, useApp, type Draft, type DraftSubject } from "./app";
import { AdForm, adWhy, StartState } from "./new-test-ad";
import { SeriesForm } from "./new-test-kinds";
import { Website, type FormProps } from "./new-test-parts";
import { SocialForm, socialWhy } from "./new-test-social";
import { afterStart, pickType, subjectStart, TypePicker } from "./new-test-types";
import { useSets } from "./sets";
import { noteStart } from "./start-note";
import { Glance } from "./visitors";

type AdType = "searchAd" | "socialAd";
type PartDraft = Draft & { subject: DraftSubject };
const ADS: { id: AdType; title: string }[] = [{ id: "searchAd", title: "Search ad" }, { id: "socialAd", title: "Social ad" }];
const COUNTS = [10, 15, 25, 50], CUSTOM = -1, WIDE = "max-w-[1120px]", DOING = "Checking the ad, the page and the emails. This can take half a minute.";

/** The draft with the campaign's form shown, and which kind of ad it has. */
export function asCampaign(d: Draft, ad: AdType = d.campaign?.ad ?? (d.type === "socialAd" ? "socialAd" : "searchAd")): Draft {
  return { ...pickType(d, ad), campaign: { limit: "", ...d.campaign, ad } };
}
/** One part of the campaign as its own form draws it: that type is the one shown, without what a campaign can't do. */
export const partOf = (d: Draft, type: AdType | "sequence"): PartDraft => ({ ...pickType(d, type), campaign: d.campaign, kind: "full", versions: undefined, landing: undefined, panel: undefined, translated: undefined, watch: undefined }) as PartDraft;
/** The draft after a change to one part. */
export const withPart = (d: Draft, type: AdType | "sequence", part: Partial<Draft>): Draft => ({ ...pickType(d, type), ...edited(part), campaign: d.campaign });
/** The form after the campaign started: its ad and its emails are cleared, and what was typed for other tests stays. */
export const afterCampaign = (d: Draft, ad: AdType): Draft => ({ ...afterStart(afterStart(d, "sequence"), ad), campaign: undefined });

/** Under the types: the way to a whole campaign. `why` says what stands in the way. */
export function CampaignEntry({ on, why, onChoose }: { on: boolean; why?: string | null; onChoose: () => void }) {
  return (
    <div className="flex flex-col gap-1.5 sm:pl-[92px]">
      <button type="button" aria-pressed={on} disabled={Boolean(why)} onClick={onChoose} className={cx("flex min-w-0 items-start gap-2.5 rounded-card border px-3 py-2 text-left transition-[border-color,background-color,box-shadow] duration-150 disabled:opacity-60", on ? "border-leaf bg-lime-soft/40 shadow-[0_0_0_1px_var(--leaf)]" : "border-line-2 bg-surface enabled:hover:border-line-3 enabled:hover:bg-surface-2")}>
        <Icon name="bullhorn" size={14} className={cx("mt-[3px]", on ? "text-sage" : "text-fg-2")} />
        <span className="min-w-0"><span className="block font-medium text-fg">Whole campaign</span><span className="block text-meta text-fg-2">An ad, the page it opens and the emails that follow, with the same people</span></span>
      </button>
      {why && <p className="text-meta text-fg-2">{why}</p>}
    </div>
  );
}
/** Why the entry waits where a test would play on this Mac or in a chat app. */
export const ELSEWHERE = { mac: `${SERVERS} Choose climbOS servers under When and where.`, chat: `${SERVERS} Choose climbOS as the AI under When and where.` };

const Part = ({ n, name, note, children }: { n: number; name: string; note?: string; children: React.ReactNode }) => (
  <section aria-labelledby={`campaign-${n}`} className="flex flex-col gap-5 border-t border-line pt-6">
    <div><h2 id={`campaign-${n}`} className="text-lg font-semibold leading-snug">{n}. {name}</h2>{note && <p className="mt-0.5 text-meta text-fg-2">{note}</p>}</div>
    {children}
  </section>
);
/** Dollars rounded to the cent, so a column of them adds up to its total. */
const cent = (n: number) => Math.round(n * 100) / 100;
type Price = { likely: number; most: number };
const CostRow = ({ id, name, note, price }: { id: string; name: string; note?: string; price: Price | null }) => (
  <div data-cost={id} data-likely={price?.likely.toFixed(2)} data-most={price?.most.toFixed(2)}><Row title={name} note={[price && `At most ${money(price.most * DOLLAR)}.`, note].filter(Boolean).join(" ")}><span className="tabular-nums text-fg-2">{price ? `About ${money(price.likely * DOLLAR)}` : "…"}</span></Row></div>
);

export function CampaignForm({ d, set }: { d: Draft; set: (part: Partial<Draft>) => void }) {
  const { team, me } = useApp(), router = useRouter(), { sets } = useSets(), { data: t } = useData("teams.get", { team }), { data: credit } = useData("credits.balance", { team }), { busy: working, error, setError, act } = useAct();
  // Still busy while the next page opens, so a second press can't start it twice.
  const [leaving, leave] = useTransition(), busy = working || leaving, [custom, setCustom] = useState(false);
  const c = d.campaign!, ad = partOf(d, c.ad), emails = partOf(d, "sequence"), social = c.ad === "socialAd";
  const change = (part: Partial<Draft>) => { setError(null); set(part); };
  const form = (type: AdType | "sequence", part: PartDraft): FormProps => ({
    d: part, set: (p) => change(withPart(draft.now, type, p)), remove: removeFile, retry: (key) => retryFile(team, key),
    // Files go to the type shown, so this part is the one shown first.
    add: (files, into) => { change(withPart(draft.now, type, {})); addFiles(team, files, into); },
  });
  const group = sets.find((s) => s.id === (d.sets[0] ?? d.set)) ?? sets[0]!, most = group.people.length, few = most < LEAST_PEOPLE, count = few ? most : Math.min(most, Math.max(LEAST_PEOPLE, d.count ?? t?.defaults.visitorCount ?? LEAST_PEOPLE)), plays = playsOn(ad);
  const opens = webAddress(ad.subject.fields?.finalUrl ?? ""), letters = emailsOf(emails.subject).length;

  // The limit counts credit, which costs half again. climbOS's own people see what Anthropic charges.
  const own = t !== undefined && t.pays !== "credit", rate = own || me.staff ? 1 : 1.5, limit = c.limit.trim() ? Number(c.limit.replace(/[$,\s]/g, "")) : NaN, noLimit = limitWhy(limit), size = { type: c.ad, people: count, emails: letters || undefined };
  const shared = t && !noLimit ? campaignShares(t, limit, size) : null, writing = t && (!shared || shared.model) ? writingCost(c.ad, t) / (t.pays === "credit" ? 1.5 : 1) : 0;
  const prices = t ? campaignCosts(t.use, size).map((x, n): Price => {
    const extra = n === 0 ? writing : 0, likely = cent((x.likely + extra) * rate), cap = shared ? shared.limits[n]! * (rate / (own ? 1 : 1.5)) + extra * rate : Infinity;
    // A part pauses and asks at its share, so it can't cost more than that without a yes.
    return { likely, most: Math.min(cent((x.most + extra) * rate), Math.floor(cap * 100 + 1e-6) / 100) };
  }) : null;
  const total = prices && { likely: cent(prices.reduce((a, p) => a + p.likely, 0)), most: cent(prices.reduce((a, p) => a + p.most, 0)) };
  const pauses = prices?.some((p) => p.likely > p.most) ? "With this limit the campaign is likely to pause and ask before it is done." : null;
  const usual = Math.min(MOST_LIMIT, Math.round(((t?.defaults.spendLimit ?? 20 * DOLLAR) / DOLLAR) * 3)), broke = credit !== undefined && !own && credit.balance <= 0;
  const why = d.place === "mac" ? SERVERS : adWhy(ad) ?? socialWhy(ad) ?? moreWhy(emails, count) ?? (few ? FEW : noLimit ?? (broke ? "The team has no credit." : null)), held = !t || why !== null;

  const start = () => act(async () => {
    const same = { mode: "motivation" as const, task: "", set: group.id, count, devices: plays.devices, ownLanguage: d.ownLanguage || undefined };
    const asked = { team, limit, page: { url: opens! }, ad: { ...subjectStart(ad), ...same }, emails: { ...subjectStart(emails), ...same } };
    // The same campaign keeps its key until it is known to have started, so pressing again after a lost answer finds it and pays for nothing.
    const body = JSON.stringify(asked), before = draft.now.campaign?.asked, key = before?.body === body ? before.key : crypto.randomUUID();
    if (draft.now.campaign) draft.now = { ...draft.now, campaign: { ...draft.now.campaign, asked: { body, key } } };
    const run = await call("tests.startCampaign", { ...asked, key }), next = `/app/compare/${run.pair}`;
    // The answer names the ad's own test. The emails' real numbers are asked for in a mailbox, not by where they came from.
    const from = importedOf(ad.subject);
    if (from) void call("origins.remember", { team, uuid: run.uuid, origin: from }).catch(() => undefined);
    draft.now = afterCampaign(draft.now, c.ad);
    refresh("runs.list", "projects.list");
    noteStart(run, next);
    leave(() => router.push(next));
  });
  const button = (big: boolean) => <Button kind="primary" size={big ? "large" : undefined} className={big ? "w-full" : "xl:hidden"} icon="play" disabled={busy || held} onClick={() => void start()}>{busy ? "Starting…" : "Start campaign"}</Button>;
  const state = (className: string) => <StartState busy={busy} error={error} chat={false} doing={DOING} className={className} />;
  return (
    <>
      <PageHeader width={WIDE} title="New test" subtitle="The same people, from the ad to the last email">{button(false)}</PageHeader>
      {(busy || error) && <div className="shrink-0 px-gutter pt-3 xl:hidden">{state(`mx-auto w-full ${WIDE}`)}</div>}
      {why && !busy && !error && <div className="shrink-0 px-gutter pt-3 xl:hidden"><p className={`mx-auto w-full text-right text-meta text-fg-2 ${WIDE}`}>{why}</p></div>}
      <Scroll width={WIDE}>
        <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_300px]">
          <form className="flex min-w-0 flex-col gap-7" onSubmit={(e) => { e.preventDefault(); if (!held && !busy) void start(); }}>
            {broke && <Notice tone="amber" text={me.staff ? "This team has no credit. Give it some in Admin, or choose that climbOS pays." : "This team has no credit left. Ask climbOS for more."}>{me.staff && <Link href="/app/admin" className="font-medium underline underline-offset-2">Open Admin</Link>}</Notice>}
            <section className="flex flex-col gap-2">
              <h2 className="text-section-title">What to test</h2>
              <TypePicker value={null} onChange={(type: SubjectType) => change(pickType(draft.now, type))} />
              <CampaignEntry on onChoose={() => {}} />
              <p>{CAMPAIGN_LINE}</p>
            </section>
            <Part n={1} name="The ad">
                <Segmented label="Kind of ad" value={c.ad} options={ADS} onChange={(kind) => change(asCampaign(draft.now, kind))} />
                {social ? <SocialForm key="socialAd" {...form("socialAd", ad)} /> : <AdForm key="searchAd" d={ad} set={form("searchAd", ad).set} landing={false} />}
            </Part>
            <Part n={2} name="The page it opens">
                <div className="rounded-card border border-line-2 bg-surface"><Row title={opens ? <span className="break-all">{opens.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span> : <span className="text-fg-2">Type the address the ad opens, above.</span>} note="Taken from the ad. Visitors look around like anyone else. They never submit a form or buy." /></div>
            </Part>
            <Part n={3} name="The emails that follow"><SeriesForm {...form("sequence", emails)} /></Part>
            <div className="flex flex-col gap-7 border-t border-line pt-6">
              <Website d={{ ...ad, campaign: undefined }} set={change} note={`The brand the ad and the emails are from.${social ? "" : " The ad’s address must be on this website."}`} />
              <Card title="People" note="The same people take part from the ad to the last email.">
                <Row title="Who takes part" note="A campaign uses one group."><Select label="Who takes part" value={group.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={(id) => change({ set: id, sets: [] })} /></Row>
                <Pad><Glance set={group} /></Pad>
                {few ? <Row title="Number of people" note={FEW}><span className="text-fg-2">{plural(most, "person", "people")} in this group</span></Row>
                  : <Row title="Number of people" note={`At least ${LEAST_PEOPLE}, so some reach the emails. Up to ${most} in this group.`}>{(custom || !COUNTS.includes(count)) && <NumberField label="Number of people" min={LEAST_PEOPLE} max={most} value={count} onChange={(n) => change({ count: Math.round(n) })} />}<Select label="Number of people" value={custom || !COUNTS.includes(count) ? CUSTOM : count} options={[...COUNTS.filter((n) => n <= most), CUSTOM]} title={(n) => (n === CUSTOM ? "Custom" : String(n))} onChange={(n) => { setCustom(n === CUSTOM); if (n !== CUSTOM) change({ count: n }); }} /></Row>}
                <Row title="Devices" note={plays.why}>{plays.why ? <span className="text-fg-2">{title("devices", plays.devices)}</span> : <Select label="Devices" value={d.devices} options={ids<Devices>("devices")} title={(id) => title("devices", id)} onChange={(devices) => change({ devices })} />}</Row>
                <Row title="Think in their own language" note="People who grew up with another language think in it. Reports stay in English."><Switch label="Think in their own language" on={d.ownLanguage} onChange={(ownLanguage) => change({ ownLanguage })} /></Row>
              </Card>
              <Card title="Cost" note={!t ? undefined : t.pays === "key" ? "Anthropic charges your own API key." : t.pays === "climbos" ? "climbOS pays for this campaign. This is what Anthropic charges for it." : me.staff ? "This is what Anthropic charges. The team’s credit pays 1.5 times as much, and the limit counts credit." : "Tests use your team’s credit. You pay for what they used, and nothing for a part nobody reached."}>
                <CostRow id="ad" name="The ad" price={prices?.[0] ?? null} />
                <CostRow id="page" name="The page" note="Less when fewer people click." price={prices?.[1] ?? null} />
                <CostRow id="emails" name="The emails" note="Less when fewer people sign up." price={prices?.[2] ?? null} />
                <CostRow id="all" name="All three" price={total} />
                {pauses && <div className="px-4 py-2.5 text-meta text-amber">{pauses}</div>}
                <Row title="Spending limit for all three" note={shared ? `The ad pauses and asks at $${shared.limits[0]!.toFixed(2)}, the page at $${shared.limits[1]!.toFixed(2)} and the emails at $${shared.limits[2]!.toFixed(2)}.` : c.limit.trim() ? noLimit : `Required. Three tests at your usual limit come to $${usual}.`}>
                  <Field label="Spending limit for all three, in dollars" inputMode="decimal" placeholder="$" maxLength={10} value={c.limit} onChange={(v) => { if (draft.now.campaign) change({ campaign: { ...draft.now.campaign, limit: v } }); }} className="!w-24 text-right tabular-nums" />
                </Row>
              </Card>
            </div>
          </form>
          <aside aria-label="Summary" className="sticky top-0 hidden flex-col gap-3 xl:flex">
            <div className="rounded-card border border-line-2 bg-surface">
              <div className="flex items-center gap-2.5 border-b border-line px-4 py-3"><Icon name="bullhorn" size={14} className="text-fg-2" /><span className="font-medium">Whole campaign</span></div>
              <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-3 text-meta">
                <dt className="text-fg-2">The ad</dt><dd>{social ? "Social ad" : "Search ad"}</dd>
                <dt className="text-fg-2">The page</dt><dd className={opens ? "truncate" : "text-fg-3"}>{opens ? `${hostOf(opens)}${new URL(opens).pathname.replace(/\/$/, "")}` : "Not chosen yet"}</dd>
                <dt className="text-fg-2">The emails</dt><dd className={letters ? undefined : "text-fg-3"}>{letters ? plural(letters, "email") : "Nothing added yet"}</dd>
                <dt className="text-fg-2">People</dt><dd>{count} from {group.name}</dd>
                <dt className="text-fg-2">Devices</dt><dd>{title("devices", plays.devices)}</dd>
              </dl>
              <div className="border-t border-line px-4 py-3">
                <p className="text-meta text-fg-2">Estimate for all three</p>
                <p className="text-[22px] font-semibold tabular-nums leading-tight">{total ? `About ${money(total.likely * DOLLAR)}` : "…"}</p>
                {total && <p className="mt-0.5 text-meta tabular-nums text-fg-2">At most {money(total.most * DOLLAR)}</p>}
                {pauses && <p className="mt-0.5 text-meta text-amber">{pauses}</p>}
              </div>
              <div className="border-t border-line p-3">{button(true)}{state("mt-2.5")}{why && !busy && <p className="mt-2 text-center text-meta text-fg-2">{why}</p>}</div>
            </div>
          </aside>
        </div>
      </Scroll>
    </>
  );
}

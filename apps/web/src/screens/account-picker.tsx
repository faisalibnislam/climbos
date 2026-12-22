"use client";
// The sheet that finds an ad or an email in a connected account: which connection, which ad account, then the list. New test takes from it, and a report asks how an ad did.
// It only looks. Whoever opens it says what happens with the one that is picked.
import { SERIES, type SubjectType } from "@climbos/engine";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { call, Problem, refresh, useData, type Answer } from "@/lib/call";
import { NAME, SOURCES, type Provider } from "@/lib/connect";
import { day } from "@/lib/format";
import type { Mail } from "@/lib/import";
import { Button, Check, Icon, Notice, Search, Segmented, Sheet, Tag, Waiting } from "@/ui/kit";
import { spends, useApp, type App } from "./app";

type Team = App["team"];
type Connected = Answer<"connections.list">[number];
type Box = "drafts" | "sent" | "received";
type Account = { id: string; name: string; via?: string };
/** What was picked. */
export type Choice = { connection: Connected["id"] } & ({ kind: "mail"; box: Box; mails: Mail[] } | { kind: "ad"; account: string; via?: string; ad: string } | { kind: "post"; page: string; post: string });
export type Accounts = { team: Team; provider: Provider; /** Those that still work. Empty when every one this person could use has ended. */ live: Connected[]; fake: boolean; canConnect: boolean };

/** The connections a type of test can be filled from, for this person: switched on, still working, and a mailbox only when it is theirs. Null when there never was one. */
export function useAccounts(type: SubjectType): Accounts | null {
  // A form drawn by itself, outside the app, belongs to no team.
  const app = useApp() as App | null, team = app?.team, provider = SOURCES[type], may = app !== null && provider !== undefined && spends(app.role);
  const { data: on } = useData("connections.on", may ? { team: team! } : null), { data: list } = useData("connections.list", may && on?.[provider] ? { team: team! } : null);
  const theirs = (list ?? []).filter((c) => c.provider === provider && (provider !== "gmail" || c.mine)), live = theirs.filter((c) => !c.ended);
  return may && on?.[provider] && theirs.length ? { team: team!, provider, live, fake: on.fake, canConnect: on.canConnect } : null;
}

/** What may work the next time. Any other refusal is about the one that was picked. */
const AGAIN = new Set(["offline", "slow_down", "server"]);
/** A failure as the screens say it. */
export const plainly = (e: unknown) => (e instanceof Problem ? e : new Problem("server", "Something went wrong. Try again."));
type Loaded<T> = { items: T[]; next?: string; busy: boolean; problem?: Problem; more: () => void; again: () => void };
/** A list asked for page by page. A new `key` starts over and drops what the last one was still waiting for; without one nothing is asked. */
function useList<T>(key: string | null, load: (page: string | undefined, signal: AbortSignal) => Promise<{ items: T[]; next?: string }>): Loaded<T> {
  type Seen = { key: string | null; items: T[]; next?: string; busy: boolean; problem?: Problem };
  const [seen, setSeen] = useState<Seen>({ key: null, items: [], busy: false }), work = useRef<AbortController | null>(null), asks = useRef(load);
  useEffect(() => { asks.current = load; });
  const ask = async (page: string | undefined, before: T[]) => {
    work.current?.abort();
    const mine = (work.current = new AbortController());
    setSeen({ key, items: before, next: page, busy: true });
    try { const got = await asks.current(page, mine.signal); if (!mine.signal.aborted) setSeen({ key, items: [...before, ...got.items], next: got.next, busy: false }); } catch (e) { if (!mine.signal.aborted) setSeen({ key, items: before, next: page, busy: false, problem: plainly(e) }); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- asked again only for another key
  useEffect(() => { if (key !== null) void ask(undefined, []); return () => work.current?.abort(); }, [key]);
  // Until the effect has run, an answer to another question isn't shown.
  const now: Omit<Seen, "key"> = seen.key === key ? seen : { items: [], busy: key !== null };
  return { ...now, more: () => void ask(now.next, now.items), again: () => void ask(now.next, now.items) };
}

/** Said where an account can't be asked any more. */
export const Ended = ({ canConnect }: { canConnect: boolean }) => (canConnect ? <Notice tone="amber" text="This account’s connection has ended."><Link href="/app/settings/accounts" className="shrink-0 font-medium underline underline-offset-2">Connect it again</Link></Notice> : <Notice tone="amber" text="This account’s connection has ended. An owner or admin can connect it again in Settings." />);
/** Why something couldn't be read, with the way on: try again, or connect again when the connection has ended. */
export function Trouble({ problem, again, canConnect }: { problem: Problem; again?: () => void; canConnect: boolean }) {
  if (problem.code !== "ended") return <Notice text={problem.message}>{again && <Button size="small" onClick={again}>Try again</Button>}</Notice>;
  return <Ended canConnect={canConnect} />;
}

const Rows = ({ label, children }: { label: string; children: React.ReactNode }) => <ul aria-label={label} className="divide-y divide-line rounded-card border border-line-2 bg-surface">{children}</ul>;
/** A row that leads on to the next step. */
const Step = ({ title, note, onClick }: { title: string; note?: string; onClick: () => void }) => (
  <li><button type="button" onClick={onClick} className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left outline-offset-[-2px] hover:bg-hover"><span className="min-w-0 flex-1"><span className="block break-words">{title}</span>{note && <span className="block break-words text-meta text-fg-2">{note}</span>}</span><Icon name="chevron-right" size={11} className="shrink-0 text-fg-3" /></button></li>
);
/** An ad or an email, and the button that takes it. */
const Item = ({ title, note, tag, button, onUse }: { title: string; note?: string; tag?: React.ReactNode; button: string; onUse: () => void }) => (
  <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5"><div className="min-w-0 flex-1 basis-40"><p dir="auto" className="break-words">{title}</p>{note && <p dir="auto" className="break-words text-meta text-fg-2">{note}</p>}</div>{tag}<Button size="small" aria-label={`${button}: ${title}`} onClick={onUse}>{button}</Button></li>
);
/** What stands under a list: the wait, what went wrong, More, or that there is nothing. */
function Under<T>({ list, wait, empty, canConnect }: { list: Loaded<T>; wait: string; empty: string; canConnect: boolean }) {
  if (list.busy) return <Waiting text={wait} />;
  if (list.problem) return <Trouble problem={list.problem} again={list.again} canConnect={canConnect} />;
  if (list.next) return <div className="flex flex-wrap items-center gap-3"><Button onClick={list.more}>More</Button>{!list.items.length && <p className="text-meta text-fg-2">None on this page. There are older ones.</p>}</div>;
  return list.items.length ? null : <p className="py-2 text-fg-2">{empty}</p>;
}
/** Where the person is, and the way back when there was a choice. */
const Where = ({ name, back, to = "Change account" }: { name: string; back?: () => void; to?: string }) => <div className="flex min-h-7 items-center justify-between gap-3"><p className="min-w-0 truncate text-meta text-fg-2">{name}</p>{back && <Button size="small" kind="ghost" onClick={back}>{to}</Button>}</div>;

const BOXES: { id: Box; title: string }[] = [{ id: "drafts", title: "Drafts" }, { id: "sent", title: "Sent" }, { id: "received", title: "Received" }];
const SEARCH = "Search received emails", FEWEST = 3, PAUSE = 400;
const MAIL_WAIT: Record<Box, string> = { drafts: "Asking Gmail for your drafts…", sent: "Asking Gmail for your sent emails…", received: "Searching the emails you received…" };
const MAIL_NONE: Record<Box, string> = { drafts: "No drafts in this mailbox.", sent: "No sent emails in this mailbox.", received: "No newsletters found. Only emails sent to a list are shown." };
type ListProps = { team: Team; connection: Connected["id"]; canConnect: boolean; use: (c: Choice) => void };

/** The mailbox's drafts, sent emails or received newsletters. A sequence ticks several. */
function Mails({ team, connection, canConnect, use, box, setBox, series, ticked, tick }: ListProps & { box: Box; setBox: (b: Box) => void; series: boolean; ticked: Mail[]; tick: (m: Mail) => void }) {
  const [typed, setTyped] = useState(""), [term, setTerm] = useState(""), enough = (term.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= FEWEST;
  useEffect(() => { const t = setTimeout(() => setTerm(typed.trim()), PAUSE); return () => clearTimeout(t); }, [typed]);
  const asks = box !== "received" || enough, list = useList<Mail>(asks ? `${connection} ${box} ${box === "received" ? term : ""}` : null, (page, signal) => call("gmail.list", { team, id: connection, box, ...(box === "received" ? { typed: term } : {}), ...(page ? { page } : {}) }, signal));
  return (
    <>
      <Segmented<Box> label="Which emails" value={box} options={BOXES} onChange={setBox} />
      {box === "received" && <div className="flex flex-col gap-1.5"><Search value={typed} onChange={setTyped} placeholder={SEARCH} /><p className="text-meta text-fg-2">Type a sender or a subject to search newsletters you received.</p></div>}
      {list.items.length > 0 && <Rows label="Emails">{list.items.map((m) => (series
        ? <li key={m.id} className="px-4 py-1.5"><Check label={m.subject} note={`${m.from} · ${day(m.at)}`} on={ticked.some((x) => x.id === m.id)} onChange={() => tick(m)} /></li>
        : <Item key={m.id} title={m.subject} note={`${m.from} · ${day(m.at)}`} button="Use this email" onUse={() => use({ connection, kind: "mail", box, mails: [m] })} />))}</Rows>}
      {asks && <Under list={list} wait={MAIL_WAIT[box]} empty={MAIL_NONE[box]} canConnect={canConnect} />}
      <p className="text-meta text-fg-2">Names written in an email’s text stay in it. A social network’s alert may hold someone’s message, so check it before you use it.</p>
    </>
  );
}

/** The cloud lists this many Google ads at most. */
const MOST_ADS = 200;
type Ad = { id: string; title: string; note?: string; paused: boolean; video?: boolean; campaign?: string };
/** The ads of one ad account. Google's come all at once, by campaign; Meta's a page at a time. */
function Ads({ team, connection, canConnect, use, provider, account }: ListProps & { provider: Provider; account: Account }) {
  const google = provider === "googleAds", at = { team, id: connection, account: account.id };
  const list = useList<Ad>(`${connection} ${account.id}`, async (after, signal) => {
    if (google) return { items: (await call("googleAds.ads", { ...at, ...(account.via ? { via: account.via } : {}) }, signal)).map((a) => ({ id: a.id, title: a.headline, note: a.group, paused: a.paused, campaign: a.campaign || "No campaign name" })) };
    const { items, next } = await call("meta.ads", { ...at, ...(after ? { after } : {}) }, signal);
    return { items: items.map((a) => ({ id: a.id, title: a.text || a.name, ...(a.text ? { note: a.name } : {}), paused: a.paused, video: a.video })), next };
  });
  const campaigns = [...new Set(list.items.map((a) => a.campaign))];
  return (
    <>
      {campaigns.map((c) => <section key={c ?? ""} className="flex flex-col gap-1.5">
        {c && <h3 className="break-words text-ui font-medium">{c}</h3>}
        <Rows label={c ?? "Ads"}>{list.items.filter((a) => a.campaign === c).map((a) => <Item key={a.id} title={a.title} note={a.note} tag={(a.video || a.paused) && <span className="flex gap-1.5">{a.video && <Tag text="Video" />}{a.paused && <Tag text="Paused" />}</span>} button="Use this ad" onUse={() => use({ connection, kind: "ad", account: account.id, ...(account.via ? { via: account.via } : {}), ad: a.id })} />)}</Rows>
      </section>)}
      <Under list={list} wait={google ? "Asking Google Ads for this account’s ads…" : "Asking Meta for this account’s ads…"} empty={google ? "No search ads in this account." : "No ads in this account."} canConnect={canConnect} />
      {google && list.items.length >= MOST_ADS && <p className="text-meta text-fg-2">The first {MOST_ADS} ads are shown.</p>}
    </>
  );
}

type Page = { id: string; name: string };
/** A Page's own posts, newest first as Meta lists them. Never who wrote under them. */
function Posts({ team, connection, canConnect, use, page }: ListProps & { page: Page }) {
  const list = useList<{ id: string; text: string; at: number }>(`${connection} ${page.id}`, (after, signal) => call("meta.posts", { team, id: connection, page: page.id, ...(after ? { after } : {}) }, signal));
  return (
    <>
      {list.items.length > 0 && <Rows label="Posts">{list.items.map((p) => <Item key={p.id} title={p.text || "Post without words"} note={day(p.at)} button="Use this post" onUse={() => use({ connection, kind: "post", page: page.id, post: p.id })} />)}</Rows>}
      <Under list={list} wait="Asking Meta for this Page’s posts…" empty="No posts on this Page." canConnect={canConnect} />
    </>
  );
}
type From = "ads" | "posts";
const FROM: { id: From; title: string }[] = [{ id: "ads", title: "Ads" }, { id: "posts", title: "Page posts" }];

/**
 * The sheet. `take` does the work with what was picked and says what it waits for; the list stays behind it, so a refusal leaves the person where they were.
 * Closing the sheet stops the work: `signal` is aborted then, and nothing it answers later may change anything.
 */
export function AccountPicker({ type, accounts, room, take, onClose }: { type: SubjectType; accounts: Accounts; /** How many more emails a sequence has room for. */ room?: number; take: (c: Choice, say: (doing: string) => void, signal: AbortSignal) => Promise<void>; onClose: () => void }) {
  const { team, provider, live, canConnect } = accounts, name = NAME[provider], series = type === "sequence", mailbox = provider === "gmail";
  const [picked, setPicked] = useState<Connected["id"] | null>(null), connection = live.length === 1 ? live[0]! : live.find((c) => c.id === picked), [chosen, setChosen] = useState<Account | null>(null);
  const [box, setBoxed] = useState<Box>("drafts"), [ticked, setTicked] = useState<Mail[]>([]), setBox = (b: Box) => { setBoxed(b); setTicked([]); };
  const [doing, setDoing] = useState<string | null>(null), [problem, setProblem] = useState<Problem | null>(null), last = useRef<Choice | null>(null), work = useRef<AbortController | null>(null), body = useRef<HTMLDivElement>(null);
  useEffect(() => () => work.current?.abort(), []);
  const ads = useList<Account>(connection && !mailbox ? connection.id : null, async (_, signal) => ({ items: provider === "googleAds" ? await call("googleAds.accounts", { team, id: connection!.id }, signal) : await call("meta.accounts", { team, id: connection!.id }, signal) }));
  // Only a post can be filled from a Page. A connection made without the Page permissions says so, before anything is sent to Meta, and gets no tab.
  const asksPages = connection !== undefined && provider === "meta" && type === "socialPost" && (connection as { posts?: boolean }).posts !== false;
  const pages = useList<Page>(asksPages ? connection.id : null, async (_, signal) => ({ items: await call("meta.pages", { team, id: connection!.id }, signal) }));
  const hasPosts = asksPages && !pages.busy && pages.problem?.code !== "no_posts", [from, setFrom] = useState<From>("ads"), posting = hasPosts && from === "posts";
  const [onPage, setOnPage] = useState<Page | null>(null), page = onPage ?? (pages.items.length === 1 ? pages.items[0]! : null);
  const account = chosen ?? (ads.items.length === 1 ? ads.items[0]! : null);

  const use = async (c: Choice) => {
    const mine = (work.current = new AbortController());
    last.current = c; setProblem(null); setDoing(c.kind === "mail" ? (c.mails.length > 1 ? `Reading ${c.mails.length} emails…` : "Reading the email…") : c.kind === "post" ? "Reading the post…" : "Reading the ad…");
    try { await take(c, (d) => { if (!mine.signal.aborted) setDoing(d); }, mine.signal); } catch (e) { if (!mine.signal.aborted) { setProblem(plainly(e)); body.current?.scrollIntoView?.({ block: "start" }); } } finally { if (!mine.signal.aborted) setDoing(null); }
  };
  const go = (to: () => void) => { setProblem(null); to(); };
  const close = () => { work.current?.abort(); if (problem?.code === "ended" || ads.problem?.code === "ended" || pages.problem?.code === "ended") refresh("connections.list"); onClose(); };
  const other = connection && live.length > 1 ? () => go(() => { setPicked(null); setFrom("ads"); setOnPage(null); setChosen(null); }) : undefined;
  const back = posting ? (onPage ? () => go(() => setOnPage(null)) : other) : chosen ? () => go(() => setChosen(null)) : other, at = posting ? page : mailbox ? null : account;
  // Newest first is how a mailbox lists them; a sequence is sent the other way round.
  const n = ticked.length, right = n >= SERIES.least && n <= SERIES.most, useAll = () => void use({ connection: connection!.id, kind: "mail", box, mails: [...ticked].sort((a, b) => a.at - b.at) });
  const props = { team, canConnect, use: (c: Choice) => void use(c) };
  return (
    // The sheet stands inside the page's own form as far as React can tell, so Enter in it must not start the test.
    <div className="contents" onSubmit={(e) => e.stopPropagation()}>
      <Sheet open title={`From ${name}`} width="max-w-[600px]" onClose={close} footer={<><Button onClick={close}>Cancel</Button>{series && connection && <Button kind="primary" disabled={!right || doing !== null} onClick={useAll}>{n ? `Use these ${n} emails` : "Use these emails"}</Button>}</>}>
        <div ref={body} className="flex flex-col gap-3">
          {accounts.fake && <div><Tag tone="amber" text="Pretend accounts" /></div>}
          {doing !== null && <Waiting now text={doing} />}
          {problem && <Trouble problem={problem} canConnect={canConnect} again={last.current && AGAIN.has(problem.code) ? () => void use(last.current!) : undefined} />}
          {/* Kept while something is read, so what was found, ticked and scrolled to is still there after a refusal. */}
          <div className={doing !== null ? "hidden" : "flex flex-col gap-3"}>
            {!live.length ? <Ended canConnect={canConnect} /> : !connection ? <><p>Which account?</p><Rows label="Accounts">{live.map((c) => <Step key={c.id} title={c.label} note={`Connected by ${c.by}`} onClick={() => go(() => setPicked(c.id))} />)}</Rows></> : <>
              {hasPosts && <Segmented<From> label="What to use" value={from} options={FROM} onChange={(f) => go(() => setFrom(f))} />}
              <Where name={at ? `${at.name} · ${connection.label}` : connection.label} back={back} to={posting && onPage ? "Change Page" : undefined} />
              {mailbox ? <>
                {series && <p>Tick {SERIES.least} to {SERIES.most} emails. They are added oldest first.</p>}
                {series && room !== undefined && room < SERIES.most && n > room && <Notice tone="amber" text={room ? `This sequence has room for ${room} more.` : "This sequence is full. Remove an email first."} />}
                <Mails key={connection.id} {...props} connection={connection.id} box={box} setBox={setBox} series={series} ticked={ticked} tick={(m) => setTicked((all) => (all.some((x) => x.id === m.id) ? all.filter((x) => x.id !== m.id) : [...all, m]))} />
              </> : posting ? (page ? <Posts key={page.id} {...props} connection={connection.id} page={page} /> : <>
                {pages.items.length > 0 && <><p>Which Page?</p><Rows label="Pages">{pages.items.map((p) => <Step key={p.id} title={p.name} onClick={() => go(() => setOnPage(p))} />)}</Rows></>}
                <Under list={pages} wait="Asking Meta for your Pages…" empty="This connection has no Pages." canConnect={canConnect} />
              </>) : account ? <Ads key={account.id} {...props} connection={connection.id} provider={provider} account={account} /> : <>
                {ads.items.length > 0 && <><p>Which ad account?</p><Rows label="Ad accounts">{ads.items.map((a) => <Step key={a.id} title={a.name} note={a.id} onClick={() => go(() => setChosen(a))} />)}</Rows></>}
                <Under list={ads} wait={`Asking ${name} for your ad accounts…`} empty={`This connection has no ${provider === "googleAds" ? "Google Ads" : "Meta ad"} accounts.`} canConnect={canConnect} />
              </>}
            </>}
          </div>
        </div>
      </Sheet>
    </div>
  );
}

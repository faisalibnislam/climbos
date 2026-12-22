"use client";
// Settings → Accounts: the Gmail, Google Ads and Meta accounts a team connected, for climbOS to read.
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { connectOnMac, forget, useConnecting, useEnded, useForgetOnLeaving } from "@/lib/connecting";
import { homeOf, MOST, NAME, PROBLEMS, READS_WHAT, REMOVE_AT, type Provider } from "@/lib/connect";
import { day } from "@/lib/format";
import { useMac, useMacInfo } from "@/lib/mac";
import { Button, Card, Check, Confirm, Copy, Icon, Notice, Pad, Row, Tag, textLink, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";

type Linked = Answer<"connections.list">[number];
type On = Answer<"connections.on">;
const ALL = Object.keys(NAME) as Provider[];
const SUBTITLE: Record<Provider, string> = { gmail: "Test emails from your mailbox", googleAds: "Test the search ads you run", meta: "Test the social ads you run" };
const dayAndMonth = (at: number) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" }).format(new Date(at));

/** The kinds of account to show: those that are on, and those that are off but still connected, so they can be disconnected. Undefined until known. */
export function useAccounts() {
  const { team, role } = useApp(), asks = spends(role) ? { team } : null, { data: on, error: a } = useData("connections.on", asks), { data: rows, error: b } = useData("connections.list", asks);
  return { may: asks !== null, on, rows, error: a ?? b, shown: on && rows ? ALL.filter((p) => on[p] || rows.some((r) => r.provider === p)) : undefined };
}
/** climbOS asks Meta for more time every day of the last week. When that hasn’t worked for two days, a person has to. */
const SOON = 5 * 86_400_000;
/** A problem climbOS has a sentence for. An address can't put other words on the page. */
export const problemIn = (q: { get: (name: string) => string | null }) => { const code = q.get("problem") ?? ""; return Object.hasOwn(PROBLEMS, code) ? PROBLEMS[code]! : null; };

const RemoveThere = ({ provider }: { provider: Provider }) => <a href={REMOVE_AT[provider].url} target="_blank" rel="noreferrer" className={textLink}>{REMOVE_AT[provider].where}</a>;

/** How connecting ended: what the Mac app's window came back with, or what the address says. */
export function useCameBack() { const q = useSearchParams(); return useEnded() ?? q; }

export function Connections() {
  const { me, team } = useApp(), { may, on, rows, shown, error } = useAccounts(), q = useCameBack(), late = useEnded() !== null, mac = useMac(), info = useMacInfo();
  // What the address said is over once the person does something here.
  const [acted, setActed] = useState(false), moved = acted && !late, [gone, setGone] = useState<Linked | null>(null);
  const came = q.get("connected") ?? "", back = !moved && Object.hasOwn(NAME, came) ? (came as Provider) : null, to = q.get("team"), here = !to || to === team, problem = moved ? null : problemIn(q);
  useForgetOnLeaving();
  // The team they had open may have changed while they were at the provider.
  const other = back && !here ? me.teams.find((t) => t.id === to) : undefined, { data: theirs } = useData("connections.list", other ? { team: other.id } : null);
  if (!may) return null;
  if (!on || !rows || !shown) return error ? <Notice text={error.message} /> : <Waiting text="Opening your accounts…" />;
  const connected = back && here && rows.some((r) => r.provider === back && !r.ended), some = ALL.some((p) => on[p]);
  if (!shown.length && !problem && !gone) return null;
  const old = mac && info !== undefined && !info?.connect, ready = !mac || info?.connect === true;
  return (
    <>
      {problem && <Notice text={problem} tone={["cancelled", "session"].includes(q.get("problem") ?? "") ? "amber" : "red"} />}
      {connected && <Notice tone="sage" text={`${NAME[back]} is connected.`} />}
      {back && other && theirs?.some((r) => r.provider === back && !r.ended) && <Notice tone="sage" text={`${NAME[back]} is connected in ${other.name}, the team you started from. Switch to it to see the account.`} />}
      {gone && <div className="flex flex-col gap-2"><Notice tone="sage" text={gone.ended ? `climbOS has forgotten ${gone.label}.` : `climbOS has stopped using ${gone.label}, and asks ${homeOf(gone.provider)} to end its access.`} /><p className="text-meta text-fg-2">To be sure, remove climbOS in <RemoveThere provider={gone.provider} />.</p></div>}
      {some && !on.canConnect && <p className="text-fg-2">An owner or admin connects accounts.</p>}
      {some && on.canConnect && old && <Card><Row title="Open climbOS in your browser to connect an account. It then works here too."><Copy text={`${location.origin}/app/settings/accounts`} label="Copy address" /></Row></Card>}
      {shown.map((p) => <Account key={p} provider={p} on={on} rows={rows.filter((r) => r.provider === p)} ready={ready} offer={!old} onMove={() => { setActed(true); forget(); setGone(null); }} onGone={setGone} />)}
    </>
  );
}

function Account({ provider, on, rows, ready, offer, onMove, onGone }: { provider: Provider; on: On; rows: Linked[]; /** The page knows how to open the provider's page. */ ready: boolean; /** False in a Mac app that can't. */ offer: boolean; onMove: () => void; onGone: (r: Linked) => void }) {
  const { team } = useApp(), mac = useMac(), { busy, error, act } = useAct(), home = homeOf(provider), can = on[provider] && on.canConnect, connects = can && offer, waiting = useConnecting();
  const [ticked, setTicked] = useState<boolean | null>(null), [doing, setDoing] = useState(""), [leaving, setLeaving] = useState(false), [asks, setAsks] = useState<Linked | null>(null), working = rows.filter((r) => !r.ended).length, full = working >= MOST;
  // Connecting again replaces what was allowed before, so Page posts stay in unless the person takes them out.
  const posts = ticked ?? rows.some((r) => r.posts);
  // Shown again from the browser's memory after Back.
  useEffect(() => { const again = () => setLeaving(false); addEventListener("pageshow", again); return () => removeEventListener("pageshow", again); }, []);
  const connect = (withPosts: boolean) => {
    if (!waiting) onMove();
    setDoing(`Opening ${home}…`);
    void act(async () => {
      const begin = async () => (await call("connections.begin", { team, provider, ...(mac ? { mac: true } : {}), ...(provider === "meta" && withPosts ? { posts: true } : {}) })).url;
      if (mac) return connectOnMac(provider, begin);
      const url = await begin(); setLeaving(true); location.assign(url);
    });
  };
  // While the Mac app's window is open, Connect brings it forward.
  const still = busy || leaving, held = waiting ? !waiting.url : still;
  const disconnect = (r: Linked) => {
    onMove(); setDoing(`Disconnecting ${r.label}…`);
    void act(async () => { await call("connections.remove", { team, id: r.id }); onGone(r); refresh("connections.list", "teams.history"); });
  };
  /** Why an account needs someone, and whether connecting it again is what helps. */
  const about = (r: Linked): { tone: "red" | "amber"; text: string; again: boolean } | null => {
    if (r.ended) {
      const when = dayAndMonth(r.ended.at), why = r.ended.why === "expired" ? `${home}’s permission ran out on ${when}.` : `${home} ended this connection on ${when}.`;
      return { tone: "red", text: `${why}${!on[provider] ? "" : !can ? " An owner or admin can connect it again." : full ? " Disconnect another before you connect it again." : connects ? "" : " Connect it again."}`, again: connects && !full };
    }
    if (r.endsAt === undefined || r.endsAt > Date.now() + SOON) return null;
    return { tone: "amber", text: `Ends ${dayAndMonth(r.endsAt)}.${!on[provider] ? "" : can ? " Connect it again to keep it." : " An owner or admin can connect it again to keep it."}`, again: connects };
  };
  return (
    <Card title={NAME[provider]} action={on.fake && <Tag text="Pretend accounts" tone="amber" />} note={<>You can also remove climbOS yourself in <RemoveThere provider={provider} />.</>}>
      <Row title={on[provider] ? SUBTITLE[provider] : "Switched off. You can disconnect it."} note={can && full && `${working} accounts are connected, which is the most. For a new one, disconnect one first. Connecting one of these again is fine.`}>{connects && <Button kind={rows.length ? "secondary" : "primary"} aria-label={`Connect ${NAME[provider]}`} disabled={!ready || held} onClick={() => connect(posts)}>Connect</Button>}</Row>
      {waiting ? waiting.provider === provider && <Pad><Waiting text={waiting.doing} /></Pad> : still && <Pad><Waiting text={doing} /></Pad>}
      {waiting?.said?.provider === provider && <Pad><Notice tone="amber" text={waiting.said.text} /></Pad>}
      {error && <Pad><Notice text={error} /></Pad>}
      {rows.map((r) => {
        const needs = about(r);
        return (
          <div key={r.id}>
            <Row title={r.label} note={`Connected by ${r.mine ? "you" : r.by}, ${day(r.connectedAt)}${r.endsAt !== undefined && !needs ? `. Ends ${dayAndMonth(r.endsAt)}.` : ""}`}>{r.canRemove && <Button aria-label={`Disconnect ${r.label}`} disabled={still || waiting !== null} onClick={() => setAsks(r)}>Disconnect</Button>}</Row>
            {needs && <div className="px-4 pb-3"><Notice tone={needs.tone} text={needs.text}>{needs.again && <Button className="-my-1.5" aria-label={`Connect ${r.label} again`} disabled={!ready || held} onClick={() => connect(ticked ?? r.posts)}>Connect again</Button>}</Notice></div>}
          </div>
        );
      })}
      {on[provider] && (
        <Pad className="flex flex-col gap-3">
          <div><p className="mb-1.5 text-meta text-fg-2">What climbOS reads</p><ul className="flex flex-col gap-1.5">{READS_WHAT[provider].reads.map((line) => <li key={line} className="flex gap-2.5"><Icon name="check" size={13} className="mt-0.5 text-sage" />{line}</li>)}</ul></div>
          <p className="flex gap-2.5 text-fg-2"><Icon name="lock" size={13} className="mt-0.5" />{READS_WHAT[provider].never}</p>
          {provider === "meta" && connects && <Check label="Page posts too" note="Also reads your Pages’ posts and their numbers." on={posts} onChange={setTicked} />}
        </Pad>
      )}
      {asks && <Disconnect row={asks} onClose={() => setAsks(null)} onGo={() => disconnect(asks)} />}
    </Card>
  );
}

/** Asks before an account is disconnected. climbOS is answered before the provider is asked, so this promises only what climbOS does. */
export function Disconnect({ row: r, onClose, onGo }: { row: Linked; onClose: () => void; onGo: () => void }) {
  const home = homeOf(r.provider), { where } = REMOVE_AT[r.provider];
  const text = r.ended ? "climbOS forgets it." : [
    `climbOS forgets it and tells ${home} to end its access.`,
    r.shares.length > 0 && `${home} ends ${r.shares.map((p) => NAME[p]).join(" and ")} for this account at the same time.`,
    // The cloud says only what this team loses. Said every time, this gives nothing away about other teams.
    "If another team connected this account, it ends there too.",
  ].filter(Boolean).join(" ");
  return <Confirm open title={`Disconnect ${r.label}?`} text={`${text} You can also remove climbOS yourself in ${where}.`} actions={[{ title: "Disconnect", danger: true, onClick: onGo }]} onClose={onClose} />;
}

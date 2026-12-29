"use client";
// Site access: where a team puts the key that whoever runs their website made for climbOS. Once it is kept nobody sees it again, only that it is there and when it ends.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Run } from "@climbos/engine";
import { AGENT, readPasted } from "@climbos/cloud/pass-rules";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day } from "@/lib/format";
import { bare } from "@/lib/website";
import { Button, Confirm, Copy, Field, Notice, PANEL, Row, Segmented, Select, Sheet, Waiting, inlineLink } from "@/ui/kit";
import { manages, useApp } from "./app";

export type Pass = NonNullable<Answer<"passes.get">>;
type Runs = "shopify" | "firewall";
/** What the link of a failed test knows already. */
export type AccessStart = { runs?: Runs; at?: string };
/** The way to a website's access, from a test of its project that it kept out. */
export const accessHref = (project: string, r: NonNullable<Run["refused"]>) => `/app/projects/${encodeURIComponent(bare(project))}?access=${r.shop ? "shopify" : "firewall"}&at=${encodeURIComponent(r.host)}`;
export const startOf = (q: { get(name: string): string | null }): AccessStart | null => { const as = q.get("access"), at = q.get("at"); return as === null ? null : { ...(as === "shopify" || as === "firewall" ? { runs: as } : {}), ...(at ? { at } : {}) }; };

const WEEK = 7 * 24 * 60 * 60_000;
/** What to say about a key on the website's page: that it ends within a week, or has ended. */
export function endingSoon(pass: Pick<Pass, "at" | "endsAt"> | null | undefined, now = Date.now()): string | null {
  if (!pass?.endsAt || pass.endsAt > now + WEEK) return null;
  return pass.endsAt > now ? `climbOS’s access to ${pass.at} ends on ${day(pass.endsAt)}. Make a new signature in Shopify before then.` : `climbOS’s access to ${pass.at} ended on ${day(pass.endsAt)}. Tests may not get in until there is a new one.`;
}
/** Why a website's own test ended at its door, in a sentence. */
export const refusedWords = (r: NonNullable<Run["refused"]>): string => !r.key ? `${r.host} kept climbOS out with a check for robots, so nobody could visit.`
  : r.key === r.host ? `${r.host} still kept climbOS out, although the access set up for it was sent. It may have ended or not match.` : `The visit ended up on ${r.host}, but the access set up is for ${r.key}, so nobody could visit.`;

const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className={inlineLink}>{children}</a>;
const Steps = ({ of }: { of: ReactNode[] }) => <ol className="flex flex-col gap-2.5">{of.map((s, n) => <li key={n} className="flex gap-2.5"><span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-lime-soft text-meta font-medium text-sage tabular-nums">{n + 1}</span><div className="min-w-0 flex-1 break-words">{s}</div></li>)}</ol>;
const B = ({ children }: { children: ReactNode }) => <strong className="font-medium">{children}</strong>;

export function SiteAccess({ host, start = {}, onClose }: { host: string; start?: AccessStart; onClose: () => void }) {
  const { team, role } = useApp(), { data: pass, error } = useData("passes.get", { team, host }), can = manages(role), [anew, setAnew] = useState(false), [made, setMade] = useState<{ name: string; value: string; at: string } | null>(null);
  const title = `Site access for ${host}`, close = <Button onClick={onClose}>{can ? "Close" : "Done"}</Button>;
  if (made) return <Made host={host} made={made} onClose={onClose} onDone={() => setMade(null)} />;
  if (error || pass === undefined) return <Sheet open title={title} onClose={onClose} footer={close}>{error ? <Notice text={error.message} /> : <Waiting text="Looking up the access" />}</Sheet>;
  if (pass && !anew) return <Kept host={host} pass={pass} can={can} onAnew={() => setAnew(true)} onClose={onClose} />;
  if (!can) return <Sheet open title={title} onClose={onClose} footer={close}><p className="text-fg-2">Some websites show climbOS a check for robots. Whoever runs this one can make a key that lets climbOS in. An owner or admin of your team sets it up here.</p></Sheet>;
  return <SetUp host={host} start={pass ? { runs: pass.kind === "shopify" ? "shopify" : "firewall", at: pass.at, ...start } : start} onClose={onClose} onSaved={() => { setAnew(false); refresh("passes.get"); }} onMade={(m) => { setAnew(false); setMade(m); refresh("passes.get"); }} />;
}

/** Opens the front page once, and says whether it let climbOS in. */
function useCheck(host: string) {
  const { team } = useApp(), { busy, error, act } = useAct(), [found, setFound] = useState<Answer<"passes.check"> | null>(null);
  return { busy, found, error, check: () => void act(async () => { setFound(null); setFound(await call("passes.check", { team, host })); refresh("passes.get"); }) };
}
function Checked({ of: { busy, found, error }, at }: { of: ReturnType<typeof useCheck>; at: string }) {
  // The button stays below the steps, so what it is doing is brought into view.
  const here = useRef<HTMLDivElement>(null), any = busy || error || found;
  useEffect(() => { if (any) here.current?.scrollIntoView?.({ block: "nearest" }); }, [any]);
  return any ? <div ref={here}>{busy ? <Waiting now text={`Opening ${at}`} /> : error ? <Notice text={error} /> : <Notice tone={found!.got ? "sage" : "amber"} text={found!.got ? `${at} let climbOS in.` : found!.why ?? `${at} didn’t let climbOS in.`} />}</div> : null;
}

function Kept({ host, pass, can, onAnew, onClose }: { host: string; pass: Pass; can: boolean; onAnew: () => void; onClose: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), check = useCheck(host), [asks, setAsks] = useState(false), over = pass.endsAt !== null && pass.endsAt <= Date.now();
  const tried = pass.tried && `${pass.tried.got ? "It let climbOS in" : "It didn’t let climbOS in"} on ${day(pass.tried.at)}`;
  return (
    <>
      <Sheet open title={`Site access for ${host}`} onClose={onClose} footer={<><Button onClick={onClose}>Close</Button>{can && <Button kind="primary" disabled={check.busy || busy} onClick={check.check}>Check it now</Button>}</>}>
        <div className="flex flex-col gap-4">
          <div className="divide-y divide-line-2 overflow-hidden rounded-card border border-line-2">
            <Row title={<><B>{pass.kind === "shopify" ? "Signature from Shopify" : "Key for your firewall"}</B> for {pass.at}</>} note={`Set ${pass.by ? `by ${pass.by} ` : ""}on ${day(pass.savedAt)}${pass.endsAt === null ? "" : `. ${over ? "Ended" : "Ends"} on ${day(pass.endsAt)}`}`} />
            <Row title="Last check" note={tried || "Not checked yet"} />
          </div>
          <Checked of={check} at={pass.at} />
          {error && <Notice text={error} />}
          <p className="text-meta text-fg-2">climbOS sends it to {pass.at} only, for your team’s own tests and page reviews. Nobody can read it here.</p>
          {can && <div className="flex flex-wrap gap-2"><Button disabled={busy || check.busy} onClick={onAnew}>Set up a new one</Button><Button disabled={busy || check.busy} onClick={() => setAsks(true)}>Remove…</Button></div>}
        </div>
      </Sheet>
      <Confirm open={asks} title={`Remove the access to ${pass.at}?`} text="climbOS forgets the key. Tests may not get in after that." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("passes.remove", { team, host }); refresh("passes.get"); }) }]} onClose={() => setAsks(false)} />
    </>
  );
}

function SetUp({ host, start, onClose, onSaved, onMade }: { host: string; start: AccessStart; onClose: () => void; onSaved: () => void; onMade: (m: { name: string; value: string; at: string }) => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [runs, setRuns] = useState<Runs>(start.runs ?? "shopify"), places = [host, `www.${host}`], [at, setAt] = useState(start.at && places.includes(start.at) ? start.at : host), [v, setV] = useState({ input: "", signature: "", agent: AGENT });
  const shop = runs === "shopify", ready = v.input.trim() !== "" && v.signature.trim() !== "";
  // All three values pasted at once, or one of them into another's field, end up where they belong.
  const paste = (e: React.ClipboardEvent) => { const got = readPasted(e.clipboardData.getData("text")); if (Object.keys(got).length) { e.preventDefault(); setV((x) => ({ ...x, ...got })); } };
  const save = () => void act(async () => {
    if (shop) { await call("passes.setShopify", { team, host, at, ...v }); onSaved(); } else onMade({ ...(await call("passes.make", { team, host, at })), at });
  });
  const field = (key: keyof typeof v, label: string, hint: string) => <label className="flex flex-col gap-1"><span className="font-medium">{label}</span><Field label={label} value={v[key]} placeholder={hint} spellCheck={false} autoCapitalize="none" onPaste={paste} onChange={(x) => setV((y) => ({ ...y, [key]: x }))} /></label>;
  return (
    <Sheet open title={`Site access for ${host}`} width="max-w-[600px]" onClose={onClose} onSubmit={() => { if (!busy && (!shop || ready)) save(); }}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || (shop && !ready)}>{busy ? (shop ? "Saving…" : "Making it…") : shop ? "Save" : "Make the key"}</Button></>}>
      <div className="flex flex-col gap-5">
        <p className="text-fg-2">For whoever runs this website: make a key that lets climbOS in past the check for robots.</p>
        <div className="flex flex-col gap-1.5"><span className="font-medium">The website runs on</span><Segmented label="The website runs on" value={runs} options={[{ id: "shopify", title: "Shopify" }, { id: "firewall", title: "Something else" }]} onChange={setRuns} /></div>
        <div className="flex flex-col gap-1.5"><span className="font-medium">Address</span><Select label="Address" value={at} options={places} title={(p) => p} onChange={setAt} className="w-full" /><p className="text-meta text-fg-2">The one your visitors end up on. A key works for one address.</p></div>
        {shop ? <>
          <Steps of={[<>In your Shopify admin, open <B>Online Store</B>, then <B>Preferences</B>, and find <B>Crawler access</B>.</>, <>Press <B>Create signature</B>. Name it, choose <B>{at}</B> as the domain and 90 days, the longest there is.</>, <>Copy the three values and paste them here, one by one or all together.</>]} />
          <div className="flex flex-col gap-3">{field("input", "Signature-Input", "sig1=(…);created=…")}{field("signature", "Signature", "sig1=:…:")}{field("agent", "Signature-Agent", AGENT)}</div>
          <p className="text-meta text-fg-2">See <Out href="https://help.shopify.com/en/manual/promoting-marketing/seo/crawling-your-store">Shopify’s own guide</Out>. A checkout on another address isn’t covered.</p>
        </> : <p>climbOS makes up a key and shows it once. You put it in a rule of your firewall, such as Cloudflare’s or Vercel’s, that lets in whoever sends it. The steps come next.</p>}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

type Wall = "cloudflare" | "vercel" | "other";
/** A key just made: the only time it can be read, with what to do with it. */
function Made({ host, made: { name, value, at }, onClose, onDone }: { host: string; made: { name: string; value: string; at: string }; onClose: () => void; onDone: () => void }) {
  const [wall, setWall] = useState<Wall>("cloudflare"), check = useCheck(host), rule = `http.host eq "${at}" and any(http.request.headers["${name}"][*] eq "${value}")`;
  const Line = ({ title, text }: { title: string; text: string }) => <div className={`${PANEL} flex flex-wrap items-center justify-between gap-2 !p-3`}><div className="min-w-0 flex-1 basis-48"><p className="text-meta text-fg-2">{title}</p><p className="font-mono text-meta [overflow-wrap:anywhere]">{text}</p></div><Copy text={text} /></div>;
  return (
    <Sheet open title={`Site access for ${host}`} width="max-w-[600px]" onClose={onClose} footer={<><Button disabled={check.busy} onClick={onDone}>I’ve copied it</Button><Button kind="primary" disabled={check.busy} onClick={check.check}>Check it now</Button></>}>
      <div className="flex flex-col gap-5">
        <Notice tone="amber" text="Copy the key now. climbOS won’t show it again." />
        <div className="flex flex-col gap-2"><Line title="Header" text={name} /><Line title="Value" text={value} /></div>
        <Segmented label="Your firewall" value={wall} options={[{ id: "cloudflare", title: "Cloudflare" }, { id: "vercel", title: "Vercel" }, { id: "other", title: "Another" }]} onChange={setWall} />
        {wall === "cloudflare" ? <>
          <Steps of={[<>In the Cloudflare dashboard, open <B>Security rules</B> and press <B>Create rule</B>, then <B>Custom rules</B>.</>, <>Edit the expression and paste this one: <Line title="Expression" text={rule} /></>, <>Under <B>Choose action</B>, pick <B>Skip</B>. Tick the parts that stop climbOS, such as <B>All Super Bot Fight Mode rules</B> and <B>All managed rules</B>.</>, <>Put the rule first and press <B>Deploy</B>.</>]} />
          <p className="text-meta text-fg-2">Cloudflare’s free <B>Bot Fight Mode</B> can’t be skipped by a rule. See its guides on <Out href="https://developers.cloudflare.com/waf/custom-rules/skip/">Skip rules</Out> and <Out href="https://developers.cloudflare.com/bots/get-started/bot-fight-mode/">Bot Fight Mode</Out>.</p>
        </> : wall === "vercel" ? <>
          <Steps of={[<>In your Vercel project, open <B>Firewall</B>, then <B>⋯</B> and <B>Configure</B>. Press <B>Add New…</B>, then <B>Rule</B>.</>, <>Under <B>If</B>, choose <B>Request Header</B> with the header above, <B>Equals</B>, and the value above.</>, <>Under <B>Then</B>, choose <B>Bypass</B>, and press <B>Save Rule</B>.</>, <>Press <B>Review Changes</B>, then <B>Publish</B>.</>]} />
          <p className="text-meta text-fg-2">See Vercel’s guide on <Out href="https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules">custom rules</Out>.</p>
        </> : <Steps of={[<>Make a rule for requests to <B>{at}</B> whose header <B>{name}</B> equals the value above.</>, <>Let those requests past the check for robots and past limits on how many may come.</>, <>Put it before the rules that block or challenge visits.</>]} />}
        <Checked of={check} at={at} />
      </div>
    </Sheet>
  );
}

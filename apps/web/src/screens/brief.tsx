"use client";
// The business brief of a project: what the critics are told about the business. Each part saves by itself. A draft comes from the website and never changes a line somebody wrote.
import { BRIEF, type BriefId, type BriefLine, MOST_PART } from "@climbos/engine/brief-parts";
import Link from "next/link";
import { useAutosave } from "@/lib/autosave";
import { call, refresh, useAct, useData } from "@/lib/call";
import { about } from "@/lib/format";
import { useMac } from "@/lib/mac";
import { Button, cx, Icon, Notice, TextArea, textLink, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { HeldByChat, useChatOffer, whyStopped } from "./chat-app";
import { workHref } from "./desk";
import { Count } from "./new-test-parts";

const pageName = (url: string) => { try { const u = new URL(url); return `${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`; } catch { return url; } };
/** Where a line came from, with the words that show it. */
const From = ({ at }: { at: { url: string; quote: string } }) => <p className="text-pretty text-meta text-fg-2">From <a href={at.url} target="_blank" rel="noreferrer" className={textLink}>{pageName(at.url)}</a>: “{at.quote}”</p>;

function Part({ host, part, line, empty, mayEdit }: { host: string; part: (typeof BRIEF)[number]; line: BriefLine | undefined; /** The website was read and says nothing of this. */ empty: boolean; mayEdit: boolean }) {
  const { team } = useApp(), kept = line?.text ?? "", settling = useAct();
  const { text, state, error, type, save } = useAutosave(kept, async (words, leaving) => { await call("briefs.type", { team, host, part: part.id, text: words }, undefined, leaving); refresh("briefs.get", "briefs.list"); }, (words) => words.trim().length <= MOST_PART), over = text.trim().length > MOST_PART;
  const settle = (use: boolean) => settling.act(async () => { await call("briefs.settle", { team, host, part: part.id, use }); refresh("briefs.get", "briefs.list"); });
  const settleHeard = (words: string, use: boolean) => settling.act(async () => { await call("briefs.settleHeard", { team, host, part: part.id, text: words, use }); refresh("briefs.get", "briefs.list"); });
  const more = line?.suggested, heard = line?.heard ?? [], ownWords = text !== kept;
  return (
    <section className="grid gap-x-6 gap-y-2 px-4 py-4 @min-[768px]/page:grid-cols-[220px_minmax(0,1fr)]">
      <div><h3 className="font-medium">{part.title}</h3><p className="text-pretty text-meta text-fg-2">{part.asks}</p></div>
      <div className="flex min-w-0 flex-col gap-1.5">
        {mayEdit ? <TextArea label={part.title} rows={2} className="field-sizing-content min-h-16" value={text} onChange={type} onBlur={save} aria-invalid={over || undefined} /> : <p className={cx("whitespace-pre-wrap break-words", !kept && "text-fg-2")}>{kept || "Not filled in"}</p>}
        {error ? <Notice text={error}><button type="button" onClick={save} className="font-medium underline">Try again</button></Notice>
          : over ? <p role="alert" className="flex justify-between gap-3 text-meta text-red">Keep it to {MOST_PART} letters, so that it can be saved.<Count n={text.trim().length} of={MOST_PART} over /></p>
          : <div className="flex min-h-5 items-start justify-between gap-3"><div className="min-w-0 flex-1">{line?.from && !ownWords ? <From at={line.from} /> : empty && !text.trim() ? <p className="text-meta text-fg-2">Not found on your website.{mayEdit && " Add it if you know it."}</p> : null}</div><span role="status" className="shrink-0 text-meta text-fg-2">{state === "saving" ? "Saving…" : state === "saved" ? "Saved" : ""}</span></div>}
        {more && <div className="flex flex-col gap-2 rounded-control bg-surface-2 p-3"><p className="text-pretty"><span className="font-medium">Your website says:</span> {more.text}</p><From at={more.from} />{mayEdit && <div className="flex gap-2"><Button size="small" disabled={settling.busy} onClick={() => void settle(true)}>Use this</Button><Button size="small" kind="ghost" disabled={settling.busy} onClick={() => void settle(false)}>Ignore</Button></div>}</div>}
        {heard.map((h) => <div key={h.text} className="flex flex-col gap-2 rounded-control bg-surface-2 p-3"><p className="text-pretty"><span className="font-medium">Customers say:</span> {h.text}</p><p className="text-pretty text-meta text-fg-2">From <Link href={workHref("voice", h.work)} className={textLink}>a reading</Link>: “{h.quote}”</p>{mayEdit && <div className="flex gap-2"><Button size="small" disabled={settling.busy} onClick={() => void settleHeard(h.text, true)}>Add this</Button><Button size="small" kind="ghost" disabled={settling.busy} onClick={() => void settleHeard(h.text, false)}>Ignore</Button></div>}</div>)}
        {settling.error && <Notice text={settling.error} />}
      </div>
    </section>
  );
}

export function BriefTab({ host }: { host: string }) {
  const { team, role } = useApp(), mayEdit = spends(role), { data, error: lost } = useData("briefs.get", { team, host }, (d) => (d?.job ? 5000 : d?.drafting ? 3000 : 30_000)), { chat, sure, picker } = useChatOffer({ keep: "brief" }), mac = useMac(), { busy, error, act } = useAct();
  const { data: quote } = useData("briefs.draft", mayEdit && data?.website && sure && !chat ? { team, host, go: false } : null), cost = quote && "cost" in quote ? quote.cost : undefined;
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Loading the brief" />;
  const at = busy || data.drafting, draft = () => act(async () => { try { await call("briefs.draft", { team, host, go: true, ...(chat ? { chat } : {}) }); } finally { refresh("briefs.get", "briefs.list", "credits.balance"); } });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <p className="min-w-0 flex-1 basis-72 text-pretty text-fg-2">Critics read this before every review. Simulated visitors never see it.</p>
        {mayEdit && data.website && <div className="flex flex-wrap items-center gap-3">{!data.job && <span className="text-meta text-fg-2">{chat ? `No credits, on your ${chat} plan` : cost === undefined ? "Working out the cost" : `Takes ${about(cost)}`}</span>}{!data.job && picker?.()}<Button icon="globe" disabled={at || !sure} onClick={() => void draft()}>{data.drafted ? "Update from website" : "Draft from website"}</Button></div>}
      </div>
      {data.job && data.chat ? <HeldByChat job={data.job} app={data.chat} having="this draft written" stop={() => call("briefs.halt", { team, host })} changed={() => refresh("briefs.get", "briefs.list")} />
        : at && <Waiting now text={data.chat ? "Reading up to five pages first. This takes up to a minute, and you can go on typing." : "Reading up to five pages and writing the draft. This takes up to two minutes, and you can go on typing."} />}
      {error ? <Notice text={error} /> : !at && data.error && <Notice text={whyStopped(data.error, data.chat, mac)} />}
      <div className="divide-y divide-line-2 overflow-hidden rounded-card border border-line-2 bg-surface">{BRIEF.map((p) => <Part key={p.id} host={host} part={p} line={data.brief[p.id as BriefId]} empty={data.drafted && !p.own} mayEdit={mayEdit} />)}</div>
      <p className="flex items-center gap-2 text-meta text-fg-2"><Icon name="circle-check" size={12} />Changes save by themselves. Reviews that are done keep the brief they were made with.</p>
    </div>
  );
}

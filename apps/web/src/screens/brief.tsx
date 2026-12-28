"use client";
// The business brief of a project: what the critics are told about the business. Each part saves by itself. A draft comes from the website and never changes a line somebody wrote.
import { BRIEF, type BriefId, type BriefLine, MOST_PART } from "@climbos/engine/brief-parts";
import { useCallback, useEffect, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { about } from "@/lib/format";
import { Button, cx, Icon, Notice, TextArea, textLink, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { Count } from "./new-test-parts";

/** How long after the last letter a part is saved. */
const SAVE = 800;
const pageName = (url: string) => { try { const u = new URL(url); return `${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`; } catch { return url; } };
/** Where a line came from, with the words that show it. */
const From = ({ at }: { at: { url: string; quote: string } }) => <p className="text-pretty text-meta text-fg-2">From <a href={at.url} target="_blank" rel="noreferrer" className={textLink}>{pageName(at.url)}</a>: “{at.quote}”</p>;

function Part({ host, part, line, empty, mayEdit }: { host: string; part: (typeof BRIEF)[number]; line: BriefLine | undefined; /** The website was read and says nothing of this. */ empty: boolean; mayEdit: boolean }) {
  const { team } = useApp(), kept = line?.text ?? "", [text, setText] = useState(kept), [state, setState] = useState<"still" | "saving" | "saved">("still"), [error, setError] = useState<string | null>(null), settling = useAct();
  /** What the box holds and what was last sent, for a save that happens after this was drawn. */
  const now = useRef({ text: kept, sent: kept }), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), here = useRef(true), over = text.trim().length > MOST_PART;
  // What came in from elsewhere shows, as long as nobody has unsaved words in this box. The same words without the space somebody just typed aren’t news.
  useEffect(() => { if (now.current.text === now.current.sent && now.current.text.trim() !== kept.trim()) { now.current = { text: kept, sent: kept }; setText(kept); } }, [kept]);
  const save = useCallback(async () => {
    clearTimeout(timer.current);
    const words = now.current.text;
    if (words === now.current.sent || words.trim().length > MOST_PART) return;
    const before = now.current.sent; now.current.sent = words;
    if (here.current) { setState("saving"); setError(null); }
    try { await call("briefs.type", { team, host, part: part.id, text: words }); refresh("briefs.get", "briefs.list"); if (here.current) setState("saved"); }
    catch (e) { if (now.current.sent === words) now.current.sent = before; if (here.current) { setState("still"); setError(e instanceof Error && e.message ? e.message : "That couldn’t be saved."); } }
  }, [team, host, part.id]);
  useEffect(() => { here.current = true; return () => { here.current = false; void save(); }; }, [save]);
  const typed = (v: string) => { setText(v); now.current.text = v; setState("still"); setError(null); clearTimeout(timer.current); timer.current = setTimeout(() => void save(), SAVE); };
  const settle = (use: boolean) => settling.act(async () => { await call("briefs.settle", { team, host, part: part.id, use }); refresh("briefs.get", "briefs.list"); });
  const more = line?.suggested, ownWords = text !== kept;
  return (
    <section className="grid gap-x-6 gap-y-2 px-4 py-4 @min-[768px]/page:grid-cols-[220px_minmax(0,1fr)]">
      <div><h3 className="font-medium">{part.title}</h3><p className="text-pretty text-meta text-fg-2">{part.asks}</p></div>
      <div className="flex min-w-0 flex-col gap-1.5">
        {mayEdit ? <TextArea label={part.title} rows={2} className="field-sizing-content min-h-16" value={text} onChange={typed} onBlur={() => void save()} aria-invalid={over || undefined} /> : <p className={cx("whitespace-pre-wrap break-words", !kept && "text-fg-2")}>{kept || "Not filled in"}</p>}
        {error ? <Notice text={error}><button type="button" onClick={() => void save()} className="font-medium underline">Try again</button></Notice>
          : over ? <p role="alert" className="flex justify-between gap-3 text-meta text-red">Keep it to {MOST_PART} letters, so that it can be saved.<Count n={text.trim().length} of={MOST_PART} over /></p>
          : <div className="flex min-h-5 items-start justify-between gap-3"><div className="min-w-0 flex-1">{line?.from && !ownWords ? <From at={line.from} /> : empty && !text.trim() ? <p className="text-meta text-fg-2">Not found on your website.{mayEdit && " Add it if you know it."}</p> : null}</div><span role="status" className="shrink-0 text-meta text-fg-2">{state === "saving" ? "Saving…" : state === "saved" ? "Saved" : ""}</span></div>}
        {more && <div className="flex flex-col gap-2 rounded-control bg-surface-2 p-3"><p className="text-pretty"><span className="font-medium">Your website says:</span> {more.text}</p><From at={more.from} />{mayEdit && <div className="flex gap-2"><Button size="small" disabled={settling.busy} onClick={() => void settle(true)}>Use this</Button><Button size="small" kind="ghost" disabled={settling.busy} onClick={() => void settle(false)}>Ignore</Button></div>}{settling.error && <Notice text={settling.error} />}</div>}
      </div>
    </section>
  );
}

export function BriefTab({ host, name }: { host: string; name: string }) {
  const { team, role } = useApp(), mayEdit = spends(role), { data, error: lost } = useData("briefs.get", { team, host }, (d) => (d?.drafting ? 3000 : 30_000)), { busy, error, act } = useAct();
  const { data: quote } = useData("briefs.draft", mayEdit && data?.website ? { team, host, go: false } : null), cost = quote && "cost" in quote ? quote.cost : undefined;
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Loading the brief" />;
  const at = busy || data.drafting, draft = () => act(async () => { try { await call("briefs.draft", { team, host, go: true }); } finally { refresh("briefs.get", "briefs.list", "credits.balance"); } });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <p className="min-w-0 flex-1 basis-72 text-pretty text-fg-2">The critics read this before they judge anything of {name}. Simulated visitors never see it.</p>
        {mayEdit && data.website && <div className="flex flex-wrap items-center gap-3"><span className="text-meta text-fg-2">{cost === undefined ? "Working out the cost" : `Takes ${about(cost)}`}</span><Button icon="globe" disabled={at} onClick={() => void draft()}>{data.drafted ? "Update from website" : "Draft from website"}</Button></div>}
      </div>
      {at && <Waiting now text="Reading up to five pages and writing the draft. This takes up to two minutes, and you can go on typing." />}
      {error && <Notice text={error} />}
      <div className="divide-y divide-line-2 overflow-hidden rounded-card border border-line-2 bg-surface">{BRIEF.map((p) => <Part key={p.id} host={host} part={p} line={data.brief[p.id as BriefId]} empty={data.drafted} mayEdit={mayEdit} />)}</div>
      <p className="flex items-center gap-2 text-meta text-fg-2"><Icon name="circle-check" size={12} />Changes save by themselves. Reviews that are done keep the brief they were made with.</p>
    </div>
  );
}

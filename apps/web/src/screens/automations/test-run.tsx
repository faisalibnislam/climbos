"use client";
// Tries an automation as one real person. Nothing is sent or changed.
import { useEffect, useMemo, useRef, useState } from "react";
import { docOf, fill } from "@climbos/cloud/letter";
import type { Graph } from "@climbos/cloud/graph";
import { call, refresh, useAct, type Answer } from "@/lib/call";
import { Button, cx, Icon, Notice, Sheet, Waiting } from "@/ui/kit";
import { RecordPick } from "@/ui/lookup";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { htmlOf, useAround } from "../campaigns/data";
import { EmailFrame } from "../campaigns/frame";
import { START, type Mark } from "./edit";
import { usePictures } from "./email";

type Result = Answer<"automations.test">;
type Line = Result["lines"][number];
const SIGN: Record<Mark, { icon: "check" | "arrow-turn-down-right" | "xmark" | "minus"; look: string; word: string }> = { done: { icon: "check", look: "text-sage", word: "Would happen" }, waited: { icon: "arrow-turn-down-right", look: "text-fg-3", word: "Skipped in a test" }, skipped: { icon: "arrow-turn-down-right", look: "text-amber", word: "Would be skipped" }, stopped: { icon: "minus", look: "text-amber", word: "Would stop" }, failed: { icon: "xmark", look: "text-red", word: "Can’t run" } };
export function TestRun({ id, graph, flush, onMarks, onFix }: { id: string; graph: Graph; /** Saves what was just typed, so the test is of that. */ flush: () => Promise<boolean>; onMarks: (m: Record<string, Mark>) => void; onFix: (step: string) => void }) {
  const { team, me } = useApp(), [who, setWho] = useState<{ kind: "person"; id: string; title: string } | null>(null), [none, setNone] = useState(false), [ways, setWays] = useState<Record<string, string>>({}), [result, setResult] = useState<Result | null>(null), [shows, setShows] = useState<Line | null>(null), { busy, error, act } = useAct(), [sending, setSending] = useState(false), touched = useRef(false);
  useEffect(() => {
    let off = false;
    void (async () => {
      const mine = (await call("crm.list", { team, kind: "person", query: { search: me.email, limit: 1 } })).items[0], p = mine ?? (await call("crm.list", { team, kind: "person", query: { limit: 1, sort: { field: "createdAt", down: true } } })).items[0];
      if (off || touched.current) return; if (p) setWho({ kind: "person", id: p.id, title: p.title }); else setNone(true);
    })().catch(() => { /* they choose someone by hand */ });
    return () => { off = true; };
  }, [team, me.email]);
  const run = (w: Record<string, string>) => void act(async () => {
    if (!who || !(await flush())) return; setWays(w); const r = await call("automations.test", { team, id, person: who.id, ways: w });
    setResult(r); onMarks(Object.fromEntries(r.lines.map((l) => [l.step ?? START, l.state]))); refresh("automations.get");
  });
  const say = result && [result.emails && `${result.emails} ${result.emails === 1 ? "email" : "emails"} would go out`, result.tasks && `${result.tasks} ${result.tasks === 1 ? "task" : "tasks"} would be made`, result.calls && `${result.calls} ${result.calls === 1 ? "message" : "messages"} would go to another app`, result.tests && `${result.tests} website ${result.tests === 1 ? "test" : "tests"} would start`].filter(Boolean).join(", "), failed = result?.lines.find((l) => l.state === "failed");
  return (
    <div className="flex flex-col gap-3 p-4">
      <h2 className="text-section-title">Test run</h2>
      <div className="flex flex-col gap-1.5"><span className="font-medium">Try it as</span><RecordPick kind="person" label="Try it as" clearable={false} value={who} onChange={(r) => { touched.current = true; if (r) { setWho({ kind: "person", id: r.id, title: r.title }); setNone(false); setResult(null); setWays({}); onMarks({}); } }} className="w-full" /></div>
      <p className="text-fg-2">{none ? "Add a person first, so there is someone to try it as. Type a name above to make one." : "Nothing is sent or changed. Waits are skipped."}</p>
      <Button kind="primary" disabled={busy || !who} onClick={() => run({})}>{busy && !sending ? "Running…" : result ? "Run it again" : "Run the test"}</Button>
      {error && <Notice text={error} />}{busy && !sending && <Waiting text="Running the test" />}
      {result && !(busy && !sending) && <>
        <ol className="flex flex-col gap-3 border-t border-line-2 pt-3">{result.lines.map((l, n) => { const k = SIGN[l.state]; return (
          <li key={n} className="flex gap-2"><Icon name={k.icon} size={12} label={k.word} className={cx("mt-1", k.look)} /><div className="min-w-0 flex-1"><p className={cx("break-words", l.state === "failed" ? "text-red" : (l.state === "skipped" || l.state === "stopped") && "text-amber")}><span className="tabular-nums text-fg-2">{l.n}</span> {l.text}</p>
            <div className="flex flex-wrap gap-x-3">{l.email && <button type="button" onClick={() => setShows(l)} className="rounded-tiny text-sage hover:underline">See the email</button>}{l.step && l.state === "failed" && <button type="button" onClick={() => onFix(l.step!)} className="rounded-tiny text-sage hover:underline">Fix this step</button>}
              {l.step && l.ways?.filter((w) => w.way !== l.way).map((w) => <button key={w.way} type="button" disabled={busy} onClick={() => run({ ...ways, [l.step!]: w.way })} className="rounded-tiny text-sage hover:underline">Try “{w.title}”</button>)}</div></div></li>); })}</ol>
        <div role="status" className="flex flex-col items-start gap-2 border-t border-line-2 pt-3"><p>{result.works ? "It works." : `Step ${failed?.n ?? ""} can’t run.`} {say ? `${say}.` : result.works ? "Nothing would go out." : ""}</p>
          {result.emails > 0 && <Button size="small" disabled={busy} onClick={() => { setSending(true); void act(async () => { const r = await call("automations.testSend", { team, id, person: who!.id, ways }); toast({ text: `Sent ${r.sent} ${r.sent === 1 ? "email" : "emails"} to ${me.email}.` }); }).finally(() => setSending(false)); }}>{sending ? "Sending…" : `Send ${result.emails === 1 ? "the email" : "the emails"} to me`}</Button>}{result.emails > 0 && <p className="text-meta text-fg-2">Only to {me.email}, and to nobody else.</p>}</div>
      </>}
      {shows?.email && <EmailSheet line={shows} graph={graph} onClose={() => setShows(null)} />}
    </div>
  );
}
/** The email with this person's own fields in it. */
function EmailSheet({ line: l, graph, onClose }: { line: Line; graph: Graph; onClose: () => void }) {
  const { team } = useApp(), s = graph.steps.find((x) => x.id === l.step), e = l.email!, mail = s?.kind === "email" ? s : null, doc = useMemo(() => (mail?.doc ? docOf(mail.doc) : null), [mail]), { around } = useAround(team), { pictures } = usePictures(team, doc);
  return (
    <Sheet open title={e.subject || "Email without a subject"} width="max-w-[680px]" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-3"><p className="text-fg-2">To {e.to}</p>{!doc ? <p className="whitespace-pre-wrap break-words rounded-control border border-line-2 p-4 text-body">{fill(mail?.text ?? "", e.texts)}</p> : pictures ? <EmailFrame title="The email" html={htmlOf(doc, e.subject, "", { ...around, values: e.texts }, pictures)} className="h-[60vh] w-full rounded-control border border-line-2" /> : <Waiting text="Drawing the email" />}</div>
    </Sheet>
  );
}

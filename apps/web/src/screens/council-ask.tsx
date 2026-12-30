"use client";
// The Design council, talking to one member afterwards: what was asked and answered, and a sheet to ask more from anywhere on the page.
import { memberShort, type MemberId } from "@climbos/engine/council-parts";
import { MOST_ASKED_CRITIC, MOST_QUESTIONS } from "@climbos/engine/review-parts";
import { useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { about, when } from "@/lib/format";
import { Button, IconButton, Notice, Sheet, TextArea, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { Speaker } from "./council-cast";
import type { StoredCouncil } from "./council-list";
import { Count } from "./new-test-parts";

/** What is asked about: one point of theirs by its number, or everything they said with 0. */
export type Asking = { member: MemberId; point: number };
const titleOf = (r: StoredCouncil, member: MemberId, point: number | null) => (point ? r.takes.find((t) => t.member === member)?.points[point - 1]?.title : undefined);

export function Asked({ r, member }: { r: StoredCouncil; member: MemberId }) {
  const its = r.questions.filter((q) => q.member === member);
  return its.length > 0 && <ul aria-label={`Questions to ${memberShort(member)}`} className="flex flex-col gap-4">{its.map((q) => { const on = titleOf(r, member, q.point); return <li key={q.id} className="flex flex-col gap-1">
    <p className="max-w-[72ch] whitespace-pre-wrap break-words font-medium">{q.question}</p><p className="text-meta text-fg-2">{[...(q.by ? [q.by] : []), when(q.at), ...(on ? [`about “${on}”`] : [])].join(" · ")}</p>
    {q.answer === null ? <Waiting now text={`${memberShort(member)} is answering`} /> : <p className="max-w-[72ch] whitespace-pre-wrap break-words text-pretty">{q.answer}</p>}
  </li>; })}</ul>;
}
export function AskMember({ r, asking, onAsking, onClose }: { r: StoredCouncil; asking: Asking; onAsking: (a: Asking) => void; onClose: () => void }) {
  const { team } = useApp(), { member, point } = asking, name = memberShort(member), [question, setQuestion] = useState(""), id = useRef<string | null>(null), { busy, error, setError, act } = useAct(), full = r.questions.length >= MOST_QUESTIONS, over = question.trim().length > MOST_ASKED_CRITIC, { data: cost } = useData("council.askCost", full ? null : { team, uuid: r.uuid }), on = titleOf(r, member, point);
  const send = () => { if (!question.trim() || over || busy || full) return; void act(async () => {
    // The same number until it is answered, so that pressing again after a failure isn't a second question.
    id.current ??= crypto.randomUUID();
    try { await call("council.ask", { team, uuid: r.uuid, id: id.current, member, question: question.trim(), ...(point ? { point } : {}) }); } finally { refresh("council.get", "credits.balance"); }
    id.current = null; setQuestion(""); onAsking({ member, point: 0 });
  }); };
  return (
    <Sheet open title={`Ask ${name}`} width="max-w-[600px]" onClose={onClose} onSubmit={send} footer={<><Button onClick={onClose}>Close</Button><Button kind="primary" type="submit" disabled={busy || over || full || !question.trim()}>{busy ? "Asking…" : "Send question"}</Button></>}>
      <div className="flex flex-col gap-4">
        <Speaker id={member} size={40} />
        <Asked r={r} member={member} />
        {full ? <Notice tone="amber" text={`This review has had its ${MOST_QUESTIONS} questions. Review it again to go on.`} /> : <div className="flex flex-col gap-2">
          {on && <p className="flex items-center gap-1 text-fg-2"><span className="min-w-0 text-pretty">About “{on}”</span><IconButton name="xmark" kind="ghost" title="Ask about everything they said" className="!size-7" onClick={() => onAsking({ member, point: 0 })} /></p>}
          <TextArea label={`Question to ${name}`} rows={3} autoFocus className="field-sizing-content min-h-20" placeholder={point ? "What would that look like here?" : "What would you try first?"} value={question} aria-invalid={over || undefined} disabled={busy} onChange={(t) => { setError(null); id.current = null; setQuestion(t); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
          <div className="flex items-start justify-between gap-3"><p className="text-meta text-fg-2">{cost ? `Takes ${about(cost.credits / 100)}. ` : "Working out the cost. "}Links and PDFs don’t show questions.</p>{question.length > MOST_ASKED_CRITIC * 0.8 && <Count n={question.trim().length} of={MOST_ASKED_CRITIC} over={over} />}</div>
          {busy && <Waiting text={`${name} is answering`} />}{error && <Notice text={error} />}
        </div>}
      </div>
    </Sheet>
  );
}

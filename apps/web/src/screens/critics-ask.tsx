"use client";
// Marketing critics, talking to one of them: what was asked below their answer, and a box to ask more.
import { MOST_ASKED_CRITIC, MOST_QUESTIONS, type ReviewMaterial } from "@climbos/engine";
import { useEffect, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { about, when } from "@/lib/format";
import { Button, IconButton, Notice, TextArea, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { HeldByChat, useChatOffer } from "./chat-app";
import { useCast } from "./critics-cast";
import type { StoredReview } from "./critics-points";
import { Count } from "./new-test-parts";

/** What an open box asks about: one point, or the whole answer with 0. */
export type Asking = { critic: string; point: number };

/** `titles` are those of the critic's points, in order. */
export function AskCritic({ r, critic, titles, m, asking, setAsking }: { r: StoredReview; critic: string; titles: string[]; m: Partial<ReviewMaterial>; asking: Asking | null; setAsking: (a: Asking | null) => void }) {
  const { team, role } = useApp(), may = spends(role), [question, setQuestion] = useState(""), id = useRef<string | null>(null), { busy, error, setError, act } = useAct(), name = useCast().shortOf(critic), its = r.questions.filter((q) => q.critic === critic), open = may && asking?.critic === critic, full = r.questions.length >= MOST_QUESTIONS, over = question.trim().length > MOST_ASKED_CRITIC;
  const letters = (m.text ?? "").length + [...(m.pages ?? []), ...(m.rivals ?? [])].reduce((n, p) => n + p.text.length, 0), { chat, sure, picker } = useChatOffer({ keep: "ask" }), { data: cost } = useData("critics.askCost", open && sure && !chat ? { team, letters: Math.ceil(letters / 1000) * 1000, shots: r.shots.length } : null);
  const point = open && asking.point ? titles[asking.point - 1] : undefined;
  // One of this person's that a chat app was to answer and that is gone without an answer: the words come back, with the reason.
  const mine = its.find((q) => q.answer === null && q.job?.mine), last = useRef<{ id: string; question: string; job: string } | null>(null), there = r.questions.some((q) => q.id === last.current?.id);
  useEffect(() => {
    const was = last.current;
    if (mine) { last.current = { id: mine.id, question: mine.question, job: mine.job!.uuid }; return; }
    if (!was) return;
    last.current = null;
    if (there) return;
    setAsking({ critic, point: 0 }); setQuestion((now) => now || was.question);
    void call("chat.job", { team, uuid: was.job }).then((j) => setError(j?.status === "failed" && j.error ? j.error : "This question was stopped."), () => setError("This question was stopped."));
  });
  const send = () => { if (!question.trim() || over || busy || !sure) return; void act(async () => {
    // The same number until it is answered, so that pressing again after a failure isn't a second question.
    id.current ??= crypto.randomUUID();
    try { await call("critics.ask", { team, uuid: r.uuid, id: id.current, critic, question: question.trim(), ...(asking?.point ? { point: asking.point } : {}), ...(chat ? { chat } : {}) }); } finally { refresh("reviews.get", "credits.balance"); }
    id.current = null; setQuestion(""); setAsking({ critic, point: 0 });
  }); };
  if (!may && !its.length) return null;
  return (
    <section aria-label={`Questions to ${name}`} className="mt-5 flex flex-col gap-4 border-t border-line-2 pt-4">
      {its.length > 0 && <ul className="flex flex-col gap-4">{its.map((q) => <li key={q.id} className="flex flex-col gap-1.5">
        <p className="max-w-[72ch] whitespace-pre-wrap break-words font-medium">{q.question}</p><p className="text-meta text-fg-2">{[...(q.by ? [q.by] : []), when(q.at), ...(q.point && titles[q.point - 1] ? [`about “${titles[q.point - 1]}”`] : [])].join(" · ")}</p>
        {q.answer === null && q.job && q.chat ? <HeldByChat job={q.job} app={q.chat} having="this question answered" stop={() => call("reviews.halt", { team, uuid: r.uuid, id: q.id })} changed={() => refresh("reviews.get")} />
          : q.answer === null ? <Waiting now text={`${name} is answering`} /> : <p className="max-w-[72ch] whitespace-pre-wrap break-words text-pretty">{q.answer}</p>}
      </li>)}</ul>}
      {may && !open && <Button size="small" icon="message" className="w-fit" disabled={full} onClick={() => setAsking({ critic, point: 0 })}>{its.length ? `Ask ${name} more` : `Ask ${name}`}</Button>}
      {open && <div className="flex max-w-[640px] flex-col gap-2">
        {point && <p className="flex items-center gap-1 text-fg-2"><span className="min-w-0 truncate">About “{point}”</span><IconButton name="xmark" kind="ghost" title="Ask about the whole answer" className="!size-7" onClick={() => setAsking({ critic, point: 0 })} /></p>}
        <TextArea label={`Question to ${name}`} rows={2} autoFocus className="field-sizing-content min-h-16" placeholder="What would you write instead?" value={question} aria-invalid={over || undefined} disabled={busy} onChange={(t) => { setError(null); id.current = null; setQuestion(t); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        {error && <Notice text={error} />}
        {picker && <div className="flex items-center justify-between gap-3"><span className="font-medium">Done by</span>{picker()}</div>}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2"><p className="text-meta text-fg-2">{chat ? `No credits, on your ${chat} plan. Links and PDFs don’t show questions.` : cost === undefined ? "Working out the cost" : `Takes ${about(cost)}. Links and PDFs don’t show questions.`}</p>{question.length > MOST_ASKED_CRITIC * 0.8 && <Count n={question.trim().length} of={MOST_ASKED_CRITIC} over={over} />}<div className="ml-auto flex gap-2"><Button size="small" kind="ghost" disabled={busy} onClick={() => setAsking(null)}>Close</Button><Button size="small" kind="primary" disabled={busy || over || !sure || !question.trim() || full} onClick={send}>{busy ? "Asking…" : "Send question"}</Button></div></div>
      </div>}
      {full && may && <p className="text-meta text-fg-2">This review has had its {MOST_QUESTIONS} questions. Review it again to go on.</p>}
    </section>
  );
}

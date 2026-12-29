"use client";
// What people do with a finished report: ask a visitor, read it in another language, send a problem to be fixed.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { byParts, fixPrompt, isComplete, languages, type Finding, type Run, type SubjectType, type Visit } from "@climbos/engine";
import { call, refresh, useAct, useData } from "@/lib/call";
import { download } from "@/lib/download";
import { about } from "@/lib/format";
import { Button, Copy, Field, Icon, Menu, Notice, Select, Sheet, textLink, Waiting } from "@/ui/kit";
import { ChatJob, queueChat, useChatChoice } from "./chat-app";
import { useApp, spends, VIEWER_NOTE } from "./app";
import { Badge } from "./visitors";

type Three = [string, string, string];
const EMAIL: Three = ["What made you open it, or leave it?", "What did you think it wanted from you?", "What would have made you reply or click?"];
/** For anything met part by part, whatever it is. */
const PARTS: Three = ["Where did your mind wander?", "Who would you tell about it, and what would you say?", "What would have kept you going?"];
/** Three questions to start with, for each type of test. Nobody who read a proposal or a job post is asked what they would have bought. */
export const IDEAS: Partial<Record<SubjectType, Three>> = {
  website: ["What would have made you buy?", "What almost made you leave?", "What were you looking for and didn’t find?"],
  page: ["What was this page about, in your words?", "Where did you stop reading, and why?", "What question did it leave open?"],
  newsletter: EMAIL, coldEmail: EMAIL,
  pressRelease: ["Is there a story in this for you?", "What would you check before writing about it?", "What was missing from it?"],
  sequence: ["Which email helped you most?", "When did it get to be too much?", "What would have kept you reading?"],
  productEmail: ["Did it tell you what you needed to know?", "What did you do next, and why?", "What was unclear?"],
  searchAd: ["Why did you pick the result you picked?", "What did you expect behind the ad?", "What would have made you click it?"],
  socialAd: ["Did you notice the ad, and what stopped you?", "What did you think it was offering?", "What would have made you tap it?"],
  socialPost: ["What made you stop, or scroll on?", "Would you share it, and with whom?", "What would have made you comment?"],
  banner: ["Which banner did you notice?", "What did you think it was offering?", "What would have made you click it?"],
  profile: ["What do you think they do?", "Would you follow them, and why?", "What was missing from the profile?"],
  prototype: ["Where did you get stuck?", "What did you expect to happen there?", "What would you change first?"],
  deck: ["What was the main point?", "Which slide lost you, and why?", "What would you ask the person who sent it?"],
  proposal: ["What would you decide, and why?", "What would you need to know before you say yes?", "Which part did you doubt?"],
  onePager: ["What stayed with you?", "What did you skip?", "What would you want to know next?"],
  jobPost: ["Would you apply, and why?", "What put you off?", "What did you want to know that it didn’t say?"],
  appListing: ["Would you install it, and why?", "What did you think the app does?", "Which picture helped you decide?"],
  youtube: ["Why did you pick the video you picked?", "What did you expect from the title?", "What would have made you press play?"],
  aiAnswer: ["Which company would you look at first?", "What did the answer leave out?", "Did you believe the answer?"],
  brandVoice: ["Did it sound like one company?", "Which piece stood out from the others?", "How would you describe the way they talk?"],
  story: ["Where did your mind wander?", "Which character stayed with you, and why?", "What would have kept you reading?"],
  script: ["Which scene lost you, and why?", "Whom did you care about?", "What would have kept you reading?"],
  videoScript: ["What was it about, in your words?", "Where would you have stopped?", "What would have kept you going?"],
  article: ["What was the main point?", "Where did you stop, and why?", "What didn’t you believe?"],
  video: ["Where did your mind wander?", "What was it about, in your words?", "What would have kept you watching?"],
  song: ["What did it make you feel?", "Where would you have skipped it, and why?", "When would you play it?"],
  spoken: ["Where did your mind wander?", "What do you still remember?", "What would have kept you listening?"],
  audioAd: ["Whose ad was it?", "What did you think it was offering?", "What would have made you look them up?"],
  look: ["What did you think it was, and why?", "What made you look, or look away?", "Where would you expect to see it?"],
  idea: ["What would you need to know before you say yes?", "What do you do about it today?", "What made you name that price?"],
  shelf: ["Why did you take what you took?", "What did the others lack?", "What would have made you choose another one?"],
  application: ["Would you ask this person to talk, and why?", "What did you want to know that it didn’t say?", "What made you doubt it?"],
  cv: ["Would you ask this person to talk, and why?", "What did you look for and not find?", "Which part did you doubt?"],
  portfolio: ["What do you think this person is good at?", "Which piece of work convinced you, or didn’t?", "What would you ask before working together?"],
  message: ["What did you understand, in your words?", "How did it make you feel?", "What would you do now?"],
  speech: ["What do you still remember?", "Where did your mind wander?", "How did it make you feel?"],
  fundraiser: ["Would you give, and why?", "What made you doubt it?", "What would you want to know first?"],
  invitation: ["Would you come, and why?", "What would you still have to ask?", "Did you feel welcome?"],
  support: ["Did the reply solve your problem?", "How did the reply make you feel?", "What would you write back?"],
};
export function Ask({ id, visit: v, type = "website" }: { id: string; visit: Visit; /** What the test was of. */ type?: SubjectType }) {
  const { team, role } = useApp(), { data } = useData("afterwards.questions", { team, uuid: id }), [text, setText] = useState(""), [asked, setAsked] = useState(""), { busy, error, setError, act } = useAct(), mine = (data ?? []).filter((q) => q.visit === v.id), first = v.persona.name.split(" ")[0]!;
  const { chat, picker } = useChatChoice(), [job, setJob] = useState<string | null>(null);
  if (!isComplete(v)) return null;
  const parts = v.steps.some((s) => s.part);
  const ask = (question: string) => { if (busy || job || !question.trim()) return; setAsked(question.trim());
    // The field is free for the next question while this one is answered. If it fails, the question comes back.
    setText((now) => (now === question ? "" : now));
    void act(async () => {
      if (chat) return setJob(await queueChat(team, chat, { kind: "ask", uuid: id, visit: v.id, question: question.trim() }));
      await call("visitor.ask", { team, uuid: id, visit: v.id, question }); refresh("afterwards.questions", "credits.balance");
    }).then((ok) => { if (!ok) setText((now) => now || question); }); };
  return (
    <section className="flex flex-col gap-3 pt-2">
      <div><h2 className="text-section-title">Ask {first}</h2><p className="text-meta text-fg-2">{first} answers from {parts ? "what they said along the way" : "this visit"}. Each question takes a few credits.</p></div>
      {mine.length > 0 && <ul className="flex flex-col gap-4">{mine.map((q) => <li key={q.id} className="flex flex-col gap-1.5"><p className="font-semibold">{q.question}</p><div className="flex items-start gap-2.5"><Badge person={v.persona} size={26} /><p className="min-w-0 whitespace-pre-wrap">{q.answer}</p></div></li>)}</ul>}
      {!spends(role) ? <p className="text-meta text-fg-2">{VIEWER_NOTE} Ask a member to put your question.</p> : <>
      {busy && <div className="flex flex-col gap-2"><p className="font-semibold">{asked}</p><Waiting text={`${first} is thinking. This usually takes a few seconds.`} /></div>}
      {job && <div className="flex flex-col gap-2"><p className="font-semibold">{asked}</p><ChatJob uuid={job} done={(j) => { setJob(null); if (j.status === "done") return refresh("afterwards.questions"); setText((now) => now || asked); setError(j.status === "cancelled" ? "Cancelled." : j.error ?? "The chat app couldn’t answer."); }} /></div>}
      {picker && <div className="flex items-center gap-3"><span className="text-meta text-fg-2">Done by</span>{picker}</div>}
      {!mine.length && !busy && !job && <div className="flex flex-wrap gap-2">{(IDEAS[type] ?? (parts ? PARTS : IDEAS.page!)).map((q) => <Button key={q} size="small" className="!h-auto min-h-7 max-w-full !shrink !whitespace-normal py-[3px] text-left" onClick={() => ask(q)}>{q}</Button>)}</div>}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(text); }}><Field label={`Question for ${first}`} placeholder={`Ask ${first} anything about ${parts ? "it" : "the visit"}`} maxLength={500} value={text} onChange={setText} /><Button kind="primary" type="submit" disabled={busy || !text.trim()}>Ask</Button></form>
      </>}
      {error && <Notice text={error} />}
    </section>
  );
}

export function Translate({ uuid, file, onClose }: { uuid: string; /** What the file is called after. */ file: string; onClose: () => void }) {
  const { team, role } = useApp(), [language, setLanguage] = useState("es"), { data: done } = useData("afterwards.languages", { team, uuid }), { data: shared } = useData("shares.of", { team, uuid }), { data: state, error: failed } = useData("report.translate", { team, uuid, language, go: false }), { busy, error, act } = useAct(), [saving, setSaving] = useState(false), { chat, picker } = useChatChoice(), [job, setJob] = useState<{ uuid: string; language: string } | null>(null), [failedJob, setFailedJob] = useState<string | null>(null);
  const l = languages.find((x) => x.id === language)!, link = shared ? `${shared.host ? `https://${shared.host}/${shared.share}` : `${location.origin}/r/${shared.share}`}?lang=${language}` : null;
  const save = (format: "pdf" | "html") => { setSaving(true); void act(() => download(`/api/export/${uuid}?team=${team}&format=${format}&language=${language}`, `${file} report (${l.title}).${format}`)).finally(() => setSaving(false)); };
  return (
    <Sheet open title="Report in another language" onClose={onClose} footer={<Button kind={state?.ready ? "primary" : undefined} onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">Language<Select label="Language" value={language} disabled={busy || job !== null} options={languages.map((x) => x.id)} title={(id) => { const x = languages.find((y) => y.id === id)!; return `${x.title}${done?.includes(id) ? ", translated" : ""}`; }} onChange={setLanguage} /></div>
        {busy ? <Waiting now text={saving ? "Preparing the file" : `Translating to ${l.title}. A long report takes a minute or two.`} /> : failed ? <Notice text={failed.message} /> : !state ? <Waiting text="Reading the report" />
          : state.ready ? <><p className="text-fg-2">The report is ready in {l.title}. Grades and numbers are the same.</p><div className="flex flex-wrap gap-2"><Button onClick={() => save("pdf")}>Download PDF</Button><Button onClick={() => save("html")}>Download web page</Button>{link ? <Copy text={link} label="Copy shared link" /> : null}</div>{!link && <p className="text-meta text-fg-2">Turn on sharing to get a link in this language.</p>}</>
          : !spends(role) ? <p className="text-fg-2">Viewers can’t translate reports. Ask a member to do it.</p>
          : job ? <ChatJob uuid={job.uuid} done={(j) => { setJob(null); if (j.status === "done") refresh("report.translate", "afterwards.languages"); else if (j.status === "failed") setFailedJob(j.error ?? `${j.app} couldn’t translate it.`); }} />
          : <>{picker && <div className="flex items-center justify-between gap-4">Done by{picker}</div>}<p className="text-fg-2">Findings, quotes and labels are translated. Grades and numbers stay as they are. {chat ? `${chat} does it on your own plan. No credits are used.` : `It takes ${about(state.cost)}.`}</p><Button kind="primary" icon="language" className="self-start" onClick={() => void act(async () => { setFailedJob(null); if (chat) return setJob({ uuid: await queueChat(team, chat, { kind: "translate", uuid, language }), language }); await call("report.translate", { team, uuid, language, go: true }); refresh("report.translate", "afterwards.languages", "credits.balance"); })}>Translate to {l.title}</Button></>}
        {(error ?? failedJob) && <Notice text={(error ?? failedJob)!} />}
      </div>
    </Sheet>
  );
}

const named = { github: "GitHub", linear: "Linear", jira: "Jira" };
/** Only for teams that climbOS staff have allowed. */
export function Fix({ run, id, finding: f }: { run: Run; id: string; finding: Finding }) {
  const { team, role } = useApp(), router = useRouter(), { data: t } = useData("teams.get", { team }), { data: made } = useData("fixes.of", t?.fixes ? { team, uuid: id } : null), { busy, error, act } = useAct(), [copied, setCopied] = useState(false);
  if (!t?.fixes || !spends(role)) return null;
  const tasks = (made ?? []).filter((m) => m.finding === f.id), left = t.fixes.filter((x) => !tasks.some((m) => m.tracker === x.id));
  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex flex-wrap items-center gap-3">
        <Menu align="start" trigger={<Button size="small" icon="wrench" disabled={busy}>{busy ? "Sending…" : copied ? "Prompt copied" : "Send the fix"}</Button>} items={[
          { title: byParts(run) ? "Copy a prompt for a chat app" : "Copy a prompt for Claude Code or Cursor", icon: "copy", onClick: () => void navigator.clipboard.writeText(fixPrompt(run, f)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }) },
          ...left.map((x) => ({ title: `New ${named[x.kind]} task in ${x.label}`, onClick: () => void act(async () => { await call("fixes.send", { team, uuid: id, finding: f.id, tracker: x.id }); refresh("fixes.of"); }) })),
          null, { title: t.fixes.length ? "Connect another tracker…" : "Connect GitHub, Linear or Jira…", onClick: () => router.push("/app/settings/connections") },
        ]} />
        {tasks.map((m) => <a key={m.url} href={m.url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1.5`}>{named[m.kind]} {m.name}<Icon name="arrow-up-right-from-square" size={10} /></a>)}
      </div>
      {error && <Notice text={error} />}
    </div>
  );
}

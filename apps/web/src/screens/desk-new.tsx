"use client";
// The form of a desk tool: one page with what the tool asks for, the project it is saved in, the price and one button. The tool draws its own fields.
import { deskOf, type WorkTool } from "@climbos/engine/desk-parts";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { DESK_WORDS } from "@/lib/desk-words";
import { About } from "@/lib/format";
import { Button, Card, Empty, Notice, PageHeader, Row, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { useChatOffer } from "./chat-app";
import { workHref } from "./desk";
import { StepBar } from "./new-test-steps";
import { SavedIn } from "./saved-in";
import { BriefRow, usePlace } from "./start-parts";
import "@/ui/hill.css";

export { deskDraft } from "@/lib/desk-draft";

type Form = {
  tool: WorkTool; /** Below the page's name, in one line. */ text: string; children: ReactNode;
  /** What keeps it from starting, or null. It is said once somebody tries. */ missing: string | null; /** What is sent. It is made when the button is pressed. */ ask: () => object; /** How many letters are read, for the price. */ letters: number; /** Below the price, such as "42 voices". */ size: string; /** What it was started from is done with. */ onStarted: () => void;
  /** A project's key or a new name. */ project: string | null; onProject: (project: string) => void; /** The address it is about: then it belongs to that website, and no project is chosen. */ url?: string;
  /** For a tool that reads the business brief. */ brief?: { on: boolean; onChange: (on: boolean) => void; takes: string; note: string };
};
export function DeskForm(p: Form) {
  const { role } = useApp(), w = DESK_WORDS[p.tool];
  return spends(role) ? <Fields {...p} /> : <Empty fill icon={w.icon} title={`Viewers can’t use ${deskOf(p.tool).title}`} text="Ask a member of your team to start one. You can read every result that is done." />;
}
function Fields({ tool, text, children, missing, ask, letters, size, onStarted, project, onProject, url, brief }: Form) {
  const { team } = useApp(), router = useRouter(), w = DESK_WORDS[tool], id = `desk-${tool}`, [tried, setTried] = useState(false), { busy, error, act } = useAct(), last = useRef<{ uuid: string; sent: string } | null>(null);
  // In the Mac app a chat app may do it on the person's own plan. Then there is no price, and a team without credits can go on.
  const { chat, sure, picker } = useChatOffer({ keep: "desk" }), { data: cost } = useData("desk.cost", sure && !chat ? { team, tool, letters: Math.ceil(letters / 1000) * 1000 } : null), { data: credit } = useData("credits.balance", { team }), { data: t } = useData("teams.get", { team }), broke = !chat && t?.pays === "credit" && credit !== undefined && credit.balance - credit.held <= 0;
  const { projects, place, home, homeName } = usePlace(project, url);
  const start = () => {
    if (busy || broke || !sure) return;
    if (missing) { setTried(true); return; }
    const what = { team, tool, ask: ask(), ...(url === undefined && project ? { project } : {}), ...(brief && !brief.on ? { brief: false } : {}), ...(chat ? { chat } : {}) }, sent = JSON.stringify(what);
    // The same thing asked for again keeps its number, so that a second press makes no second one.
    if (last.current?.sent !== sent) last.current = { uuid: crypto.randomUUID(), sent };
    const { uuid } = last.current;
    void act(async () => { const made = await call("desk.start", { ...what, uuid }); onStarted(); refresh("desk.list", "projects.names"); router.push(workHref(tool, made.uuid)); });
  };
  return (
    <>
      <PageHeader title={w.start} subtitle={text} />
      <div className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <form id={id} className="mx-auto flex w-full max-w-[calc(760px+2*var(--spacing-gutter))] flex-col gap-7 px-gutter pb-12 pt-7" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) start(); }}>
          {broke && <Notice tone="amber" text="This team has no credits left, so this can’t start." />}
          {children}
          {brief && home && <BriefRow key={home} host={home} name={homeName!} on={brief.on} onChange={brief.onChange} takes={brief.takes} note={brief.note} />}
          {url === undefined && <SavedIn home={place} projects={projects} onChoose={onProject} />}
          {picker && <Card><Row title="AI" note={chat ? `${chat} does it on your own plan. No credits are used.` : undefined}>{picker("AI")}</Row></Card>}
        </form>
      </div>
      <StepBar form={id} price={chat ? "No credits" : cost === undefined ? "…" : About(cost)} limit={chat ? `On your ${chat} plan` : size} reason={tried && missing && !busy && !error ? { text: missing, step: null } : null}
        state={(busy || error) && <div className="mb-3">{busy ? <Waiting text="Starting" /> : <Notice text={error!} />}</div>}
        start={<Button className="hill-go order-4 !h-11 min-w-0 !px-5 !text-[15px] @max-[768px]/page:flex-1 @min-[768px]/page:order-none" icon="play" aria-describedby={`${id}-why`} disabled={busy || broke || !sure} onClick={start}>{busy ? "Starting…" : "Start"}</Button>} />
    </>
  );
}

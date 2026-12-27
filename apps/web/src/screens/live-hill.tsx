"use client";
// The top of a running test: everyone climbs as they take steps, with what is happening in words, what it has cost, and Pause and Stop.
import { useMemo, type ReactNode } from "react";
import { byParts, chatApp, completed, endTitle, is, type Run, type Visit } from "@climbos/engine";
import { climbing, count, faces, leftWords, speakers } from "@/lib/climb";
import { useData } from "@/lib/call";
import { creditNumber, lower, plural, used } from "@/lib/format";
import { wordsOf } from "@/lib/test-types";
import { HillScene, HillText, Stand } from "@/ui/hill";
import { cx } from "@/ui/kit";
import { liveWords } from "./live";
import { arrows, Face, first, More, TOPS } from "./result-hill";
import type { Stored } from "./test";

/** What stops the test from going on, when something does. */
export type Halt = { ending: boolean; /** Its Mac or chat app isn't there. */ away: string | null; /** How to make it go on, when it can't be done from here. */ how?: string | null; /** Nobody can come yet: the test before this one still runs. */ held: boolean; paused: string | null };
/** Who the hill is about: the first group, or the second while it checks the findings. */
export const onNow = (run: Run): Visit[] => { const second = run.confirm?.visits ?? []; return completed(run).length === run.visits.length && second.some((v) => is(v.status, "browsing") || is(v.status, "waiting") || is(v.status, "interview")) ? second : run.visits; };
/** The headline of a running test and a line under it, in the words of what is tested. */
export function liveNews(run: Run, info: Pick<Stored, "status">, halt: Halt): { title: string; text: string } {
  const w = wordsOf(run.setup), words = liveWords(run.setup), all = onNow(run), at = (s: "waiting" | "browsing" | "interview" | "failed") => all.filter((v) => is(v.status, s)).length, there = at("browsing"), asked = at("interview"), wait = at("waiting"), lost = byParts(run) ? at("failed") : 0, over = all.length - there - asked - wait - lost;
  const done = over > 0 ? `${over} of ${all.length} ${over === 1 ? "has" : "have"} ${run.setup.battle ? "chosen" : "left"}.` : "", gone = lost ? ` ${count(lost)} couldn’t take part.` : "", later = wait > 0 ? `${gone} ${count(wait)} ${wait === 1 ? "hasn’t" : "haven’t"} started yet.` : gone, second = all !== run.visits;
  if (halt.ending) return { title: "Finishing up", text: "This takes a moment." };
  if (halt.paused) return { title: halt.paused, text: halt.held ? "" : `${done}${later}`.trim() };
  if (halt.away) return { title: halt.away, text: halt.how ?? "The test goes on as soon as it is there." };
  if (info.status === "queued") return { title: "Waiting to start", text: "" };
  if (!run.site) return { title: words.steps[0]!, text: `${w.Many} start right after this.` };
  if (wait === all.length) return { title: `Getting ${all.length === 1 ? `the ${w.one}` : "everyone"} ready`, text: run.setup.battle ? `Each ${w.one} gets the list in an order of their own.` : `Each ${w.one} gets a reason of their own first.` };
  if (there) return { title: `${count(there)} ${there === 1 ? "is" : "are"} still ${words.doing === "browsing" ? "looking around" : words.doing}`, text: `${second ? "A second group is checking what the first one found. " : ""}${done}${asked ? ` ${count(asked)} ${asked === 1 ? "is" : "are"} answering questions.` : ""}${later}`.trim() };
  if (asked) return { title: `${count(asked)} ${asked === 1 ? "is" : "are"} answering questions`, text: `${done}${later}`.trim() };
  if (wait) return { title: `${count(wait)} still to go`, text: done };
  return { title: "Writing the report", text: `Everyone is done. The report comes from ${plural(completed(run).length, "visit")}.` };
}

/** Whether this page can be closed, and whether an email follows. It never promises one that isn't sent. */
function useAway(run: Run, info: Stored, going: boolean): string | null {
  // An email goes to the person who started the test, unless they turned it off or a schedule started it.
  const chat = chatApp(run.setup.visitorModel), mine = going && info.mine && !info.schedule && !info.watch, { data } = useData("ready.of", mine ? {} : null);
  if (!going) return null;
  if (info.place === "mac") return `The test runs on ${info.mine ? "your" : "a teammate’s"} Mac and needs it to stay on.`;
  if (chat) return null;
  return data?.on ? (info.pair || info.study ? "You can close this page. We’ll email you when it and the tests that belong with it are done." : "You can close this page. We’ll email you when it’s done.") : "You can close this page. The test goes on without it.";
}

export function Spent({ info, chat }: { info: Stored; chat: string | null | undefined }) {
  if (chat) return <p className="text-meta">Played by {chat}</p>;
  const share = info.limit > 0 ? Math.min(100, Math.round((info.charged / info.limit) * 100)) : 0;
  return (
    <div className="w-full max-w-[300px]">
      <p className="mb-1.5 text-meta tabular-nums">{used(info.charged)} used of {creditNumber(info.limit)}</p>
      <div role="progressbar" aria-label="Used of the limit" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${used(info.charged)} of ${used(info.limit)}`} className="h-1.5 overflow-hidden rounded-full bg-current/20"><div className="h-full rounded-full bg-lime transition-[width] duration-500" style={{ width: `${share}%` }} /></div>
    </div>
  );
}

export function LiveHill({ run, info, halt, stage, picked, onPick, onMore, controls }: { run: Run; info: Stored; halt: Halt; /** What the runner says it is doing. */ stage: string; picked: string | null; onPick: (id: string) => void; onMore: () => void; controls: ReactNode }) {
  const people = halt.held ? [] : onNow(run), { title, text } = liveNews(run, info, halt), chat = chatApp(run.setup.visitorModel), kind = wordsOf(run.setup);
  const groups = useMemo(() => climbing(people), [people]), stood = faces(groups, (n) => (n < 3 ? 4 : 3)), talk = new Set(speakers(stood.map((s) => s.shown)).map((v) => v.id));
  const away = useAway(run, info, !halt.ending && !halt.paused && !halt.away && info.status !== "queued"), order = stood.flatMap((s) => s.shown), tab = order.find((v) => v.id === picked) ?? order[0];
  const place = new Map(stood.flatMap((s, n) => s.shown.map((v, i) => [v.id, { n, i, k: s.shown.length + (s.more ? 1 : 0) }] as const)));
  const says = (v: Visit) => { const s = v.steps.at(-1); return is(v.status, "waiting") ? "waiting to start" : is(v.status, "browsing") ? (s ? `${s.part ? `part ${s.part}` : `step ${v.steps.length}`}: ${s.act.comment}` : "arriving") : is(v.status, "interview") ? "answering questions" : is(v.status, "finished") ? (byParts(run) ? lower(endTitle(run, v)) : leftWords(run.setup, v)) : is(v.status, "stopped") ? "stopped" : "couldn’t finish"; };
  // One person after another on a terrace: side by side with room, on top of each other without.
  // Side by side, the first and last terrace are close to an edge, so a group there moves in until everyone is whole.
  const spot = (n: number, i: number, k: number) => ({ "--x": `clamp(${i * 54 + 34}px - ${((n + 0.5) / TOPS.length) * 100}cqw, ${(i - (k - 1) / 2) * 54}px, ${(1 - (n + 0.5) / TOPS.length) * 100}cqw - ${(k - 1 - i) * 54 + 34}px)`, "--y": `${-i * 46}px` }) as React.CSSProperties;
  const shift = "block transition-transform duration-[900ms] ease-in-out motion-reduce:transition-none translate-y-(--y) @min-[1180px]:translate-x-(--x) @min-[1180px]:translate-y-0";
  return (
    <HillScene flow night label="How far everyone is" tops={TOPS} words={<>
      <h2 className="text-balance font-display text-[32px] leading-[1.08] tracking-[-0.02em] @min-[700px]:text-[42px]" aria-live="polite">{title}</h2>
      {(text || info.status === "queued") && <HillText>{text || stage}</HillText>}
      {away && <p className="mt-1 max-w-[52ch] text-[15px] leading-[23px]">{away}</p>}
      <div className="mt-4 flex flex-col gap-4"><Spent info={info} chat={chat} /><div className="flex flex-wrap items-center gap-2">{controls}</div></div>
    </>}>
      {people.length > 0 && <div role="toolbar" aria-label={`${kind.Many} on the hill, by their steps so far`} onKeyDown={(e) => arrows(e)}>
        {/* Always in the same order in the page, so each person keeps their place in it and walks to the next terrace. */}
        {people.map((v) => {
          const p = place.get(v.id);
          if (!p) return null;
          const there = !is(v.status, "finished") && !is(v.status, "stopped") && !("failed" in v.status), said = talk.has(v.id) ? v.steps.at(-1)!.act.comment : null;
          return (
            <Stand key={v.id} tops={TOPS} n={p.n} className={cx(said && "z-[1]")}>
              <span className={shift} style={spot(p.n, p.i, p.k)}>
                {said && <span aria-hidden className="absolute bottom-full left-1/2 mb-2.5 hidden w-[min(200px,15cqw)] -translate-x-[calc(50%+var(--x))] rounded-control bg-white px-2.5 py-1.5 text-meta text-[#171f13] shadow-[0_6px_18px_rgb(0_0_0/0.25)] @min-[1180px]:block"><b className="font-semibold">{first(v)}</b> <span dir="auto" className="line-clamp-2">“{said}”</span></span>}
                <Face visit={v} label={`${v.persona.name}, ${says(v)}`} on={v.id === picked} dim={!there} plain={there} tab={v === tab ? 0 : -1} onClick={() => onPick(v.id)} />
              </span>
            </Stand>
          );
        })}
        {stood.map((s, n) => s.more > 0 && <Stand key={`more${n}`} tops={TOPS} n={n}><span className={shift} style={spot(n, s.shown.length, s.shown.length + 1)}><More n={s.more} label={`${s.more} more here. See everyone below`} tab={-1} onClick={onMore} /></span></Stand>)}
      </div>}
      {people.length > 0 && <p className="absolute bottom-3 right-gutter hidden rounded-chip bg-[#0e1408]/85 px-2 py-1 text-meta text-white @min-[1180px]:block">The higher someone stands, {byParts(run) ? "the further they have got" : "the more steps they have taken"}. Faded people have {byParts(run) ? "finished or stopped" : "left"}.</p>}
    </HillScene>
  );
}

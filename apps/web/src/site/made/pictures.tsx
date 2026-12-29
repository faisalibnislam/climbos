/* eslint-disable @next/next/no-img-element */
// One drawn picture for each page, of the moment its test is about: viewers walking along a film, listeners riding a song, bookmarks left in a novel, faces at a shelf, buyers in a street of shops, a CV sorted into trays, guests at a toast.
// Each is drawn from the same made-up test as the parts of its report, so the two always agree. The moving is plain CSS (made.css); how long each move takes comes from how far somebody got.
import { clock } from "@climbos/engine/media";
import { completed, faceOf, faceUrl, onShelf, results, staying, type Run } from "@climbos/engine";
import type { CSSProperties, ReactNode } from "react";
import { Hill } from "../hill";
import { cx } from "../look";
import { Note, who } from "../mock/people";
import { still } from "./film";
import "./made.css";
import { CARDS, CHAPTERS, CV, FILM, JOB, NOVEL, sampleRun, SHOPS, SONG, songSound } from "./samples";
import { Stage } from "./stage";

const css = (o: Record<string, string | number>) => o as CSSProperties, pc = (n: number) => `${Math.round(n * 10000) / 100}%`;
/** How long the main move of a picture takes, in seconds. With what comes before and after it, a picture is still after five. */
const T = 3.9;
/** Where somebody stopped: the last part they reached, and what they said there. */
const stops = (run: Run) => completed(run).map((v) => ({ name: v.persona.name, face: who(v.persona.name).face, part: v.steps.length, said: v.steps.at(-1)!.act.comment, end: v.leaveReason === "seen_enough" }));
const said = (run: Run, name: string) => completed(run).find((v) => v.persona.name === name)!.steps.map((s) => s.act.comment);
/** “2 took it”, or on a phone only the 2, under a caption for the whole row. */
const Count = ({ n, says }: { n: number; says: string }) => <><b data-n={n}>{n || "Nobody"}</b><span> {says}</span></>;
const Face = ({ src, className, style }: { src: string; className?: string; style?: CSSProperties }) => <img src={src} alt="" width={44} height={44} className={cx("m-face", className)} style={style} />;
/** What people say, under the picture where it is too narrow to hold it, and for screen readers everywhere. */
const Said = ({ all, always }: { all: [string, string][]; always?: boolean }) => <ul className={cx("mt-4 grid gap-2.5", always ? "@min-[640px]:grid-cols-3" : "@min-[760px]:sr-only")}>{all.map(([name, say]) => <li key={name} className="flex"><Note name={name} say={say} className="lifted w-full" /></li>)}</ul>;

// ---- Videos: the film as a strip, and under it a hillside that drops where viewers leave

function Film() {
  const run = sampleRun("film"), all = staying(run), of = all[0]!.here, cols = all.length, level = (i: number) => all[i]!.here / of;
  // Whoever stays longest walks in front, so the others only have to stop.
  const walk = stops(run).sort((a, b) => b.part - a.part || Number(b.end) - Number(a.end)), notes: [string, string][] = [["Carlos Mendoza", said(run, "Carlos Mendoza")[1]!], ["Maya Thompson", said(run, "Maya Thompson")[2]!]];
  return (
    <Stage alt={`A film as a strip of six pictures. Under it six viewers walk along. Two stop at the logo and one while Tessa talks. Three see the end.`} back={<Hill tone="night" />} notes={<Said all={notes} />}>
      <div className="film" style={css({ "--t": `${T}s`, "--cols": cols })}>
        <div className="film-strip">{FILM.map(([at], i) => <span key={at} style={css({ "--at": `${(i / cols) * T}s` })}><img src={still(i)} alt="" width={200} height={125} /><b>{clock(at)}</b></span>)}<i className="film-head" /></div>
        <div className="film-land">
          <div className="film-stairs">{all.map((s, i) => <i key={s.part} className={cx(i + 1 < cols && level(i + 1) < level(i) && "drop")} style={{ height: pc(level(i)) }}>{(!i || level(i) < level(i - 1)) && <b>{s.here}{i ? "" : " watching"}</b>}</i>)}</div>
          {walk.map((v, slot) => {
            const beside = walk.filter((x) => x.part === v.part).indexOf(v), took = (v.part / cols) * T, ends = `calc(${(v.part / cols) * 100}cqw - var(--f) - ${beside} * var(--gap) - 4px)`, up = (i: number) => `calc(${-level(i)} * var(--rise))`;
            const frames = Array.from({ length: v.part }, (_, i) => { const from = (i / v.part) * 100 + (i ? 3 : 0), to = ((i + 1) / v.part) * 100; return `${from}%{translate:0 ${up(i)}}${to}%{translate:0 ${up(i)}}`; }).join("");
            return <span key={v.name} className="film-walk" style={css({ "--from": `calc(${walk.length - 1 - slot} * var(--gap))`, "--to": ends, "--took": `${took}s`, translate: `0 ${up(v.part - 1)}`, animationName: `m-walk,film-${slot}` })}><style>{`@keyframes film-${slot}{${frames}}`}</style><Face src={v.face} className={v.end ? "" : "gone"} style={css({ "--at": `${took + 0.1}s` })} /></span>;
          })}
          {notes.map(([name, say]) => { const v = walk.find((x) => x.name === name)!, beside = walk.filter((x) => x.part === v.part).indexOf(v); return <span key={name} className={cx("film-note m-in", !notes.findIndex(([x]) => x === name) && "before")} style={css({ left: `calc(${pc(v.part / cols)} - var(--f) / 2 - ${beside} * var(--gap) - 4px)`, "--down": `calc(${1 - level(v.part - 1)} * var(--rise))`, "--at": `${(v.part / cols) * T + 0.3}s` })}><Note name={name} say={say} /></span>; })}
        </div>
      </div>
    </Stage>
  );
}

// ---- Sound: the loudness of the song, and a lane for each listener

const BARS = 72;
function Song() {
  const run = sampleRun("song"), parts = run.work!.parts, all = stops(run), order = ["Ingrid Solberg", "Carlos Mendoza", "Maya Thompson", "Robert Hayes", "Kwame Asante", "Priya Nair"], best = { "Ingrid Solberg": 5, "Maya Thompson": 4, "Kwame Asante": 7 } as Record<string, number>;
  const bars = Array.from({ length: BARS }, (_, i) => { const from = Math.floor((i / BARS) * SONG.seconds), to = Math.floor(((i + 1) / BARS) * SONG.seconds), some = songSound.loudness.slice(from, to); return some.reduce((a, b) => a + b, 0) / some.length; });
  const lanes = order.map((name) => { const v = all.find((x) => x.name === name)!, far = parts[v.part - 1]!.to / SONG.seconds; return { ...v, far, say: v.end ? said(run, name)[best[name]!]! : v.said, at: clock(parts[v.part - 1]!.to) }; });
  return (
    <Stage alt={`A song as a row of bars, loud and soft. Below it six listeners ride along on lines of their own. Two skip before the singing starts at 0:30, one at 2:06, and three hear it to the end.`} back={<Hill tone="mist" />} notes={<ul className="sr-only">{lanes.map((l) => <li key={l.name}>{l.name}, {l.end ? "to the end" : `skipped before ${l.at}`}: “{l.say}”</li>)}</ul>}>
      <div className="song" style={css({ "--t": `${T}s` })}>
        <div className="song-top"><svg viewBox="0 0 64 64" className="song-cover"><rect width="64" height="64" fill="#2b3a5e" /><circle cx="47" cy="16" r="7" fill="#fcd9b6" /><path d="M0 45h64v19H0z" fill="#1b2540" /><path d="M10 26h38a5 5 0 0 1 5 5v18H7V30a4 4 0 0 1 3-4z" fill="#c8472f" /><path d="M12 31h9v8h-9zM24 31h9v8h-9zM36 31h11v8H36z" fill="#ffe3a8" /><circle cx="17" cy="50" r="5" fill="#11150f" /><circle cx="42" cy="50" r="5" fill="#11150f" /></svg><span><b>{SONG.title}</b><small>{SONG.by}</small></span><small className="song-list">3 of 12 in “A long drive home”</small></div>
        <div className="song-wave">{bars.map((h, i) => <i key={i} style={css({ height: pc(0.08 + h * 0.92), "--at": `${(i / BARS) * T}s` })} />)}<em style={{ left: pc(30 / SONG.seconds) }}><span>The singing starts</span></em></div>
        <div className="song-lanes">{lanes.map((l) => <div key={l.name} className={cx("song-lane", l.end && "whole", l.far < 0.45 && "early")} style={css({ "--far": l.far, "--took": `${l.far * T}s`, "--at": `${l.far * T + 0.15}s` })}><i /><span className="song-ride"><Face src={l.face} /></span><p className="m-in"><b>“{l.say}”</b><small>{l.end ? "Heard it to the end" : `Skipped before ${l.at}`}</small></p></div>)}</div>
      </div>
    </Stage>
  );
}

// ---- Writing: a shelf with one book pulled out, and the same book lying down with everybody's bookmark in it

const SPINES: [title: string, color: string, ink: string, wide: number, tall: number][] = [["The Pell Umbrella", "#2f6670", "#fff", 34, 88], ["A Walk to Tunnwick", "#e8b04a", "#3b2a08", 26, 80], ["Eleven Ducks", "#fffaf0", "#7a2f1c", 40, 94], ["The Quillbeck Affair", "#7a2f4f", "#ffe3ec", 30, 84], [NOVEL.title, "#1d2f4d", "#f7d046", 44, 96], ["North of Tunnwick", "#94c256", "#1e2719", 28, 78], ["Moths of Greyling Hall", "#5b4a2f", "#f3dcc0", 36, 90], ["Goodnight, Station Master", "#b23c25", "#fff3e4", 30, 86], ["Rain on Umberfield", "#93bfc4", "#12343b", 26, 82]];
/** Bookmarks no closer than one row, in the order of the book, each as near to its own page as the others leave room for. */
function apart(at: number[], row: number): number[] { const out = [...at]; for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! + row); if (out.at(-1)! > 1 - row / 2) { out[out.length - 1] = 1 - row / 2; for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i]!, out[i + 1]! - row); } return out; }
function Novel() {
  const run = sampleRun("novel"), all = stops(run).sort((a, b) => a.part - b.part), rows = apart(all.map((v) => (v.part - 0.5) / CHAPTERS.length), 1 / 6), name = (part: number) => (part === CHAPTERS.length ? "The last page" : CHAPTERS[part - 1]!.split(":")[0]!);
  return (
    <Stage alt={`A bookshelf with one novel pulled out. The same book lies beside it with six bookmarks: one in chapter 1, two in chapter 4, one in chapter 9 and two at the last page.`} back={<Hill tone="dawn" />} notes={<ul className="sr-only">{all.map((v) => <li key={v.name}>{v.name}, {name(v.part)}: “{v.said}”</li>)}</ul>}>
      <div className="novel">
        <div className="novel-shelf"><div className="novel-spines">{SPINES.map(([title, color, ink, wide, tall]) => <span key={title} className={cx(title === NOVEL.title && "ours")} style={css({ "--w": wide, height: `${tall}%`, background: color, color: ink })}><b>{title}</b></span>)}</div><div className="novel-board" /></div>
        <div className="novel-lying">
          <div className="novel-book"><div className="novel-pages">{[2, 5, 10].map((c) => <i key={c} style={{ top: pc((c - 0.5) / CHAPTERS.length) }}><small>{name(c)}</small></i>)}</div></div>
          <div className="novel-marks">{all.map((v, i) => <div key={v.name} className={cx("novel-mark", v.end && "whole")} style={css({ top: pc(rows[i]!), "--at": `${0.9 + i * 0.5}s` })}><i /><Face src={v.face} /><p><b>“{v.said}”</b><small>{v.end ? "Read to the last page" : `Stopped in ${name(v.part).toLowerCase()}`}</small></p></div>)}</div>
        </div>
      </div>
    </Stage>
  );
}

// ---- Ideas: a shelf of tea. Who saw what first stands above it, who took what below

const PACKS: Record<string, ReactNode> = {
  "Coppervane Green": <svg viewBox="0 0 90 130"><path d="M12 22h66l6 100a6 6 0 0 1-6 6H12a6 6 0 0 1-6-6z" fill="#b5622d" /><path d="M12 22 18 8h54l6 14z" fill="#8a4a20" /><path d="M20 52h50v44H20z" fill="#fff3e4" /><path d="M45 58v30M32 66h26M58 66l-5-6M58 66l-5 6" stroke="#b5622d" strokeWidth="4" fill="none" strokeLinecap="round" /></svg>,
  "Quillbeck Loose Leaf": <svg viewBox="0 0 90 130"><rect x="4" y="22" width="82" height="106" rx="4" fill="#7a2f4f" /><path d="M4 50h82v16H4z" fill="#ffe3ec" /><path d="M38 22h14v106H38z" fill="#ffe3ec" /><path d="M45 22c-22-22-32-2-8 0M45 22c22-22 32-2 8 0" fill="none" stroke="#ffe3ec" strokeWidth="6" strokeLinecap="round" /></svg>,
  "Umberfield Breakfast": <svg viewBox="0 0 90 130"><path d="M8 14h74v108a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z" fill="#f7d046" /><path d="M8 14h74v14H8z" fill="#d9a514" /><circle cx="45" cy="66" r="20" fill="#c8472f" /><path d="M8 88c18-14 34-14 46-4 10 8 20 8 28 2v36a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6z" fill="#5b4a2f" /></svg>,
  "Larkmoor Spring Tea": <img src="/site/pictures/tin-rose.webp" alt="" width={423} height={640} />,
};
function TeaShelf() {
  const run = sampleRun("shelf"), s = onShelf(run)!, price = { "Coppervane Green": "$16", "Larkmoor Spring Tea": "$14", "Quillbeck Loose Leaf": "$12", "Umberfield Breakfast": "$9" } as Record<string, string>, face = (id: string) => who(run.visits.find((v) => v.id === id)!.persona.name).face;
  const order = ["Quillbeck Loose Leaf", "Umberfield Breakfast", "Larkmoor Spring Tea", "Coppervane Green"].map((n) => s.things.find((t) => t.name === n)!), at = new Map([...order.map((t, i) => [t.id, i] as const), ["", order.length]]), notes: [string, string][] = [["Priya Nair", said(run, "Priya Nair")[0]!], ["Ingrid Solberg", s.why.against.find((w) => w.visitor === "V05")!.said], ["Kwame Asante", said(run, "Kwame Asante")[0]!]];
  // Everybody starts at what they saw first and ends at what they took, or beside the shelf with nothing.
  const Took = ({ id, all }: { id: string; all: string[] }) => <div className="took">{all.map((v, i) => { const first = s.things.find((t) => t.noticed.includes(v))!; return <Face key={v} src={face(v)} className="moved" style={css({ "--dx": at.get(first.id)! - at.get(id)!, /* They stand side by side at both ends of the way. */ "--by": first.noticed.indexOf(v) - (first.noticed.length - 1) / 2 - (i - (all.length - 1) / 2), "--at": `${1.5 + i * 0.35 + at.get(id)! * 0.25}s` })} />; })}</div>;
  return (
    <Stage alt={`Four teas on a shelf. Three of six shoppers saw the yellow one first, two the box with the ribbon and one the Larkmoor tin. Two took the ribbon box, two the Larkmoor tin, one the yellow one, and one took nothing.`} back={<Hill tone="lime" />} notes={<Said all={notes} always />}>
      <div className="tea"><em>Saw it first</em><em>Took it</em>
        {order.map((t, i) => <div key={t.id} className={cx("tea-one", t.own && "ours")}><p className="tea-seen m-pop" style={css({ "--at": `${0.3 + i * 0.22}s` })}><Count n={t.noticed.length} says="saw it first" /></p><div className="tea-pack"><span>{PACKS[t.name]}</span></div><div className="tea-board"><span>{price[t.name]}</span></div><Took id={t.id} all={t.chosen} /><p className="tea-took m-pop" style={css({ "--at": `${T + 0.3}s` })}><Count n={t.chosen.length} says="took it" /></p></div>)}
        <div className="tea-one none"><p className="tea-seen" /><div className="tea-pack"><span><svg viewBox="0 0 90 130"><path d="M20 78 32 44M70 78 58 44" stroke="#1e2719" strokeWidth="5" strokeLinecap="round" /><path d="M8 76h74l-9 44a6 6 0 0 1-6 5H23a6 6 0 0 1-6-5z" fill="none" stroke="#1e2719" strokeWidth="5" strokeLinejoin="round" /><path d="M31 90v22M45 90v22M59 90v22" stroke="#1e2719" strokeWidth="4" strokeLinecap="round" /></svg></span></div><div className="tea-gap" /><Took id="" all={s.nothing} /><p className="tea-took m-pop" style={css({ "--at": `${T + 0.3}s` })}><Count n={s.nothing.length} says="took nothing" /></p></div>
      </div>
    </Stage>
  );
}

// ---- Competitors: a street with four shops, and six buyers who go in and out of them

const HOUSES: Record<string, { wall: string; roof: string; door: string; awning: [string, string]; top: ReactNode }> = {
  own: { wall: "#fffaf0", roof: "#234432", door: "#234432", awning: ["#234432", "#fffaf0"], top: <path d="M10 70 100 14l90 56z" fill="#234432" /> },
  quillbeck: { wall: "#f3d3de", roof: "#7a2f4f", door: "#7a2f4f", awning: ["#7a2f4f", "#ffe3ec"], top: <path d="M10 70V44a20 20 0 0 1 20-20h140a20 20 0 0 1 20 20v26z" fill="#7a2f4f" /> },
  umberfield: { wall: "#efdcb0", roof: "#5b4a2f", door: "#5b4a2f", awning: ["#f2a63b", "#fff6df"], top: <path d="M10 70V42h30V22h40v20h40V22h40v20h30v28z" fill="#5b4a2f" /> },
  coppervane: { wall: "#f6c79c", roof: "#b5622d", door: "#8a4a20", awning: ["#b5622d", "#fff3e4"], top: <path d="M10 70C10 30 50 12 100 12s90 18 90 58z" fill="#b5622d" /> },
};
function Street() {
  const run = sampleRun("battle"), rows = results(run), order = ["umberfield", "own", "quillbeck", "coppervane"], count = (id: string) => rows.find((r) => r.site === id)!, x = (id: string | null) => (id ? order.indexOf(id) : order.length), ending = new Map<string | null, string[]>();
  for (const v of run.visits) ending.set(v.chose!.site, [...(ending.get(v.chose!.site) ?? []), v.id]);
  const notes: [string, string][] = ["Priya Nair", "Ingrid Solberg", "Carlos Mendoza"].map((n) => [n, run.visits.find((v) => v.persona.name === n)!.chose!.why]);
  return (
    <Stage alt={`A street with four tea shops. Six buyers go in and out of them. Three end up at Quillbeck, two at Larkmoor Tea, and one goes home with nothing.`} back={<span aria-hidden="true" className="street-sky grain" />} notes={<Said all={notes} always />}>
      <div className="street"><em>Chose it</em>
        {order.map((id) => { const h = HOUSES[id]!, r = count(id); return (
          <div key={id} className={cx("house", id === "own" && "ours")}>
            <p className="house-won m-pop" style={css({ "--at": `${T + 0.5}s` })}><Count n={r.chosen} says="chose it" /></p>
            <div className="house-front"><svg viewBox="0 0 200 250">{h.top}<path d="M18 66h164v184H18z" fill={h.wall} /><path d="M30 82h140v26H30z" fill={h.roof} /><path d="M32 152h72v66H32z" fill="#cfe5ea" /><path d="M32 196h72v22H32z" fill={h.roof} opacity=".85" /><path d="M42 178h12v18H42zM60 172h14v24H60zM80 180h14v16H80z" fill={h.awning[0]} /><path d="M120 146h50v104h-50z" fill="#11150f" /><path className="house-door" d="M120 146h50v104h-50z" fill={h.door} /><circle className="house-door" cx="162" cy="200" r="3.500" fill="#f7d046" />{Array.from({ length: 8 }, (_, i) => <path key={i} d={`M${22 + i * 19.5} 116h19.500v20a9.750 9 0 0 1-19.500 0z`} fill={h.awning[i % 2]} />)}</svg><b className="house-sign">{SHOPS.find(([s]) => s === id)![1].replace(" Tea", "")}</b></div>
          </div>); })}
        <div className="house stop"><p className="house-won m-pop" style={css({ "--at": `${T + 0.5}s` })}><Count n={count("").chosen} says="chose none" /></p><svg viewBox="0 0 200 250"><path d="M96 92h9v158h-9z" fill="#1e2719" /><circle cx="100" cy="70" r="34" fill="#fff" stroke="#1e2719" strokeWidth="7" /><path d="M84 58h32a4 4 0 0 1 4 4v18H80V62a4 4 0 0 1 4-4zM88 80v6M112 80v6M80 71h40" fill="none" stroke="#1e2719" strokeWidth="5" strokeLinecap="round" /></svg></div>
        <div className="street-ground">{run.visits.map((v, n) => {
          const goes = v.steps.map((s) => s.site!), mates = ending.get(v.chose!.site)!, i = mates.indexOf(v.id), home = x(v.chose!.site), each = 100 / goes.length;
          // In at every door they opened and out again. `translate` counts in fifths of the street.
          const frames = goes.map((g, k) => { const a = k * each, at = `translate:calc(${(x(g) + 0.725) * 20}cqw - var(--f) / 2)`; return `${a + each * (k ? 0.4 : 0.35)}%{${at} 0;scale:1;opacity:1}${a + each * 0.55}%{${at} -34px;scale:.62;opacity:0}${a + each * 0.8}%{${at} -34px;scale:.62;opacity:0}${a + each * 0.95}%{${at} 0;scale:1;opacity:1}`; }).join("");
          return <span key={v.id} className="buyer" style={css({ translate: `calc(${home * 20 + 10}cqw - var(--f) / 2 + ${i - (mates.length - 1) / 2} * var(--gap)) 0`, animationName: `buyer-${n}`, "--at": `${n * 0.14}s` })}><style>{`@keyframes buyer-${n}{0%{translate:${-14 - n * 4}cqw 0;scale:1;opacity:1}${frames}}`}</style><Face src={who(v.persona.name).face} /></span>;
        })}</div>
      </div>
    </Stage>
  );
}

// ---- Jobs and career: a CV held against the ad, and the tray each reader puts it in

/** Whether what the ad asks for can be found in the CV, in the ad's order. */
const ASKED = ["there", "there", "partly", "missing"] as const, FOUND = { there: ["✓", "In the CV"], partly: ["?", "Only half said"], missing: ["×", "Not in the CV"] } as const;
const TRAYS = [["act_now", "Would talk to them now"], ["maybe_later", "Maybe later"], ["unlikely", "Unlikely"]] as const;
function Pile() {
  const all = completed(sampleRun("cv")).map((v, n) => ({ n, name: v.persona.name, by: { name: v.persona.name, age: v.persona.age, job: v.persona.occupation, face: faceUrl(faceOf(v.persona)) }, intent: v.interview!.intent, said: v.steps.at(-1)!.act.comment }));
  const notes = ["Katarzyna Wolska", "Mateus Carvalho", "Philippa Garrow"].map((name) => all.find((v) => v.name === name)!), at = (s: number) => css({ "--at": `${s}s` });
  return (
    <Stage alt="An ad for a head baker, and a CV beside it with its best lines marked. The ad asks for four things. Two are in the CV, one is only half said and one, a food hygiene certificate, is missing. Three of six people who hire would talk to this person now, two maybe later, and one is unlikely to." back={<Hill tone="mist" />} notes={<ul className="pile-notes mt-6 grid gap-2.5 @min-[640px]:grid-cols-3">{notes.map((v) => <li key={v.name} className="flex"><Note name={v.name} by={v.by} say={v.said} className="lifted w-full" /></li>)}</ul>}>
      <div className="pile">
        <div className="pile-ad"><small>The ad</small><b>{JOB.title}, {JOB.at}</b><ul>{JOB.asks.map((a, i) => <li key={a} className={ASKED[i]}><i className="m-pop" style={at(0.9 + i * 0.45)}>{FOUND[ASKED[i]!][0]}</i><span>{a}<small className="m-in" style={at(1 + i * 0.45)}>{FOUND[ASKED[i]!][1]}</small></span></li>)}</ul></div>
        <div className="pile-cv">
          <p className="pile-name">{CV.name}</p><p className="pile-reach">{CV.reach}</p>
          <p className="pile-about"><s>{CV.about}</s></p>
          {CV.jobs.map(([job, years, did], n) => <div key={job} className="pile-job"><p><b>{job}</b><small>{years}</small></p><ul>{did.map((d, i) => <li key={d}>{n ? d : <mark style={at(0.7 + i * 0.6)}>{d}</mark>}</li>)}</ul></div>)}
          <p className="pile-skills"><b>Skills</b> <mark style={at(1.9)}>{CV.skills.split(", ").slice(0, 3).join(", ")}</mark>, {CV.skills.split(", ").slice(3).join(", ")}</p>
        </div>
        <div className="pile-trays">{TRAYS.map(([intent, says]) => { const here = all.filter((v) => v.intent === intent); return (
          <div key={intent} className="pile-tray"><div className="pile-in">{here.map((v) => <Face key={v.name} src={v.by.face} className="pile-face" style={at(2 + v.n * 0.32)} />)}</div><div className="pile-edge" /><p><b>{here.length}</b> <span>{says}</span></p></div>); })}</div>
      </div>
    </Stage>
  );
}

// ---- Everyday: a toast on four cards, and six guests at a table who listen for as long as it holds them

const Glass = ({ up, at }: { up: boolean; at: number }) => <svg viewBox="0 0 30 56" className={cx("room-glass", up && "up")} style={css({ "--at": `${at}s` })}><path d="M5 2h20c1 13-1 24-10 26C6 26 4 15 5 2z" fill="#fff" opacity=".62" /><path d="M5.600 11h18.800c-.6 9-3 15.500-9.400 17-6.400-1.500-8.800-8-9.400-17z" fill="#f2c14b" /><path d="M15 28v20M7 51.500c0-3 16-3 16 0z" fill="#fff" stroke="#fff" strokeWidth="2.500" strokeLinecap="round" /></svg>;
function Toast() {
  const run = sampleRun("speech"), all = staying(run), parts = all.length, guests = stops(run), when = (part: number) => (part / parts) * T, says = (part: number) => `“${all[part - 1]!.title}”`;
  const notes: [string, string][] = ["Carlos Mendoza", "Kwame Asante", "Robert Hayes"].map((n) => [n, guests.find((g) => g.name === n)!.said]);
  return (
    <Stage alt="A wedding toast on four cards, hung on a line. Below it six guests sit at a table. Two stop listening during the thank-yous and one at the story of the goat. The other three hear it to the end and raise their glasses." back={<Hill tone="dawn" />} notes={<Said all={notes} always />}>
      <div className="room">
        <div className="room-line"><svg viewBox="0 0 100 10" preserveAspectRatio="none"><path d="M0 1Q12.500 9 25 5T50 5 75 5 100 1" fill="none" stroke="#7a2f1c" strokeWidth="1.500" vectorEffect="non-scaling-stroke" /></svg>{all.map((s, i) => <div key={s.part} className="room-card" style={css({ "--at": `${(i / parts) * T}s`, "--turn": `${[-1.6, 1.2, -0.8, 1.7][i]}deg` })}><i /><b>{s.title}</b><span>{CARDS[i]}</span><small><em>{s.here}</em> listening</small></div>)}</div>
        <div className="room-table">
          {guests.map((g) => <div key={g.name} className={cx("room-guest", !g.end && "lost")}><Face src={g.face} className={g.end ? "" : "gone"} style={css({ "--at": `${when(g.part) - 0.3}s` })} /><Glass up={g.end} at={T + 0.1} /><p className="m-in" style={css({ "--at": `${g.end ? T + 0.3 : when(g.part) - 0.2}s` })}>{g.end ? "Heard it all" : <>Lost at <span>{says(g.part)}</span></>}</p></div>)}
          <div className="room-cloth" />
        </div>
      </div>
    </Stage>
  );
}

/** The picture of each page. The home page shows them too. */
export const PICTURE = { "/test/videos": Film, "/test/music-and-audio": Song, "/test/writing": Novel, "/test/ideas-and-names": TeaShelf, "/test/competitors": Street, "/test/jobs-and-career": Pile, "/test/everyday": Toast } as const;

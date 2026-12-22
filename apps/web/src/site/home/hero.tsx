"use client";
/* eslint-disable @next/next/no-img-element */
// The picture at the top: three scenes that take turns, each a person, a few flat shapes and two pieces of the product.
import { useEffect, useState, type ReactNode } from "react";
import { Grade, Icon, IconButton, Tag } from "@/ui/kit";
import { cx } from "../look";
import { Brand } from "../mock/logos";

const Arrow = ({ className }: { className?: string }) => <svg width="30" height="34" viewBox="0 0 24 28" aria-hidden="true" className={cx("absolute z-10", className)}><path d="M2 1.5l19.5 12.2-8.6 1.9-4.6 8.2z" fill="#171f13" stroke="#fff" strokeWidth="2" strokeLinejoin="round" /></svg>;
const Card = ({ className, children }: { className: string; children: ReactNode }) => <div className={cx("float lifted absolute z-[3] p-4 text-left sm:p-5", className)}>{children}</div>;
const left = "left-3 top-5 w-[210px] sm:left-[5%] sm:top-[17%] sm:w-[310px]", right = "bottom-5 right-3 w-[205px] sm:right-[6%] sm:bottom-auto sm:top-[37%] sm:w-[290px]";
const PATIENCE = [100, 78, 47, 29, 21, 2], at = (v: number, n: number) => `${6 + n * 49} ${70 - v * 0.6}`;

const SCENES: { person: string; name: string; shapes: ReactNode; cards: ReactNode }[] = [
  { person: "phone", name: "A dead button",
    shapes: <><polygon points="330,30 560,300 480,520 205,390" fill="var(--ink)" /><g fill="var(--lilac)"><polygon points="880,250 965,60 1000,76 915,266" /><polygon points="935,275 1020,85 1055,101 970,291" /><polygon points="990,300 1075,110 1110,126 1025,316" /></g><rect x="1130" y="0" width="112" height="520" fill="var(--ink)" /><g fill="var(--marigold)"><circle cx="1186" cy="56" r="56" /><circle cx="1186" cy="168" r="56" /><circle cx="1186" cy="280" r="56" /><circle cx="1186" cy="392" r="56" /><circle cx="1186" cy="504" r="56" /></g></>,
    cards: <>
      <Card className={left}><Tag text="Critical" tone="red" /><p className="mt-2.5 font-display text-[20px] leading-6 tracking-[-0.02em] sm:text-[25px] sm:leading-[29px]">The main button does nothing</p><p className="mt-1 text-ui text-[#5c6058]">2 of 6 visitors ran into it</p><span className="mt-4 hidden h-11 items-center bg-[#31543d] px-5 text-[15px] font-medium text-white outline-[3px] outline-offset-[3px] outline-[#a12f4b] outline-solid sm:inline-flex">Find my tea</span><Arrow className="-bottom-4 left-[150px] max-sm:hidden" /></Card>
      <Card className={right}><p className="font-display text-[20px] leading-6 tracking-[-0.02em] sm:text-[25px]">Patience left</p><p className="mt-1 flex items-baseline gap-2"><span className="text-[42px] font-medium leading-none tracking-[-0.04em] sm:text-[58px]">2%</span><span className="text-ui">after five steps</span></p>
        <svg viewBox="0 0 258 78" className="mt-3 w-full" aria-hidden="true"><path d={`M${PATIENCE.map(at).join("L")}`} fill="none" stroke="#6fa02f" strokeWidth="3" />{PATIENCE.map((v, n) => <circle key={n} cx={6 + n * 49} cy={70 - v * 0.6} r="5" fill={v < 35 ? "#a12f4b" : "#fff"} stroke={v < 35 ? "#a12f4b" : "#6fa02f"} strokeWidth="3" />)}</svg></Card></> },
  { person: "glasses", name: "The small print",
    shapes: <><rect x="0" y="0" width="215" height="520" fill="var(--lilac)" />{[0, 1, 2, 3, 4].map((n) => <path key={n} d={`M0 ${n * 108}a108 54 0 0 0 215 0z`} fill="var(--ink)" />)}<path d="M880 520V120a400 400 0 0 1 400 400z" fill="var(--marigold)" /><polygon points="560,40 760,0 830,520 430,520" fill="var(--ink)" /></>,
    cards: <>
      <Card className={left}><p className="hidden text-[#c9bb9d] sm:block sm:text-[15px] sm:leading-[23px]">Renews for 12 months. Cancel by post up to 30 days before your renewal date.</p><p className="font-display text-[18px] leading-[22px] tracking-[-0.02em] sm:mt-3 sm:border-t sm:border-line-2 sm:pt-3 sm:text-[23px] sm:leading-7">“I can hardly read that, so I’ll ask my daughter first”</p><Arrow className="-right-3 top-9 max-sm:hidden" /></Card>
      <Card className={right}><div className="flex items-center gap-3"><Grade letter="C" size={52} /><p><span className="block font-display text-[22px] leading-6 tracking-[-0.02em] sm:text-[25px]">71 of 100</span><span className="text-ui text-[#5c6058]">Larkmoor Tea</span></p></div><ul className="mt-4 hidden divide-y divide-line-2 border-t border-line-2 text-ui sm:block">{([["Dead button", "Critical", "red"], ["Wrong basket price", "Critical", "red"], ["Surprise delivery charge", "High", "amber"]] as const).map(([t, l, c]) => <li key={t} className="flex items-center justify-between py-2">{t}<Tag text={l} tone={c} /></li>)}</ul></Card></> },
  { person: "tablet", name: "The version they’d open",
    shapes: <><polygon points="250,-20 540,130 330,540 40,390" fill="var(--marigold)" /><g fill="var(--ink)">{[0, 1, 2].flatMap((a) => [0, 1, 2, 3].map((b) => <circle key={`${a}${b}`} cx={232 + a * 88 - b * 46} cy={52 + a * 46 + b * 92} r="37" />))}</g><rect x="840" y="60" width="400" height="104" fill="var(--ink)" /><rect x="920" y="164" width="320" height="104" fill="var(--lilac)" /><rect x="1000" y="268" width="240" height="104" fill="var(--ink)" /><rect x="1080" y="372" width="160" height="148" fill="var(--lilac)" /></>,
    cards: <>
      <Card className={left}><p className="mb-3 text-ui text-[#5c6058]">Search: tea timer</p><div className="flex items-center gap-3 [--u:1px]"><Brand name="Larkmoor Tea" size={46} /><p><span className="block text-[14px] font-medium sm:text-[16px]">Larkmoor Steep Timer</span><span className="mt-0.5 block bg-lime px-1 text-ui sm:inline-block">The right minute for every tea</span></p></div><p className="mt-3 hidden border-t border-line-2 pt-3 font-display text-[21px] leading-6 tracking-[-0.02em] sm:block">“I get it at once”</p><Arrow className="-bottom-3 right-10" /></Card>
      <Card className={right}><p className="font-display text-[20px] leading-6 tracking-[-0.02em] sm:text-[25px]">Version B wins</p><p className="mt-1 text-ui text-[#5c6058]">Which subject line would you open?</p>{([["A", 3, "bg-[#d9dcd3]"], ["B", 7, "bg-lime"]] as const).map(([v, n, c]) => <p key={v} className="mt-3 flex items-center gap-2.5 text-[15px]"><span className="w-3 font-medium">{v}</span><span className="h-7 flex-1 bg-shell"><span className={cx("block h-full", c)} style={{ width: `${n * 10}%` }} /></span><span className="whitespace-nowrap tabular-nums">{n} of 10</span></p>)}</Card></> },
];
export function Hero() {
  const [on, setOn] = useState(0), [playing, setPlaying] = useState(false);
  useEffect(() => { setPlaying(!matchMedia("(prefers-reduced-motion: reduce)").matches); }, []);
  useEffect(() => { if (!playing) return; const t = setTimeout(() => setOn((on + 1) % SCENES.length), 6500); return () => clearTimeout(t); }, [playing, on]);
  return (
    <div>
      <div aria-hidden="true" className="grid-ink relative h-[500px] overflow-hidden sm:h-[540px]">
        {SCENES.map((s, n) => (
          <div key={s.person} className="scene" data-on={n === on}>
            <svg viewBox="0 0 1280 520" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full">{s.shapes}</svg>
            <img src={`/site/pictures/${s.person}.webp`} alt="" width={900} height={900} loading={n ? "lazy" : "eager"} fetchPriority={n ? "low" : "high"} className="who absolute bottom-0 left-1/2 z-[2] h-[390px] w-auto max-w-none -translate-x-1/2 sm:h-[530px]" />
            {s.cards}
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-center gap-2">
        <IconButton name={playing ? "pause" : "play"} title={playing ? "Pause the pictures" : "Play the pictures"} onClick={() => setPlaying(!playing)} />
        {SCENES.map((s, n) => <button key={s.name} type="button" aria-pressed={n === on} onClick={() => { setPlaying(false); setOn(n); }} className={cx("h-8 border border-lime-ink px-3 text-ui max-sm:w-10", n === on ? "bg-lime-ink text-white" : "text-lime-ink hover:bg-lime-hover")}><span className="max-sm:sr-only">{s.name}</span><span className="sm:hidden" aria-hidden="true">{n + 1}</span></button>)}
      </div>
    </div>
  );
}
const KINDS = [["globe", "Websites"], ["envelope", "Newsletters"], ["paper-plane", "Cold emails"], ["magnifying-glass", "Search ads"], ["thumbs-up", "Social ads"], ["rectangle-ad", "Banners"], ["presentation-screen", "Pitch decks"], ["file-signature", "Proposals"], ["newspaper", "Press releases"], ["briefcase", "Job posts"], ["mobile-screen", "App listings"], ["message-bot", "AI answers"], ["pen-ruler", "Prototypes"], ["headset", "Support replies"]] as const;
/** Everything there is a test for, going by. */
export function Strip() {
  const [still, setStill] = useState(false), row = (copy: boolean) => <ul aria-hidden={copy || undefined} className={cx("flex motion-reduce:flex-wrap motion-reduce:justify-center motion-reduce:gap-y-3", copy && "motion-reduce:hidden")}>{KINDS.map(([icon, name]) => <li key={name} className="flex items-center gap-3 px-7 font-display text-[27px] tracking-[-0.03em]"><Icon name={icon} size={21} className="text-[#5f8a2c]" />{name}</li>)}</ul>;
  return (
    <section aria-label="What you can test" className="border-b border-ink/15 py-9">
      <p className="px-5 text-center text-[16px] text-fg-2">Anything people read, click or scroll past <button type="button" onClick={() => setStill(!still)} className="ml-2 text-ui underline underline-offset-3 hover:text-fg motion-reduce:hidden">{still ? "Start" : "Stop"} the row</button></p>
      <div className="mt-6 overflow-hidden"><div className="run" data-still={still}>{row(false)}{row(true)}</div></div>
    </section>
  );
}

"use client";
import { useState, type ReactNode } from "react";
import { Slider } from "@/ui/kit";
import { cx } from "../look";
import { abSize, contrast, found, hex, nearest, rgb, testers } from "./sums";

const input = "h-11 w-full rounded-control border border-line-3 bg-surface px-3.5 text-[16px] tabular-nums shadow-xs placeholder:text-fg-3 aria-invalid:border-red";
const Panel = ({ controls, result, tone = "bg-lime text-lime-ink" }: { controls: ReactNode; result: ReactNode; tone?: string }) => <div className="grid grid-cols-[minmax(0,1fr)] overflow-clip rounded-panel border border-line-2 bg-surface shadow-md lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]"><div className="flex flex-col gap-7 p-6 sm:p-9">{controls}</div><div aria-live="polite" className={cx("grain relative flex min-h-[320px] flex-col justify-center p-6 sm:p-9", tone)}>{result}</div></div>;
const Row = ({ name, value, note, children }: { name: string; value?: string; note?: string; children: ReactNode }) => <div><div className="flex items-baseline justify-between gap-4 text-[16px] font-medium"><span>{name}</span>{value && <span className="whitespace-nowrap font-display text-[24px] leading-7 tabular-nums">{value}</span>}</div><div className="mt-2.5">{children}</div>{note && <p className="mt-2 text-[14px] leading-5 text-fg-2">{note}</p>}</div>;
const Huge = ({ children }: { children: ReactNode }) => <p className="font-display text-[84px] leading-[84px] tracking-[-0.045em] tabular-nums sm:text-[112px] sm:leading-[108px]">{children}</p>;

export function Testers() {
  const [share, setShare] = useState(31), [sure, setSure] = useState(80), n = testers(share / 100, sure / 100), shown = Math.min(n, 60), five = Math.round(found(share / 100, 5) * 100);
  return <Panel controls={<>
    <Row name="The problem stops this many people" value={`${share} in 100`} note="31 in 100 is the average Jakob Nielsen found in his projects. Rare problems need more people."><Slider label="People the problem stops, in 100" value={share - 5} max={75} valueText={`${share} in 100`} onChange={(v) => setShare(v + 5)} /></Row>
    <Row name="You want to be this sure of seeing it" value={`${sure}%`}><Slider label="How sure you want to be" value={sure - 50} max={49} valueText={`${sure}%`} onChange={(v) => setSure(v + 50)} /></Row>
  </>} result={<><Huge>{n}</Huge><p className="mt-2 text-[19px] leading-7">{n === 1 ? "person" : "people"} from one group of customers. Five would show you this problem with {five}% certainty.</p>
    <p aria-hidden="true" className="mt-6 flex flex-wrap gap-1.5">{Array.from({ length: shown }, (_, i) => <svg key={i} viewBox="0 0 16 20" className={cx("h-6 w-5", i < 5 ? "fill-lime-ink" : "fill-[#5c7f33]")}><circle cx="8" cy="5" r="4" /><path d="M1 19.5a7 8.5 0 0 1 14 0z" /></svg>)}{n > shown && <span className="self-end text-[15px]">and {n - shown} more</span>}</p></>} />;
}

export function Contrast() {
  const [a, setA] = useState("#3f5e1c"), [b, setB] = useState("#c3ef88"), text = rgb(a), back = rgb(b), r = text && back ? contrast(text, back) : null, shown = r ? Math.floor(r * 100) / 100 : 0;
  const passes = [["Body text, AA", 4.5], ["Large text and icons, AA", 3], ["Body text, AAA", 7]] as const, better = text && back && r! < 4.5 ? nearest(text, back, 4.5) : null;
  const box = (name: string, value: string, set: (v: string) => void, ok: boolean) => <Row name={name}><div className="flex gap-2.5"><span aria-hidden="true" className="size-11 shrink-0 rounded-control border border-line-2" style={{ background: ok ? hex(rgb(value)!) : "transparent" }} /><input aria-label={name} aria-invalid={!ok} value={value} spellCheck={false} maxLength={7} onChange={(e) => set(e.target.value)} className={input} /></div>{!ok && <p className="mt-2 text-[14px] text-red">Type six letters and digits, such as #1e2719.</p>}</Row>;
  return <div><Panel tone="" controls={<>{box("Text color", a, setA, Boolean(text))}{box("Background color", b, setB, Boolean(back))}
    <button type="button" onClick={() => { setA(b); setB(a); }} className="self-start rounded-tiny text-[15px] text-sage underline underline-offset-3 hover:text-fg">Swap the two</button></>}
    result={<div className="absolute inset-0 flex flex-col justify-center p-6 sm:p-9" style={text && back ? { background: hex(back), color: hex(text) } : undefined}>{r ? <><Huge>{shown.toFixed(shown >= 10 ? 1 : 2)}</Huge><p className="mt-2 text-[17px] leading-7">This is what a sentence looks like in these two colors.</p><p className="font-display text-[30px] leading-9">And a headline.</p></> : <p>Type two colors to see their contrast.</p>}</div>} />
    {r && <ul className="mt-4 grid gap-3 sm:grid-cols-3">{passes.map(([name, need]) => <li key={name} className={cx("rounded-panel border p-5", r >= need ? "border-transparent bg-lime-soft" : "border-line-2 bg-surface")}><p className="text-[15px] font-medium">{name}</p><p className="mt-1 font-display text-[28px] leading-8">{r >= need ? "Passes" : "Falls short"}</p><p className="mt-1 text-[14px] text-fg-2">Needs {need} to 1</p></li>)}</ul>}
    {better && <p className="mt-4 flex flex-wrap items-center gap-3 rounded-panel border border-line-2 bg-surface p-5 text-[16px]"><span aria-hidden="true" className="size-8 rounded-chip border border-line-2" style={{ background: hex(better) }} />The nearest shade that passes for body text is {hex(better)}.<button type="button" onClick={() => setA(hex(better))} className="rounded-tiny text-sage underline underline-offset-3 hover:text-fg">Use it</button></p>}
  </div>;
}

const figure = (v: string) => Number(v.replace(/[^\d.]/g, ""));
export function AbTest() {
  const [base, setBase] = useState("3"), [lift, setLift] = useState(20), [week, setWeek] = useState("2,000"), p = figure(base) / 100, w = figure(week), n = p > 0 && p < 1 ? abSize(p, lift / 100) : null, weeks = n && w > 0 ? Math.ceil((n * 2) / w) : null;
  return <Panel controls={<>
    <Row name="Out of 100 visitors, this many do it now" note="Order, sign up, or whatever you want more of."><input aria-label="Out of 100 visitors, this many do it now" inputMode="decimal" value={base} onChange={(e) => setBase(e.target.value)} className={input} /></Row>
    <Row name="The smallest improvement worth finding" value={`${lift}%`} note={p > 0 && p < 1 ? `From ${(p * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} to ${(p * (1 + lift / 100) * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} in 100.` : undefined}><Slider label="The smallest improvement worth finding" value={lift - 5} max={95} valueText={`${lift}%`} onChange={(v) => setLift(v + 5)} /></Row>
    <Row name="Visitors to that page in a week"><input aria-label="Visitors to that page in a week" inputMode="numeric" value={week} onChange={(e) => setWeek(e.target.value)} className={input} /></Row>
  </>} result={weeks ? <><Huge>{weeks > 520 ? "10+" : weeks > 104 ? Math.round(weeks / 52) : weeks}</Huge><p className="mt-2 text-[19px] leading-7">{weeks > 104 ? "years" : weeks === 1 ? "week" : "weeks"}, with {(n! * 2).toLocaleString("en-US")} visitors in all, half of them on each version.</p><p className="mt-5 max-w-[46ch] text-[16px] leading-6">{weeks <= 1 ? "Run it for at least one full week anyway, because weekends behave differently." : weeks <= 8 ? "That’s a test you can run. Decide on the end date before you start, and don’t stop early." : "That’s too long to wait. Test a bigger change, pick a step more people reach, or find problems another way first."}</p></> : <p className="text-[19px]">Fill in a share between 0 and 100 and your visitors, and the time shows here.</p>} />;
}

const OTHERS = [["Nadia Frost", "Re: Thursday", "That works for me. Shall we say ten, at the"], ["City Library", "Your loan ends on Friday", "Three books are due back. You can renew them"], ["Pell Electric", "Your bill is ready", "The amount for November is on your account"]] as const;
export function Subject() {
  const [from, setFrom] = useState("Larkmoor Tea"), [subject, setSubject] = useState("Our spring teas are here, and the first tin ships free until Sunday"), [preview, setPreview] = useState("Three new teas, picked in March. Orders before Sunday go out without delivery cost."), length = [...subject].length;
  const line = (who: string, s: string, p: string, own: boolean, wide: boolean) => <li key={who + String(own)} className={cx("border-t border-line-2 px-4 py-3 first:border-t-0", own && "bg-lime-soft")}>{wide ? <p className="flex gap-4 text-[14px] leading-5"><b className="w-28 shrink-0 truncate font-semibold">{who || "Your name"}</b><span className="min-w-0 flex-1 truncate"><b className="font-semibold">{s || "Subject line"}</b> <span className="text-fg-2">{p}</span></span></p> : <><p className="truncate text-[15px] font-semibold leading-5">{who || "Your name"}</p><p className="truncate text-[14px] leading-5">{s || "Subject line"}</p><p className="truncate text-[14px] leading-5 text-fg-2">{p}</p></>}</li>;
  const box = (wide: boolean) => <ul className="overflow-clip rounded-control border border-line-2 bg-surface text-fg">{line(...OTHERS[0], false, wide)}{line(from, subject, preview, true, wide)}{line(...OTHERS[1], false, wide)}{line(...OTHERS[2], false, wide)}</ul>;
  return <Panel controls={<>
    <Row name="From"><input aria-label="From" value={from} maxLength={60} onChange={(e) => setFrom(e.target.value)} className={input} /></Row>
    <Row name="Subject line" note={`${length} characters. ${length > 40 ? "A phone will cut this. Put what matters in the first 30 or so." : "Short enough for most phones."}`}><input aria-label="Subject line" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} className={input} /></Row>
    <Row name="Preview text"><input aria-label="Preview text" value={preview} maxLength={250} onChange={(e) => setPreview(e.target.value)} className={input} /></Row>
  </>} result={<div className="relative space-y-6"><div><p className="mb-2 text-[14px] font-medium">On a phone</p><div className="max-w-[320px]">{box(false)}</div></div><div><p className="mb-2 text-[14px] font-medium">On a computer</p>{box(true)}</div></div>} tone="bg-[#dcecee] text-[#142a2d]" />;
}

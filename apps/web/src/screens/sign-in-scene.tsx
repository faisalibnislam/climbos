"use client";
/* eslint-disable @next/next/no-img-element */
// The picture beside the sign-in form. Whoever signs in climbs one step for everything they fill in, and the sun comes up with them.
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { cx } from "@/ui/kit";
import { HILL } from "./sign-in-hill";
import "./sign-in-scene.css";

type Step = "enter" | "invite" | "asked" | "ask" | "choose" | "setup" | "second" | "recovery";
const WORDS: Record<Step | "fresh", [string, string]> = {
  enter: ["Welcome back", "Your reports are where you left them."], invite: ["Come and climb", "We’re letting in a few teams at a time."], asked: ["You’re on the way", "Thank you for asking."], ask: ["Let’s get you back in", "A code by email, then a new password."], fresh: ["Glad you’re here", "First your email, then a password."],
  choose: ["Check your inbox", "The code works for ten minutes."], setup: ["One more lock", "It keeps your reports yours, even if a password leaks."], second: ["Nearly there", "One code from your phone."], recovery: ["You made it", "Keep these codes somewhere safe."],
};
/** Which step of the hill each step of signing in starts on. */
const FROM: Record<Step, number> = { enter: 0, invite: 0, asked: 2, ask: 0, choose: 1, setup: 2, second: 2, recovery: 4 };
/** Where they stand: on the way in, then on each terrace, in shares of the picture. */
const PLACES = [[1, 0.34], [2, 0.42], [3, 0.42], [4, 0.2], [4, 0.52]].map(([step, at]) => { const [x, y] = HILL.steps[step!]!, next = Math.min(HILL.steps[step! + 1]![0], 1200); return [((x + (next - x) * at!) / HILL.w) * 100, (y / HILL.h) * 100] as const; });
const LEAN = [10, 22, 15, 7, 0] as const;

export function Hillside({ step, done, words, children }: { step: Step; /** How many fields of this step are filled in. */ done: number; words: Step | "fresh"; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), up = Math.min(PLACES.length - 1, FROM[step] + (step === "choose" || step === "setup" || step === "second" ? Math.min(done, 2) - (step === "choose" ? 1 : done > 1 ? 1 : 0) : done)), at = Math.max(0, up), [x, y] = PLACES[at]!, [title, note] = WORDS[words];
  // The hills lean with the pointer, each by its own distance, wherever on the page it is.
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)").matches) return;
    const hills = [...box.current!.querySelectorAll<HTMLElement>("[data-lean]")]; let px = 0, py = 0, tx = 0, ty = 0, frame = 0;
    const draw = () => { px += (tx - px) * 0.06; py += (ty - py) * 0.06; for (const h of hills) { const d = Number(h.dataset.lean); h.style.translate = `${(-px * d).toFixed(2)}px ${(-py * d * 0.45).toFixed(2)}px`; } frame = Math.abs(tx - px) + Math.abs(ty - py) > 0.003 ? requestAnimationFrame(draw) : 0; };
    const move = (e: PointerEvent) => { tx = (e.clientX / innerWidth) * 2 - 1; ty = (e.clientY / innerHeight) * 2 - 1; frame ||= requestAnimationFrame(draw); };
    addEventListener("pointermove", move, { passive: true });
    return () => { removeEventListener("pointermove", move); cancelAnimationFrame(frame); };
  }, []);
  return (
    <div className="relative h-[270px] shrink-0 overflow-hidden bg-lime text-lime-ink lg:h-full lg:w-[56%] dark:brightness-[0.82]">
      <div ref={box} aria-hidden="true" className="hillside-in absolute inset-0"><div className="sheet-in" style={{ "--shape": near(HILL.w / HILL.h), "--at": at, /* The wider the picture, the higher everyone in it: this much of it is taken back, so nobody climbs onto the logo. */ "--drop": near(((1 - y / 100) * HILL.h) / HILL.w) } as CSSProperties}>
        <img src="/site/hills/signin-0.webp" alt="" width={HILL.w} height={HILL.h} fetchPriority="high" className="absolute inset-0 size-full" />
        <img src="/site/hills/sun.webp" alt="" width={720} height={720} className="rises absolute left-[34%] top-[26%] w-[56%]" style={{ transform: `translateY(${34 - at * 13}%)` }} />
        {([["7%", "17%", "110s", "-20s"], ["18%", "26%", "150s", "-96s"], ["31%", "12%", "95s", "-60s"]] as const).map(([top, width, long, wait]) => <span key={top} className="absolute left-[38%] right-0" style={{ top }}><img src="/site/hills/cloud.webp" alt="" width={460} height={170} className="drifts h-auto max-w-none" style={{ width, "--long": long, "--wait": wait } as CSSProperties} /></span>)}
        {[1, 2, 3, 4].map((n) => <img key={n} src={`/site/hills/signin-${n}.webp`} alt="" width={HILL.w} height={HILL.h} data-lean={n < 3 ? LEAN[n] : undefined} className={cx("absolute inset-0 size-full", n < 3 && "scale-[1.045]")} />).toSpliced(3, 0,
          <svg key="trail" viewBox={`0 0 ${HILL.w} ${HILL.h}`} className="absolute inset-0 size-full"><path d={TRAIL} fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeDasharray="0.1 17" /></svg>,
          <span key="you" className="climbs absolute inset-0" style={{ transform: `translate(${near(x)}%, ${near(y)}%)` }}><span key={at} className={cx("absolute left-0 top-0 block", at > 0 && "hops")}><span className="absolute -left-8 -top-[76px] block lg:-left-9 lg:-top-[88px]"><span className="ring-in grid size-16 place-items-center rounded-full shadow-lg lg:size-[72px]" style={{ "--far": at * 25 } as CSSProperties}><span className="grid size-[54px] place-items-center rounded-full bg-white lg:size-[62px]"><img src="/brand/climbos-mark.svg" alt="" width={34} height={34} className="size-7 rounded-control lg:size-[34px]" /></span></span><span className="mx-auto block h-3 w-0.5 bg-white lg:h-4" /></span></span></span>)}
      </div></div>
      <div className="relative p-6 lg:p-10 xl:p-14">{children}<div key={words} aria-hidden="true" className="comes mt-5 max-lg:hidden lg:mt-[9vh]"><p className="max-w-[9ch] text-balance font-display text-[64px] leading-[64px] tracking-[-0.04em] xl:text-[84px] xl:leading-[82px]">{title}</p><p className="mt-5 max-w-[24ch] text-[18px] leading-7">{note}</p></div></div>
    </div>
  );
}
const near = (v: number) => Math.round(v * 1000) / 1000;
/** The way up along the front of the steps. */
const TRAIL = (() => { let d = `M0 ${HILL.steps[0]![1] - 18}`; for (let n = 1; n < HILL.steps.length - 1; n++) { const [x, y] = HILL.steps[n]!, a = HILL.steps[n - 1]![1] - 18, b = y - 18, r = 48; d += `H${x - r - 16}Q${x - 16} ${a} ${x - 16} ${a - r}V${b + r}Q${x - 16} ${b} ${x + r - 16} ${b}`; } return `${d}H1230`; })();

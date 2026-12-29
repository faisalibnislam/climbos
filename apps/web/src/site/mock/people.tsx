/* eslint-disable @next/next/no-img-element */
// The six visitors of the example report, and how they look on the site.
import type { CSSProperties, ReactNode } from "react";
import { cx, job } from "../look";
import visits from "../visits.json";

export type Mood = "good" | "unsure" | "bad";
export const who = (name: string) => visits.find((v) => v.name === name)!;
/** A face with the patience that person has left drawn around it. */
export function Patience({ face, left, size = 44, className }: { face: string; left: number; size?: number; className?: string }) {
  return <span className={cx("patience", className)} style={{ width: size, height: size, "--left": left, "--ring": left < 35 ? "#a12f4b" : left < 60 ? "#d9822b" : "#6fa02f" } as CSSProperties}><img src={face} alt="" width={size} height={size} /></span>;
}
/** What somebody said, with who said it. `by` is somebody other than the six. */
export function Note({ name, say, by, className, children }: { name: string; say: string; by?: { name: string; age: number; job: string; face: string }; className?: string; children?: ReactNode }) {
  const p = by ?? who(name);
  return (
    <span className={cx("flex items-start gap-2.5 rounded-card bg-white p-3 pr-3.5 font-sans text-[#161815] shadow-lg", className)}>
      <img src={p.face} alt="" width={34} height={34} loading="lazy" className="size-[34px] shrink-0 rounded-full bg-lime-soft object-cover" />
      <span className="min-w-0"><span className="block font-display text-[16.5px] font-normal leading-[20px]">“{say}”</span><span className="mt-1 block text-[12px] font-normal leading-4 text-[#5c6058]">{p.name}, {p.age}, {job(p.job)}</span>{children}</span>
    </span>
  );
}
/** A visitor's pointer, with their face beside it. */
export function Pointer({ face, left, children, flip }: { face: string; left: number; children?: ReactNode; flip?: boolean }) {
  return (
    <>
      <svg width="24" height="28" viewBox="0 0 24 28" aria-hidden="true"><path d="M2 1.5l19.5 12.2-8.6 1.9-4.6 8.2z" fill="#171f13" stroke="#fff" strokeWidth="2" strokeLinejoin="round" /></svg>
      <Patience face={face} left={left} size={46} className={cx("absolute top-[17px] shadow-md", flip ? "right-[2px]" : "left-[15px]")} />
      {children && <span className={cx("absolute top-[20px] w-max max-w-[min(270px,54cqw)]", flip ? "right-[56px]" : "left-[69px]")}>{children}</span>}
    </>
  );
}

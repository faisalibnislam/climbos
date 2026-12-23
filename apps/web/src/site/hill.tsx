/* eslint-disable @next/next/no-img-element */
// The grainy hillsides behind things. apps/runner/sample/terraces.ts draws them.
import { cx } from "./look";

export type Tone = "lime" | "dawn" | "mist" | "night";
/** One white step at the foot of a picture, so the page below reads as the next terrace. */
export const Step = ({ className }: { className?: string }) => <span aria-hidden="true" className={cx("absolute -bottom-px left-0 h-7 w-[38%] rounded-tr-[28px] bg-white sm:h-9", className)} />;
/** Fills the box it is in, which has to be `relative` and `overflow-clip`: with `overflow-hidden` it couldn’t follow the scroll. `small` is one of the twelve menu-sized ones. */
export const Hill = ({ tone = "lime", small, className }: { tone?: Tone; small?: number; className?: string }) => <img src={`/site/hills/${small ? `s${small}` : tone}.webp`} alt="" width={small ? 460 : 1400} height={small ? 270 : 900} loading="lazy" decoding="async" className={cx("absolute inset-0 size-full object-cover", !small && "drift", className)} />;

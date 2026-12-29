"use client";
// Marketing critics, who they are on screen: climbOS's eight with their portraits, and those a team made with initials on a color of their own. A review brings its own cast, as it was then.
import { calledShort, criticOf, criticSaid, initialsOf, ownColor, type OwnCritic } from "@climbos/engine";
import { createContext, useContext, type ReactNode } from "react";
import { cx, Icon } from "@/ui/kit";

/** What is known of a team's own critic wherever one is shown. */
export type Own = Pick<OwnCritic, "name" | "title" | "color"> & { id: string };
const Cast = createContext<readonly Own[]>([]);
export const CastProvider = ({ own, children }: { own: readonly Own[] | undefined; children: ReactNode }) => <Cast.Provider value={own ?? []}>{children}</Cast.Provider>;
/** What the critics in this part of the page are called. */
export function useCast() {
  const own = useContext(Cast) as readonly OwnCritic[], find = (id: string) => criticOf(id, own);
  return { own, find, nameOf: (id: string) => find(id)?.name ?? id, titleOf: (id: string) => find(id)?.title ?? id, shortOf: (id: string) => calledShort(id, own), saidOf: (id: string) => criticSaid(id, own) };
}
/** A critic's portrait: someone who doesn't exist, and none of the visitors' faces. Their name always stands beside it. */
export function CriticFace({ id, size = 32, className }: { id: string; size?: number; className?: string }) {
  const c = useCast().find(id), box = { width: size, height: size };
  if (c?.color !== undefined) return <span aria-hidden className={cx("grid shrink-0 select-none place-items-center rounded-full font-semibold text-white", className)} style={{ ...box, background: ownColor(c.color), fontSize: Math.max(9, Math.round(size * 0.38)) }}>{initialsOf(c.name)}</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return c ? <img src={`/critics/${id}.webp`} alt="" width={size} height={size} className={cx("shrink-0 rounded-full bg-surface-2", className)} /> : <span className={cx("grid shrink-0 place-items-center rounded-full bg-surface-2 text-fg-2", className)} style={box}><Icon name="user" size={size * 0.45} /></span>;
}

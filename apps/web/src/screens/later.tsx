"use client";
// Parts of a screen that aren't on its first view, such as the other tabs of a report. Their code comes when the page has nothing better to do, or at once when somebody opens one before that.
import { useEffect, useState, type ComponentType } from "react";
import { Button, Notice, Waiting } from "@/ui/kit";

export type Later<P> = ComponentType<P> & { ready: () => Promise<unknown> };
/** `text` says what is coming when it takes a moment. A sheet leaves it out: nothing stands in its place. Once its code is there, a part is drawn at once like any other. */
export function later<P extends object>(load: () => Promise<ComponentType<P>>, text?: string): Later<P> {
  let got: ComponentType<P> | null = null, coming: Promise<ComponentType<P>> | null = null;
  // A failed load is forgotten, so that the next one asks again.
  const ready = () => (coming ??= load().then((c) => (got = c), (e: unknown) => { coming = null; throw e; }));
  function Part(p: P) {
    const [Now, setNow] = useState<ComponentType<P> | null>(() => got), [failed, setFailed] = useState(false);
    useEffect(() => { if (!Now && !failed) ready().then((c) => setNow(() => c), () => setFailed(true)); }, [Now, failed]);
    if (Now) return <Now {...p} />;
    if (failed) return <Notice text="This part didn’t load. Check your connection, then try again."><Button size="small" onClick={() => setFailed(false)}>Try again</Button></Notice>;
    return text ? <Waiting text={text} /> : null;
  }
  return Object.assign(Part, { ready });
}
/** Loads parts once the page is drawn and quiet. One that can't be had now is asked for again when it is opened. */
export function useSoon(parts: Pick<Later<never>, "ready">[]) {
  useEffect(() => {
    const go = () => { for (const p of parts) void p.ready().catch(() => {}); };
    if (typeof requestIdleCallback !== "function") { const t = setTimeout(go, 1500); return () => clearTimeout(t); }
    const id = requestIdleCallback(go, { timeout: 4000 });
    return () => cancelIdleCallback(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the same parts for as long as the page stands
}

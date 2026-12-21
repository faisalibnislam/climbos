"use client";
// Back and forward for the Mac app, beside the window's traffic-light buttons. A browser has its own.
import { useEffect, useState } from "react";
import { IconButton } from "@/ui/kit";
import { useMacInfo } from "@/lib/mac";

/** The page binds ⌘[ and ⌘] itself unless the Mac app has a Go menu, which takes them first. */
/** Not before the app has answered, so a key can never go back twice. In a browser (null) or an older app, the page binds them. */
export const wantsKeys = (info: { goMenu?: boolean } | null | undefined): boolean => info !== undefined && info?.goMenu !== true;

type Nav = { canGoBack: boolean; canGoForward: boolean; addEventListener(t: "currententrychange", l: () => void): void; removeEventListener(t: "currententrychange", l: () => void): void };
const nav = () => (window as unknown as { navigation?: Nav }).navigation;

/** Whether there is anywhere to go. Without the Navigation API both stay on and history decides. */
function useReach() {
  const [reach, setReach] = useState({ back: true, forward: true });
  useEffect(() => {
    const n = nav();
    if (!n) return;
    const read = () => setReach({ back: n.canGoBack, forward: n.canGoForward });
    read();
    n.addEventListener("currententrychange", read);
    return () => n.removeEventListener("currententrychange", read);
  }, []);
  return reach;
}

export function MacNav() {
  const { back, forward } = useReach(), keys = wantsKeys(useMacInfo());
  useEffect(() => {
    if (!keys) return;
    const key = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === "[") { e.preventDefault(); history.back(); } else if (e.key === "]") { e.preventDefault(); history.forward(); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [keys]);
  // The traffic lights sit at x 12 to 70 and about 18 px down; these line up with their middle.
  return (
    <div className="absolute left-[80px] top-[6px] z-10 flex gap-0.5">
      <IconButton name="chevron-left" kind="ghost" title="Back" disabled={!back} onClick={() => history.back()} className="!h-6 !w-7 text-fg-2" />
      <IconButton name="chevron-right" kind="ghost" title="Forward" disabled={!forward} onClick={() => history.forward()} className="!h-6 !w-7 text-fg-2" />
    </div>
  );
}

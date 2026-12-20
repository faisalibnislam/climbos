"use client";
// A record beside the list it came from. The list stays usable, and the address remembers what is open.
import { Dialog } from "@base-ui/react/dialog";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ButtonLink, cx, IconButton, useNarrow } from "./kit";

/** What is open, kept in the address as ?peek=person:id, so Back closes it. */
export function usePeek() {
  const params = useSearchParams(), path = usePathname(), router = useRouter(), raw = params.get("peek"), at = raw?.indexOf(":") ?? -1, peek = raw && at > 0 ? { kind: raw.slice(0, at), id: raw.slice(at + 1) } : null;
  const go = useCallback((next: string | null) => { const p = new URLSearchParams(location.search), had = p.has("peek"); if (next) p.set("peek", next); else p.delete("peek"); const url = `${path}${p.size ? `?${p}` : ""}`; if (had || !next) router.replace(url, { scroll: false }); else router.push(url, { scroll: false }); }, [path, router]);
  return { peek, open: useCallback((kind: string, id: string) => go(`${kind}:${id}`), [go]), close: useCallback(() => go(null), [go]) };
}

export function Peek({ open, onClose, title, href, onPrev, onNext, place, children, footer }: { open: boolean; onClose: () => void; title: string; /** Its full page. */ href?: string; onPrev?: () => void; onNext?: () => void; /** "3 of 37" */ place?: string; children: ReactNode; footer?: ReactNode }) {
  const narrow = useNarrow(), [width, setWidth] = useState(480), drag = useRef<number | null>(null), router = useRouter();
  useEffect(() => { try { const w = Number(localStorage.getItem("climbos.peek")); if (w >= 400 && w <= 640) setWidth(w); } catch { /* storage is off */ } }, []);
  useEffect(() => {
    if (!open || !href) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.defaultPrevented && !(e.target instanceof HTMLElement && e.target.matches("input,textarea"))) router.push(href); };
    addEventListener("keydown", key); return () => removeEventListener("keydown", key);
  }, [open, href, router]);
  const size = (w: number) => Math.min(640, Math.max(400, w));
  return (
    <Dialog.Root open={open} onOpenChange={(o, e) => { if (!o && e.reason !== "outside-press" && e.reason !== "focus-out") onClose(); }} modal={false} disablePointerDismissal>
      <Dialog.Portal><Dialog.Popup initialFocus={false} finalFocus={false} className={cx("peek fixed bottom-2 right-2 top-2 z-20 flex flex-col overflow-hidden rounded-r-panel border-l border-line-2 bg-surface shadow-lg outline-none max-sm:inset-0 max-sm:!w-auto max-sm:rounded-none")} style={{ width }}>
        {!narrow && <div role="separator" aria-orientation="vertical" aria-label="Change the width" tabIndex={0} aria-valuenow={width} aria-valuemin={400} aria-valuemax={640}
          onPointerDown={(e) => { drag.current = e.clientX + width; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={(e) => { if (drag.current !== null) setWidth(size(drag.current - e.clientX)); }} onPointerUp={() => { drag.current = null; try { localStorage.setItem("climbos.peek", String(width)); } catch { /* storage is off */ } }}
          onKeyDown={(e) => { const by = { ArrowLeft: 20, ArrowRight: -20 }[e.key]; if (by) { e.preventDefault(); e.stopPropagation(); setWidth(size(width + by)); } }} className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize hover:bg-line-2" />}
        <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line-2 px-2">
          {narrow && <IconButton name="arrow-left" title="Back" kind="ghost" onClick={onClose} />}
          {(onPrev || onNext) && <><IconButton name="chevron-left" title="Previous" kind="ghost" disabled={!onPrev} onClick={onPrev} /><IconButton name="chevron-right" title="Next" kind="ghost" disabled={!onNext} onClick={onNext} /></>}
          {place && <span className="text-meta tabular-nums text-fg-2">{place}</span>}<span className="flex-1" />
          {href && <ButtonLink size="small" href={href}>Open</ButtonLink>}{!narrow && <IconButton name="xmark" title="Close" kind="ghost" onClick={onClose} />}
        </div>
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        <div className="relative min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="shrink-0 border-t border-line-2 p-3">{footer}</div>}
      </Dialog.Popup></Dialog.Portal>
    </Dialog.Root>
  );
}

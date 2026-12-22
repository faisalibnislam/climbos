"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { call, Problem, refresh } from "@/lib/call";
import type { Act } from "@/server/window";
import { Button, cx, IconButton, Notice, Sheet, Tip, Waiting } from "@/ui/kit";
import { useApp } from "./app";

const SIZE = { width: 1120, height: 700 };
const KEYS = ["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];

/** A real browser on climbOS's side. The person signs in to their website in it, and visitors start from there. */
export function SignInWindow({ address, host, onClose }: { address: string; host: string; onClose: () => void }) {
  const { team } = useApp(), [id, setId] = useState<string | null>(null), [view, setView] = useState({ picture: "", url: address, title: "", loading: true }), [problem, setProblem] = useState<string | null>(null), [saving, setSaving] = useState(false), /** The window is gone: only opening it again helps. */ [stopped, setStopped] = useState(false), [inside, setInside] = useState(false);
  const waiting = useRef<Act[]>([]), sending = useRef(false), glass = useRef<HTMLTextAreaElement>(null), moved = useRef(0), kept = useRef(false), buttons = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let gone = false, mine: string | null = null;
    call("window.open", { team, url: address }).then((w) => {
      if (gone) return void call("window.close", { id: w.id }).catch(() => {});
      mine = w.id; setId(w.id);
    }, (e) => { if (!gone) { setStopped(true); setProblem(e instanceof Problem ? e.message : "The sign-in window didn’t open. Try again."); } });
    return () => { gone = true; if (mine && !kept.current) void call("window.close", { id: mine }).catch(() => {}); };
  }, [team, address]);
  // Follows the page while it isn't being saved. A save that fails picks it up again.
  useEffect(() => {
    if (!id || saving) return;
    let gone = false;
    void (async () => {
      try {
        for (let seen = ""; !gone;) {
          if (document.hidden) { await new Promise((r) => setTimeout(r, 500)); if (!seen) continue; }
          const l = await call("window.look", { id, seen });
          if (gone) return;
          seen = l.seen;
          setView((v) => ({ picture: l.picture ? `data:image/jpeg;base64,${l.picture}` : v.picture, url: l.url, title: l.title, loading: l.loading }));
        }
      } catch (e) { if (!gone) { setStopped(true); setProblem(e instanceof Problem ? e.message : "The sign-in window stopped. Open it again."); } }
    })();
    return () => { gone = true; };
  }, [id, saving]);

  const send = useCallback(async (...acts: Act[]) => {
    waiting.current.push(...acts);
    if (sending.current || !id) return;
    sending.current = true;
    try { while (waiting.current.length) await call("window.act", { id, acts: waiting.current.splice(0, 200) }); }
    catch (e) { waiting.current = []; if (e instanceof Problem) setProblem(e.message); }
    finally { sending.current = false; }
  }, [id]);
  const at = (e: { clientX: number; clientY: number }) => { const b = glass.current!.getBoundingClientRect(); return { x: Math.round((e.clientX - b.left) * SIZE.width / b.width), y: Math.round((e.clientY - b.top) * SIZE.height / b.height) }; };
  useEffect(() => {
    const g = glass.current; if (!g) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); void send({ do: "wheel", ...at(e), dx: e.deltaX, dy: e.deltaY }); };
    g.addEventListener("wheel", wheel, { passive: false });
    return () => g.removeEventListener("wheel", wheel);
  }, [send, view.picture === ""]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!id) return;
    setSaving(true); setProblem(null);
    try { await call("window.keep", { team, id, url: address }); kept.current = true; refresh("signIns.list"); onClose(); }
    catch (e) { setProblem(e instanceof Problem ? e.message : "The sign-in couldn’t be saved. Try again."); setSaving(false); }
  };
  const shown = view.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return (
    <Sheet open title={`Sign in to ${host}`} width="max-w-[1040px]" onClose={onClose} footer={<><span className="mr-auto self-center text-meta text-fg-2">{inside ? "Press Control and Enter to leave the website with the keyboard." : "When you see your account, save it."}</span><span ref={buttons} className="contents"><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!view.picture || saving || stopped} onClick={() => void save()}>{saving ? "Saving…" : "Save sign-in"}</Button></span></>}>
      <div className="flex flex-col gap-3">
        <p className="text-fg-2">This browser runs at climbOS. What you type goes to the website and isn’t stored. climbOS keeps the site’s cookies encrypted for 90 days, for your tests only.</p>
        {problem && <Notice text={problem} />}
        <div className={cx("overflow-hidden rounded-card border bg-surface-2", inside ? "border-sage" : "border-line-2")}>
          <div className="flex h-10 items-center gap-1 border-b border-line-2 px-2">
            <IconButton name="chevron-left" title="Back" kind="ghost" onClick={() => void send({ do: "back" })} /><IconButton name="arrows-rotate" title="Reload" kind="ghost" onClick={() => void send({ do: "reload" })} />
            <Tip text={view.url}><span className="min-w-0 flex-1 truncate px-2 text-center text-meta text-fg-2" tabIndex={0}>{shown}</span></Tip>
          </div>
          <div className="relative w-full" style={{ aspectRatio: `${SIZE.width} / ${SIZE.height}` }}>
            {view.picture ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={view.picture} alt={view.title || "The website"} className="absolute inset-0 size-full" draggable={false} />
              : !problem && <div className="grid size-full place-items-center"><Waiting text="Opening the website" /></div>}
            {view.picture && <textarea ref={glass} aria-label={`The website ${shown}. Click and type here. Press Control and Enter to leave it.`} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} defaultValue=""
              className="absolute inset-0 size-full cursor-default resize-none bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent"
              onFocus={() => setInside(true)} onBlur={() => setInside(false)} onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); void send({ do: "down", ...at(e), count: 1 }); } }}
              onPointerUp={(e) => { if (e.button === 0) void send({ do: "up", ...at(e), count: 1 }); }}
              onPointerMove={(e) => { const now = Date.now(); if (now - moved.current > 120) { moved.current = now; void send({ do: "move", ...at(e) }); } }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                // Tab and Escape go to the website, so one combination has to lead out of it.
                if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); return void [...(buttons.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])].at(-1)?.focus(); }
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") { e.preventDefault(); return void send({ do: "key", key: "ControlOrMeta+a" }); }
                if (e.metaKey || e.ctrlKey) return; // copy, paste and the browser's own shortcuts
                if (KEYS.includes(e.key)) { e.preventDefault(); e.stopPropagation(); void send({ do: "key", key: e.key === "Tab" && e.shiftKey ? "Shift+Tab" : e.key }); }
              }}
              onInput={(e) => { const t = e.currentTarget.value; if ((e.nativeEvent as InputEvent).isComposing || !t) return; e.currentTarget.value = ""; void send({ do: "text", text: t }); }}
              onCompositionEnd={(e) => { const t = e.currentTarget.value; e.currentTarget.value = ""; if (t) void send({ do: "text", text: t }); }} />}
            {view.picture && view.loading && <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden" role="progressbar" aria-label="Loading"><div className="slide h-full w-[35%] bg-sage" /></div>}
          </div>
        </div>
      </div>
    </Sheet>
  );
}

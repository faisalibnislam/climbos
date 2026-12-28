"use client";
// Words that save by themselves. One save at a time, so that an older one can never arrive last, and nothing that comes in from elsewhere takes away what isn't saved.
import { useCallback, useEffect, useRef, useState } from "react";

/** How long after the last letter words are saved. */
const PAUSE = 800;
/** After a save an answer that was asked for before it can still come in. For this long, news is left waiting. */
const ECHO = 5000;
/** `send` keeps the words, and throws when it couldn't. `leaving` says that the page is going away. */
export function useAutosave(kept: string, send: (words: string, leaving: boolean) => Promise<unknown>, /** Whether these words may be saved at all. */ fits: (words: string) => boolean) {
  const [text, setText] = useState(kept), [state, setState] = useState<"still" | "saving" | "saved">("still"), [error, setError] = useState<string | null>(null), latest = useRef({ send, fits });
  latest.current = { send, fits };
  const at = useRef({ text: kept, saved: kept, flying: false, failed: false, quiet: 0, here: true, timer: undefined as ReturnType<typeof setTimeout> | undefined }).current;
  const same = (a: string, b: string) => a.trim() === b.trim();
  const save = useCallback(async (leaving = false) => {
    clearTimeout(at.timer);
    const words = at.text;
    // While one is under way the next waits for it, except that a page that goes away can't wait.
    if ((at.flying && !leaving) || same(words, at.saved) || !latest.current.fits(words)) return;
    at.flying = true; if (at.here) { setState("saving"); setError(null); }
    let ok = false;
    try { await latest.current.send(words, leaving); at.saved = words; at.failed = false; at.quiet = Date.now() + ECHO; ok = true; }
    catch (e) { at.failed = true; if (at.here) { setState("still"); setError(e instanceof Error && e.message ? e.message : "That couldn’t be saved."); } }
    finally { at.flying = false; }
    if (ok && !same(at.text, words)) return void save();
    if (ok && at.here) setState("saved");
  }, [at]);
  // What came in from elsewhere shows when nothing here is unsaved, and never while it may be an answer from before the last save.
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout> | undefined;
    const take = () => {
      if (at.flying || at.failed || !same(at.text, at.saved) || same(at.text, kept)) return;
      const left = at.quiet - Date.now();
      if (left > 0) { wait = setTimeout(take, left); return; }
      at.text = kept; at.saved = kept; setText(kept); setState("still");
    };
    take();
    return () => clearTimeout(wait);
  }, [kept, at]);
  useEffect(() => { at.here = true; const leave = () => void save(true); addEventListener("pagehide", leave); return () => { at.here = false; removeEventListener("pagehide", leave); void save(); }; }, [save, at]);
  const type = (words: string) => { at.text = words; setText(words); setState("still"); setError(null); clearTimeout(at.timer); at.timer = setTimeout(() => void save(), PAUSE); };
  return { text, state, error, type, save: () => void save() };
}

"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Notice, Waiting } from "@/ui/kit";
import { Logo } from "@/ui/logo";

export const WITH = { google: "Finishing with Google…", meta: "Finishing with Meta…", app: "Finishing the connection…" };

/** Has the connection finished while its bar is on the screen, then goes to Settings in this page's place, so Back never comes here. */
export function Finishing({ from, id }: { from: string; id: string }) {
  const [failed, setFailed] = useState(false), asked = useRef(false);
  const ask = useCallback(async () => {
    try {
      const r = await fetch("/link/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }), { to } = (r.ok ? await r.json() : {}) as { to?: string };
      if (!to) throw new Error();
      location.replace(to);
    } catch { setFailed(true); }
  }, [id]);
  // Once: a code works one time.
  useEffect(() => { if (!asked.current) { asked.current = true; void ask(); } }, [ask]);
  return (
    <div className="flex h-full flex-col overflow-y-auto"><div className="p-6 in-data-mac:pt-11"><Logo size={22} /></div>
      <main className="mx-auto mb-auto mt-[6vh] w-full max-w-[420px] px-5 pb-12"><div className="rounded-card border border-line-2 bg-surface p-7 shadow-sm">
        {failed ? <div className="flex flex-col items-start gap-4"><Notice text="climbOS couldn’t be reached. Check your internet connection, then try again." /><Button kind="primary" onClick={() => { setFailed(false); void ask(); }}>Try again</Button></div>
          : <Waiting now text={Object.hasOwn(WITH, from) ? WITH[from as keyof typeof WITH] : WITH.app} />}
      </div></main>
    </div>
  );
}

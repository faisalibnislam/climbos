"use client";
import { useEffect, useState } from "react";
import { homeOf, NAME, type Provider } from "@/lib/connect";
import { Button, Waiting } from "@/ui/kit";
import { Logo } from "@/ui/logo";

/** What a preview shows in place of a provider's consent page. */
export function PretendAccount({ provider, state }: { provider: Provider; state: string }) {
  const home = homeOf(provider), [going, setGoing] = useState(false);
  // Shown again from the browser's memory after Back.
  useEffect(() => { const again = () => setGoing(false); addEventListener("pageshow", again); return () => removeEventListener("pageshow", again); }, []);
  // Never a link: a page fetched ahead of a click would use the start up.
  const go = (answer: Record<string, string>) => { setGoing(true); location.assign(`/link/${home.toLowerCase()}/back?${new URLSearchParams({ state, ...answer })}`); };
  return (
    <div className="flex h-full flex-col overflow-y-auto"><div className="p-6 in-data-mac:pt-11"><Logo size={22} /></div>
      <main className="mx-auto mb-auto mt-[6vh] w-full max-w-[420px] px-5 pb-12"><div className="flex flex-col gap-5 rounded-card border border-line-2 bg-surface p-7 shadow-sm">
        <div><h1 className="text-page-title">Connect {NAME[provider]}?</h1><p className="mt-1 text-fg-2">Pretend account. No real provider is asked.</p></div>
        <div className="flex gap-2"><Button size="large" className="flex-1" disabled={going} onClick={() => go({ error: "access_denied" })}>Cancel</Button><Button size="large" kind="primary" className="flex-1" disabled={going} onClick={() => go({ code: "fake-code" })}>Allow</Button></div>
        {going && <Waiting text={`Finishing with ${home}…`} />}
      </div></main>
    </div>
  );
}

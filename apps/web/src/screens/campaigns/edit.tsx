"use client";
// Writing a campaign's email: the editor, saved by itself, with a question when someone else changed it too.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EmailDoc } from "@climbos/cloud/letter";
import { call, Problem, refresh, useAct } from "@/lib/call";
import { Button, Notice, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { Workspace } from "@/ui/workspace";
import { useApp } from "../app";
import type { Campaign } from "./data";
import { EmailEditor } from "./editor";
import { campaignsChanged, SendTest, testCampaign } from "./parts";

export function EditEmail({ id }: { id: string }) {
  const { team } = useApp(), [c, setC] = useState<{ c: Campaign; n: number } | null>(null), { error, act } = useAct(), back = `/app/campaigns/${id}`;
  // Always read anew: an email kept from before would clash with its own last save.
  const open = useCallback(() => act(async () => { const next = await call("campaigns.get", { team, id }); setC((was) => ({ c: next, n: (was?.n ?? 0) + 1 })); }), [act, team, id]);
  useEffect(() => { void open(); }, [open]);
  if (!c) return <Workspace title="Email" back={back} actions={null}><div className="p-gutter">{error ? <Failed text={error} onAgain={() => void open()} /> : <Waiting text="Opening the email" />}</div></Workspace>;
  return <Writing key={c.n} c={c.c} back={back} onTheirs={async () => { await open(); }} />;
}

type Said = "saved" | "saving" | "again" | "offline" | "stuck";
const SAID: Record<Said, string> = { saved: "Saved", saving: "Saving…", again: "Not saved. Trying again…", offline: "Not saved. You’re offline.", stuck: "Not saved" };
function Writing({ c, back, onTheirs }: { c: Campaign; back: string; onTheirs: () => Promise<void> }) {
  const { team } = useApp(), router = useRouter(), [doc, setDoc] = useState<EmailDoc | null>(c.doc), [said, setSaid] = useState<Said>("saved"), [clash, setClash] = useState(false), [wrong, setWrong] = useState<string | null>(null), { busy, error, act } = useAct();
  const rev = useRef(c.docRev), latest = useRef<EmailDoc | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), going = useRef<Promise<boolean> | null>(null), halted = useRef(false);
  const locked = c.state !== "draft" ? "This email can’t be changed now. Take the campaign back to a draft first." : undefined;
  /** true once everything written is kept. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    if (going.current) return going.current.then((ok) => (ok ? flush() : false));
    const sent = latest.current;
    if (!sent) return Promise.resolve(true);
    if (halted.current) return Promise.resolve(false);
    setSaid("saving");
    const run = (async () => {
      try { const r = await call("campaigns.saveEmail", { team, id: c.id, docRev: rev.current, doc: sent }); rev.current = r.docRev; if (latest.current === sent) { latest.current = null; setSaid("saved"); } setWrong(null); return true; } catch (e) {
        const code = e instanceof Problem ? e.code : "";
        if (code === "changed") { halted.current = true; setClash(true); setSaid("stuck"); } else if (code === "offline" || code === "server") { setSaid(navigator.onLine ? "again" : "offline"); timer.current = setTimeout(() => void flush(), 5000); } else { setWrong(e instanceof Problem ? e.message : "The email couldn’t be saved. Change something and it tries again."); setSaid("stuck"); }
        return false;
      }
    })();
    going.current = run; void run.finally(() => { going.current = null; });
    return run;
  }, [team, c.id]);
  const change = (d: EmailDoc) => { setDoc(d); latest.current = d; if (halted.current) return; setSaid("saving"); clearTimeout(timer.current); timer.current = setTimeout(() => void flush(), 600); };
  useEffect(() => {
    const hide = () => void flush(), online = () => void flush(), ask = (e: BeforeUnloadEvent) => { if (latest.current) e.preventDefault(); };
    addEventListener("pagehide", hide); addEventListener("online", online); addEventListener("beforeunload", ask);
    return () => { removeEventListener("pagehide", hide); removeEventListener("online", online); removeEventListener("beforeunload", ask); void flush().then(() => refresh("campaigns.get", "campaigns.list", "campaigns.review")); };
  }, [flush]);
  const need = async () => { if (!(await flush())) throw new Problem("unsaved", "The last change isn’t saved yet. Try again in a moment."); };
  return (
    <EmailEditor doc={doc} onChange={change} context={{
      team, title: c.name, back, state: SAID[said], subject: c.subject, preview: c.preview, pictures: c.pictures, readOnly: locked,
      notice: clash || wrong || error ? <>
        {clash && <Notice tone="amber" text="Someone else changed this email while you were writing. Which one do you want to keep?"><span className="flex flex-wrap gap-2"><Button size="small" disabled={busy} onClick={() => { latest.current = null; void onTheirs(); }}>Open their version</Button><Button size="small" disabled={busy} onClick={() => void act(async () => { rev.current = (await call("campaigns.get", { team, id: c.id })).docRev; halted.current = false; setClash(false); await flush(); })}>Keep mine</Button></span></Notice>}
        {(wrong || error) && <Notice text={(wrong ?? error)!} />}
      </> : undefined,
      actions: <>{<SendTest off={!doc} before={need} run={testCampaign(team, c.id)} />}<Button kind="primary" disabled={busy} onClick={() => void act(async () => { await need(); campaignsChanged(); router.push(back); })}>Done</Button></>,
    }} />
  );
}

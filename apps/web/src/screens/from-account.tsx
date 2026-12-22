"use client";
// "From Gmail", "From Google Ads" or "From Meta" in New test: fills the form with an email, an ad or a post the team already has. climbOS only reads.
import { KINDS, SERIES } from "@climbos/engine";
import { useState } from "react";
import { call } from "@/lib/call";
import { NAME, type Taken } from "@/lib/connect";
import { heldOf, intoDraft, leftOver } from "@/lib/import";
import { Button, Notice } from "@/ui/kit";
import { AccountPicker, Ended, useAccounts, type Choice } from "./account-picker";
import { draft, type App, type Draft, type DraftSubject } from "./app";

/** Reads what was picked. Nothing changes at the provider. */
async function read(team: App["team"], provider: "gmail" | "googleAds" | "meta", c: Choice, signal: AbortSignal): Promise<Taken> {
  if (c.kind === "mail") return await call("gmail.take", { team, id: c.connection, box: c.box, messages: c.mails.map((m) => m.id) }, signal);
  if (provider === "googleAds" && c.kind === "ad") return await call("googleAds.take", { team, id: c.connection, account: c.account, ...(c.via ? { via: c.via } : {}), ad: c.ad }, signal);
  if (c.kind === "post") return await call("meta.takePost", { team, id: c.connection, page: c.page, post: c.post }, signal);
  return await call("meta.take", { team, id: c.connection, ad: c.ad }, signal);
}

/** The button, the sheet it opens, and what to know about the last import. Nothing for a type no account fills, or when this person has no connection. */
export function FromAccount({ type, set }: { type: DraftSubject["type"]; set: (part: Partial<Draft>) => void }): React.ReactNode {
  const accounts = useAccounts(type), [open, setOpen] = useState(false), [notes, setNotes] = useState<string[]>([]);
  if (!accounts) return null;
  if (!accounts.live.length && !open) return <Ended canConnect={accounts.canConnect} />;
  const { team } = accounts;
  const take = async (c: Choice, say: (doing: string) => void, signal: AbortSignal) => {
    const t = await read(team, accounts.provider, c, signal), told = [...t.notes];
    let pictures: { id: string; name: string; mime: string; size: number }[] = [];
    if (t.pictures.length) {
      say(t.pictures.length > 1 ? "Fetching its pictures…" : "Fetching its picture…");
      try { pictures = await call("import.pictures", { team, urls: t.pictures }, signal); } catch { /* the words still arrive */ }
      if (!pictures.length) told.splice(0, told.length, ...told.map((x) => x.replace(" Its still picture was imported.", "")), "Its picture couldn’t be fetched. Add it yourself.");
    }
    if (signal.aborted) return;
    // From the newest draft: a file may have finished uploading behind the sheet.
    const over = leftOver(draft.now, type, t.files.length);
    if (over) told.push(`A sequence holds ${SERIES.most} emails, so ${over} ${over === 1 ? "wasn’t" : "weren’t"} added.`);
    set(intoDraft(draft.now, type, t, pictures, c.kind === "mail" ? c.mails : []));
    setNotes(told); setOpen(false);
  };
  return (
    <div className="flex flex-col items-start gap-3">
      <Button icon={KINDS[type]?.inbox || type === "sequence" ? "envelope" : "rectangle-ad"} onClick={() => setOpen(true)}>From {NAME[accounts.provider]}</Button>
      {notes.length > 0 && <div className="w-full"><Notice tone="sage" text={`Filled from ${NAME[accounts.provider]}. Check it before you start.`} /><ul className="mt-2 flex flex-col gap-1 pl-3 text-meta text-fg-2">{notes.map((n) => <li key={n} className="break-words">{n}</li>)}</ul></div>}
      {open && <AccountPicker type={type} accounts={accounts} room={type === "sequence" ? Math.max(0, SERIES.most - heldOf(draft.now, type).files.length) : undefined} take={take} onClose={() => setOpen(false)} />}
    </div>
  );
}

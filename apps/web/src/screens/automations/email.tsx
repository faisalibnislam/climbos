"use client";
// The email inside a "Send an email" step: a plain letter typed right here, or a designed one in the same editor campaigns use.
import dynamic from "next/dynamic";
import { useMemo, useState, type ReactNode } from "react";
import type { Step } from "@climbos/cloud/graph";
import { docOf, filesOf, PLAIN, type EmailDoc } from "@climbos/cloud/letter";
import { refresh, useData } from "@/lib/call";
import { ButtonLink, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { useApp, type TeamId } from "../app";
import { htmlOf, useAround } from "../campaigns/data";
import { EmailThumb } from "../campaigns/frame";
import { Words } from "./settings";

type Email = Extract<Step, { kind: "email" }>;
const EmailEditor = dynamic(() => import("../campaigns/editor").then((m) => m.EmailEditor), { ssr: false, loading: () => <div className="fixed inset-0 z-30 bg-shell"><Waiting text="Opening the email" /></div> });
/** Addresses of the pictures in it. Undefined while they load. */
export function usePictures(team: TeamId, doc: EmailDoc | null) {
  const files = doc ? [...filesOf(doc)].sort() : [], { data, error } = useData("campaigns.pictures", files.length ? { team, files } : null);
  return { pictures: files.length ? data : {}, error };
}
/** The letter as blocks, the way it is sent. */
const started = (text: string): EmailDoc => ({ ...PLAIN, blocks: [{ id: "a", type: "text", lines: text.split(/\r?\n/).map((l) => ({ spans: [{ text: l }] })) }] });

export function EmailBody({ step: s, holes, href, onChange }: { step: Email; holes: { key: string; title: string }[]; /** Opens the editor on this email. */ href: string; onChange: (p: Partial<Email>) => void }) {
  const { team } = useApp(), doc = useMemo(() => (s.doc ? docOf(s.doc) : null), [s.doc]), { around } = useAround(team), { pictures } = usePictures(team, doc), html = useMemo(() => doc && pictures && htmlOf(doc, s.subject, "", around, pictures), [doc, pictures, s.subject, around]);
  if (doc) return <div className="flex flex-col items-start gap-2"><span className="font-medium">Email</span>{html ? <EmailThumb html={html} /> : <Waiting text="Drawing the email" />}<ButtonLink size="small" icon="pen" href={href}>Edit the email</ButtonLink></div>;
  return (
    <div className="flex flex-col items-start gap-2 *:w-full"><Words title="Letter" long rows={12} max={50_000} value={s.text ?? ""} onChange={(text) => onChange({ text })} holes={holes} placeholder={"Hi {{firstName|there}},"} note="The unsubscribe link and your postal address are added by themselves." />
      <ButtonLink size="small" icon="image" href={href} className="!w-auto">Add pictures, buttons and colors</ButtonLink></div>
  );
}
/** Emails changed here are shown as they are. Only one that comes from the server is read through first. */
const made = new WeakSet<object>(), docFor = (d: unknown) => (d && made.has(d as object) ? (d as EmailDoc) : docOf(d));
/** The whole window, for one email. The letter typed so far is what it starts with. */
export function EmailScreen({ step: s, name, back, state, readOnly, notice, onChange }: { step: Email; name: string; back: string; state?: string; readOnly?: string; notice?: ReactNode; onChange: (p: Partial<Email>) => void }) {
  const { team } = useApp(), doc = useMemo(() => (s.doc ? docFor(s.doc) : s.text?.trim() ? started(s.text) : null), [s.doc, s.text]), { pictures, error } = usePictures(team, doc);
  if (error) return <div className="fixed inset-0 z-30 bg-shell p-gutter"><Failed text={error.message} onAgain={() => refresh("campaigns.pictures")} /></div>;
  return <Opened key={s.id} {...{ team, doc, pictures, s, name, back, state, readOnly, notice, onChange }} />;
}
function Opened({ team, doc, pictures, s, name, back, state, readOnly, notice, onChange }: { team: TeamId; doc: EmailDoc | null; pictures: Record<string, string> | undefined; s: Email; name: string; back: string; state?: string; readOnly?: string; notice?: ReactNode; onChange: (p: Partial<Email>) => void }) {
  // The editor keeps the addresses it opened with, and its own for pictures added since.
  const [first, setFirst] = useState(pictures); if (!first && pictures) setFirst(pictures); if (!first) return <div className="fixed inset-0 z-30 bg-shell"><Waiting text="Opening the email" /></div>;
  return <EmailEditor doc={doc} onChange={(d) => { made.add(d); onChange({ doc: d, text: undefined }); }} context={{ team, title: `${name}: ${s.subject || "email"}`, back, state, subject: s.subject, pictures: first, readOnly, notice, actions: <ButtonLink kind="primary" href={back}>Done</ButtonLink> }} />;
}

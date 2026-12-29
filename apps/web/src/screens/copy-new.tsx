"use client";
// Copy desk, a new one: a pasted text or a web page, what it should achieve, and the tone if somebody wants another.
import { COPY_FORMS, COPY_PAGE, isPrivate, MOST_COPY, MOST_GOAL, MOST_TONE, webAddress, type CopyForm } from "@climbos/engine";
import { useState } from "react";
import { blankCopy, copyDraft, type CopyDraft } from "@/lib/copy-draft";
import { Field, Icon, Segmented, TextArea, Tiles } from "@/ui/kit";
import { useApp } from "./app";
import { DeskForm } from "./desk-new";
import { Count } from "./new-test-parts";

const FROM = [{ id: "text" as const, title: "Pasted text", note: "An email, an ad, a post or other words", icon: "file-lines" as const }, { id: "page" as const, title: "Web page", note: "climbOS opens it once and reads its words", icon: "globe" as const }];
const GOAL: Record<CopyForm, string> = { email: "Get people who asked for a price to book a call", ad: "Get walkers to look at the new jackets", post: "Get people to tell us which color they want", page: "Get visitors to start a free trial", other: "Get people to come to the open day" };
/** What it still lacks, or null: one thing at a time, in the order the form asks. */
function lacks(d: CopyDraft): string | null {
  const url = webAddress(d.url);
  return d.from === "text" ? (!d.text.trim() ? "Paste your text" : d.text.trim().length > MOST_COPY ? `Keep the text to ${MOST_COPY.toLocaleString("en-US")} characters` : aim(d)) : !d.url.trim() ? "Type the page’s address" : !url ? "That isn’t a web address" : isPrivate(url) ? "Only pages open to the internet can be read" : aim(d);
}
const aim = (d: CopyDraft) => (!d.goal.trim() ? "Say what it should achieve" : d.goal.trim().length > MOST_GOAL ? `Keep what it should achieve to ${MOST_GOAL} characters` : null);

export function NewCopy() {
  const { team } = useApp(), [d, setD] = useState(() => copyDraft.of(team)), set = (part: Partial<CopyDraft>) => setD((copyDraft.now = { ...copyDraft.now, ...part })), page = d.from === "page", length = d.text.trim().length;
  return (
    <DeskForm tool="copy" text="You get changes to take or leave, and the text stays yours" missing={lacks(d)} letters={page ? COPY_PAGE : Math.min(length, MOST_COPY)} size={page ? "One page" : `${length.toLocaleString("en-US")} characters`} project={d.project} onProject={(project) => set({ project })} {...(page ? { url: d.url } : {})}
      brief={{ on: d.brief, onChange: (brief) => set({ brief }), takes: "New words may use its facts,", note: "and new words can use what you say there." }}
      ask={() => ({ ...(page ? { url: webAddress(d.url) ?? d.url.trim() } : { form: d.form, text: d.text.trim() }), goal: d.goal.trim(), ...(d.tone.trim() ? { tone: d.tone.trim() } : {}) })} onStarted={() => { copyDraft.now = blankCopy(); }}>
      <Tiles label="What to improve" value={d.from} options={FROM} onChange={(from) => set({ from })} />
      {page ? <section className="flex flex-col gap-2"><h2 className="text-section-title">Which page?</h2>
        <div className="relative"><Icon name="globe" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Web address" inputMode="url" placeholder="example.com/offer" height="h-13" className="!pl-11 text-[17px]" value={d.url} onChange={(url) => set({ url })} autoCapitalize="none" spellCheck={false} maxLength={2000} /></div>
        <p className="text-meta text-fg-2">Take pages that are yours or that you may use. Nothing on the page is pressed or changed.</p></section>
        : <section className="flex flex-col gap-2"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-section-title">Your text</h2><Segmented label="Kind of text" value={d.form} options={COPY_FORMS.map((f) => ({ id: f.id, title: f.title }))} onChange={(form) => set({ form })} /></div>
          <TextArea label="Your text" dir="auto" rows={12} placeholder={d.form === "email" ? "Paste the email, with its subject line first, such as “Subject: Our spring news”" : "Paste the words here"} value={d.text} onChange={(text) => set({ text })} />
          {length > MOST_COPY * 0.8 && <div className="flex justify-end"><Count n={length} of={MOST_COPY} over={length > MOST_COPY} /></div>}</section>}
      <section className="flex flex-col gap-2"><h2 className="text-section-title">What should it achieve?</h2><TextArea label="What it should achieve" dir="auto" rows={2} placeholder={GOAL[page ? "page" : d.form]} value={d.goal} onChange={(goal) => set({ goal })} />
        {d.goal.length > MOST_GOAL * 0.8 ? <div className="flex justify-end"><Count n={d.goal.trim().length} of={MOST_GOAL} over={d.goal.trim().length > MOST_GOAL} /></div> : <p className="text-meta text-fg-2">Prices, figures and names in new words only come from your text{d.brief ? " or the business brief" : ""}, so put them there.</p>}</section>
      <section className="flex flex-col gap-2"><h2 className="text-section-title">Another tone? <span className="font-normal text-fg-2">Optional</span></h2><Field label="Tone" dir="auto" maxLength={MOST_TONE} placeholder="Warmer and less formal" value={d.tone} onChange={(tone) => set({ tone })} /></section>
    </DeskForm>
  );
}

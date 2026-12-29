"use client";
// Search check, a new one: the address, and whether Claude may read the website's business brief for the answers that are missing.
import { isPrivate, SEARCH_NOTE, SEARCH_PAGES, SEARCH_TYPICAL, webAddress } from "@climbos/engine";
import { useState } from "react";
import { Field, Icon, PANEL } from "@/ui/kit";
import { useApp } from "./app";
import { deskDraft, DeskForm } from "./desk-new";

export type CheckDraft = { url: string; brief: boolean };
export const blankCheck = (): CheckDraft => ({ url: "", brief: true });
export const checkDraft = deskDraft(blankCheck);

const LOOKS: readonly [string, string][] = [["Can they reach it?", "robots.txt, noindex, redirects, https and the sitemap"], ["Can they read it?", "Words without JavaScript, titles, headings, structured data, pictures and links"], ["Does it answer?", "Up to eight questions people ask before they buy, with the words on your pages that answer them"]];
export function NewSearchCheck() {
  const { team } = useApp(), [d, setD] = useState(() => checkDraft.of(team)), set = (part: Partial<CheckDraft>) => setD((checkDraft.now = { ...checkDraft.now, ...part })), url = webAddress(d.url);
  const missing = !d.url.trim() ? "Type the web address" : !url ? "That isn’t a web address" : isPrivate(url) ? "Only pages open to the internet can be read" : null;
  return (
    <DeskForm tool="search" text="What search engines and AI assistants meet on your website" missing={missing} letters={SEARCH_TYPICAL.letters} size={`Up to ${SEARCH_PAGES} pages`} project={null} onProject={() => {}} url={d.url} ask={() => ({ url: url! })} onStarted={() => { checkDraft.now = blankCheck(); }}
      brief={{ on: d.brief, onChange: (brief) => set({ brief }), takes: "New words for a missing answer may use it", note: "and climbOS can write missing answers with what you know." }}>
      <section className="flex flex-col gap-2"><h2 className="text-section-title">Which website?</h2>
        <div className="relative"><Icon name="globe" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Web address" inputMode="url" placeholder="example.com" height="h-13" className="!pl-11 text-[17px]" value={d.url} onChange={(v) => set({ url: v })} autoCapitalize="none" spellCheck={false} maxLength={2000} /></div>
        <p className="text-pretty text-meta text-fg-2">climbOS opens this page and up to {SEARCH_PAGES - 1} more that it links to, and presses nothing. It stays away from pages that robots.txt closes.</p></section>
      <section className={PANEL}><h2 className="text-section-title">What it looks at</h2>
        <dl className="mt-2.5 grid gap-x-6 gap-y-3 @min-[640px]/page:grid-cols-3">{LOOKS.map(([title, says]) => <div key={title}><dt className="font-medium">{title}</dt><dd className="text-pretty text-fg-2">{says}</dd></div>)}</dl>
        <p className="mt-4 text-pretty text-meta text-fg-2">{SEARCH_NOTE}</p></section>
    </DeskForm>
  );
}

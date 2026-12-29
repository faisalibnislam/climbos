"use client";
// Customer voice, a new reading: what customers wrote, pasted or from a file. It is split into voices and cleaned here in the browser, so what leaves it is what the person sees below the box.
import { MOST_VOICE, readVoices, type Removed, SCRUB_NOTE, smallPile, VOICE_SOURCES, voicesRemoved, type VoiceSource, type VoiceSplit } from "@climbos/engine";
import { useMemo, useState } from "react";
import { plural } from "@/lib/format";
import { Button, cx, Icon, Notice, PANEL, Segmented, TextArea, Waiting } from "@/ui/kit";
import { FileDrop } from "@/ui/file-drop";
import { useApp } from "./app";
import { deskDraft, DeskForm } from "./desk-new";
import { Count } from "./new-test-parts";
import { useSettled } from "./start-parts";

export type VoiceDraft = { source: VoiceSource; text: string; /** The file it came from, how many of its voices didn't fit, and what of it isn't read. What stands in the box is cleaned already, so nothing is left to be found there. */ file: { name: string; left: number; of: number; removed: Removed; columns: string[] } | null; /** A project's key or a new name. */ project: string | null };
export const blankVoice = (): VoiceDraft => ({ source: "reviews", text: "", file: null, project: null });
export const voiceDraft = deskDraft(blankVoice);
/** Voices as one text again. Each keeps to itself, since an empty line would part it in two. */
export const joined = (voices: readonly string[]) => voices.map((v) => v.replace(/\n\s*\n/g, "\n")).join("\n\n");

const SPLIT: Record<VoiceSplit["by"], string> = { rows: "One for each row", blocks: "Told apart by the empty lines between them", lines: "One for each line. Put an empty line between people if one wrote several lines" };
/** The most a file may have, in bytes. More than is read, since a table has columns that aren't. */
const MOST_FILE = 5 * 1024 * 1024, SHOWN = 50;
/** A file's text, also when an older program wrote it. */
async function textOf(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

export function NewVoice() {
  const { team } = useApp(), [d, setD] = useState(() => voiceDraft.of(team)), [wrong, setWrong] = useState<string | null>(null), [reading, setReading] = useState(false);
  const set = (part: Partial<VoiceDraft>) => setD((voiceDraft.now = { ...voiceDraft.now, ...part })), still = useSettled(d.text, 300), got = useMemo(() => (still === null ? null : readVoices(still)), [still]);
  const add = async (file: File | undefined) => {
    if (!file) return;
    setWrong(null);
    if (!/\.(txt|csv|tsv)$/i.test(file.name)) return setWrong("Add a .txt or a .csv file.");
    if (file.size > MOST_FILE) return setWrong("Keep the file under 5 MB.");
    setReading(true);
    try {
      const all = readVoices(await textOf(file), !/\.txt$/i.test(file.name));
      if (!all.voices.length) return setWrong("There are no words in this file.");
      set({ text: joined(all.voices), file: { name: file.name, left: all.left, of: all.voices.length + all.left, removed: all.removed, columns: all.columns } });
    } catch { setWrong("This file can’t be read. Paste its words instead."); } finally { setReading(false); }
  };
  const n = got?.voices.length ?? 0, letters = got ? got.voices.reduce((s, v) => s + v.length, 0) : Math.min(d.text.length, MOST_VOICE), left = got?.left ? { left: got.left, of: n + got.left } : d.file?.left ? d.file : null;
  return (
    <DeskForm tool="voice" text="It hears only what customers wrote" missing={!d.text.trim() || (got && !n) ? "Paste what customers wrote" : null} letters={letters} size={got ? plural(n, "voice") : "Counting"} project={d.project} onProject={(project) => set({ project })}
      ask={() => ({ source: d.source, voices: (got ?? readVoices(d.text)).voices })} onStarted={() => { voiceDraft.now = blankVoice(); }}>
      <section className="flex flex-col gap-2"><h2 className="text-section-title">Where is it from?</h2><Segmented label="Where the words come from" value={d.source} options={VOICE_SOURCES.map((s) => ({ id: s.id, title: s.short }))} onChange={(source) => set({ source })} /></section>
      <section className="flex flex-col gap-2"><div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-section-title">What customers wrote</h2>{d.text.length > MOST_VOICE * 0.8 && <Count n={d.text.length} of={MOST_VOICE} over={d.text.length > MOST_VOICE} />}</div>
        <TextArea label="What customers wrote" rows={12} placeholder="Paste them here, with an empty line between one person and the next" value={d.text} onChange={(text) => set({ text, ...(text ? {} : { file: null }) })} />
        {reading ? <Waiting now text="Reading the file" /> : <FileDrop one label="A file with their words" files={[]} accept={[".txt", ".csv", ".tsv", "text/plain", "text/csv"]} limits={d.file ? `Read from ${d.file.name}. Another file replaces it.` : "A .txt or .csv file. climbOS only gets the cleaned words you see below."} onAdd={([f]) => void add(f)} onRemove={() => {}} />}
        {wrong && <Notice text={wrong} />}
      </section>
      {d.text.trim() && <Found got={got} left={left} file={d.file} />}
    </DeskForm>
  );
}
/** What will be read: how many voices, what was taken out of them, and the voices themselves. */
function Found({ got, left, file }: { got: ReturnType<typeof readVoices> | null; left: { left: number; of: number } | null; file: VoiceDraft["file"] }) {
  const [all, setAll] = useState(false), n = got?.voices.length ?? 0, small = n ? smallPile(n) : null;
  const gone = got && { columns: [...(file?.columns ?? []), ...got.columns], removed: Object.fromEntries(Object.entries(got.removed).map(([k, n]) => [k, n + (file?.removed[k as keyof Removed] ?? 0)])) as Removed };
  return (
    <section aria-label="What will be read" className={cx(PANEL, "flex flex-col gap-3")}>
      <div><h2 className="text-section-title" role="status">{got ? plural(n, "voice") : "Counting the voices"}</h2>{got && <p className="text-pretty text-fg-2">{SPLIT[got.by]}.</p>}</div>
      {got && <>
        {left && <Notice tone="amber" text={`Only the first ${(left.of - left.left).toLocaleString("en-US")} of ${left.of.toLocaleString("en-US")} fit in one reading.`} />}
        {small && <p className="flex gap-2 text-pretty"><Icon name="circle-info" size={13} className="mt-[3px] text-fg-2" />{small}</p>}
        <p className="text-pretty text-meta text-fg-2">{voicesRemoved(gone!)} {SCRUB_NOTE}</p>
        <ol aria-label="Voices" tabIndex={0} className="max-h-72 divide-y divide-line overflow-y-auto rounded-control border border-line-2 bg-surface">{got.voices.slice(0, all ? undefined : SHOWN).map((v, i) => <li key={i} className="flex gap-3 px-3.5 py-2.5"><span className="w-7 shrink-0 text-right tabular-nums text-fg-2">{i + 1}</span><span dir="auto" className="min-w-0 flex-1 whitespace-pre-line break-words">{v}</span></li>)}</ol>
        {!all && n > SHOWN && <div><Button size="small" onClick={() => setAll(true)}>Show all {n}</Button></div>}
      </>}
    </section>
  );
}

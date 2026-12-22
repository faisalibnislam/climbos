"use client";
// The New test form for a social ad or a social post: the feed, the words, the pictures or a video with its captions, and up to two more versions.
import { BUTTONS, cutText, graphemes, POST_LIMITS, type FeedStyle } from "@climbos/engine";
import { hasVideo, MOST_LONG, socialWhy } from "@/lib/social-draft";
import { oneLine } from "@/lib/subject-lines";
import { Field, Select, TextArea, Tiles, type IconName } from "@/ui/kit";
import type { DraftSubject } from "./app";
import { FromAccount } from "./from-account";
import { Labelled } from "./new-test-ad";
import { Count, edits, Files, NO_HEIC, OpensField, PICTURES, QuickCheck, Templates, Versions, VIDEOS, Website, type FormProps } from "./new-test-parts";
import { pageOf } from "./new-test-types";

export { socialWhy };

/** The feeds a post can be met in. Only this form names the networks they are like: no scene and no prompt does. */
export const FEEDS: { id: FeedStyle; title: string; note: string; icon: IconName }[] = [
  { id: "photo", title: "Photo feed", note: "Like Instagram or Facebook", icon: "image" },
  { id: "work", title: "Work feed", note: "Like LinkedIn", icon: "building" },
  { id: "short", title: "Short posts", note: "Like X or Threads", icon: "message" },
  { id: "video", title: "Vertical video", note: "Like TikTok or Reels", icon: "mobile" },
];
const LIMITS = "Up to 10 pictures, or one MP4 or MOV video of up to 60 seconds and 25 MB";

/** A text people meet in a feed, with how much of it shows before "more". */
export function CutText({ label, name = label, value, limits, onChange, rows = 5, placeholder }: { label: string; /** What a screen reader calls it, when several have one label. */ name?: string; value: string; limits: { cut: number; most: number } | undefined; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  const n = graphemes(value.trim());
  return (
    <div className="flex flex-col gap-1.5">
      <Labelled title={label} count={limits && n > 0 && <Count n={n} of={limits.cut} over={n > limits.most} />}><TextArea label={name} rows={rows} placeholder={placeholder} value={value} onChange={onChange} /></Labelled>
      {limits && n > limits.most ? <p className="text-meta text-amber">This feed takes about {limits.most.toLocaleString("en-US")} characters at most.</p>
        : limits && n > limits.cut && <div className="text-meta text-fg-2"><p>People see this much before “more”.</p><p dir="auto" className="mt-1 line-clamp-4 whitespace-pre-line break-words border-l border-line-3 pl-3">{cutText(value.trim(), limits.cut)}…</p></div>}
    </div>
  );
}
/** A long text with its length, once it is near or over what a test takes. */
export function LongText({ label, note, value, onChange, rows = 4, placeholder }: { label: string; note: string; value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  const n = value.trim().length;
  return <div className="flex flex-col gap-1"><Labelled title={label} count={n > MOST_LONG * 0.9 && <Count n={n} of={MOST_LONG} over={n > MOST_LONG} />}><TextArea label={label} rows={rows} placeholder={placeholder} value={value} onChange={onChange} /></Labelled><p className="text-meta text-fg-2">{note}</p></div>;
}

/** What one version shows: its words, its files, and with a video its captions and what is said. */
function Creative({ s, feed, ad, version, change, onAdd, remove, retry }: { s: DraftSubject; feed: FeedStyle | undefined; ad: boolean; /** Named in the labels of an added version. */ version?: string; change: (part: Partial<DraftSubject>) => void; onAdd: (files: File[]) => void; remove: (key: string) => void; retry?: (key: string) => void }) {
  const fields = s.fields ?? {}, field = (k: string) => (v: string) => change({ fields: { ...fields, [k]: v } }), limits = feed && POST_LIMITS[feed];
  const headline = oneLine(fields.headline ?? ""), long = graphemes(headline);
  return (
    <div role="group" aria-label={version ?? (ad ? "The ad" : "The post")} className="flex flex-col gap-4">
      <CutText label="Text" value={s.text} limits={limits} onChange={(text) => change({ text })} placeholder={ad ? "The words above the picture or video" : "The words of the post"} />
      <div className="flex flex-col gap-2">
        <Files label="Pictures or video" files={s.files} accept={[...PICTURES, ...VIDEOS]} limits={LIMITS} onAdd={onAdd} remove={remove} retry={retry} />
        <p className="text-meta text-fg-2">{NO_HEIC} If a video can’t be read, export it again as an MP4 from a video app.</p>
      </div>
      {hasVideo(s) && <>
        <p>People first see the video without sound, as in most feeds. Captions are what they read.</p>
        <LongText label="Captions" note="Paste the captions, or the text of an .srt or .vtt file. Viewers see them with the sound off." value={fields.captions ?? ""} onChange={field("captions")} />
        <LongText label="What is said" note="Type the words spoken. climbOS doesn’t listen to the video, so only viewers who turn the sound on get what you type here." value={fields.speech ?? ""} onChange={field("speech")} />
      </>}
      {ad && <div className="grid gap-3 sm:grid-cols-2">
        <Labelled title="Headline (optional)" count={limits && long > 0 && <Count n={long} of={limits.headline} over={long > limits.headline} />}><Field label="Headline" placeholder="Such as Dry feet all winter" maxLength={300} value={fields.headline ?? ""} onChange={field("headline")} /></Labelled>
        <div className="flex min-w-0 flex-col gap-1"><span aria-hidden="true" className="text-ui font-medium">Button</span><Select<string> label="Button" className="w-full" value={fields.button ?? ""} options={["", ...BUTTONS]} title={(b) => b || "No button"} onChange={field("button")} /></div>
      </div>}
    </div>
  );
}

/** What a social ad or post test shows its viewers, where, and the versions compared. */
export function SocialForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, fields = s.fields ?? {}, ad = s.type === "socialAd", feed = FEEDS.find((f) => f.id === fields.feed)?.id, { change, field } = edits({ d, set });
  return (
    <>
      <Templates d={d} set={set} note={`Sets who sees it, how and in which feed. Your ${ad ? "ad" : "post"} stays as typed.`} />
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">Where people see it</h2>
        <Tiles<string> label="Where people see it" value={feed ?? ""} onChange={(id) => field("feed", id, { template: undefined })} options={FEEDS} />
        <p className="text-meta text-fg-2">A made-up feed that looks like no real network, with other posts around yours.</p>
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">{ad ? "The ad" : "The post"}</h2>
        <FromAccount key={s.type} type={s.type} set={set} />
        <Creative s={s} feed={feed} ad={ad} change={(part) => change(part)} onAdd={(files) => add(files)} remove={remove} retry={retry} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled title="Name shown (optional)"><Field label="Name shown" placeholder="The website’s name if left empty" maxLength={200} value={fields.name ?? ""} onChange={(v) => field("name", v)} /></Labelled>
          <Labelled title="Handle (optional)"><Field label="Handle" placeholder="Such as @larkfield" maxLength={200} autoCapitalize="none" spellCheck={false} value={fields.handle ?? ""} onChange={(v) => field("handle", v)} /></Labelled>
        </div>
        {ad && <Labelled title="Address the ad opens"><OpensField d={d} set={set} title="Address the ad opens" /></Labelled>}
      </section>
      <Website d={d} set={set} note={ad ? "The brand the ad is for." : "The brand the post is from."} />
      <Versions d={d} set={set} note="The same people see every version, among the same posts.">
        {(v, n, edit) => <Creative s={v} feed={feed} ad={ad} version={`Version ${"BC"[n]}`} change={edit} onAdd={(files) => add(files, { version: n })} remove={remove} retry={retry} />}
      </Versions>
      <QuickCheck d={d} set={set} />
    </>
  );
}

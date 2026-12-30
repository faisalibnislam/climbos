"use client";
// The Design council, what a social media post or a digital ad is besides its pictures: where it appears, and the words that are published with it. In the form, and in the sheet that reviews it again.
import { COUNCIL_MOST, POST_PLACES, type CouncilPost, type PostPlace } from "@climbos/engine/council-parts";
import { Field, Select, TextArea } from "@/ui/kit";
import { Count } from "./new-test-parts";

export type PostOf = "social" | "ad";
/** The words as they are typed, whichever of the two they are for. */
export type Typed = { where: PostPlace; text: string; headline: string; button: string };
/** What the pictures of each may be. */
export const PICTURES_OF: Record<PostOf, string> = { social: "Up to 10. The slides of a post in their order. For a video, its cover and a few frames.", ad: "One ad, or versions of it, up to 10." };
/** The post as it is asked about. Only an ad has a headline and a button, and only when somebody typed one. */
export const postFrom = (of: PostOf, t: Typed): CouncilPost => ({ where: t.where, text: t.text.trim(), ...(of === "ad" && t.headline.trim() ? { headline: t.headline.trim() } : {}), ...(of === "ad" && t.button.trim() ? { button: t.button.trim() } : {}) });
/** Why these words can't be sent, or null. */
export const postLacks = (of: PostOf, t: Typed): string | null => (t.text.trim().length > COUNCIL_MOST.text ? `Keep the ${of === "ad" ? "main text" : "caption"} under ${COUNCIL_MOST.text.toLocaleString("en-US")} characters` : of === "ad" && t.headline.trim().length > COUNCIL_MOST.headline ? `Keep the headline under ${COUNCIL_MOST.headline} characters` : of === "ad" && t.button.trim().length > COUNCIL_MOST.button ? `Keep the button’s words under ${COUNCIL_MOST.button} characters` : null);

export function PlaceOf({ of, value, onChange }: { of: PostOf; value: PostPlace; onChange: (p: PostPlace) => void }) {
  return <Select label="Where will it appear?" className="w-60" value={value} options={POST_PLACES.filter((p) => p[of]).map((p) => p.id)} title={(id) => POST_PLACES.find((p) => p.id === id)!.title} onChange={onChange} />;
}
export function PostFields({ of, value: v, onChange }: { of: PostOf; value: Typed; onChange: (part: Partial<Typed>) => void }) {
  const name = of === "ad" ? "Main text" : "Caption", long = v.text.trim().length > COUNCIL_MOST.text * 0.8, head = (title: string) => <h3 className="font-medium">{title} <span className="font-normal text-fg-2">Optional</span></h3>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">{head(name)}<TextArea label={name} rows={3} className="field-sizing-content max-h-60 min-h-20" placeholder={of === "ad" ? "The words above or beside the picture" : "The words below the picture, with their tags"} value={v.text} onChange={(text) => onChange({ text })} />{long && <div className="flex justify-end"><Count n={v.text.trim().length} of={COUNCIL_MOST.text} over={v.text.trim().length > COUNCIL_MOST.text} /></div>}</div>
      {of === "ad" && <div className="grid gap-4 @min-[640px]/page:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-1.5">{head("Headline")}<TextArea label="Headline" rows={1} className="field-sizing-content min-h-9" placeholder="Light, made slowly" value={v.headline} onChange={(headline) => onChange({ headline })} /></div>
        <div className="flex flex-col gap-1.5">{head("Button")}<Field label="Button" placeholder="Shop now" value={v.button} onChange={(button) => onChange({ button })} /></div>
      </div>}
    </div>
  );
}

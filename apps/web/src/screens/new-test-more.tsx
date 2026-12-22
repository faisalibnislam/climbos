"use client";
// The New test forms for a set of banners, a profile and a design prototype.
import { BIO_MOST, graphemes } from "@climbos/engine";
import { byLink, styleOf } from "@/lib/social-draft";
import { Field, Segmented, TextArea, Tiles } from "@/ui/kit";
import { Labelled } from "./new-test-ad";
import { Count, edits, Files, NO_HEIC, OpensField, PICTURES, QuickCheck, Templates, Versions, Website, type FormProps } from "./new-test-parts";
import { FEEDS, LongText } from "./new-test-social";
import type { DraftFile } from "./app";
import { pageOf } from "./new-test-types";

const BANNERS = "1 to 6 pictures in standard sizes, up to 150 KB each for most ad networks";
/** Banners in the ad places of a made-up article. */
export function BannerForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, { change } = edits({ d, set });
  return (
    <>
      <Templates d={d} set={set} note="Sets who reads the article and how. Your banners stay as they are." />
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The banners</h2>
        <div className="flex flex-col gap-2">
          <Files label="Banners" files={s.files} accept={PICTURES} limits={BANNERS} onAdd={(files) => add(files)} remove={remove} retry={retry} sizes />
          <p className="text-meta text-fg-2">Readers meet them beside made-up ads in an article. {NO_HEIC}</p>
        </div>
        <Labelled title="Name of this set (optional)"><Field label="Name of this set" placeholder="Such as Autumn boots" maxLength={200} value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <Labelled title="Address the banners open"><OpensField d={d} set={set} title="Address the banners open" /></Labelled>
      </section>
      <Website d={d} set={set} note="The brand the banners are for." />
      <Versions d={d} set={set} note="The same people see every version, in the same article.">
        {(v, n) => <Files label={`Banners of version ${"BC"[n]}`} files={v.files} accept={PICTURES} limits={BANNERS} onAdd={(files) => add(files, { version: n })} remove={remove} retry={retry} sizes />}
      </Versions>
      <QuickCheck d={d} set={set} />
    </>
  );
}

/** A number of followers as profiles show it, such as 1,240, 12.4K or 1.2M. Anything typed around it is left out. */
export const followers = (typed: string) =>
  typed.replace(/\s*(thousand|million|billion)/gi, (_, w: string) => ({ t: "K", m: "M", b: "B" })[w[0]!.toLowerCase()]!).match(/\d[\d.,]*(?:[KMB]|\s[KMB](?!\p{L}))?/iu)?.[0] ?? "";

/** A profile as someone who looked it up sees it. */
export function ProfileForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, fields = s.fields ?? {}, style = styleOf(s), most = BIO_MOST[style as keyof typeof BIO_MOST] ?? BIO_MOST.photo, long = graphemes(s.text.trim()), { change, field } = edits({ d, set });
  const isOwn = (f: DraftFile) => f.own || f.key === fields.avatar;
  const text = (title: string, k: string, placeholder: string, more: Partial<React.ComponentProps<"input">> = {}) => <Labelled title={`${title} (optional)`}><Field label={title} placeholder={placeholder} maxLength={200} value={fields[k] ?? ""} onChange={(v) => field(k, v)} {...(more as object)} /></Labelled>;
  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">Where the profile is</h2>
        <Tiles<string> label="Where the profile is" columns={3} value={style} onChange={(id) => field("style", id)} options={FEEDS.slice(0, 3)} />
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The profile</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled title="Name"><Field label="Name" placeholder="Such as Larkfield Boots" maxLength={200} value={s.title} onChange={(title) => change({ title })} /></Labelled>
          {text("Handle", "handle", "Such as @larkfield", { autoCapitalize: "none", spellCheck: false })}
          {text("Category", "category", "Such as Shoe shop")}
          <Labelled title="Followers (optional)"><Field label="Followers" placeholder="Such as 1,240 or 12.4K" maxLength={40} className="tabular-nums" value={fields.followers ?? ""} onChange={(v) => field("followers", followers(v))} /></Labelled>
        </div>
        <Labelled title="Description" count={long > 0 && <Count n={long} of={most} over={long > most} />}><TextArea label="Description" rows={3} placeholder="The lines under the name" value={s.text} onChange={(t) => change({ text: t })} /></Labelled>
        {text("Link", "link", "Such as shop.com", { inputMode: "url", maxLength: 2000, autoCapitalize: "none", spellCheck: false })}
        <div className="flex flex-col gap-2">
          <h3 className="text-ui font-medium">Profile picture (optional)</h3>
          <Files label="Profile picture" one files={s.files.filter(isOwn)} accept={PICTURES} limits={`One picture. ${NO_HEIC}`} onAdd={(files) => add(files, { avatar: true })} remove={remove} retry={retry} />
        </div>
        {style === "photo" ? <div className="flex flex-col gap-2">
          <h3 className="text-ui font-medium">Latest posts (optional)</h3>
          <Files label="Latest posts" files={s.files.filter((f) => !isOwn(f))} accept={PICTURES} limits={`Up to 9 pictures, newest first. ${NO_HEIC}`} onAdd={(files) => add(files)} remove={remove} retry={retry} />
        </div> : <LongText label="Latest posts" rows={6} note="One post per paragraph, newest first. Visitors see the first 6." placeholder="Leave an empty line between posts." value={fields.posts ?? ""} onChange={(v) => field("posts", v)} />}
      </section>
      <Website d={d} set={set} note="The brand the profile belongs to. Visitors never open it." />
      <QuickCheck d={d} set={set} />
    </>
  );
}

const FROM = [{ id: "files", title: "Upload screens" }, { id: "link", title: "Share link" }] as const, FOR = [{ id: "phone", title: "Phone" }, { id: "desktop", title: "Computer" }] as const;
/** A design clicked through before it is built. */
export function PrototypeForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, fields = s.fields ?? {}, link = byLink(s), { change, field } = edits({ d, set });
  return (
    <>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The prototype</h2>
        <Labelled title="Name (optional)"><Field label="Name" placeholder="Such as New checkout" maxLength={200} value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <Segmented label="How you add it" value={link ? "link" : "files"} options={[...FROM]} onChange={(from) => field("from", from)} />
        {link ? <div className="flex flex-col gap-1">
          <Labelled title="Share link"><Field label="Share link" inputMode="url" placeholder="Paste the link to share" maxLength={2000} autoCapitalize="none" spellCheck={false} value={s.link ?? ""} onChange={(v) => change({ link: v })} /></Labelled>
          <p className="text-meta text-fg-2">Any prototype that anyone with the link can open, such as a public Figma prototype link. climbOS never signs in.</p>
        </div> : <div className="flex flex-col gap-2">
          <Files label="Screens" files={s.files} accept={["application/pdf", ...PICTURES]} limits="Up to 10 pictures, or one PDF of up to 30 screens. People see them in this order." onAdd={(files) => add(files)} remove={remove} retry={retry} />
          <p className="text-meta text-fg-2">A click anywhere on a screen opens the next one. {NO_HEIC}</p>
        </div>}
        <div className="flex flex-col gap-1.5"><span aria-hidden="true" className="text-ui font-medium">These screens are for</span><Segmented label="These screens are for" value={fields.device === "phone" ? "phone" : "desktop"} options={[...FOR]} onChange={(device) => field("device", device)} /></div>
        <Labelled title="What should people try to do? (optional)"><TextArea label="What should people try to do?" rows={2} maxLength={1000} placeholder="Such as Book a table for four on Friday" value={fields.task ?? ""} onChange={(v) => field("task", v)} /></Labelled>
      </section>
      <Website d={d} set={set} note="The brand the design is for. Visitors never open it." />
      <QuickCheck d={d} set={set} />
    </>
  );
}

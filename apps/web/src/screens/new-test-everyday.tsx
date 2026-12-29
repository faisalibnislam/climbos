"use client";
// The New test forms for a job application, a portfolio, a message, an invitation and a fundraiser. A CV stands with the documents (new-test-docs.tsx) and a speech with the texts (new-test-writing.tsx).
import { graphemes, type SubjectType } from "@climbos/engine";
import { byLink, byMail, usedFiles } from "@/lib/everyday-draft";
import { MOST_MESSAGE, MOST_TO } from "@/lib/everyday-words";
import { Field, Icon, Segmented, TextArea } from "@/ui/kit";
import { Labelled } from "./new-test-ad";
import { EmailForm } from "./new-test-email";
import { Count, edits, Files, NO_HEIC, PICTURES, type FormProps } from "./new-test-parts";
import { pageOf } from "./new-test-types";

const Note = ({ children }: { children: React.ReactNode }) => <p className="text-meta text-fg-2">{children}</p>;
const Choice = <T extends string>({ title, value, options, onChange }: { title: string; value: T; options: { id: T; title: string }[]; onChange: (v: T) => void }) => <div className="flex min-w-0 flex-col gap-1.5"><span aria-hidden="true" className="text-ui font-medium">{title}</span><Segmented label={title} value={value} options={options} onChange={onChange} /></div>;
const Address = ({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (v: string) => void }) => <div className="relative" data-at="address"><Icon name="globe" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-2" /><Field label={label} inputMode="url" placeholder={placeholder} height="h-11" className="!pl-10 text-[15px]" maxLength={2000} autoCapitalize="none" spellCheck={false} value={value} onChange={onChange} /></div>;

/** Who gets it, which readers then stand in for. */
function WhoFor({ d, set, placeholder }: Pick<FormProps, "d" | "set"> & { placeholder: string }) {
  const { field } = edits({ d, set });
  return <div className="flex flex-col gap-1"><Labelled title="Who it is for (optional)"><Field label="Who it is for" placeholder={placeholder} maxLength={MOST_TO} value={pageOf(d)!.fields?.to ?? ""} onChange={(v) => field("to", v)} /></Labelled><Note>Readers put themselves in the place of these people.</Note></div>;
}
const From = ({ d, set, placeholder }: Pick<FormProps, "d" | "set"> & { placeholder: string }) => { const { field } = edits({ d, set }); return <Labelled title="Who sends it (optional)"><Field label="Who sends it" placeholder={placeholder} maxLength={80} value={pageOf(d)!.fields?.fromName ?? ""} onChange={(v) => field("fromName", v)} /></Labelled>; };

/** An application sent by email. */
function ApplicationForm(p: FormProps) {
  const { field } = edits(p);
  return <>
    <section className="flex flex-col gap-1"><Labelled title="Which job is it for? (optional)"><Field label="Which job is it for?" placeholder="Such as Baker at a small bakery" maxLength={MOST_TO} height="h-10" value={pageOf(p.d)!.fields?.role ?? ""} onChange={(v) => field("role", v)} /></Labelled><Note>Readers are told that their company has this opening.</Note></section>
    <EmailForm {...p} />
  </>;
}
function PortfolioForm({ d, set }: FormProps) {
  const { change } = edits({ d, set });
  return <section className="flex flex-col gap-2"><h2 className="text-section-title">Where is the portfolio?</h2><Address label="Address of the portfolio" placeholder="annlee.example" value={pageOf(d)!.link ?? ""} onChange={(link) => change({ link })} /><Note>People who hire visit it as they would any website. Nothing they type is sent.</Note></section>;
}
function MessageForm(p: FormProps) {
  const { d, set } = p, s = pageOf(d)!, mail = byMail(s), { change, field } = edits(p), long = graphemes(s.text);
  return <>
    <section className="flex flex-col gap-4">
      <h2 className="text-section-title">The message</h2>
      <Choice title="How they get it" value={mail ? "email" : "phone"} options={[{ id: "phone", title: "On their phone" }, { id: "email", title: "By email" }]} onChange={(form) => field("form", form)} />
      {mail ? <Choice title="Where it arrives" value={s.fields?.inbox === "work" ? "work" : "personal"} options={[{ id: "personal", title: "Personal inbox" }, { id: "work", title: "Work inbox" }]} onChange={(inbox) => field("inbox", inbox)} /> : <>
        <Labelled title="The message" count={long > MOST_MESSAGE * 0.9 && <Count n={long} of={MOST_MESSAGE} over={long > MOST_MESSAGE} />}><TextArea label="The message" rows={7} placeholder="Type or paste what you want to send." value={s.text} onChange={(text) => change({ text })} /></Labelled>
        <From d={d} set={set} placeholder="Such as Ann" />
      </>}
      <WhoFor d={d} set={set} placeholder="Such as My team of six, who don’t know yet" />
    </section>
    {mail && <EmailForm {...p} />}
  </>;
}
const ON_PAGE = ["application/pdf", ...PICTURES], LIMITS = `A PDF or pictures, up to 25 MB each. ${NO_HEIC}`;
function InvitationForm(p: FormProps) {
  const { d, set, add, remove, retry } = p, s = pageOf(d)!, mail = byMail(s), { change, field } = edits(p);
  return <>
    <section className="flex flex-col gap-4">
      <h2 className="text-section-title">The invitation</h2>
      <Choice title="How they get it" value={mail ? "email" : "card"} options={[{ id: "email", title: "By email" }, { id: "card", title: "As a card" }]} onChange={(form) => field("form", form)} />
      {!mail && <>
        <Files label="The card" files={usedFiles(s)} accept={ON_PAGE} limits={LIMITS} onAdd={(files) => add(files)} remove={remove} retry={retry} />
        <Labelled title="Its text"><TextArea label="Its text" rows={6} maxLength={100_000} placeholder="Type the words, if there is no picture." value={s.text} onChange={(text) => change({ text })} /></Labelled>
        <From d={d} set={set} placeholder="Such as Ann and Tom" />
      </>}
      <WhoFor d={d} set={set} placeholder="Such as Old friends and a few neighbours" />
    </section>
    {mail && <EmailForm {...p} />}
  </>;
}
function FundraiserForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, link = byLink(s), { change, field } = edits({ d, set });
  return <section className="flex flex-col gap-3">
    <h2 className="text-section-title">The fundraiser</h2>
    <Segmented label="How you add it" value={link ? "link" : "text"} options={[{ id: "link", title: "A link" }, { id: "text", title: "Text or pictures" }]} onChange={(from) => field("from", from)} />
    {link ? <><Address label="Address of the fundraiser" placeholder="Such as gofundme.com/f/a-ramp-for-tom" value={s.link ?? ""} onChange={(v) => change({ link: v })} /><Note>Nobody gives or signs up. If the website asks automated visitors to stay away, add the text here.</Note></> : <>
      <TextArea label="The text" rows={10} maxLength={100_000} placeholder="Paste the text as people read it." value={s.text} onChange={(text) => change({ text })} />
      <Files label="Files" files={usedFiles(s)} accept={ON_PAGE} limits={LIMITS} onAdd={(files) => add(files)} remove={remove} retry={retry} />
      <Note>Nobody gives. Start a line with # for a heading.</Note>
    </>}
  </section>;
}
/** What each of these is on the New test page: who takes part, what they do under the page's title, and its form. */
export const EVERYDAY_FORMS: Partial<Record<SubjectType, { who: string; does: string; Form: (p: FormProps) => React.ReactNode }>> = {
  application: { who: "Who hires", does: "find your application in a busy work inbox", Form: ApplicationForm },
  portfolio: { who: "Who hires", does: "visit your portfolio", Form: PortfolioForm },
  message: { who: "Who gets it", does: "read your message", Form: MessageForm },
  invitation: { who: "Who is invited", does: "get your invitation", Form: InvitationForm },
  fundraiser: { who: "Who sees it", does: "look at your fundraiser", Form: FundraiserForm },
};
